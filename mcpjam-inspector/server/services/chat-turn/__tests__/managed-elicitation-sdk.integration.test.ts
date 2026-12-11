import { randomUUID } from "node:crypto";
import http from "node:http";
import {
  NodeStreamableHTTPServerTransport,
  toNodeHandler,
} from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  inputRequired,
  McpServer,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_MODEL_VISIBLE_MCP_TOOL_RESULTS, MCPClientManager } from "@mcpjam/sdk";
import type { ElicitationCallback } from "@mcpjam/sdk";
import elicitationRoute, {
  initElicitationCallback,
  narrowElicitationToLocalSupport,
  resolveManagedElicitation,
} from "../../../routes/mcp/elicitation.js";
import { createAuthorizedManager } from "../../../routes/web/auth.js";
import { resolveAndOwnManagedElicitation } from "../managed-elicitation.js";
import { TurnResources } from "../resources.js";
import { createManagedMrtrCollectorSelection } from "../managed-mrtr-collector-selection.js";
import { createHarnessInputHost } from "../../../utils/harness/input-host.js";
import { forwardingAdmission } from "../../../utils/harness/forwarding/enhanced-admission.js";
import { createMrtrFixtureHandler } from "../../../../../sdk/tests/support/mrtr-fixture.js";
import {
  isLocalPlaygroundElicitationDataPart,
  LOCAL_PLAYGROUND_ELICITATION_DATA_PART_TYPE,
  type LocalPlaygroundElicitationEvent,
} from "../../../../shared/local-playground-elicitation.js";

const clientCapabilities = { elicitation: { form: {} } };
const requestedSchema = {
  type: "object" as const,
  properties: { date: { type: "string" as const } },
  required: ["date"],
};

const wireRequestState = "test+opaque/= \u2603\n";

async function createJulyFixture() {
  const legs: unknown[] = [];
  const handler = createMcpHandler(() => {
    const mcp = new McpServer(
      { name: "july-elicitation", version: "1" },
      { capabilities: { tools: {} } },
    );
    mcp.registerTool("ask", {}, async ({ mcpReq }) => {
      if (mcpReq.inputResponses) {
        return { content: [{ type: "text" as const, text: "One result" }] };
      }
      return inputRequired({
        requestState: wireRequestState,
        inputRequests: {
          "first/input": inputRequired.elicit({
            message: "Choose a date",
            requestedSchema,
          }),
          "second:input": inputRequired.elicit({
            message: "Confirm the date",
            requestedSchema,
          }),
        },
      });
    });
    return mcp;
  });
  const server = http.createServer(
    toNodeHandler({
      async fetch(request, options) {
        if (request.method === "POST") {
          const message = await request.clone().json();
          if (message.method === "tools/call") legs.push(message.params);
        }
        return handler.fetch(request, options);
      },
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing July fixture port");
  return {
    legs,
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: async () => {
      await handler.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function createSyntheticMcpFixture() {
  let cancelRequest: (() => void) | undefined;
  const sessions = new Map<
    string,
    { transport: NodeStreamableHTTPServerTransport }
  >();
  const server = http.createServer(async (req, res) => {
    const sessionId = req.headers["mcp-session-id"];
    if (typeof sessionId === "string") {
      const session = sessions.get(sessionId);
      if (!session) {
        res.statusCode = 404;
        res.end();
        return;
      }
      await session.transport.handleRequest(req, res);
      return;
    }

    const mcp = new McpServer(
      { name: "synthetic-elicitation", version: "1" },
      { capabilities: { tools: {} } },
    );
    mcp.registerTool("ask", {}, async () => {
      const controller = new AbortController();
      cancelRequest = () => controller.abort();
      const result = await mcp.server.request(
        { method: "elicitation/create", params: { mode: "form", message: "Choose a date", requestedSchema } },
        z.unknown(),
        { signal: controller.signal },
      );
      return { content: [], structuredContent: result };
    });
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
    });
    const session = { transport };
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
    if (transport.sessionId) sessions.set(transport.sessionId, session);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing synthetic MCP fixture port");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    cancelRequest: () => cancelRequest?.(),
    close: async () => {
      await Promise.all(
        [...sessions.values()].map(({ transport }) => transport.close()),
      );
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function createMrtrHttpFixture() {
  const server = http.createServer(toNodeHandler(createMrtrFixtureHandler()));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing MRTR fixture port");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function connectSyntheticServer(
  url: string,
  callback?: ElicitationCallback,
) {
  const initializations: Record<string, unknown>[] = [];
  const wireResponses: unknown[] = [];
  const baseFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const body = (await request.clone().json().catch(() => undefined)) as
      | { method?: string; params?: { capabilities?: Record<string, unknown> } }
      | undefined;
    if (body?.method === "initialize" && body.params?.capabilities) {
      initializations.push(body.params.capabilities);
    }
    const message = body as Record<string, unknown> | undefined;
    if (message && !message.method && "id" in message && ("result" in message || "error" in message)) {
      wireResponses.push(message);
    }
    return fetch(request);
  };
  const manager = new MCPClientManager({}, { lazyConnect: true, baseFetch });
  if (callback) {
    initElicitationCallback(manager);
    manager.setElicitationCallback(callback);
  }
  await manager.connectToServer("synthetic", {
    url,
    timeout: 5_000,
    mcpProtocolVersion: "2025-11-25",
    clientCapabilities,
  });

  return { manager, initializations, wireResponses };
}

function responseApp(manager: MCPClientManager) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    (c as unknown as { mcpClientManager: MCPClientManager }).mcpClientManager =
      manager;
    await next();
  });
  app.route("/api/mcp/elicitation", elicitationRoute);
  return app;
}

function createPartStream() {
  const events: Array<{ type: string; data: LocalPlaygroundElicitationEvent; transient: boolean }> = [];
  const queued: typeof events = [];
  const waiters: Array<(event: (typeof events)[number]) => void> = [];
  return {
    events,
    writer: {
      write: (chunk: { type?: unknown; data?: unknown; transient?: unknown }) => {
        if (!isLocalPlaygroundElicitationDataPart(chunk)) return;
        const event = {
          type: LOCAL_PLAYGROUND_ELICITATION_DATA_PART_TYPE,
          data: chunk.data,
          transient: true,
        };
        events.push(event);
        const waiter = waiters.shift();
        if (waiter) waiter(event);
        else queued.push(event);
      },
    },
    next: () => {
      const event = queued.shift();
      return event
        ? Promise.resolve(event)
        : new Promise<(typeof events)[number]>((resolve) => waiters.push(resolve));
    },
  };
}

function createManagedElicitationTurn(
  owner: { chatSessionId: string; turnId: string; compareId?: string },
) {
  const parts = createPartStream();
  const resources = new TurnResources(() => {});
  const managed = resolveAndOwnManagedElicitation(resources, {
    hosted: false,
    clientCapabilities,
    hostedChatSessionId: undefined,
    rawBody: {
      chatSessionId: owner.chatSessionId,
      messages: [{ role: "user", id: owner.turnId }],
      ...(owner.compareId ? { multiModel: { compareId: owner.compareId } } : {}),
    },
  });
  managed.attachStreamWriter(parts.writer);
  return { managed, resources, parts };
}

async function openElicitationEvents(app: Hono) {
  const controller = new AbortController();
  const response = await app.request("/api/mcp/elicitation/stream", {
    signal: controller.signal,
  });
  if (!response.body) throw new Error("Missing elicitation event stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    next: async (
      expectedType: "elicitation_request" | "elicitation_aborted" =
        "elicitation_request",
    ) => {
      while (true) {
        const separator = buffer.indexOf("\n\n");
        if (separator >= 0) {
          const frame = buffer.slice(0, separator);
          buffer = buffer.slice(separator + 2);
          const data = frame.split("\n").find((line) => line.startsWith("data: "));
          if (data) {
            const event = JSON.parse(data.slice(6)) as {
              type?: string;
              requestId?: string;
              owner?: { chatSessionId: string; turnId: string; compareId?: string };
            };
            if (event.type === expectedType && event.requestId) {
              return event;
            }
          }
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Elicitation event stream closed");
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
    close: async () => {
      controller.abort();
      await reader.cancel().catch(() => {});
    },
  };
}

function respond(
  app: Hono,
  requestId: string,
  action: "accept" | "decline" | "cancel",
  content?: Record<string, unknown>,
  owner?: { chatSessionId: string; turnId: string; compareId?: string },
) {
  return app.request("/api/mcp/elicitation/respond", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId, action, content, owner }),
  });
}

describe("managed elicitation through MCPClientManager and synthetic MCP transport", () => {
  it.each([undefined, "2026-07-28"] as const)(
    "drives private July forms over HTTP and continues only once (pin: %s)",
    async (mcpProtocolVersion) => {
      const served = await createJulyFixture();
      const owner = { chatSessionId: "a", turnId: "turn-a", compareId: "left" };
      const turn = createManagedElicitationTurn(owner);
      const other = createManagedElicitationTurn({
        ...owner,
        compareId: "right",
      });
      const manager = new MCPClientManager();
      const responderApp = responseApp(manager);
      const collector = turn.managed.collectorForServer?.("synthetic");
      if (!collector) throw new Error("Missing private form collector");
      manager.setMrtrInputCollector("synthetic", collector);
      try {
        await manager.connectToServer("synthetic", {
          url: served.url,
          mcpProtocolVersion,
          clientCapabilities,
        });
        expect(manager.getInitializationInfo("synthetic")?.protocolVersion).toBe(
          "2026-07-28",
        );
        const tool = manager.executeTool("synthetic", "ask", {});
        // Observe immediately so a failing connection cannot reject unhandled
        // while this test is waiting on the stream.
        const result = tool.then((value) => value, (error: unknown) => error);
        const first = (await turn.parts.next()).data;
        if (first.kind !== "request") throw new Error("Expected first form");
        expect(first).toMatchObject({ owner, origin: "mrtr", message: "Choose a date" });
        expect(first).not.toHaveProperty("requestState");
        expect(served.legs).toHaveLength(1);
        expect(served.legs[0]).not.toHaveProperty("inputResponses");
        expect(other.parts.events).toHaveLength(0);
        for (const wrongOwner of [
          { ...owner, chatSessionId: "b" },
          { ...owner, turnId: "turn-b" },
          { ...owner, compareId: "right" },
        ]) {
          expect((await respond(responderApp, first.requestId, "decline", undefined, wrongOwner)).status).toBe(404);
        }
        expect((await respond(responderApp, first.requestId, "accept", { date: "2027-01-15" }, owner)).status).toBe(200);
        expect((await respond(responderApp, first.requestId, "cancel", undefined, owner)).status).toBe(404);
        expect((await turn.parts.next()).data).toMatchObject({ kind: "completed" });
        const second = (await turn.parts.next()).data;
        if (second.kind !== "request") throw new Error("Expected sibling form");
        expect(second).toMatchObject({ owner, origin: "mrtr", message: "Confirm the date" });
        expect(second.requestId).not.toBe(first.requestId);
        expect(served.legs).toHaveLength(1);
        expect((await respond(responderApp, second.requestId, "decline", undefined, owner)).status).toBe(200);

        expect(await result).toMatchObject({ content: [{ type: "text", text: "One result" }] });
        expect(served.legs).toHaveLength(2);
        expect(served.legs[1]).toMatchObject({
          name: "ask",
          requestState: wireRequestState,
          inputResponses: {
            "first/input": { action: "accept", content: { date: "2027-01-15" } },
            "second:input": { action: "decline" },
          },
        });
        expect((await turn.parts.next()).data).toMatchObject({
          kind: "completed",
          requestId: second.requestId,
          owner,
        });
        expect(turn.parts.events.map(({ data }) => data.kind)).toEqual([
          "request", "completed", "request", "completed",
        ]);

        const interruptedResult = manager.executeTool("synthetic", "ask", {}).then(
          (value) => value,
          (error: unknown) => error,
        );
        const interrupted = (await turn.parts.next()).data;
        if (interrupted.kind !== "request") throw new Error("Expected a new form");
        await turn.resources.dispose();
        expect((await turn.parts.next()).data).toMatchObject({
          kind: "aborted",
          requestId: interrupted.requestId,
          owner,
        });
        expect((await respond(responderApp, interrupted.requestId, "cancel", undefined, owner)).status).toBe(404);
        expect(await interruptedResult).toBeInstanceOf(Error);
        expect(served.legs).toHaveLength(3);
        expect(served.legs[2]).not.toHaveProperty("inputResponses");
        expect(other.parts.events).toHaveLength(0);
      } finally {
        await turn.resources.dispose();
        await other.resources.dispose();
        await manager.disconnectAllServers();
        await served.close();
      }
    },
  );

  it("advertises form on initial and fixed managed connects, and routes each outcome once", async () => {
    const served = await createSyntheticMcpFixture();
    const initial = resolveManagedElicitation({
      hosted: false,
      clientCapabilities,
      owner: { chatSessionId: "integration-chat", turnId: "initial" },
    });
    const owner = { chatSessionId: "integration-chat", turnId: "managed-turn" };
    const managed = resolveManagedElicitation({ hosted: false, clientCapabilities, owner });
    let initialConnection: Awaited<ReturnType<typeof connectSyntheticServer>> | undefined;
    let beforeFix: Awaited<ReturnType<typeof connectSyntheticServer>> | undefined;
    let fixed: Awaited<ReturnType<typeof connectSyntheticServer>> | undefined;
    let events: Awaited<ReturnType<typeof openElicitationEvents>> | undefined;

    try {
      initialConnection = await connectSyntheticServer(served.url, initial.callback);
      beforeFix = await connectSyntheticServer(served.url);
      fixed = await connectSyntheticServer(served.url, managed.callback);
      expect(initialConnection.initializations[0]).toMatchObject({
        elicitation: { form: {} },
      });
      expect(beforeFix.initializations[0]).not.toHaveProperty("elicitation");
      expect(fixed.initializations[0]).toMatchObject({ elicitation: { form: {} } });

      const app = responseApp(fixed.manager);
      events = await openElicitationEvents(app);
      let callbackCount = 0;
      const callback = managed.callback;
      fixed.manager.setElicitationCallback((request) => {
        callbackCount++;
        return callback!(request);
      });

      for (const action of ["accept", "decline", "cancel"] as const) {
        const result = fixed.manager.executeTool("synthetic", "ask", {});
        const event = await events.next();
        const response = await respond(
          app,
          event.requestId,
          action,
          action === "accept" ? { date: "2027-01-15" } : undefined,
          event.owner,
        );
        expect(response.status).toBe(200);
        await expect(result).resolves.toMatchObject({
          structuredContent:
            action === "accept"
              ? { action, content: { date: "2027-01-15" } }
              : { action },
        });
        const duplicate = await respond(app, event.requestId, action, undefined, event.owner);
        expect(duplicate.status).toBe(404);
      }
      expect(callbackCount).toBe(3);
    } finally {
      await events?.close();
      managed.dispose?.();
      initial.dispose?.();
      await Promise.all([
        initialConnection?.manager.disconnectAllServers(),
        beforeFix?.manager.disconnectAllServers(),
        fixed?.manager.disconnectAllServers(),
      ]);
      await served.close();
    }
  });

  it("aborts a local form when the MCP server cancels its pending request", async () => {
    const served = await createSyntheticMcpFixture();
    const owner = { chatSessionId: "cancel-chat", turnId: "cancel-turn" };
    const turn = createManagedElicitationTurn(owner);
    const connection = await connectSyntheticServer(served.url, turn.managed.callback);
    const app = responseApp(connection.manager);
    try {
      const tool = connection.manager.executeTool("synthetic", "ask", {}).catch(() => undefined);
      const requestPart = await turn.parts.next();
      expect(requestPart).toMatchObject({
        type: LOCAL_PLAYGROUND_ELICITATION_DATA_PART_TYPE,
        transient: true,
        data: { kind: "request", owner },
      });
      const request = requestPart.data;
      if (request.kind !== "request") throw new Error("Expected an elicitation request part");
      served.cancelRequest();
      expect(await turn.parts.next()).toMatchObject({
        type: LOCAL_PLAYGROUND_ELICITATION_DATA_PART_TYPE,
        transient: true,
        data: { kind: "aborted", requestId: request.requestId, owner },
      });
      expect((await respond(app, request.requestId, "decline", undefined, owner)).status).toBe(404);
      await tool;
      expect(connection.wireResponses).toEqual([]);
    } finally {
      await turn.resources.dispose();
      await connection.manager.disconnectAllServers();
      await served.close();
    }
  });

  it("isolates requests and responses between two owner-scoped chat streams", async () => {
    const served = await createSyntheticMcpFixture();
    const ownerA = { chatSessionId: "owner-chat-a", turnId: "owner-turn-a", compareId: "lane-a" };
    const ownerB = { chatSessionId: "owner-chat-b", turnId: "owner-turn-b", compareId: "lane-b" };
    const turnA = createManagedElicitationTurn(ownerA);
    const turnB = createManagedElicitationTurn(ownerB);
    const connectionA = await connectSyntheticServer(served.url, turnA.managed.callback);
    const connectionB = await connectSyntheticServer(served.url, turnB.managed.callback);
    const app = responseApp(connectionA.manager);
    try {
      const requestAResult = connectionA.manager.executeTool("synthetic", "ask", {});
      const requestBResult = connectionB.manager.executeTool("synthetic", "ask", {});
      const [partA, partB] = await Promise.all([turnA.parts.next(), turnB.parts.next()]);
      expect(partA).toMatchObject({ data: { kind: "request", owner: ownerA } });
      expect(partB).toMatchObject({ data: { kind: "request", owner: ownerB } });
      expect(turnA.parts.events).toHaveLength(1);
      expect(turnB.parts.events).toHaveLength(1);
      if (partA.data.kind !== "request" || partB.data.kind !== "request") {
        throw new Error("Expected owner-scoped request parts");
      }

      expect(
        (await respond(app, partA.data.requestId, "accept", { date: "2027-01-15" }, ownerB)).status,
      ).toBe(404);
      expect(
        (await respond(app, partA.data.requestId, "accept", { date: "2027-01-15" }, ownerA)).status,
      ).toBe(200);
      expect(
        (await respond(app, partB.data.requestId, "decline", undefined, ownerB)).status,
      ).toBe(200);
      await expect(requestAResult).resolves.toMatchObject({
        structuredContent: { action: "accept", content: { date: "2027-01-15" } },
      });
      await expect(requestBResult).resolves.toMatchObject({
        structuredContent: { action: "decline" },
      });
      expect(connectionA.wireResponses).toHaveLength(1);
      expect(connectionB.wireResponses).toHaveLength(1);
    } finally {
      await Promise.all([
        turnA.resources.dispose(),
        turnB.resources.dispose(),
        connectionA.manager.disconnectAllServers(),
        connectionB.manager.disconnectAllServers(),
      ]);
      await served.close();
    }
  });

  it("isolates connection-scoped IDs and removes responders on abort or disconnect", async () => {
    const appManager = new MCPClientManager({}, { lazyConnect: true });
    initElicitationCallback(appManager);
    const app = responseApp(appManager);
    const events = await openElicitationEvents(app);
    const collision = resolveManagedElicitation({
      hosted: false,
      clientCapabilities,
      owner: { chatSessionId: "collision-chat", turnId: "collision-turn" },
    });
    const request = {
      requestId: "collision-request",
      serverId: "server-1",
      message: "Choose a date",
      schema: requestedSchema,
    };
    const controller = new AbortController();
    const managed = resolveManagedElicitation({
      hosted: false,
      clientCapabilities,
      abortSignal: controller.signal,
      owner: { chatSessionId: "managed-chat", turnId: "managed-turn" },
    });
    const disconnected = resolveManagedElicitation({
      hosted: false,
      clientCapabilities,
      owner: { chatSessionId: "disconnected-chat", turnId: "disconnected-turn" },
    });

    try {
      const first = collision.callback!(request);
      const firstEvent = await events.next();
      expect(firstEvent.owner).toMatchObject({
        chatSessionId: "collision-chat",
        turnId: "collision-turn",
      });
      await expect(collision.callback!(request)).rejects.toThrow("already pending");
      const answer = await respond(app, firstEvent.requestId, "cancel", undefined, firstEvent.owner);
      expect(answer.status).toBe(200);
      await expect(first).resolves.toEqual({ action: "cancel" });
      expect((await respond(app, firstEvent.requestId, "cancel", undefined, firstEvent.owner)).status).toBe(404);

      const sameConnectionRequest = {
        ...request,
        requestId: "same-protocol-id",
      };
      const firstSessionRequest = collision.callback!(sameConnectionRequest);
      const firstSessionEvent = await events.next();
      const secondSessionRequest = disconnected.callback!(sameConnectionRequest);
      const secondSessionEvent = await events.next();
      expect(firstSessionEvent.requestId).not.toBe(secondSessionEvent.requestId);
      expect((await respond(app, firstSessionEvent.requestId, "accept", { date: "2027-01-15" }, firstSessionEvent.owner)).status).toBe(200);
      expect((await respond(app, secondSessionEvent.requestId, "decline", undefined, secondSessionEvent.owner)).status).toBe(200);
      await expect(firstSessionRequest).resolves.toEqual({
        action: "accept",
        content: { date: "2027-01-15" },
      });
      await expect(secondSessionRequest).resolves.toEqual({ action: "decline" });

      const pending = managed.callback!({
        requestId: "aborted-request",
        serverId: "server-1",
        message: "Choose a date",
        schema: requestedSchema,
      });
      const abortedEvent = await events.next();
      controller.abort();
      await expect(pending).rejects.toThrow("managed turn ended");
      const abortedTerminal = await events.next("elicitation_aborted");
      expect(abortedTerminal.requestId).toBe(abortedEvent.requestId);
      expect((await respond(app, abortedEvent.requestId, "accept", undefined, abortedEvent.owner)).status).toBe(404);

      const pendingDisconnect = disconnected.callback!({
        requestId: "disconnect-request",
        serverId: "server-1",
        message: "Choose a date",
        schema: requestedSchema,
      });
      const disconnectEvent = await events.next();
      expect(disconnectEvent.requestId).not.toBe(abortedEvent.requestId);
      disconnected.dispose?.();
      await expect(pendingDisconnect).rejects.toThrow("managed turn ended");
      expect((await respond(app, disconnectEvent.requestId, "accept", undefined, disconnectEvent.owner)).status).toBe(404);
    } finally {
      await events.close();
      collision.dispose?.();
      managed.dispose?.();
      disconnected.dispose?.();
      await appManager.disconnectAllServers();
    }
  });
});

describe("authorized managed MRTR configuration over HTTP", () => {
  it("preserves the admitted 2025 profile and selects no-collector, form, URL, and opt-out delivery per connection", async () => {
    const served = await createMrtrHttpFixture();
    const nativeServed = await createSyntheticMcpFixture();
    const nativeFetch = globalThis.fetch;
    const inputRequests: Array<{ serverId: string; mode: string }> = [];
    const handled = vi.fn(async (request: { serverId: string; mode: string }) => {
      inputRequests.push(request);
      return request.mode === "form"
        ? { action: "accept" as const, content: { answer: "form-answer" } }
        : { action: "accept" as const };
    });
    const signal = new AbortController().signal;
    const formHost = createHarnessInputHost({
      allowedServerIds: new Set(["form", "inline-form"]),
      modes: ["form"],
      handle: handled,
      signal,
    });
    const urlHost = createHarnessInputHost({
      allowedServerIds: new Set(["url"]),
      modes: ["form", "url"],
      handle: handled,
      signal,
    });
    const optOutHost = createHarnessInputHost({
      allowedServerIds: new Set(["optout"]),
      modes: ["form", "url"],
      handle: handled,
      signal,
    });
    const managed = resolveManagedElicitation({
      hosted: false,
      clientCapabilities: {
        roots: { listChanged: true },
        elicitation: { form: {}, url: {} },
      },
      owner: { chatSessionId: "managed-mrtr", turnId: "authorized" },
    });
    const managedMrtrCollectors = createManagedMrtrCollectorSelection({
      model: (serverId) =>
        serverId === "form" ? formHost.collectMrtrForServer(serverId) : undefined,
      inlineForm: (serverId) =>
        serverId === "inline-form"
          ? formHost.collectMrtrForServer(serverId)
          : undefined,
      hosted: (serverId) =>
        serverId === "url" ? urlHost.collectMrtrForServer(serverId) : undefined,
      harness: () => undefined,
      harnessUrlCapable: false,
    });
    const authorizedIds = ["url", "form", "inline-form", "no-collector", "no-collector-auto"];
    let authorizationUrl = served.url;
    const responseFor = (ids: string[]) =>
      Response.json({
        organizationId: "org",
        results: Object.fromEntries(
          ids.map((id) => [
            id,
            {
              ok: true,
              role: "member",
              accessLevel: "project_member",
              permissions: { chatOnly: false },
              serverConfig: {
                transportType: "http",
                url: authorizationUrl,
                authMethod: "none",
              },
            },
          ]),
        ),
      });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => responseFor([...authorizedIds, "native", "optout"])),
    );

    const wireCapabilities = new Map<string, Record<string, unknown>>();
    const wireRequests: Array<{
      serverId: string; requestId?: string | number; method?: string;
      protocolVersion: string | null; capabilities?: Record<string, unknown>;
    }> = [];
    const wireRequestsFor = (serverId: string) =>
      wireRequests.filter((request) => request.serverId === serverId &&
        ["server/discover", "tools/list", "tools/call"].includes(request.method ?? ""));
    const wireRequest = (serverId: string, method: string) =>
      wireRequests.find((request) => request.serverId === serverId && request.method === method);
    const expectModernWireCapabilities = (
      serverId: string,
      elicitation?: Record<string, unknown>,
    ) => {
      const requests = wireRequestsFor(serverId);
      expect(requests.map((request) => request.method)).toEqual(
        expect.arrayContaining(["server/discover", "tools/list", "tools/call"]),
      );
      for (const request of requests) {
        expect(request.requestId).toBeDefined(); expect(request.protocolVersion).toBe("2026-07-28");
        expect(request.capabilities).toBeDefined();
        if (elicitation) expect(request.capabilities?.elicitation).toEqual(elicitation);
        else expect(request.capabilities).not.toHaveProperty("elicitation");
      }
    };
    const connect = async (
      manager: MCPClientManager,
      ids: string[],
      configs: Record<string, import("@mcpjam/sdk").MCPServerConfig>,
    ) => {
      for (const id of ids) {
        const config = configs[id] ?? manager.getServerConfig(id);
        if (!config) throw new Error(`Missing authorized config for ${id}`);
        const baseFetch: typeof fetch = async (input, init) => {
          const request = new Request(input, init);
          const body = (await request.clone().json().catch(() => undefined)) as
            | {
                id?: string | number; method?: string;
                params?: {
                  protocolVersion?: string;
                  _meta?: Record<string, unknown>;
                  capabilities?: Record<string, unknown>;
                  clientCapabilities?: Record<string, unknown>;
                };
              }
            | undefined;
          const modernCapabilities =
            body?.params?._meta?.["io.modelcontextprotocol/clientCapabilities"];
          const capabilities =
            (typeof modernCapabilities === "object" && modernCapabilities !== null
              ? (modernCapabilities as Record<string, unknown>)
              : undefined) ??
            body?.params?.clientCapabilities ??
            body?.params?.capabilities;
          const response = await nativeFetch(request);
          wireRequests.push({ serverId: id, requestId: body?.id, method: body?.method,
            protocolVersion: request.headers.get("MCP-Protocol-Version") ?? body?.params?.protocolVersion,
            capabilities });
          if (capabilities) wireCapabilities.set(id, capabilities);
          return response;
        };
        await manager.connectToServer(id, { ...config, baseFetch });
      }
    };

    let managedManager: MCPClientManager | undefined;
    let nativeManager: MCPClientManager | undefined;
    let optOutManager: MCPClientManager | undefined;
    try {
      vi.stubEnv("CONVEX_HTTP_URL", "https://convex.test");
      const authorized = await createAuthorizedManager(
        {},
        "bearer",
        "project",
        authorizedIds,
        300_000,
        undefined,
        managed.clientCapabilities,
        {
          lazyConnect: true,
          elicitationCallback: managed.callback,
          markMrtrUnsupportedWithoutCollector: true,
          mcpProtocolVersionsByServerId: {
            form: "2026-07-28",
            "inline-form": "2026-07-28",
            url: "2026-07-28",
            "no-collector": "2026-07-28",
          },
          mrtrInputCollectorForServer: managedMrtrCollectors.collectorForServer,
          modernClientCapabilitiesForServer: (serverId, _collector, connectionId) =>
            narrowElicitationToLocalSupport(
              managed.modernClientCapabilities ?? managed.clientCapabilities,
              {
                urlCapable: managedMrtrCollectors.urlCapableForConnection(
                  serverId,
                  connectionId,
                ),
              },
            ),
        },
      );
      managedManager = authorized.manager;
      await connect(managedManager, authorizedIds, authorized.authorizedServerConfigs ?? {});

      const noCollectorConfig = managedManager.getServerConfig("no-collector");
      expect(noCollectorConfig).toMatchObject({
        supportsMrtr: false,
        managedMrtrCollectorUnavailable: true,
      });
      expect(noCollectorConfig?.modernClientCapabilities).toBeUndefined();
      await expect(
        managedManager.executeTool("no-collector", "confirm", {
          topic: "no-collector",
        }),
      ).rejects.toThrow();
      await expect(managedManager.executeTool("no-collector-auto", "confirm", {
        topic: "no-collector-auto",
      })).rejects.toThrow();
      expect(wireCapabilities.get("no-collector")).toMatchObject({
        roots: { listChanged: true },
      });
      expect(wireCapabilities.get("no-collector")).not.toHaveProperty(
        "elicitation",
      );
      expect(handled).not.toHaveBeenCalledWith(
        expect.objectContaining({ serverId: "no-collector" }),
      );

      authorizationUrl = nativeServed.url;
      const nativeAuthorized = await createAuthorizedManager(
        {},
        "bearer",
        "project",
        ["native"],
        300_000,
        undefined,
        managed.clientCapabilities,
        {
          lazyConnect: true,
          elicitationCallback: async () => ({ action: "accept", content: { date: "2025-04-30" } }),
          markMrtrUnsupportedWithoutCollector: true,
          mrtrInputCollectorForServer: () => undefined,
        },
      );
      nativeManager = nativeAuthorized.manager;
      await connect(nativeManager, ["native"], nativeAuthorized.authorizedServerConfigs ?? {});
      expect(nativeManager.getInitializationInfo("native")?.protocolVersion).toBe(
        "2025-11-25",
      );

      const nativeConfig = nativeManager.getServerConfig("native");
      expect(nativeConfig).toMatchObject({
        supportsMrtr: false,
        managedMrtrCollectorUnavailable: true,
      });
      expect(wireCapabilities.get("native")).toMatchObject({
        elicitation: { form: {} },
      });
      const nativeDiscovery = wireRequest("native", "server/discover");
      const nativeInitialize = wireRequest("native", "initialize");
      expect(nativeDiscovery?.requestId).toBeDefined();
      expect(nativeDiscovery?.protocolVersion).toBe("2026-07-28");
      expect(nativeDiscovery?.capabilities).not.toHaveProperty("elicitation");
      expect(nativeInitialize?.requestId).toBeDefined();
      expect(nativeInitialize?.protocolVersion).toBe("2025-11-25");
      expect(nativeInitialize?.capabilities).toMatchObject({ elicitation: { form: {} } });
      expect(JSON.stringify(await nativeManager.executeTool("native", "ask", {}))).toContain("2025-04-30");
      expect(
        forwardingAdmission({
          manager: nativeManager,
          serverIds: ["native"],
          respectToolVisibility: false,
          modelVisibleMcpToolResults: DEFAULT_MODEL_VISIBLE_MCP_TOOL_RESULTS,
          elicitationRuntimeVersion: "2.1.245",
        }),
      ).toEqual({ delivery: "native", gaps: [] });

      expect(
        managedManager.getServerConfig("form")?.modernClientCapabilities
          ?.elicitation,
      ).toEqual({ form: {} });
      expect(
        managedManager.getServerConfig("inline-form")?.modernClientCapabilities
          ?.elicitation,
      ).toEqual({ form: {} });
      expect(managedManager.getServerConfig("url")?.modernClientCapabilities).toMatchObject({
        elicitation: { form: {}, url: {} },
      });
      const formResult = await managedManager.executeTool("form", "confirm", {
        topic: "form-only",
      });
      expect(JSON.stringify(formResult)).toContain("form-answer");
      const inlineFormResult = await managedManager.executeTool(
        "inline-form",
        "confirm",
        { topic: "inline-form-only" },
      );
      expect(JSON.stringify(inlineFormResult)).toContain("form-answer");
      expect(inputRequests).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ serverId: "form", mode: "form" }),
          expect.objectContaining({ serverId: "inline-form", mode: "form" }),
        ]),
      );
      expect(wireCapabilities.get("form")?.elicitation).toEqual({ form: {} });
      expect(wireCapabilities.get("inline-form")?.elicitation).toEqual({
        form: {},
      });
      await expect(
        managedManager.executeTool("form", "confirm-url", { topic: "unsupported" }),
      ).rejects.toThrow();
      const urlResult = await managedManager.executeTool("url", "confirm-url", {
        topic: "url-capable",
      });
      expect(JSON.stringify(urlResult)).toContain("consent:accept");
      expect(inputRequests).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ serverId: "url", mode: "url" }),
        ]),
      );
      expect(wireCapabilities.get("url")).toMatchObject({
        elicitation: { form: {}, url: {} },
      });

      authorizationUrl = served.url;
      const optOut = await createAuthorizedManager(
        {},
        "bearer",
        "project",
        ["optout"],
        300_000,
        undefined,
        managed.clientCapabilities,
        {
          lazyConnect: true,
          initializePins: { supportsMrtr: false },
          elicitationCallback: managed.callback,
          markMrtrUnsupportedWithoutCollector: true,
          mcpProtocolVersionsByServerId: { optout: "2026-07-28" },
          mrtrInputCollectorForServer: (serverId) =>
            optOutHost.collectMrtrForServer(serverId),
          modernClientCapabilitiesForServer: () => managed.modernClientCapabilities,
        },
      );
      optOutManager = optOut.manager;
      await connect(optOutManager, ["optout"], optOut.authorizedServerConfigs ?? {});
      expect(optOutManager.getServerConfig("optout")?.supportsMrtr).toBe(false);
      expect(optOutManager.getServerConfig("optout")).not.toHaveProperty(
        "managedMrtrCollectorUnavailable",
      );
      await expect(
        optOutManager.executeTool("optout", "confirm", { topic: "opted-out" }),
      ).rejects.toThrow();
      expect(handled).not.toHaveBeenCalledWith(
        expect.objectContaining({ serverId: "optout" }),
      );
      for (const id of ["no-collector", "no-collector-auto"]) {
        expect(managedManager.getNegotiatedProtocolVersion(id)).toBe("2026-07-28");
        expectModernWireCapabilities(id);
      }
      expect(optOutManager.getNegotiatedProtocolVersion("optout")).toBe("2026-07-28");
      expectModernWireCapabilities("optout");
      expectModernWireCapabilities("form", { form: {} });
      expectModernWireCapabilities("inline-form", { form: {} });
      expectModernWireCapabilities("url", { form: {}, url: {} });
    } finally {
      await managedManager?.disconnectAllServers();
      await nativeManager?.disconnectAllServers();
      await optOutManager?.disconnectAllServers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      await served.close();
      await nativeServed.close();
    }
  });
});
