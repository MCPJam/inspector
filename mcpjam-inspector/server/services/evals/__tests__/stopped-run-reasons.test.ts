import { jsonSchema } from "ai";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import { afterEach, expect, test, vi } from "vitest";
import {
  defaultEvalExecutionBudgets,
  runEvalSuiteWithAiSdk,
} from "../../evals-runner";

type SuiteRun = Parameters<typeof runEvalSuiteWithAiSdk>[0];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Starts a saved run of one case against fakes for everything it calls. */
function start(turn: object, environment: object, signal?: AbortSignal) {
  vi.useFakeTimers();
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.convex.site");
  const testCase = {
    title: "Case",
    query: "",
    model: "gpt-5-mini",
    provider: "openai",
  };
  const row = {
    _id: "iteration",
    testCaseId: "case",
    iterationNumber: 1,
    testCaseSnapshot: testCase,
    status: "pending",
    result: "pending",
  };
  const finalize = vi.fn(async () => {});
  const action = vi.fn(async (_name: unknown, _args: object) => ({}));
  const executeTool = vi.fn((): Promise<object> => new Promise(() => {}));
  const saved = { status: "running" };
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: convertArrayToReadableStream([
        {
          type: "tool-call" as const,
          toolCallId: "c1",
          toolName: "create_item",
          input: '{"name":"one"}',
        },
        {
          type: "finish" as const,
          finishReason: { unified: "tool-calls" as const, raw: undefined },
          usage: {
            inputTokens: {
              total: 1,
              noCache: 1,
              cacheRead: 0,
              cacheWrite: 0,
            },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
        },
      ]),
    }),
  });
  const run = runEvalSuiteWithAiSdk({
    suiteId: "suite",
    runId: "run",
    recorder: {
      executionAttemptIdFor: () => undefined,
      startIteration: async () => row._id,
      beginExecutionAttempt: async () => {},
      finishIteration: async () => {},
      finalize,
    },
    config: {
      tests: [
        {
          ...testCase,
          runs: 1,
          testCaseId: "case",
          expectedToolCalls: [],
          promptTurns: [{ id: "turn", expectedToolCalls: [], ...turn }],
        },
      ],
      environment: { servers: ["items"], ...environment },
    },
    modelApiKeys: {},
    createModel: () => model,
    convexClient: {
      query: async (name: string) =>
        name === "testSuites:getTestSuiteRunDetails"
          ? { iterations: [row] }
          : saved,
      mutation: async () => ({}),
      action,
    },
    convexHttpUrl: "https://example.convex.site",
    convexAuthToken: "token",
    mcpClientManager: {
      getToolsForAiSdk: async () => ({
        create_item: {
          _serverId: "items",
          inputSchema: jsonSchema({ type: "object" }),
          execute: executeTool,
        },
      }),
      listTools: async () => ({ tools: [{ name: "create_item" }] }),
      getAllToolAnnotations: () => ({}),
      hasCachedToolAnnotations: () => true,
      getConnectionStatus: () => "connected",
      listServers: () => ["items"],
      hasServer: () => true,
      describeMcpCallTarget: () => undefined,
      getCapturedToolDeclarations: () => undefined,
      getInitializationInfo: () => undefined,
      onLogMessage: () => undefined,
      setPerRequestLogLevel: () => undefined,
      getAllToolsMetadata: () => ({}),
      executeTool,
    },
    abortSignal: signal,
    executionBudgets: {
      ...defaultEvalExecutionBudgets(),
      runTimeoutMs: 60_000,
    },
  } as unknown as SuiteRun);
  return { run, finalize, action, executeTool, saved };
}

// PP-447: the run says only "Run timed out after 1 minute".
test.fails(
  "a run that never got a sandbox still ends, and says none was free",
  async () => {
    vi.stubEnv("E2B_API_KEY", "test-key");
    vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "test-secret");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-token");
    const full = { error: "full", code: "at_capacity" };
    vi.stubGlobal("fetch", async () => Response.json(full, { status: 503 }));
    const { run, finalize } = start(
      { prompt: "Hello" },
      { computerEnvironmentId: "image" },
    );
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await run;
    expect(finalize).toHaveBeenCalledExactlyOnceWith({
      status: "timed_out",
      stopReason: "run_timeout",
      notes: expect.stringMatching(/sandbox/i),
    });
  },
);

const scripted = {
  serverName: "items",
  toolName: "create_item",
  arguments: { name: "one" },
};

test.each([
  ["a scripted case", { prompt: "", pinnedToolCall: scripted }],
  ["a model on your own key", { prompt: "Create one" }],
])(
  "%s records a call still running at Cancel as an unfinished write",
  async (_kind, turn) => {
    const cancel = new AbortController();
    const { run, action, executeTool } = start(turn, {}, cancel.signal);
    const ended = run.catch(() => {});
    await vi.waitFor(() => expect(executeTool).toHaveBeenCalledOnce(), 10_000);
    cancel.abort(new Error("Run cancelled by user"));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await ended;
    // The backend keeps the first late record that names a call, and no other.
    const stops = action.mock.calls
      .map(([, args]) => args)
      .filter((args) => "status" in args && args.status === "cancelled");
    expect(stops[0]).toMatchObject({
      iterationId: "iteration",
      actualToolCalls: [
        { toolName: "create_item", arguments: { name: "one" } },
      ],
      metadata: {
        uncertainWrites: [{ toolName: "create_item", serverId: "items" }],
      },
    });
  },
);

test("a write that finishes after Cancel, before we notice, is recorded too", async () => {
  const { run, action, executeTool, saved } = start(
    { prompt: "", pinnedToolCall: scripted },
    {},
  );
  executeTool.mockImplementation(async () => {
    saved.status = "cancelled";
    return { content: [] };
  });
  const ended = run.catch(() => {});
  await vi.advanceTimersByTimeAsync(1_000);
  await ended;
  expect(action.mock.calls.map(([, args]) => args)).toContainEqual(
    expect.objectContaining({
      status: "cancelled",
      metadata: expect.objectContaining({
        uncertainWrites: [expect.objectContaining({ toolName: "create_item" })],
      }),
    }),
  );
});
