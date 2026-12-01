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
import { Hono } from "hono";

// vi.hoisted so the mock manager exists when the hoisted vi.mock factory runs.
const { mockManager } = vi.hoisted(() => ({
  mockManager: {
    listTools: vi.fn().mockResolvedValue({ tools: [{ name: "echo" }] }),
    callTool: vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }] }),
    getInitializationInfo: () => ({
      protocolVersion: "2025-06-18",
      serverCapabilities: { tools: { listChanged: true } },
      serverVersion: { name: "real-server", version: "1.0.0" },
      clientCapabilities: {},
    }),
    disconnectAllServers: vi.fn(),
    executeTool: vi.fn(),
    hasServer: (id: string) => id === "srv-a",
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

import { harnessMcp } from "../harness-mcp.js";
import { createAuthorizedManager } from "../auth";
import { sealHarnessProxyToken } from "../../../utils/harness/harness-proxy-policy-seal";
import { signTestProxyToken } from "../../../utils/harness/__tests__/sign-test-token.js";
import { __resetHarnessRpcLogSinkForTest } from "../../../utils/harness/harness-rpc-log-sink.js";
import { SESSION_GRANT_HEADER } from "../../../utils/harness/session-grant.js";
import { HARNESS_EVIDENCE_TURN_HEADER } from "../../../utils/harness/mcp-config.js";
import { sessionPolicyDigest } from "../../../utils/harness/session-mcp-config.js";
import { sealHarnessSessionEnvelope } from "../../../utils/harness/harness-proxy-policy-seal.js";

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
  it("installs only the operation-bound collector for a bounded grant, even with an ordinary matching case reply", async () => {
    const grant = {
      runId: "run",
      iterationId: "it",
      revisionId: "rule",
      attemptId: "try",
      sandboxRowId: "box",
      sandboxId: "physical",
      turnId: "turn",
      leaseId: "lease",
    };

    const scoped = signTestProxyToken({
      serverId: "srv-a",
      evalToolGrant: grant,
    });
    await loadPinned.withImplementation(
      async () => [
        { tool: "echo", action: "accept", content: { seat: "window" } },
      ],
      async () => {
        expect(
          (await post("srv-a", { "X-MCPJam-Proxy-Token": scoped })).status,
        ).toBe(200);
      },
    );
    const options = vi.mocked(createAuthorizedManager).mock.lastCall?.[7];
    expect(options).toHaveProperty("mrtrInputCollectorForServer");
    expect(options).not.toHaveProperty("inputAnswers");
    expect(options).not.toHaveProperty("elicitationCallback");
    const stale = signTestProxyToken(
      { serverId: "srv-a", evalToolGrant: grant },
      { staleBounded: true },
    );
    expect(
      (await post("srv-a", { "X-MCPJam-Proxy-Token": stale })).status,
    ).toBe(401);
  });

  it.each([
    { unavailable: false, expected: "arguments_too_large" },
    { unavailable: true, expected: "rule_unavailable" },
  ])("refuses bounded capture-off traffic before the wire ($expected)", async ({ unavailable, expected }) => {
    const token = signTestProxyToken({
      serverId: "srv-a", evalToolGrant: {
        runId: "run-a", iterationId: "case-a", revisionId: "rule-a", attemptId: "attempt-a",
        turnId: "turn-a", leaseId: "lease-a", sandboxRowId: "row-a", sandboxId: "box-a",
      },
    });
    vi.stubEnv("CONVEX_HTTP_URL", "https://backend.invalid");
    const control = vi.fn(async (_url: URL, init: RequestInit) => {
      const operation = JSON.parse(String(init.body));
      expect(operation).toMatchObject({ action: unavailable ? "claim" : "refuse", proxyToken: token });
      if (unavailable) throw new Error("connection lost");
      expect(operation.reason).toBe("arguments_too_large");
      return Response.json({ allowed: false });
    });
    vi.stubGlobal("fetch", control);
    try {
      const response = await app.request("/api/web/harness-mcp/srv-a", {
        method: "POST", headers: { "content-type": "application/json", "X-MCPJam-Proxy-Token": token },
        body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: {
          name: "echo", arguments: { text: "a".repeat(unavailable ? 20 : 20_000) },
          _meta: { "claudecode/toolUseId": "vendor-call-a" },
        } }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: 10, error: { data: { code: "eval_tool_policy_refused", reason: expected } } });
      expect(mockManager.executeTool).not.toHaveBeenCalled();
      expect(control).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("authorizes a modern Claude tool call using only its operation metadata", async () => {
    const token = signTestProxyToken({
      serverId: "srv-a",
      evalToolGrant: {
        runId: "run-a", iterationId: "case-a", revisionId: "rule-a", attemptId: "attempt-a",
        turnId: "turn-a", leaseId: "lease-a", sandboxRowId: "row-a", sandboxId: "box-a",
      },
    });
    const operationMetadata = { "claudecode/toolUseId": "vendor-a", progressToken: 5 };
    const connectionMetadata = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "claude-code", version: "2.1.290" },
      "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
    };
    const control = vi.fn(async (_url: URL, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      expect(request.proxyToken).toBe(token);
      return Response.json(request.action === "claim"
        ? { allowed: true, dispatchId: "dispatch-a" }
        : { settled: true });
    });
    async function send(metadata: Record<string, unknown>) {
      const res = await app.request("/api/web/harness-mcp/srv-a", {
        method: "POST",
        headers: { "content-type": "application/json", "X-MCPJam-Proxy-Token": token },
        body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: {
          name: "echo", arguments: { text: "test" }, _meta: metadata,
        } }),
      });
      expect(res.status).toBe(200);
      return res.json();
    }
    vi.stubEnv("CONVEX_HTTP_URL", "https://backend.invalid");
    vi.stubGlobal("fetch", control);
    mockManager.executeTool.mockClear().mockResolvedValueOnce({ content: [{ type: "text", text: "receipt" }] });
    try {
      expect(await send({ ...connectionMetadata, ...operationMetadata })).toMatchObject({
        result: { content: [{ type: "text", text: "receipt" }] },
      });
      expect(mockManager.executeTool).toHaveBeenCalledExactlyOnceWith(
        "srv-a", "echo", { text: "test" },
        expect.objectContaining({ metadata: operationMetadata }),
      );
      expect(JSON.parse(String(control.mock.calls[0]![1].body))).toMatchObject({
        action: "claim", targetServerId: "srv-a", vendorCallId: "vendor-a", toolArguments: { text: "test" },
      });
      for (const metadata of [
        connectionMetadata,
        { ...connectionMetadata, ...operationMetadata, "example/extra": true },
      ]) {
        expect(await send(metadata)).toMatchObject({
          error: { data: { code: "eval_tool_policy_refused", reason: "operation_unsupported" } },
        });
      }
      expect(mockManager.executeTool).toHaveBeenCalledOnce();
    } finally {
      mockManager.executeTool.mockReset();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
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
