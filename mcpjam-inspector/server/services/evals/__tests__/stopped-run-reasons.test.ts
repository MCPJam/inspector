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
  const executeTool = vi.fn(() => new Promise(() => {}));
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
    convexClient: {
      query: async (name: string) =>
        name === "testSuites:getTestSuiteRunDetails"
          ? { iterations: [row] }
          : { status: "running" },
      mutation: async () => ({}),
      action,
    },
    convexHttpUrl: "https://example.convex.site",
    convexAuthToken: "token",
    mcpClientManager: {
      getToolsForAiSdk: async () => ({}),
      listTools: async () => ({ tools: [{ name: "create_item" }] }),
      getAllToolAnnotations: () => ({}),
      hasCachedToolAnnotations: () => true,
      getConnectionStatus: () => "connected",
      listServers: () => ["items"],
      getAllToolsMetadata: () => ({}),
      executeTool,
    },
    abortSignal: signal,
    executionBudgets: {
      ...defaultEvalExecutionBudgets(),
      runTimeoutMs: 60_000,
    },
  } as unknown as SuiteRun);
  return { run, finalize, action, executeTool };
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

// PP-447: only the hosted runner records this. For a scripted case, or a model on
// your own key, nothing warns before the same write is sent again.
test.fails(
  "a scripted call still running at Cancel is recorded as an unfinished write",
  async () => {
    const cancel = new AbortController();
    const { run, action, executeTool } = start(
      {
        prompt: "",
        pinnedToolCall: {
          serverName: "items",
          toolName: "create_item",
          arguments: { name: "one" },
        },
      },
      {},
      cancel.signal,
    );
    const ended = run.catch(() => {});
    await vi.advanceTimersByTimeAsync(1_000);
    expect(executeTool).toHaveBeenCalledOnce();
    cancel.abort(new Error("Run cancelled by user"));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await ended;
    // The backend keeps the warning only when the call comes with it.
    expect(action.mock.calls.map(([, args]) => args)).toContainEqual(
      expect.objectContaining({
        iterationId: "iteration",
        status: "cancelled",
        actualToolCalls: [expect.objectContaining({ toolName: "create_item" })],
        metadata: expect.objectContaining({
          uncertainWrites: [
            expect.objectContaining({ toolName: "create_item" }),
          ],
        }),
      }),
    );
  },
);
