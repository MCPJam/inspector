import { randomUUID } from "node:crypto";
import http from "node:http";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { MCPClientManager } from "@mcpjam/sdk";
import type { ElicitationCallback } from "@mcpjam/sdk";
import elicitationRoute, {
  initElicitationCallback,
  resolveManagedElicitation,
} from "../../../routes/mcp/elicitation.js";

const clientCapabilities = { elicitation: { form: {} } };
const requestedSchema = {
  type: "object",
  properties: { date: { type: "string" } },
  required: ["date"],
};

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

async function openElicitationEvents(
  app: Hono,
  chatSessionIds: readonly string[],
) {
  const controller = new AbortController();
  const query = new URLSearchParams({
    chatSessionIds: JSON.stringify(chatSessionIds),
  });
  const response = await app.request(
    `/api/mcp/elicitation/stream?${query.toString()}`,
    { signal: controller.signal },
  );
  if (!response.body) throw new Error("Missing elicitation event stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    next: async () => {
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
            if ((event.type === "elicitation_request" || event.type === "elicitation_aborted") && event.requestId) {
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
      events = await openElicitationEvents(app, [owner.chatSessionId]);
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
    const managed = resolveManagedElicitation({ hosted: false, clientCapabilities, owner });
    const connection = await connectSyntheticServer(served.url, managed.callback);
    const app = responseApp(connection.manager);
    const events = await openElicitationEvents(app, [owner.chatSessionId]);
    try {
      const tool = connection.manager.executeTool("synthetic", "ask", {}).catch(() => undefined);
      const request = await events.next();
      served.cancelRequest();
      expect(await events.next()).toMatchObject({
        type: "elicitation_aborted",
        requestId: request.requestId,
        owner,
      });
      expect((await respond(app, request.requestId, "decline", undefined, owner)).status).toBe(404);
      await tool;
      expect(connection.wireResponses).toEqual([]);
    } finally {
      await events.close();
      managed.dispose?.();
      await connection.manager.disconnectAllServers();
      await served.close();
    }
  });

  it("isolates connection-scoped IDs and removes responders on abort or disconnect", async () => {
    const appManager = new MCPClientManager({}, { lazyConnect: true });
    initElicitationCallback(appManager);
    const app = responseApp(appManager);
    const events = await openElicitationEvents(app, [
      "collision-chat",
      "managed-chat",
      "disconnected-chat",
    ]);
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
      expect((await respond(app, abortedEvent.requestId, "accept", undefined, abortedEvent.owner)).status).toBe(404);

      const pendingDisconnect = disconnected.callback!({
        requestId: "disconnect-request",
        serverId: "server-1",
        message: "Choose a date",
        schema: requestedSchema,
      });
      const disconnectEvent = await events.next();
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
