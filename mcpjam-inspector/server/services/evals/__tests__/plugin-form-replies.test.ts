/**
 * OpenAI forms answered from a case's saved replies, on a real loopback
 * server that asks with OpenAI's own helpers: MRTR (`input_required`, the
 * schema in `_meta["openai/elicitation"]`) on 2026-07-28, and
 * `openai/elicitation/create` before that. Only the connection setup that
 * `createAuthorizedManager` does for an eligible eval run is repeated here.
 */
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createMcpHandler,
  McpServer,
  type ServerContext,
} from "@modelcontextprotocol/server";
import {
  NodeStreamableHTTPServerTransport,
  toNodeHandler,
} from "@modelcontextprotocol/node";
import {
  createElicitInput,
  requestFormInput,
  type OpenAIForm,
} from "@openai/mcp-extensions/server";
import { MCPClientManager } from "@mcpjam/sdk";
import type { InputAnswer } from "@mcpjam/sdk/contract";
import type { Context } from "hono";
import { connectLocalServers, openLocalEvalRun } from "../local-run-manager.js";
import { answeredPluginForms } from "../../plugin-host/form-setup.js";
import {
  createInputAnswerResolver,
  inputAnswerResolverOf,
  openInputAnswerConnection,
  withInputAnswerResolverScope,
  withToolCallScope,
} from "../input-answers.js";
import { SavedReplyRefusedError } from "../plugin-form-reply.js";
import { runPinnedTurn } from "../pinned-turn.js";

vi.mock("../route-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../route-helpers.js")>()),
  createConvexClient: () => ({ query: async () => null }),
}));

const PART_FORM = {
  type: "object",
  required: ["part"],
  properties: {
    part: {
      type: "string",
      format: "uri",
      title: "Part",
      "x-openai-input": {
        type: "resource",
        options: [
          { uri: "cad://parts/washer-m6", name: "M6 washer" },
          { uri: "cad://parts/hex-bolt", name: "Hex bolt" },
        ],
      },
    },
  },
} as OpenAIForm;

const EDGE_FORM = {
  type: "object",
  required: ["keep", "copies"],
  properties: {
    keep: { type: "boolean", title: "Keep" },
    copies: { type: "integer", minimum: 0, title: "Copies" },
  },
} as OpenAIForm;

const PERMISSION_FORM = {
  type: "object",
  required: ["decision"],
  properties: {
    decision: {
      type: "string",
      oneOf: [
        { const: "once", title: "Allow once" },
        { const: "always", title: "Always allow" },
      ],
    },
  },
  "x-openai-accept-options-property": "decision",
} as OpenAIForm;

const FORMS = {
  "cad.pickFile": ["Choose a CAD part", PART_FORM],
  "fixture.edges": ["Keep the copies?", EDGE_FORM],
  "fixture.permission": ["Allow the export?", PERMISSION_FORM],
} as const;

type Wire = "2026-07-28" | "2025-11-25";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.allSettled(closers.splice(0).map((close) => close()));
});

function register(server: McpServer, wire: Wire) {
  for (const [name, [message, requestedSchema]] of Object.entries(FORMS)) {
    server.registerTool(
      name,
      { description: "Asks one OpenAI form.", inputSchema: z.object({}) },
      async (_args, context: ServerContext) => {
        const params = { mode: "form" as const, message, requestedSchema };
        const result =
          wire === "2026-07-28"
            ? requestFormInput(context, { ...params, key: "form" })
            : await createElicitInput(server)(context, params, {
                timeout: 10_000,
              });
        if ("resultType" in result) return result;
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
        };
      },
    );
  }
  return server;
}

const build = (wire: Wire) =>
  register(
    new McpServer(
      { name: "bits-and-bolts-fixture", version: "1.0.0" },
      { capabilities: { tools: {} } },
    ),
    wire,
  );

/**
 * A server on one wire, and every tools/call it received. The 2025 server
 * keeps a session, so it can send `openai/elicitation/create` back.
 */
async function serve(wire: Wire) {
  const messages: unknown[] = [];
  const calls: Record<string, unknown>[] = [];
  const stateless = toNodeHandler(createMcpHandler(() => build(wire)));
  const sessions = new Map<string, NodeStreamableHTTPServerTransport>();
  const httpServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const text = Buffer.concat(chunks).toString("utf8");
    const body = text ? JSON.parse(text) : undefined;
    if (body) messages.push(body);
    if (body?.method === "tools/call") calls.push(body.params);
    if (wire === "2026-07-28") return stateless(req, res, body);
    const id = req.headers["mcp-session-id"];
    let transport = typeof id === "string" ? sessions.get(id) : undefined;
    if (!transport && body?.method === "initialize") {
      const created = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sessionId) => sessions.set(sessionId, created),
      });
      await build(wire).connect(created);
      transport = created;
    }
    if (!transport) return void res.writeHead(400).end();
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((done) => httpServer.listen(0, "127.0.0.1", done));
  closers.push(async () => {
    await Promise.allSettled([...sessions.values()].map((t) => t.close()));
    httpServer.closeAllConnections();
    await new Promise<void>((done) => httpServer.close(() => done()));
  });
  return {
    calls,
    messages,
    url: `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`,
  };
}

/** The eval connection, set up as `createAuthorizedManager` sets it up. */
async function connect(url: string, wire: Wire, answers: InputAnswer[], local = false) {
  const resolver = createInputAnswerResolver({ answers });
  resolver.useServerNames({ server: "Bits & Bolts" });
  const forms = answeredPluginForms({
    host: { hostStyle: "chatgpt" },
    clientCapabilities: undefined,
    answer: resolver.answerPluginForm,
    negotiatedVersion: (id) =>
      manager.getInitializationInfo(id)?.protocolVersion,
  })!;
  const manager = new MCPClientManager(
    {},
    {
      lazyConnect: true,
      extensionRequestHandlers: forms.extensionRequestHandlers(["server"]),
    },
  );
  closers.push(() => manager.disconnectAllServers());
  manager.setElicitationCallback(resolver.elicitationCallback);
  if (local) {
    const app = new MCPClientManager();
    const config = { url, supportedProtocolVersions: [wire], timeout: 10_000 };
    vi.spyOn(app, "getServerConfig").mockReturnValue(config);
    await connectLocalServers(app, manager, ["server"], resolver, forms);
    expect(config).not.toHaveProperty("capabilities");
    return { manager, resolver };
  }
  manager.setMrtrInputCollector(
    "server",
    resolver.collectorFor("server", forms),
    forms.mrtrOptions("server"),
  );
  await manager.connectToServer("server", {
    url,
    clientCapabilities: forms.clientCapabilities,
    supportedProtocolVersions: [wire],
    timeout: 10_000,
  });
  return { manager, resolver };
}

async function call(
  connection: Awaited<ReturnType<typeof connect>>,
  tool: keyof typeof FORMS,
) {
  const refused: string[] = [];
  const result = await withInputAnswerResolverScope(connection.resolver, () =>
    withToolCallScope(
      {
        tool,
        serverId: "server",
        raw: true,
        onReplyRefused: (message) => refused.push(message),
      },
      () => connection.manager.executeTool("server", tool, {}),
    ),
  ).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  return { ...result, refused };
}

const sent = (result: { value?: unknown }) =>
  JSON.parse(
    ((result.value as { content: { text: string }[] }).content[0]!).text,
  );

describe.each(["2026-07-28", "2025-11-25"] as const)(
  "OpenAI forms answered from saved replies, %s",
  (wire) => {
    it("answers on a case connection reopened for app-only servers", async () => {
      const served = await serve(wire);
      const app = new MCPClientManager();
      vi.spyOn(app, "getServerConfig").mockReturnValue({
        url: served.url,
        supportedProtocolVersions: [wire],
        timeout: 10_000,
      });
      const run = await openLocalEvalRun(
        { mcpClientManager: app } as Context,
        { convexAuthToken: "test", suiteId: "unscoped" },
      );
      closers.push(() => run.close());
      const manager = await openInputAnswerConnection(
        run.manager,
        [{ action: "accept", content: { part: "cad://parts/washer-m6" } }],
        ["server"],
        { host: { hostStyle: "chatgpt" } },
      );
      closers.push(() => manager.disconnectAllServers());
      const resolver = inputAnswerResolverOf(manager)!;
      const result = await call({ manager, resolver }, "cad.pickFile");
      expect(sent(result)).toEqual({
        action: "accept",
        content: { part: "cad://parts/washer-m6" },
      });
      expect(inputAnswerResolverOf(app)).toBeUndefined();
    });

    it.each([true, false])("sends the chosen part (local attachment %s)", async (local) => {
      const served = await serve(wire);
      const connection = await connect(served.url, wire, [
        {
          tool: "cad.pickFile",
          message: "Choose a CAD part",
          action: "accept",
          content: { part: "cad://parts/washer-m6" },
        },
      ], local);
      const result = await call(connection, "cad.pickFile");
      expect(sent(result)).toEqual({
        action: "accept",
        content: { part: "cad://parts/washer-m6" },
      });
      expect(JSON.stringify(served.messages)).toContain("cad://parts/washer-m6");
      // MRTR retries the call with the answer; the legacy wire answers the
      // server's own request inside the one call.
      expect(served.calls.length).toBe(wire === "2026-07-28" ? 2 : 1);
      expect(served.calls.at(-1)?.inputResponses).toEqual(
        wire === "2026-07-28"
          ? { form: { action: "accept", content: { part: "cad://parts/washer-m6" } } }
          : undefined,
      );
      expect(connection.resolver.exchanges).toEqual([
        expect.objectContaining({
          server: "Bits & Bolts",
          tool: "cad.pickFile",
          message: "Choose a CAD part",
          action: "accept",
          content: { part: "cad://parts/washer-m6" },
          replyIndex: 0,
        }),
      ]);
    });

    it.each(["decline", "cancel"] as const)("delivers %s", async (action) => {
      const served = await serve(wire);
      const connection = await connect(served.url, wire, [
        { message: "Choose a CAD part", action },
      ]);
      expect(sent(await call(connection, "cad.pickFile"))).toEqual({ action });
    });

    it("sends false and 0 unchanged", async () => {
      const served = await serve(wire);
      const connection = await connect(served.url, wire, [
        { action: "accept", content: { keep: false, copies: 0 } },
      ]);
      expect(sent(await call(connection, "fixture.edges"))).toEqual({
        action: "accept",
        content: { keep: false, copies: 0 },
      });
    });

    it("sends the submit option the reply chose", async () => {
      const served = await serve(wire);
      const connection = await connect(served.url, wire, [
        { action: "accept", content: { decision: "always" } },
      ]);
      expect(sent(await call(connection, "fixture.permission"))).toEqual({
        action: "accept",
        content: { decision: "always" },
      });
    });

    it("declines a form no reply fits, and says so", async () => {
      const served = await serve(wire);
      const connection = await connect(served.url, wire, [
        { message: "Something else", action: "accept", content: {} },
      ]);
      expect(sent(await call(connection, "cad.pickFile"))).toEqual({
        action: "decline",
      });
      expect(connection.resolver.exchanges[0]?.note).toContain(
        "no reply was set",
      );
    });

    it("refuses a reply with a part the form doesn't offer, and sends nothing", async () => {
      const served = await serve(wire);
      const connection = await connect(served.url, wire, [
        { action: "accept", content: { part: "cad://parts/flange" } },
      ]);
      const result = await call(connection, "cad.pickFile");
      const message =
        'The saved reply for "Choose a CAD part" sets part to a value the form doesn\'t offer. Change the reply and run the case again.';
      expect(result.refused).toEqual([message]);
      expect(connection.resolver.exchanges[0]).toMatchObject({
        action: "accept",
        note: "not sent, the reply doesn't fit the form",
      });
      // No retry carried an answer; the server never saw the part.
      expect(JSON.stringify(served.messages)).not.toContain("cad://parts/flange");
      if (wire === "2026-07-28") {
        expect(result.error).toBeInstanceOf(SavedReplyRefusedError);
        expect(served.calls).toHaveLength(1);
      }
    });
  },
);

describe("a tool-call step whose saved reply doesn't fit its OpenAI form", () => {
  it("fails the iteration with the reply's fault, and renders nothing", async () => {
    const served = await serve("2026-07-28");
    const connection = await connect(served.url, "2026-07-28", [
      { action: "accept", content: { part: "cad://parts/flange" } },
    ]);
    const browser = { renderPinnedToolResult: vi.fn() };
    const result = await withInputAnswerResolverScope(connection.resolver, () =>
      runPinnedTurn({
        pinned: { serverName: "Bits & Bolts", toolName: "cad.pickFile", arguments: {} },
        resolvedServerKey: "server",
        mcpClientManager: connection.manager,
        browser,
        promptIndex: 0,
        expectedQuestions: 1,
      }),
    );
    expect(result.iterationError).toBe(
      'The saved reply for "Choose a CAD part" sets part to a value the form doesn\'t offer. Change the reply and run the case again.',
    );
    expect(result.toolError).toMatchObject({ kind: "protocol-error" });
    expect(browser.renderPinnedToolResult).not.toHaveBeenCalled();
    expect(served.calls).toHaveLength(1);
  });
});
