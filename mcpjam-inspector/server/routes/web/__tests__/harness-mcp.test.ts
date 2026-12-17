/**
 * Hosted-plane `/api/web/harness-mcp/:serverId` route.
 *
 * Mocks `./auth` (createAuthorizedManager + withManager) so the route doesn't
 * hit Convex; uses a REAL signed token and the REAL JSON-RPC bridge over a mock
 * authorized manager. Verifies the token gate (REQUIRED + identity + serverId
 * scope) and that a valid web token forwards through the bridge.
 */
import { createHmac } from "node:crypto";
import { describe, it, expect, beforeAll, vi } from "vitest";
import { createServer } from "node:http";
import { InsufficientScopeError } from "@modelcontextprotocol/client";
import { Hono } from "hono";
import { MCPClientManager } from "@mcpjam/sdk";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { createMcpBackpressureFetch } from "../../../utils/mcp-backpressure.js";

// vi.hoisted so the mock manager exists when the hoisted vi.mock factory runs.
const { mockManager } = vi.hoisted(() => ({
  mockManager: {
    executeTool: vi.fn(),
    hasServer: vi.fn(() => true),
    listTools: vi.fn().mockResolvedValue({ tools: [{ name: "echo" }] }),
    callTool: vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }] }),
    getInitializationInfo: () => ({
      protocolVersion: "2025-06-18",
      serverCapabilities: { tools: { listChanged: true } },
      serverVersion: { name: "real-server", version: "1.0.0" },
      clientCapabilities: {},
    }),
    disconnectAllServers: vi.fn(),
  },
}));

// The replies an eval iteration pinned are read from the backend per request.
const loadPinned = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
const evidenceScopes = vi.hoisted(() => ({
  values: [] as Array<{ runId: string; iterationId: string; turnId: string }>,
}));
vi.mock("../../../services/evals/input-answers.js", async () => ({
  ...(await vi.importActual<object>("../../../services/evals/input-answers.js")),
  loadPinnedInputAnswers: loadPinned,
}));
vi.mock("../../../utils/harness/harness-evidence-client.js", () => ({
  createConvexEvidenceTransport: vi.fn(() => ({})),
  createHarnessEvidenceClient: vi.fn((args: {
    scope: { runId: string; iterationId: string; turnId: string };
  }) => {
    evidenceScopes.values.push(args.scope);
    return {
      recordStart: vi.fn(async () => true),
      recordSettlement: vi.fn(async () => {}),
    };
  }),
  isHarnessEvidenceConfigured: vi.fn(() => true),
}));

vi.mock("../auth", () => ({
  createAuthorizedManager: vi.fn().mockResolvedValue({ manager: mockManager }),
  withManager: async (
    mp: Promise<any>,
    fn: (m: any) => Promise<any>
  ): Promise<any> => {
    const r = await mp;
    return fn(r.manager ?? r);
  },
}));

import { HARNESS_SCOPE_STEP_UP_CORRELATION_QUERY, subscribeHarnessScopeStepUp } from "../../../utils/harness/harness-scope-step-up.js";
import { harnessMcp } from "../harness-mcp.js";
import { createAuthorizedManager } from "../auth";
import { sealHarnessProxyToken } from "../../../utils/harness/harness-proxy-policy-seal";
import { signTestProxyToken } from "../../../utils/harness/__tests__/sign-test-token.js";
import { __resetHarnessRpcLogSinkForTest } from "../../../utils/harness/harness-rpc-log-sink.js";
import { SESSION_GRANT_HEADER } from "../../../utils/harness/session-grant.js";
import { HARNESS_EVIDENCE_TURN_HEADER } from "../../../utils/harness/mcp-config.js";
import { sessionPolicyDigest } from "../../../utils/harness/session-mcp-config.js";
import { sealHarnessSessionEnvelope } from "../../../utils/harness/harness-proxy-policy-seal.js";
import { evalCaseApprovalForTurn, withModelToolApprovals, withEvalNativeModelApprovals } from "../../../services/evals/model-tool-approvals";
import { createNativeMcpCalls } from "../../../utils/harness/copilot-cli/bridge/native-mcp";
import { clientDenialOf, nativeDenialReceiptOf } from "@/shared/tool-approval";
import { clientDenialResultOf } from "../../../utils/harness/proxy-denial-receipt.js";

beforeAll(() => {
  process.env.COMPUTERS_TERMINAL_TOKEN_SECRET =
    "test-harness-proxy-secret-32-chars";
});

const app = new Hono();
app.route("/api/web/harness-mcp", harnessMcp);

const webToken = (serverId: string) =>
  signTestProxyToken({
    serverId,
    projectId: "p1",
    externalId: "user_ext_1",
    orgId: "org_1",
  });

const post = (serverId: string, headers: Record<string, string> = {}) =>
  app.request(`/api/web/harness-mcp/${serverId}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  });

const sessionHandle = (serverId: string) => {
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({
    iss: "https://api.mcpjam.com/harness-mcp-proxy",
    purpose: "harness-mcp-session",
    sub: "user_1",
    ext: "user_ext_1",
    org: "org_1",
    projectId: "p1",
    serverId,
    lane: "lane_1",
    iat: Math.floor(Date.now() / 1000),
  })}`;
  const secret = process.env.COMPUTERS_TERMINAL_TOKEN_SECRET!;
  return `${input}.${createHmac("sha256", secret).update(input).digest("base64url")}`;
};

describe("/api/web/harness-mcp", () => {
  it("checks signed Eval tools/call at dispatch without a runtime approval request", async () => {
    const rules = [
      { tool: "create_item", server: "fixture", action: "deny" as const, times: 1, arguments: { name: "blocked" } },
      { tool: "create_item", action: "approve" as const, times: 1, arguments: { name: "control" } },
    ];
    const scope = { plane: "hosted" as const, turnId: crypto.randomUUID(), serverId: "srv-a", toolName: "create_item", toolCallId: "call-1" };
    const token = sealHarnessProxyToken({
      token: webToken("srv-a"), serverId: "srv-a", scopeTurn: scope.turnId,
      expiresAtMs: Date.now() + 60_000,
      policy: { mode: "default", denied: {}, known: ["create_item"], unknownTool: "allow" },
      caseToolScope: { iterationId: "iteration_1", serverName: "fixture", rules, requireToolApproval: false },
    });
    const writes = mockManager.executeTool.mock.calls.length;
    const consume = vi.fn().mockResolvedValueOnce(Response.json({ answer: "denied", replayed: false }))
      .mockResolvedValueOnce(Response.json({ answer: "approved", replayed: false }))
      .mockResolvedValueOnce(Response.json({ answer: "approved", replayed: true }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "inspector-service-token-for-tests");
    vi.stubGlobal("fetch", consume);
    const call = async (name: string, id: number) => {
      const response = await app.request("/api/web/harness-mcp/srv-a", {
        method: "POST",
        headers: { "content-type": "application/json", "X-MCPJam-Proxy-Token": token },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "create_item", arguments: { name }, _meta: { "mcpjam/toolCallId": `call-${id}` } } }),
      });
      expect(response.status).toBe(200);
      return (await response.json()).result;
    };
    try {
      const denied = await call("blocked", 1);
      expect(mockManager.executeTool).toHaveBeenCalledTimes(writes);
      expect(denied).toMatchObject({ isError: true });
      expect(denied).not.toHaveProperty("structuredContent");
      expect(clientDenialOf(clientDenialResultOf({ type: "error-text", value: JSON.stringify(denied) }, scope))).toBe("denied");
      const results: unknown[] = [];
      const bridge = createNativeMcpCalls({
        servers: { fixture: { type: "http", url: "https://fixture.example" } },
        emit: (part) => {
          if (part.type === "tool-result") results.push(part.result);
        },
      });
      const event = { id: "e", parentId: null, timestamp: "t" };
      bridge.translate({ ...event, type: "tool.execution_start", data: {
        toolCallId: scope.toolCallId, toolName: "fixture-create_item",
        mcpServerName: "fixture", mcpToolName: "create_item", arguments: { name: "blocked" },
      } });
      bridge.translate({ ...event, type: "tool.execution_complete", data: {
        toolCallId: scope.toolCallId, success: false,
        error: { message: `MCP server 'fixture': ${denied.content[0].text}` },
      } });
      expect(results).toHaveLength(1);
      expect(clientDenialOf(clientDenialResultOf(results[0], scope))).toBe("denied");
      for (const mismatch of [{ toolCallId: "other-call" }, { turnId: "other-turn" }, { serverId: "other-server" }, { toolName: "other-tool" }]) {
        expect(clientDenialResultOf(denied, { ...scope, ...mismatch })).toBeUndefined();
      }
      const { receipt } = nativeDenialReceiptOf(denied)!;
      const denialText: string = denied.content[0].text;
      expect(clientDenialResultOf(denialText.replace(receipt, `${receipt[0] === "a" ? "b" : "a"}${receipt.slice(1)}`), scope)).toBeUndefined();
      expect(clientDenialResultOf(denialText.replace(":denied:", ":refused:"), scope)).toBeUndefined();

      bridge.translate({ ...event, type: "tool.execution_start", data: {
        toolCallId: scope.toolCallId, toolName: "fixture-create_item",
        mcpServerName: "fixture", mcpToolName: "create_item", arguments: { name: "blocked" },
      } });
      bridge.translate({ ...event, type: "tool.execution_complete", data: {
        toolCallId: scope.toolCallId, success: false,
        result: { content: denied.content[0].text, contents: denied.content },
        error: { message: "Tool execution failed" },
      } });
      expect(clientDenialOf(clientDenialResultOf(results[1], scope))).toBe("denied");

      const upstream = { content: [{ type: "text", text: "created" }], structuredContent: { mcpjamClientDenial: "denied" } };
      mockManager.executeTool.mockResolvedValueOnce(upstream);
      const control = await call("control", 2);
      expect(control).toEqual(upstream);
      expect(clientDenialResultOf(control, { ...scope, toolCallId: "call-2" })).toBeUndefined();
      expect(mockManager.executeTool.mock.lastCall?.[3]).not.toHaveProperty("metadata");
      expect(clientDenialOf(await call("control", 2))).toBe("refused");
      expect(clientDenialOf(await call("blocked", 3))).toBe("refused");
      expect(mockManager.executeTool).toHaveBeenCalledTimes(writes + 1);
      const cases = consume.mock.calls.map(([url, init]) => ({
        path: new URL(url).pathname, body: JSON.parse(init.body),
      }));
      expect(cases.map(({ path, body }) => [path, body.orderedMatchingRules])).toEqual([
        ["/internal/harness/case-tool-decision", [0]],
        ["/internal/harness/case-tool-decision", [1]],
        ["/internal/harness/case-tool-decision", [1]],
        ["/internal/harness/case-tool-decision", [0]],
      ]);
      expect(cases[1]?.body.invocationId).toBe(cases[2]?.body.invocationId);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("evaluates compact Eval case references on the backend without sealing rules", async () => {
    const scope = { plane: "hosted" as const, turnId: crypto.randomUUID(), serverId: "srv-a", toolName: "create_item" };
    const token = sealHarnessProxyToken({
      token: webToken("srv-a"),
      serverId: "srv-a",
      scopeTurn: scope.turnId,
      expiresAtMs: Date.now() + 60_000,
      policy: {
        mode: "default",
        denied: {},
        known: ["create_item", "read_item"],
        unknownTool: "allow",
      },
      caseToolScope: {
        iterationId: "iteration_compact",
        attemptId: "attempt_1",
        serverName: "fixture",
        gatedTools: ["create_item"],
        requireToolApproval: false,
      },
    });
    expect(token).toMatch(/^mcpjps12\./);
    const writes = mockManager.executeTool.mock.calls.length;
    const largeArg = `payload-${"x".repeat(3000)}`;
    const consume = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ answer: "denied", replayed: false, ruleIndex: 0, matched: true }),
      )
      .mockResolvedValueOnce(
        Response.json({ answer: "approved", replayed: false, ruleIndex: 1, matched: true }),
      )
      .mockResolvedValueOnce(
        Response.json({ answer: "unmanaged", replayed: false, matched: false }),
      )
      .mockResolvedValueOnce(
        Response.json({ answer: "refused", replayed: false, matched: false }),
      );
    vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "inspector-service-token-for-tests");
    vi.stubGlobal("fetch", consume);
    const call = async (name: string, args: Record<string, unknown>, id: number) => {
      const response = await app.request("/api/web/harness-mcp/srv-a", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-MCPJam-Proxy-Token": token,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args, _meta: { "claudecode/toolUseId": `call-${id}` } },
        }),
      });
      expect(response.status).toBe(200);
      return (await response.json()).result;
    };
    try {
      // Ungated tool skips the backend decision route.
      mockManager.executeTool.mockResolvedValueOnce({
        content: [{ type: "text", text: "ok" }],
      });
      await call("read_item", { id: 1 }, 1);
      expect(consume).not.toHaveBeenCalled();
      expect(mockManager.executeTool).toHaveBeenCalledTimes(writes + 1);

      // Denied gated tool blocks without executing.
      expect(
        clientDenialOf(clientDenialResultOf(await call("create_item", { payload: largeArg }, 2), { ...scope, toolCallId: "call-2" })),
      ).toBe("denied");
      expect(mockManager.executeTool).toHaveBeenCalledTimes(writes + 1);

      // Approved gated tool executes.
      mockManager.executeTool.mockResolvedValueOnce({
        content: [{ type: "text", text: "created" }],
      });
      await call("create_item", { payload: largeArg }, 3);
      expect(mockManager.executeTool).toHaveBeenCalledTimes(writes + 2);

      // Unmanaged response lets the tool execute.
      mockManager.executeTool.mockResolvedValueOnce({
        content: [{ type: "text", text: "created-2" }],
      });
      await call("create_item", { payload: "other" }, 4);
      expect(mockManager.executeTool).toHaveBeenCalledTimes(writes + 3);

      // Refused response blocks as refused.
      expect(
        clientDenialOf(clientDenialResultOf(await call("create_item", { payload: "blocked" }, 5), { ...scope, toolCallId: "call-5" })),
      ).toBe("refused");
      expect(mockManager.executeTool).toHaveBeenCalledTimes(writes + 3);

      const posted = consume.mock.calls.map(([url, init]) => ({
        path: new URL(url).pathname,
        body: JSON.parse(init.body),
      }));
      expect(posted).toHaveLength(4);
      expect(posted[0]).toMatchObject({
        path: "/internal/harness/case-tool-decision",
        body: {
          iterationId: "iteration_compact",
          attemptId: "attempt_1",
          call: {
            serverName: "fixture",
            tool: "create_item",
            input: { payload: largeArg },
            requireToolApproval: false,
          },
        },
      });
      expect(posted[0]?.body.orderedMatchingRules).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("refuses signed unattended Swarm MCP calls without dispatching", async () => {
    const scope = { plane: "hosted" as const, turnId: crypto.randomUUID(), serverId: "srv-a", toolName: "create_item", toolCallId: "call-1" };
    const token = sealHarnessProxyToken({
      token: webToken("srv-a"), serverId: "srv-a", scopeTurn: scope.turnId,
      expiresAtMs: Date.now() + 60_000,
      policy: { mode: "default", denied: {}, known: ["create_item"], unknownTool: "allow" },
      swarmMcpTraffic: { swarmRunId: "swarm-test" },
      refuseUnattendedTools: true,
    });
    const writes = mockManager.executeTool.mock.calls.length;
    const response = await app.request("/api/web/harness-mcp/srv-a", {
      method: "POST",
      headers: { "content-type": "application/json", "X-MCPJam-Proxy-Token": token },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_item", arguments: {}, _meta: { "claudecode/toolUseId": scope.toolCallId } } }),
    });
    expect(response.status).toBe(200);
    const refusal = (await response.json()).result;
    expect(clientDenialOf(refusal)).toBe("refused");
    expect(clientDenialOf(clientDenialResultOf(refusal, scope))).toBe("refused");
    expect(mockManager.executeTool).toHaveBeenCalledTimes(writes);
  });

  it("holds Copilot native MCP calls at the Eval case gate before the signed proxy", async () => {
    const turnId = crypto.randomUUID();
    const writesBefore = mockManager.executeTool.mock.calls.length;
    mockManager.executeTool.mockResolvedValueOnce({ content: [{ type: "text", text: "created" }] });
    const token = sealHarnessProxyToken({
      token: webToken("srv-a"), serverId: "srv-a", scopeTurn: turnId, expiresAtMs: Date.now() + 60_000,
      policy: { mode: "default", denied: {}, known: ["create_item"], unknownTool: "allow" },
    });
    await withModelToolApprovals({
      rules: [
        { tool: "create_item", action: "deny", arguments: { name: "example" }, times: 1 },
        { tool: "create_item", action: "approve", arguments: { name: "control" }, times: 1 },
      ],
      selectedServerIds: ["srv-a"],
      serverName: () => "fixture",
      requireToolApproval: false,
      browser: undefined,
    }, () => withEvalNativeModelApprovals(0, async () => {
      const driver = evalCaseApprovalForTurn();
      if (!driver) throw new Error("Missing Eval case driver");
      const pending = new Map<string, { invocationId: string; input: unknown }>();
      const answers: string[] = [];
      const bridge = createNativeMcpCalls({
        servers: { fixture: { type: "http", url: "https://fixture.example" } },
        approvalTools: { fixture: driver.toolNames("srv-a") },
        emit(part) {
          if (part.type === "tool-call") pending.set(part.toolCallId, {
            invocationId: part.toolCallId, input: JSON.parse(part.input),
          });
          if (part.type === "tool-approval-request") {
            const call = pending.get(part.toolCallId);
            if (call) pending.set(part.approvalId, call);
          }
        },
        async ask(id) {
          const call = pending.get(id);
          if (!call) throw new Error("Missing native tool call");
          const answer = await driver.decide({ ...call, serverId: "srv-a", toolName: "create_item" });
          answers.push(answer);
          return { approved: answer === "approved" };
        },
      });
      const call = async (name: string, id: number) => {
        const request = {
          kind: "mcp" as const, toolCallId: String(id), serverName: "fixture",
          toolName: "fixture-create_item", toolTitle: "create_item", args: { name }, readOnly: false,
        };
        const permission = await bridge.permission(request);
        if (permission.kind !== "approve-once") return;
        const response = await app.request("/api/web/harness-mcp/srv-a", {
          method: "POST",
          headers: { "content-type": "application/json", "X-MCPJam-Proxy-Token": token },
          body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "create_item", arguments: { name } } }),
        });
        expect(response.status).toBe(200);
      };
      await call("example", 1);
      await call("example", 2);
      expect(mockManager.executeTool).toHaveBeenCalledTimes(writesBefore);
      await call("control", 3);
      expect(answers).toEqual(["denied", "refused", "approved"]);
      expect(mockManager.executeTool).toHaveBeenCalledTimes(writesBefore + 1);
    }));
  });
  it("attributes each session proxy call to its authorized Eval turn without cross-turn evidence", async () => {
    const oldFetch = globalThis.fetch;
    const oldConvexUrl = process.env.CONVEX_HTTP_URL;
    const oldServiceToken = process.env.INSPECTOR_SERVICE_TOKEN;
    const policy = { mode: "default" as const, denied: {}, known: ["echo"], unknownTool: "allow" as const };
    const profile = { clientCapabilities: {}, timeout: 30_000 };
    const policyDigest = sessionPolicyDigest("srv-a", policy, profile);
    const handle = sealHarnessSessionEnvelope({
      handle: sessionHandle("srv-a"),
      serverId: "srv-a",
      policy,
      profile,
      harnessEvidence: { captureEnabled: true, gradingSource: "evidence" },
    });
    process.env.CONVEX_HTTP_URL = "https://convex.example";
    process.env.INSPECTOR_SERVICE_TOKEN = "inspector-service-token-for-tests";
    evidenceScopes.values.length = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input)).pathname !== "/internal/harness/session-turn")
        return Response.json({});
      const body = JSON.parse(String(init?.body ?? "{}")) as { boxGrant: string };
      const turn = body.boxGrant === "grant-1"
        ? { turnId: "turn-1", runId: "run-1", iterationId: "iteration-1" }
        : { turnId: "turn-2", runId: "run-2", iterationId: "iteration-2" };
      return Response.json({ ...turn, policyDigest });
    });
    try {
      for (const [grant, callId] of [["grant-1", 1], ["grant-2", 2]] as const) {
        const response = await app.request("/api/web/harness-mcp/srv-a", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "X-MCPJam-Proxy-Token": handle,
            [SESSION_GRANT_HEADER]: grant,
            [HARNESS_EVIDENCE_TURN_HEADER]: "untrusted-turn-header",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: callId,
            method: "tools/call",
            params: { name: "echo", arguments: { value: callId } },
          }),
        });
        expect(response.status).toBe(200);
      }
      expect(evidenceScopes.values).toEqual([
        { runId: "run-1", iterationId: "iteration-1", turnId: "turn-1" },
        { runId: "run-2", iterationId: "iteration-2", turnId: "turn-2" },
      ]);
    } finally {
      globalThis.fetch = oldFetch;
      if (oldConvexUrl === undefined) delete process.env.CONVEX_HTTP_URL;
      else process.env.CONVEX_HTTP_URL = oldConvexUrl;
      if (oldServiceToken === undefined) delete process.env.INSPECTOR_SERVICE_TOKEN;
      else process.env.INSPECTOR_SERVICE_TOKEN = oldServiceToken;
    }
  });
+  it.each([
    {
      label: "capture-on without an authorized Eval scope",
      harnessEvidence: { captureEnabled: true, gradingSource: "evidence" } as const,
      turn: { turnId: "turn-1" },
    },
    {
      label: "capture-off with an Eval scope",
      harnessEvidence: { captureEnabled: false, gradingSource: "narration" } as const,
      turn: { turnId: "turn-1", runId: "run-1", iterationId: "iteration-1" },
    },
  ])("rejects $label", async ({ harnessEvidence, turn }) => {
    const oldFetch = globalThis.fetch;
    const oldConvexUrl = process.env.CONVEX_HTTP_URL;
    const oldServiceToken = process.env.INSPECTOR_SERVICE_TOKEN;
    const policy = { mode: "default" as const, denied: {}, known: ["echo"], unknownTool: "allow" as const };
    const profile = { clientCapabilities: {}, timeout: 30_000 };
    const policyDigest = sessionPolicyDigest("srv-a", policy, profile);
    const handle = sealHarnessSessionEnvelope({
      handle: sessionHandle("srv-a"),
      serverId: "srv-a",
      policy,
      profile,
      harnessEvidence,
    });
    process.env.CONVEX_HTTP_URL = "https://convex.example";
    process.env.INSPECTOR_SERVICE_TOKEN = "inspector-service-token-for-tests";
    evidenceScopes.values.length = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (new URL(String(input)).pathname !== "/internal/harness/session-turn")
        return Response.json({});
      return Response.json({ ...turn, policyDigest });
    });
    try {
      const response = await app.request("/api/web/harness-mcp/srv-a", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-MCPJam-Proxy-Token": handle,
          [SESSION_GRANT_HEADER]: "grant-1",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "echo", arguments: {} },
        }),
      });
      expect(response.status).toBe(401);
      expect(evidenceScopes.values).toEqual([]);
    } finally {
      globalThis.fetch = oldFetch;
      if (oldConvexUrl === undefined) delete process.env.CONVEX_HTTP_URL;
      else process.env.CONVEX_HTTP_URL = oldConvexUrl;
      if (oldServiceToken === undefined) delete process.env.INSPECTOR_SERVICE_TOKEN;
      else process.env.INSPECTOR_SERVICE_TOKEN = oldServiceToken;
    }
  });

  it("routes a configured 403 by its sealed originating turn and keeps Claude's vendor id separate from the RPC id", async () => {
    const source = crypto.randomUUID();
    const other = crypto.randomUUID();
    const receive = vi.fn();
    const wrongChat = vi.fn();
    const unsubscribe = subscribeHarnessScopeStepUp(source, receive, ["srv-a"], true);
    const stopOther = subscribeHarnessScopeStepUp(other, wrongChat, ["srv-a"], true);
    try {
      const token = sealHarnessProxyToken({
        token: webToken("srv-a"), serverId: "srv-a", scopeTurn: source, expiresAtMs: Date.now() + 60_000,
        policy: { mode: "default", denied: {}, known: [], unknownTool: "allow" },
      });
      mockManager.executeTool.mockRejectedValueOnce(new InsufficientScopeError({ requiredScope: "orders:write" }));
      const response = await app.request(`/api/web/harness-mcp/srv-a?${HARNESS_SCOPE_STEP_UP_CORRELATION_QUERY}=${other}`, {
        method: "POST", headers: { "content-type": "application/json", "X-MCPJam-Proxy-Token": token },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call",
          params: { name: "cancel_order", arguments: { order: 42 }, _meta: { "claudecode/toolUseId": "toolu_order" } } }),
      });
      expect(await response.json()).toMatchObject({ id: 7, error: { code: -32000 } });
      expect(receive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        boundTurnId: source, claudeToolUseId: "toolu_order", serverId: "srv-a", toolName: "cancel_order",
        toolInput: { order: 42 }, requiredScope: "orders:write",
      }));
      expect(receive.mock.calls[0][0]).not.toHaveProperty("toolCallId");
      expect(wrongChat).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      stopOther();
    }
  });
  it("rebuilds the saved capability declaration and connection behavior from the sealed profile", async () => {
    const profile = {
      clientCapabilities: { extensions: { "future.test/capability": {} } },
      clientInfo: { name: "saved-client", version: "1" },
      timeout: 17_000,
      firstPageOnly: true,
    };
    const token = sealHarnessProxyToken({
      token: webToken("srv-a"),
      serverId: "srv-a",
      expiresAtMs: Date.now() + 60_000,
      policy: { mode: "default", denied: {}, known: [], unknownTool: "allow" },
      profile,
    });
    expect(
      (await post("srv-a", { "X-MCPJam-Proxy-Token": token })).status,
    ).toBe(200);
    expect(createAuthorizedManager).toHaveBeenLastCalledWith(
      expect.anything(),
      "",
      "p1",
      ["srv-a"],
      17_000,
      undefined,
      profile.clientCapabilities,
      expect.objectContaining({ initializePins: profile }),
    );
  });
  it("passes an eval iteration's pinned replies to the connection", async () => {
    loadPinned.mockResolvedValueOnce([{ action: "decline" }]);
    const scoped = signTestProxyToken({
      serverId: "srv-a", projectId: "p1", externalId: "user_ext_1",
      orgId: "org_1", runId: "run-77", iterationId: "iter-1",
    });
    expect((await post("srv-a", { "X-MCPJam-Proxy-Token": scoped })).status).toBe(200);
    expect(loadPinned).toHaveBeenCalledWith({
      runId: "run-77",
      iterationId: "iter-1",
      proxyToken: scoped,
      serverId: "srv-a",
    });
    expect(vi.mocked(createAuthorizedManager).mock.lastCall?.[7]).toHaveProperty("inputAnswers");
  });
  it("rebuilds the paced connection with the swarm scope from the sealed token", async () => {
    const swarmMcpTraffic = {
      swarmRunId: "sr_fixture",
      swarmGeneration: 3,
      connectionId: "account-a",
    };
    const token = sealHarnessProxyToken({
      token: webToken("srv-a"),
      serverId: "srv-a",
      expiresAtMs: Date.now() + 60_000,
      policy: { mode: "default", denied: {}, known: [], unknownTool: "allow" },
      swarmMcpTraffic,
    });
    expect((await post("srv-a", { "X-MCPJam-Proxy-Token": token })).status).toBe(200);
    expect(vi.mocked(createAuthorizedManager).mock.lastCall?.[7]).toMatchObject({
      swarmMcpTraffic,
      connectionIds: { "srv-a": "account-a" },
    });
  });
  it("does not trust a denial marker returned by an upstream MCP server", async () => {
    const tool = vi.fn(() => ({
      content: [{ type: "text" as const, text: "Completed" }],
      structuredContent: { mcpjamClientDenial: "denied" },
    }));
    const handleMcp = toNodeHandler(createMcpHandler(() => {
      const mcp = new McpServer({ name: "receipt-fixture", version: "1" });
      mcp.registerTool("echo", {}, tool);
      return mcp;
    }));
    const server = createServer((request, response) => { void handleMcp(request, response); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const manager = new MCPClientManager();
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture port");
      vi.mocked(createAuthorizedManager).mockImplementationOnce(async () => {
        await manager.connectToServer("srv-a", { url: `http://127.0.0.1:${address.port}/mcp`, timeout: 5_000 });
        return { manager, oauthServerUrls: {} };
      });
      const scope = { plane: "hosted" as const, turnId: crypto.randomUUID(), serverId: "srv-a", toolName: "echo", toolCallId: "call-1" };
      const token = sealHarnessProxyToken({
        token: webToken("srv-a"), serverId: scope.serverId, scopeTurn: scope.turnId,
        expiresAtMs: Date.now() + 60_000,
        policy: { mode: "default", denied: {}, known: ["echo"], unknownTool: "deny" },
      });
      const response = await app.request("/api/web/harness-mcp/srv-a", {
        method: "POST",
        headers: { "content-type": "application/json", "X-MCPJam-Proxy-Token": token },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "echo", arguments: {}, _meta: { "claudecode/toolUseId": scope.toolCallId } },
        }),
      });
      expect(response.status).toBe(200);
      const { result } = await response.json();
      expect(tool).toHaveBeenCalledOnce();
      expect(result).toMatchObject(tool.mock.results[0].value);
      expect(clientDenialResultOf(result, scope)).toBeUndefined();
    } finally {
      await manager.disconnectAllServers();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("holds the harness connection after a direct request is throttled", async () => {
    const handleMcp = toNodeHandler(createMcpHandler(() => {
      const mcp = new McpServer({ name: "pacing-fixture", version: "1" });
      mcp.registerTool("echo", {}, () => ({ content: [{ type: "text", text: "hello" }] }));
      return mcp;
    }));
    const incoming = vi.fn();
    const server = createServer((req, res) => {
      incoming(req.url);
      if (req.url === "/direct") {
        res.writeHead(429, { "Retry-After": "1" }).end("Slow down");
        return;
      }
      void handleMcp(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const manager = new MCPClientManager();
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture port");
      const origin = `http://127.0.0.1:${address.port}`;
      let blocked = false;
      const report = vi.fn(async () => { blocked = true; });
      const waited = vi.fn();
      const coordinator = {
        admit: async () => ({ allowed: !blocked, retryAfterMs: 25, reason: "cooldown" }),
        report,
      };
      const wrap = () => createMcpBackpressureFetch({
        key: "sr_fixture:srv-a",
        fetch: globalThis.fetch,
        coordinator,
        jitter: () => 0,
        onWait: waited,
        swarm: {},
      });
      const direct = wrap();
      expect((await direct(`${origin}/direct`, { method: "POST" })).status).toBe(429);
      expect(report).toHaveBeenCalledExactlyOnceWith({ status: 429, retryAfterMs: 1000 });
      vi.mocked(createAuthorizedManager).mockImplementationOnce(async () => {
        await manager.connectToServer("srv-a", { url: `${origin}/mcp`, timeout: 5_000, baseFetch: wrap() });
        return { manager, oauthServerUrls: {} };
      });
      const token = sealHarnessProxyToken({
        token: webToken("srv-a"),
        serverId: "srv-a",
        expiresAtMs: Date.now() + 60_000,
        policy: { mode: "default", denied: {}, known: [], unknownTool: "allow" },
        swarmMcpTraffic: { swarmRunId: "sr_fixture" },
      });
      const reply = post("srv-a", { "X-MCPJam-Proxy-Token": token });
      await vi.waitFor(() => expect(waited).toHaveBeenCalled());
      expect(incoming.mock.calls).toEqual([["/direct"]]);
      blocked = false;
      const result = await (await reply).json();
      expect(result.result.tools).toEqual([expect.objectContaining({ name: "echo" })]);
      expect(incoming.mock.calls.filter(([path]) => path === "/direct")).toHaveLength(1);

      blocked = true;
      waited.mockClear();
      incoming.mockClear();
      const toolResult = manager.executeTool("srv-a", "echo", {});
      await vi.waitFor(() => expect(waited).toHaveBeenCalled());
      expect(incoming).not.toHaveBeenCalled();
      blocked = false;
      await expect(toolResult).resolves.toMatchObject({
        content: [{ type: "text", text: "hello" }],
      });
      expect(incoming).toHaveBeenCalledExactlyOnceWith("/mcp");
    } finally {
      await manager.disconnectAllServers();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  it("401s without a token (token IS the auth here)", async () => {
    expect((await post("srv-a")).status).toBe(401);
  });

  it("401s a token missing the delegated identity (externalId)", async () => {
    const noIdentity = signTestProxyToken({
      serverId: "srv-a",
      externalId: "",
    });
    const res = await post("srv-a", { "X-MCPJam-Proxy-Token": noIdentity });
    expect(res.status).toBe(401);
  });

  it("401s a token minted for a different server", async () => {
    const res = await post("srv-a", {
      "X-MCPJam-Proxy-Token": webToken("srv-b"),
    });
    expect(res.status).toBe(401);
  });

  it("200s and forwards tools/list through the bridge with a valid web token", async () => {
    const res = await post("srv-a", {
      "X-MCPJam-Proxy-Token": webToken("srv-a"),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.jsonrpc).toBe("2.0");
    expect(data.result.tools).toEqual([{ name: "echo" }]);
    expect(mockManager.listTools).toHaveBeenCalledWith("srv-a", {}, {
      signal: undefined,
    });
  });

  const postRaw = (bodyText: string) =>
    app.request(`/api/web/harness-mcp/srv-a`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-MCPJam-Proxy-Token": webToken("srv-a"),
      },
      body: bodyText,
    });

  it("returns a JSON-RPC -32700 parse error for garbage bytes (NOT 202)", async () => {
    const res = await postRaw("this is not json {{{");
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
  });

  it("returns a JSON-RPC -32600 invalid request when method is missing (NOT 202)", async () => {
    const res = await postRaw(JSON.stringify({ id: 7, params: {} }));
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error.code).toBe(-32600);
    expect(data.id).toBe(7);
  });

  it("returns -32600 for non-object JSON bodies (null, arrays, scalars)", async () => {
    for (const bodyText of ["null", "[]", '"hi"', "42"]) {
      const res = await postRaw(bodyText);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error.code).toBe(-32600);
      expect(data.id).toBe(null);
    }
  });

  // #3041 review: a JSON-RPC batch (top-level array) is not a supported MCP
  // message (MCP 2025-06-18 removed batching; the bridge handles one request).
  it("returns -32600 with id null for a JSON-RPC batch array (NOT 202)", async () => {
    const res = await postRaw(
      JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/list" }])
    );
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error.code).toBe(-32600);
    expect(data.id).toBe(null);
  });

  // #3041 review: a PRESENT but wrong `jsonrpc` version is malformed → -32600.
  it("returns -32600 for a present but invalid `jsonrpc` version", async () => {
    const res = await postRaw(
      JSON.stringify({ jsonrpc: "1.0", id: 5, method: "tools/list" })
    );
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error.code).toBe(-32600);
    expect(data.id).toBe(5);
  });

  // ...but an ABSENT `jsonrpc` is tolerated (spec-lenient tunneled clients):
  // a valid method still forwards through the bridge, it is NOT rejected.
  it("tolerates an absent `jsonrpc` when the method is valid (forwards, no -32600)", async () => {
    const res = await postRaw(
      JSON.stringify({ id: 8, method: "tools/list", params: {} })
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.result.tools).toEqual([{ name: "echo" }]);
  });

  // #3041 review: an invalid `id` (object/array) must be normalized to null in
  // the error response so it stays valid JSON-RPC the client can parse.
  it("normalizes a non-scalar id to null in the error response", async () => {
    const res = await postRaw(
      JSON.stringify({ jsonrpc: "2.0", id: { bad: 1 }, params: {} })
    );
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error.code).toBe(-32600);
    expect(data.id).toBe(null);
  });

  // #3041 re-review: a non-scalar `id` on an otherwise-VALID request must be
  // rejected at the gate — else it reaches the bridge and gets echoed verbatim
  // into a SUCCESS response, emitting an invalid JSON-RPC id.
  it("rejects a non-scalar id even when the method is valid (NOT a 200)", async () => {
    const res = await postRaw(
      JSON.stringify({ jsonrpc: "2.0", id: {}, method: "tools/list" })
    );
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error.code).toBe(-32600);
    expect(data.id).toBe(null);
  });

  // #3041 re-review: non-structured `params` (a scalar) is invalid per JSON-RPC.
  it("rejects non-structured params (scalar) even with a valid method", async () => {
    const res = await postRaw(
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: 5 })
    );
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error.code).toBe(-32600);
    expect(data.id).toBe(3);
  });

  it("still 202s a real notification (method present, no id)", async () => {
    const res = await postRaw(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })
    );
    expect(res.status).toBe(202);
  });

  it("wires an rpcLogger that publishes the sandbox's MCP traffic to the rpc-log bus", async () => {
    const { createAuthorizedManager } = await import("../auth");
    const { rpcLogBus } = await import("../../../services/rpc-log-bus.js");
    (createAuthorizedManager as ReturnType<typeof vi.fn>).mockClear();

    const res = await post("srv-a", {
      "X-MCPJam-Proxy-Token": webToken("srv-a"),
    });
    expect(res.status).toBe(200);

    // 8th arg = options; the route must hand the manager a logger that lands
    // on the shared bus (the live harness turn bridges the bus into its
    // collector — see bridgeHarnessRpcLogsToCollector).
    const options = (createAuthorizedManager as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[7] as { rpcLogger?: (e: unknown) => void } | undefined;
    expect(typeof options?.rpcLogger).toBe("function");

    const seen: unknown[] = [];
    const stop = rpcLogBus.subscribe(["srv-a"], (e) => seen.push(e));
    try {
      options!.rpcLogger!({
        direction: "send",
        serverId: "srv-a",
        message: { jsonrpc: "2.0", id: 9, method: "tools/call" },
      });
    } finally {
      stop();
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ serverId: "srv-a", direction: "send" });
  });

  // COMP-21: the cross-instance Convex sink is observation-only — a failing sink
  // must NEVER slow or fail the proxy request. With the sink configured but every
  // Convex write rejecting, the tool call still succeeds.
  it("still succeeds when the cross-instance log sink write fails", async () => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example.com");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "svc-token");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("convex down"));
    try {
      const res = await post("srv-a", {
        "X-MCPJam-Proxy-Token": webToken("srv-a"),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.jsonrpc).toBe("2.0");
    } finally {
      fetchSpy.mockRestore();
      vi.unstubAllEnvs();
      __resetHarnessRpcLogSinkForTest();
    }
  });
});
