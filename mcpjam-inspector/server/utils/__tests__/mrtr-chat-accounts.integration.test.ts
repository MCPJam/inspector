import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  inputRequired,
  McpServer,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { MCPClientManager, type McpToolConnection } from "@mcpjam/sdk";
import type { ToolResultPart, ToolSet, UIMessageChunk } from "ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  isMrtrContinuationEvent,
  parseMrtrChatResumeRequest,
  type MrtrInputRequiredEvent,
} from "@/shared/mrtr-continuation";
import { createManagedMrtrCollectorSelection } from "../../services/chat-turn/managed-mrtr-collector-selection.js";
import {
  createAiSdkEvalTraceContext,
  wrapBackendToolsForTrace,
  wrapToolSetForEvalTrace,
} from "../../services/evals/eval-trace-capture.js";
import { prepareChatV2 } from "../chat-v2-orchestration.js";
import { setManagerConnections } from "../mcp-connections.js";
import { HostedMrtrBridge } from "../mrtr-hosted-bridge.js";
import { resolveMrtrChatResume } from "../mrtr-hosted-chat.js";

// The backend's store: a saved question opens only with the binding it was
// saved with.
vi.mock("../mrtr-continuation-state.js", async (importOriginal) => {
  const rows = new Map<string, Record<string, unknown>>();
  const saved = { ok: true, stateVersion: 1, expiresAt: Date.now() + 60_000 };
  const save = async (_bearer: string, body: { continuationId: string }) => {
    rows.set(body.continuationId, { ...rows.get(body.continuationId), ...body });
    return saved;
  };
  return {
    ...(await importOriginal<object>()),
    createContinuation: save,
    resuspendContinuation: save,
    claimContinuation: async (
      _bearer: string,
      claim: { continuationId: string; bindingFingerprint: string },
    ) => {
      const state = rows.get(claim.continuationId);
      return state?.bindingFingerprint === claim.bindingFingerprint
        ? { ...saved, status: "resuming", state }
        : { ok: false, status: 409, error: "mrtr_binding_mismatch" };
    },
    submitContinuationResponse: async () => saved,
    markContinuationWireStarted: async () => saved,
    finalizeContinuation: async () => saved,
    releaseContinuation: async () => saved,
    cancelContinuation: async () => saved,
  };
});

const uri = "docs://page";
const work: McpToolConnection = {
  serverId: "docs",
  connectionId: "work",
  key: "docs",
  label: "Work",
  isDefault: true,
};
const personal: McpToolConnection = {
  serverId: "docs",
  connectionId: "personal",
  key: "docs#personal",
  label: "Personal",
  isDefault: false,
};

const read = {
  tool: "read_mcp_resource",
  input: ({ label }: McpToolConnection) => ({ server: `Docs (${label})`, uri }),
};
const whoami = {
  tool: "whoami",
  input: ({ connectionId }: McpToolConnection) => ({ link_id: connectionId }),
};
/** The wrapper each chat engine runs its tools in: hosted models, own keys. */
const hosted = (tools: ToolSet) =>
  wrapBackendToolsForTrace(tools, { runStartedAt: 0, promptIndex: 0, stepIndex: 0, spans: [] });
const ownKey = (tools: ToolSet) =>
  wrapToolSetForEvalTrace(tools, createAiSdkEvalTraceContext(0));
const operations = [
  { name: "a resource read", ...read, engine: hosted },
  { name: "a resource read with an own key", ...read, engine: ownKey },
  { name: "a tool call", ...whoami, engine: hosted },
  { name: "a tool call with an own key", ...whoami, engine: ownKey },
];
type Operation = (typeof operations)[number];

let http: Server;
let manager: MCPClientManager;
let tools: ToolSet;
/** The login of every request the server got. */
let logins: string[];
/** The questions the browser was shown. */
let asked: MrtrInputRequiredEvent[];

/** The browser's side of the stream: JSON, and only an event it accepts. */
const show = (chunk: UIMessageChunk) => {
  const event: unknown = JSON.parse(JSON.stringify(chunk)).data;
  if (!isMrtrContinuationEvent(event)) throw new Error("refused by the browser");
  if (event.kind === "input_required") asked.push(event);
};

/** Asks two questions, then says which login it answered. */
function askTwice<T>(ctx: ServerContext, finish: (login: string) => T) {
  const login = ctx.http?.req?.headers.get("authorization") ?? "no login";
  logins.push(login);
  const answers = ctx.mcpReq.inputResponses;
  if (answers?.second) return finish(login);
  return inputRequired({
    requestState: login,
    inputRequests: {
      [answers?.first ? "second" : "first"]: inputRequired.elicit({
        message: "Which page?",
        requestedSchema: { type: "object", properties: {} },
      }),
    },
  });
}

beforeEach(async () => {
  logins = [];
  asked = [];
  const handler = createMcpHandler(() => {
    const mcp = new McpServer({ name: "docs", version: "1" });
    mcp.registerTool("whoami", {}, async (ctx) =>
      askTwice(ctx, (text) => ({ content: [{ type: "text" as const, text }] })),
    );
    mcp.registerResource("page", uri, {}, async (_uri, ctx) =>
      askTwice(ctx, (text) => ({ contents: [{ uri, text }] })),
    );
    return mcp;
  });
  http = createServer(toNodeHandler(handler)).listen(0, "127.0.0.1");
  await once(http, "listening");
  const { port } = http.address() as { port: number };

  manager = new MCPClientManager();
  const bridge = new HostedMrtrBridge({
    bearer: "bearer",
    projectId: "project",
    serverNamesById: { docs: "Docs" },
    authPrincipal: "user",
  });
  const none = () => undefined;
  const { collectorForServer } = createManagedMrtrCollectorSelection({
    model: none,
    inlineForm: none,
    hosted: bridge.mrtrInputCollectorForServer,
    harness: none,
    harnessUrlCapable: false,
  });
  for (const { key, connectionId } of [work, personal]) {
    manager.setMrtrInputCollector(key, collectorForServer("docs", null, key)!);
    await manager.connectToServer(key, {
      url: `http://127.0.0.1:${port}/mcp`,
      mcpProtocolVersion: "2026-07-28",
      accessToken: connectionId,
    });
  }
  setManagerConnections(manager, { docs: [work, personal] });
  bridge.setManager(manager);
  bridge.attachStreamWriter({ write: show });
  ({ allTools: tools } = await prepareChatV2({
    mcpClientManager: manager,
    selectedServers: ["docs"],
    serverNames: { docs: "Docs" },
    modelDefinition: { id: "gpt-4o", provider: "openai" } as never,
    mcpResourceTools: true,
  }));
});

afterEach(async () => {
  await manager.disconnectAllServers();
  http.closeAllConnections();
  http.close();
});

/** The model's call on one account, which pauses. Its id is the account's. */
async function call({ tool, input, engine }: Operation, account: McpToolConnection) {
  const options = { toolCallId: account.connectionId, messages: [], context: {} };
  await expect(engine(tools)[tool].execute!(input(account), options)).rejects.toThrow();
}

/** Sends the user's answer back as the browser does. */
function answer({ tool, input }: Operation, event: MrtrInputRequiredEvent) {
  const { serverId, connectionId, toolCallId, continuationId, round } = event;
  const responses = Object.fromEntries(
    event.inputRequests.map(({ key }) => [key, { action: "accept" as const, content: {} }]),
  );
  const body = { serverId, connectionId, toolCallId, continuationId, round, responses };
  const request = parseMrtrChatResumeRequest(body);
  if (!request) throw new Error("refused by the server");
  return resolveMrtrChatResume({
    ...request,
    manager,
    bearer: "bearer",
    authPrincipal: "user",
    submission: { continuationId, round, responses },
    call: { toolName: tool, input: input(work) },
    emit: show,
  });
}

it.each(operations)("gives $name its answer in the account and call that asked", async (operation) => {
  await Promise.all([call(operation, personal), call(operation, work)]);

  const results: Record<string, string> = {};
  for (const first of [...asked]) {
    expect((await answer(operation, first)).kind).toBe("suspended");
    const done = await answer(operation, asked.at(-1)!);
    if (done.kind !== "complete") throw new Error(`got ${JSON.stringify(done)}`);
    const [part] = done.toolResultMessage.content as ToolResultPart[];
    results[part.toolCallId] = JSON.stringify(part.output);
  }

  expect(results).toEqual({
    work: expect.stringContaining("Bearer work"),
    personal: expect.stringContaining("Bearer personal"),
  });
});

it.each(operations)("never sends an answer for $name to another account", async (operation) => {
  await call(operation, personal);
  const [event] = asked;

  // An old tab does not say which account asked.
  expect((await answer(operation, { ...event, connectionId: undefined })).kind).toBe("halted");
  // That account was removed since.
  setManagerConnections(manager, { docs: [work] });
  expect(await answer(operation, event)).toMatchObject({
    kind: "recover",
    reason: expect.stringContaining("no longer connected"),
  });

  expect(logins).toEqual(["Bearer personal"]);
});
