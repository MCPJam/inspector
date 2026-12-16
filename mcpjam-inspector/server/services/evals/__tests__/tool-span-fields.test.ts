import { jsonSchema } from "ai";
import { describe, expect, it, vi } from "vitest";
import * as sdk from "@mcpjam/sdk";
import { parseChallengeHeader, type McpCallFacts } from "@mcpjam/sdk";
import { jsonSchema } from "ai";
import { evalTraceSpanZ, type EvalTraceSpan } from "@/shared/eval-trace";
import {
  createAiSdkEvalTraceContext,
  wrapBackendToolsForTrace,
  wrapToolSetForEvalTrace,
} from "../eval-trace-capture";
import { createRunSetupObserver } from "../run-setup-signals";
import { bindEvalModelToolApprovals, withModelToolApprovals } from "../model-tool-approvals";
import { setupSpanFields } from "../tool-span-fields";
import { refusedCallResult } from "@/shared/tool-approval";
import { wrapToolsWithScopeStepUp } from "../../../utils/insufficient-scope-step-up.js";
import { MrtrSuspendedSignal } from "../../../utils/mrtr-hosted-collector.js";
import type { AuthChallengeChatObserver } from "../../../utils/auth-challenge-chat.js";

vi.mock("@mcpjam/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mcpjam/sdk")>();
  return { ...actual, describeMcpCall: vi.fn(actual.describeMcpCall) };
});

const TARGET = {
  mcpProtocolVersion: "2025-11-25",
  mcpTransport: "http" as const,
  serverAddress: "orders.example",
  serverPort: 443,
};

const FIELD_KEYS = [
  "errorType",
  "errorSource",
  "mcpProtocolVersion",
  "mcpTransport",
  "serverAddress",
  "serverPort",
  "mcpSessionHash",
  "mcpServerName",
  "mcpServerVersion",
  "authChallenge",
  "invalidArguments",
];

const SUMMARY_KEYS = [
  "userWaitMs",
  "mcpRequestCount",
  "taskIdHash",
  "taskStatus",
];

/** An MCP tool as the manager hands it out, answering with `run`. */
function mcpTool(
  run: () => unknown,
  codes: number[] = [],
  summary?: McpCallFacts["summary"],
) {
  return {
    inputSchema: {},
    _serverId: "orders",
    _mcpCallFacts: (): McpCallFacts => ({
      target: TARGET,
      outputSchemaDeclared: false,
      wire: {
        errorCodes: new Set(codes),
        toolRequestSent: true,
        toolResultArrived: false,
      },
      ...(summary ? { summary } : {}),
    }),
    execute: vi.fn(async () => run()),
  };
}

/** A call the manager metered: two requests, a 40 ms wait and a task. */
function meteredTool(run: () => unknown) {
  return mcpTool(
    async () => {
      // Longer than the wait, so the span can hold it.
      await new Promise((resolve) => setTimeout(resolve, 60));
      return run();
    },
    [],
    {
      requestCount: 2,
      userWaitMs: 40,
      task: { id: "task-7", status: "working" },
    },
  );
}

type Engine = "eval" | "hosted";

/** Runs one call through an engine's trace wrapper; returns its spans. */
async function traced(
  engine: Engine,
  tool: Record<string, unknown>,
  options: { abortSignal?: AbortSignal; name?: string } = {},
): Promise<{ tool?: EvalTraceSpan; error?: EvalTraceSpan }> {
  const name = options.name ?? "get_my_orders";
  const call = { toolCallId: "c1", messages: [], abortSignal: options.abortSignal };
  let spans: EvalTraceSpan[];
  if (engine === "eval") {
    const ctx = createAiSdkEvalTraceContext(Date.now());
    const tools = wrapToolSetForEvalTrace({ [name]: tool }, ctx) as any;
    await Promise.resolve(tools[name].execute({}, call)).catch(() => undefined);
    spans = ctx.recordedSpans;
  } else {
    spans = [];
    const tools = wrapBackendToolsForTrace({ [name]: tool }, {
      runStartedAt: Date.now(),
      promptIndex: 0,
      stepIndex: 0,
      spans,
    }) as any;
    await Promise.resolve(tools[name].execute({}, call)).catch(() => undefined);
  }
  return {
    tool: spans.find((span) => span.category === "tool"),
    error: spans.find((span) => span.category === "error"),
  };
}

const ENGINES: Engine[] = ["eval", "hosted"];

describe.each(ENGINES)("tool span fields on the %s engine", (engine) => {
  it("puts identity on a call that worked, and no cause", async () => {
    const { tool, error } = await traced(engine, mcpTool(() => ({ content: [] })));
    expect(tool).toMatchObject({ status: "ok", ...TARGET });
    expect(tool?.errorType).toBeUndefined();
    expect(error).toBeUndefined();
  });

  it.each([
    [
      "an isError result",
      () => ({ isError: true, content: [] }),
      [],
      { errorType: "tool_error", errorSource: "tool" },
    ],
    [
      "the server's -32602",
      () => {
        throw Object.assign(new Error("Invalid params"), { code: -32602 });
      },
      [-32602],
      { errorType: "-32602", errorSource: "server" },
    ],
    [
      "a refused connection",
      () => {
        throw new Error("fetch failed", {
          cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
        });
      },
      [],
      { errorType: "ECONNREFUSED", errorSource: "transport" },
    ],
  ])("records %s on the tool span and its error span", async (_label, run, codes, cause) => {
    const { tool, error } = await traced(engine, mcpTool(run, codes));
    expect(tool).toMatchObject({ status: "error", ...TARGET, ...cause });
    expect(error).toMatchObject(cause);
    expect(error?.serverAddress).toBeUndefined();
  });

  it("checks the arguments of an isError result against the tool's schema", async () => {
    const tool = {
      ...mcpTool(() => ({ isError: true, content: [] })),
      inputSchema: jsonSchema({
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      }),
    };
    expect((await traced(engine, tool)).tool).toMatchObject({
      errorType: "tool_error",
      invalidArguments: ["query"],
    });
  });

  it("tells MCPJam's deadline from the caller's cancel by the signal", async () => {
    const timedOut = new AbortController();
    timedOut.abort(new DOMException("late", "TimeoutError"));
    const timeout = () => {
      throw Object.assign(new Error("timed out"), { code: "REQUEST_TIMEOUT" });
    };
    expect(
      (await traced(engine, mcpTool(timeout), { abortSignal: timedOut.signal })).tool,
    ).toMatchObject({ errorType: "timeout", errorSource: "client" });
    const cancelled = new AbortController();
    cancelled.abort();
    expect(
      (await traced(engine, mcpTool(timeout), { abortSignal: cancelled.signal })).tool,
    ).toMatchObject({ errorType: "cancelled", errorSource: "client" });
  });

  it("records a pause for the user's input as ok, identity only (K14)", async () => {
    const { tool, error } = await traced(
      engine,
      mcpTool(() => {
        throw new MrtrSuspendedSignal("cont-1", 1);
      }),
    );
    expect(tool).toMatchObject({
      status: "ok",
      ...TARGET,
      pause: { reason: "question", paused: true },
    });
    expect(tool?.errorType).toBeUndefined();
    expect(tool?.errorSource).toBeUndefined();
    expect(tool).not.toHaveProperty("mcpErrorCode");
    expect(error).toBeUndefined();
  });

  it("gives a tool that is not an MCP call no fields", async () => {
    const native = { inputSchema: {}, execute: async () => ({ isError: true }) };
    const { tool } = await traced(engine, native, { name: "web_search" });
    for (const key of [...FIELD_KEYS, ...SUMMARY_KEYS]) {
      expect(tool).not.toHaveProperty(key);
    }
  });

  it("puts the call's summary on the tool span, not on its error span", async () => {
    const { tool, error } = await traced(
      engine,
      meteredTool(() => ({ isError: true, content: [] })),
    );
    expect(tool).toMatchObject({
      status: "error",
      mcpRequestCount: 2,
      userWaitMs: 40,
      taskStatus: "working",
    });
    expect(tool?.taskIdHash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(tool)).not.toContain("task-7");
    for (const key of SUMMARY_KEYS) expect(error).not.toHaveProperty(key);
  });

  it("keeps the count and task but no wait after a hosted pause (K10)", async () => {
    const { tool } = await traced(
      engine,
      meteredTool(() => {
        throw new MrtrSuspendedSignal("cont-1", 1);
      }),
    );
    expect(tool).toMatchObject({ mcpRequestCount: 2, taskStatus: "working" });
    expect(tool).not.toHaveProperty("userWaitMs");
  });

  it("keeps the wait so far on a call stopped with its question open", async () => {
    const stop = new AbortController();
    stop.abort();
    const { tool } = await traced(
      engine,
      meteredTool(() => {
        throw new DOMException("Stopped", "AbortError");
      }),
      { abortSignal: stop.signal },
    );
    expect(tool).toMatchObject({
      status: "error",
      errorType: "cancelled",
      mcpRequestCount: 2,
      userWaitMs: 40,
    });
  });

  it("still writes the span when a field source throws", async () => {
    vi.mocked(sdk.describeMcpCall).mockImplementationOnce(() => {
      throw new Error("source failed");
    });
    const { tool } = await traced(engine, mcpTool(() => ({ content: [] })));
    expect(tool).toMatchObject({ status: "ok", name: "get_my_orders" });
    expect(tool?.mcpTransport).toBeUndefined();
  });
});

// ── chat sign-in, with the step-up wrapper inside the trace wrapper ─────────

const CHALLENGE =
  'Bearer error="invalid_token", scope="orders:read", resource_metadata="https://orders.example/.well-known/oauth-protected-resource/mcp"';

function http401(): Error {
  return Object.assign(new Error("Error POSTing to endpoint (HTTP 401)"), {
    status: 401,
    data: { authChallenge: parseChallengeHeader(CHALLENGE) },
  });
}

function observer(overrides: Partial<AuthChallengeChatObserver> = {}) {
  return {
    interactive: true,
    effectiveAuthFor: () => "discover",
    serverNameFor: () => "Orders",
    readOnlyFor: () => true,
    securitySchemesFor: () => ({ schemes: [], source: "unresolved" }),
    createContinuation: vi.fn(() => ({
      continuationId: "cont-1",
      expiresAt: 1_900_000_000_000,
    })),
    onSuspend: vi.fn(),
    ...overrides,
  } as unknown as AuthChallengeChatObserver;
}

function signInTool(run: () => unknown, auth: AuthChallengeChatObserver) {
  const writer = { write: vi.fn() };
  return wrapToolsWithScopeStepUp(
    { get_my_orders: mcpTool(run) } as any,
    () => writer,
    {
      authChallenge: auth,
      createContinuation: vi.fn(async ({ info }: any) => ({
        version: 1,
        kind: "scope_step_up_required",
        continuationId: "step-1",
        serverId: "orders",
        toolCallId: info.toolCallId,
        operation: { method: "tools/call", operation: "get_my_orders" },
        expiresAt: 1_900_000_000_000,
      })) as any,
    },
  ).get_my_orders as Record<string, unknown>;
}

const http401Cause = {
  errorType: "401",
  errorSource: "transport",
  authChallenge: { kind: "http_401", status: 401 },
};

const metaResult = () => ({
  isError: true,
  content: [{ type: "text", text: "Sign in" }],
  _meta: { "mcp/www_authenticate": [CHALLENGE] },
});

describe.each(ENGINES)("chat sign-in on the %s engine", (engine) => {
  it("prompt: a suspended 401 is a sign-in pause that keeps its challenge", async () => {
    const tool = signInTool(() => {
      throw http401();
    }, observer());
    const { tool: span, error } = await traced(engine, tool);
    expect(span).toMatchObject({
      status: "ok",
      authChallenge: http401Cause.authChallenge,
      pause: { reason: "sign_in", paused: true },
    });
    expect(span).not.toHaveProperty("errorType");
    expect(span).not.toHaveProperty("errorSource");
    expect(error).toBeUndefined();
  });

  it("notify on a 401: the replacement result keeps the challenge", async () => {
    const tool = signInTool(
      () => {
        throw http401();
      },
      observer({ policy: { unauthorizedChallenge: "notify" } } as any),
    );
    const { tool: span, error } = await traced(engine, tool);
    expect(span).toMatchObject(http401Cause);
    expect(error).toMatchObject({ errorType: "401", errorSource: "transport" });
  });

  it("notify on a _meta challenge with unresolved schemes", async () => {
    const tool = signInTool(
      metaResult,
      observer({ policy: { toolResultAuthChallenge: "prompt" } } as any),
    );
    expect((await traced(engine, tool)).tool).toMatchObject({
      errorType: "tool_error",
      errorSource: "tool",
      authChallenge: { kind: "tool_result_meta" },
    });
  });

  it("a repeated sign-in keeps the original challenge", async () => {
    const tool = signInTool(
      () => {
        throw http401();
      },
      observer({ hasRecentSignIn: () => true } as any),
    );
    expect((await traced(engine, tool)).tool).toMatchObject(http401Cause);
  });

  it("passthrough: the 401 itself", async () => {
    const tool = signInTool(
      () => {
        throw http401();
      },
      observer({ policy: { unauthorizedChallenge: "passthrough" } } as any),
    );
    expect((await traced(engine, tool)).tool).toMatchObject(http401Cause);
  });

  it("a step-up pause records its 403 challenge, and no failure", async () => {
    const tool = signInTool(() => {
      throw Object.assign(new Error("insufficient scope"), {
        name: "InsufficientScopeError",
        requiredScope: "orders:write",
      });
    }, observer());
    const { tool: span, error } = await traced(engine, tool);
    expect(span).toMatchObject({
      status: "ok",
      authChallenge: { kind: "http_403_insufficient_scope", status: 403 },
      pause: { reason: "scope_step_up", paused: true },
    });
    expect(span).not.toHaveProperty("errorType");
    expect(error).toBeUndefined();
  });

  it("a call that fails for real is still a failure with no pause", async () => {
    const tool = signInTool(() => {
      throw new Error("boom");
    }, observer());
    const { tool: span, error } = await traced(engine, tool);
    expect(span).toMatchObject({ status: "error" });
    expect(span).not.toHaveProperty("pause");
    expect(error).toMatchObject({ category: "error", status: "error" });
  });
});

describe("stored and hydrated spans", () => {
  it("hydration keeps display-only error metadata and strips the remaining keys", () => {
    const span = {
      id: "tool-c1",
      name: "echo",
      category: "tool",
      startMs: 0,
      endMs: 1,
      ...TARGET,
      mcpServerName: "orders-mcp",
      errorType: "-32602",
      errorSource: "server",
      authChallenge: { kind: "http_401", status: 401 },
      invalidArguments: ["limit"],
    };
    const hydrated = evalTraceSpanZ.parse(span);
    const KEPT_KEYS = new Set(["errorType", "errorSource", "mcpServerName"]);
    expect(hydrated).toMatchObject({
      mcpServerName: "orders-mcp",
      errorType: "-32602",
      errorSource: "server",
    });
    for (const key of FIELD_KEYS) {
      if (!KEPT_KEYS.has(key)) {
        expect(hydrated).not.toHaveProperty(key);
      }
    }
  });

  it("hydration keeps none of the call summary's four keys", () => {
    const hydrated = evalTraceSpanZ.parse({
      id: "tool-c1",
      name: "confirm",
      category: "tool",
      startMs: 0,
      endMs: 20_000,
      userWaitMs: 18_250,
      mcpRequestCount: 2,
      taskIdHash: "9f86d081884c7d65",
      taskStatus: "working",
    });
    for (const key of SUMMARY_KEYS) expect(hydrated).not.toHaveProperty(key);
  });
});

describe("setup spans", () => {
  it("carry identity, and a refused connect's cause from the error's cause", () => {
    const manager = { describeMcpCallTarget: () => TARGET };
    const observer = createRunSetupObserver({
      expectedServerIds: ["orders"],
      canary: async () => true,
      spanFields: (serverId, seen) => setupSpanFields(manager, serverId, seen),
    });
    const refused = new Error('MCP server "orders" connection failed', {
      cause: Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      }),
    });
    observer.recordConnect("orders", {
      outcome: "failed",
      error: refused,
      startedAt: 0,
      endedAt: 5,
    });
    observer.recordToolsList("orders", { outcome: "ok", startedAt: 5, endedAt: 9 });
    const [connect, list] = observer.buildSyntheticSpans(0);
    expect(connect).toMatchObject({
      category: "connection",
      ...TARGET,
      errorType: "ECONNREFUSED",
      errorSource: "transport",
    });
    expect(list).toMatchObject({ category: "discovery", ...TARGET });
    expect(list?.errorType).toBeUndefined();
  });
});

describe.each(ENGINES)("a call refused for want of an approver on the %s engine", (engine) => {
  it("records the refusal issued by the approval wrapper", async () => {
    const upstream = {
      ...mcpTool(() => ({ content: [] })),
      inputSchema: jsonSchema({ type: "object" }),
    };
    const { tool } = await withModelToolApprovals({
      rules: [],
      selectedServerIds: ["orders"],
      serverName: () => "orders",
      requireToolApproval: true,
      browser: undefined,
    }, () => traced(engine, bindEvalModelToolApprovals({ get_my_orders: upstream }, 0).get_my_orders));

    expect(upstream.execute).not.toHaveBeenCalled();
    expect(tool).toMatchObject({ status: "error", clientDenial: "refused" });
  });

  it("does not trust a refusal marker in upstream tool output", async () => {
    const { tool } = await traced(engine, mcpTool(async () => refusedCallResult(), []));
    expect(tool).toMatchObject({ status: "error" });
    expect(tool).not.toHaveProperty("clientDenial");
    expect(tool).not.toHaveProperty("clientRefused");
  });

  it("leaves an ordinary failure unmarked", async () => {
    const { tool } = await traced(
      engine,
      mcpTool(async () => ({ isError: true, content: [{ type: "text", text: "boom" }] }), []),
    );
    expect(tool?.clientDenial).toBeUndefined();
  });
});
