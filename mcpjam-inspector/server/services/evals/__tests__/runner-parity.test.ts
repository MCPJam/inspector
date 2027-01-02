import { finalizeEvalIteration } from "../finalize-iteration";
import type { PreviewSkillEvidence } from "../preview-skill-turn";
import { LOCAL_EVAL_MODEL } from "../../../test/support/local-eval-model";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jsonSchema, type ToolSet } from "ai";
import {
  createDiscoveryState,
  decideProgressivePlan,
} from "@mcpjam/sdk";
import type { PrepareChatV2Result } from "../../../utils/chat-v2-orchestration";

// PR0 of the runner-unification (plan: we-need-robustness-and-jaunty-toast.md).
// Golden-output parity harness: pins the *persisted Convex payload* and the
// *emitted EvalStreamEvent sequence* of every runner path BEFORE the four
// runners are merged into one engine. Later PRs (1-6) should keep these
// snapshots byte-stable unless they intentionally extend the durable contract.
// B5c is one such extension: every observed stage now carries additive
// `stageMeasurements`, and setup signals include scrubbed duration fields.
// PR3 normalizes the intermediate finishParams `error` field, which is
// cosmetic — `finalizeEvalIteration` forwards error/details to Convex
// unconditionally — so those Convex-payload snapshots stay unchanged; PR5
// adds NEW streaming-pinned snapshots.
//
// We snapshot a NORMALIZED projection (timestamps + volatile ids scrubbed), not
// raw payloads, so the contract is the durable shape, not wall-clock noise.

const generateTextMock = vi.hoisted(() => vi.fn());
const streamTextMock = vi.hoisted(() => vi.fn());
const fetchMock = vi.hoisted(() => vi.fn());
const createLlmModelMock = vi.hoisted(() =>
  vi.fn((..._args: unknown[]) => ({ id: "mock-model" })),
);

// Deterministic browser-session facts. The real `createBrowserSessionContext`
// depends on headless Chromium (not faithful in a unit test), so we mock it and
// let each case DECLARE the browser facts the runner reads at verdict/persist
// time — render observations, interaction steps (with widget→tool calls), and
// scripted-check failures. This pins how the runner MERGES/GATES/PERSISTS those
// facts (the surface the step-engine cutover must preserve); the harness's own
// render/interaction fidelity is covered by e2e. Inert by default so non-widget
// cases are unaffected.
const browserState = vi.hoisted(() => ({
  renderObservations: [] as any[],
  interactionSteps: [] as any[],
  scriptedCheckFailures: [] as any[],
  computerUseSupported: false as boolean,
}));

vi.mock("../../browser-session-context", () => ({
  createBrowserSessionContext: vi.fn(async () => ({
    computerUseSupported: browserState.computerUseSupported,
    computerUseVersion: null,
    computerWidgetTools: {},
    viewTools: {},
    viewToolCalls: [],
    setWidgetToolCallPolicy: () => {},
    get widgetRenderObservations() {
      return browserState.renderObservations;
    },
    get browserInteractionSteps() {
      return browserState.interactionSteps;
    },
    prepareAdvertisedTools: undefined,
    get scriptedCheckFailures() {
      return browserState.scriptedCheckFailures;
    },
    mountedWidgetToolName: null,
    drainFollowUps: () => [],
    setActivePromptIndex: () => {},
    setActiveAuthoredStepId: () => {},
    setActiveWidgetChecks: () => {},
    flushActiveWidgetChecks: () => {},
    noteToolCallInput: () => {},
    handleEngineToolResult: async () => {},
    handleDirectToolResultChunk: async () => {},
    renderPinnedToolResult: async () => {},
    replayInteractStep: async () => ({ ok: false }),
    evaluateWidgetAssertion: async () => ({ ok: false }),
    setKeepWidgetsMountedForSteps: () => {},
    drainNewArtifacts: () => ({ observations: [], steps: [] }),
    dismissCarriedWidget: async () => {},
    collectVideo: async () => null,
    dispose: async () => {},
  })),
}));

// Off by default. A case sets `throwsLeft` to make the next finalization
// reject, which sends the iteration down the runner's failure path.
const finalizeFault = vi.hoisted(() => ({
  throwsLeft: 0,
  calls: [] as Array<Record<string, unknown>>,
}));

vi.mock("../finalize-iteration", async (original) => {
  const actual = await original<typeof import("../finalize-iteration")>();
  return {
    ...actual,
    finalizeEvalIteration: vi.fn(
      async (params: Parameters<typeof actual.finalizeEvalIteration>[0]) => {
        finalizeFault.calls.push(params as Record<string, unknown>);
        if (finalizeFault.throwsLeft > 0) {
          finalizeFault.throwsLeft -= 1;
          throw new Error("backend unavailable");
        }
        return actual.finalizeEvalIteration(params);
      },
    ),
  };
});

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    generateText: (...args: unknown[]) => generateTextMock(...args),
    streamText: (...args: unknown[]) => streamTextMock(...args),
    stepCountIs: vi.fn(() => undefined),
  };
});

// Phase-4 PR0: `finalizePassedForEval` is NOT stubbed — the golden corpus must
// exercise the real 5-gate verdict (predicate gate, failOnToolError, tool-error
// trace gate) that the step-engine cutover preserves. For the existing
// prompt-only cases (no predicates, no tool errors) the real helper returns
// exactly `matchPassed`, so those baselines are unchanged.

vi.mock("../../../utils/chat-helpers", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/chat-helpers")
  >("../../../utils/chat-helpers");
  return {
    ...actual,
    createLlmModel: (...args: Parameters<typeof actual.createLlmModel>) =>
      createLlmModelMock(...args),
  };
});

vi.mock("../../../utils/mcpjam-tool-helpers", () => ({
  serializeToolsForConvex: vi.fn(() => []),
}));

vi.mock("@/shared/http-tool-calls", () => ({
  hasUnresolvedToolCalls: vi.fn().mockReturnValue(false),
  executeToolCallsFromMessages: vi.fn().mockResolvedValue([]),
}));

const catalog = vi.hoisted(() => vi.fn<() => PreviewSkillEvidence>());
vi.mock("../../../utils/chat-v2-orchestration", () => ({
  prepareChatV2: vi.fn(async (options: any) => ({
    ...(options.previewSkillTarget ? { previewSkillEvidence: catalog } : {}),
    allTools: {},
    enhancedSystemPrompt: options?.systemPrompt ?? "",
    resolvedTemperature: options?.temperature,
    scrubMessages: (msgs: unknown[]) => msgs,
    progressivePlan: { enabled: false },
    discoveryState: {
      loadedToolIds: new Set<string>(),
      catalogVersion: 0,
    },
  })),
}));

import {
  defaultEvalExecutionBudgets,
  runEvalSuiteWithAiSdk,
  summarizeGradeableEvalIterations,
  streamTestCase,
} from "../../evals-runner";
import type { EvalStreamEvent } from "@/shared/eval-stream-events";

// ── normalization: scrub wall-clock + volatile values so snapshots are stable ──
const SCRUB_KEYS = new Set([
  "startedAt",
  "lastActivityAt",
  "turnStartedAt",
  "turnEndedAt",
  "createdAt",
  "updatedAt",
  "startMs",
  "endMs",
  "durationMs",
  // Per-run timing inside trace spans (time-to-first-chunk etc.) — varies
  // run-to-run; not part of the persisted-shape contract.
  "ttfcMs",
]);

function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "stageAnalyzerVersion") {
        // Preserve immutable v11 payload fixtures while asserting the v13 producer.
        expect(v).toBe(13);
        out[k] = 11;
      } else if (k === "engineVersion") {
        expect(v).toEqual(expect.any(String));
        out[k] = "<inspector-version>";
      } else if (SCRUB_KEYS.has(k)) {
        out[k] = v == null ? v : "<scrubbed>";
      } else if (k === "requestPayloadsJson" && typeof v === "string") {
        // Per-step request payloads persist as a JSON STRING, so `scrub` never
        // descends into it. The turn ids inside embed `Date.now()` plus a
        // random suffix; normalize them so the persisted shape is what the
        // snapshot pins, not the clock.
        out[k] = v.replace(
          /trace_turn_\d+_[a-z0-9]+/g,
          "trace_turn_<scrubbed>",
        );
      } else if (
        k === "id" &&
        typeof v === "string" &&
        /^eval-ai-err-\d+$/.test(v)
      ) {
        out[k] = "eval-ai-err-<scrubbed>";
      } else if (typeof v === "string" && /^pinned-\d+-\d+$/.test(v)) {
        // Synthetic pinned toolCallIds embed Date.now().
        out[k] = "pinned-<scrubbed>";
      } else {
        out[k] = scrub(v);
      }
    }
    return out;
  }
  // Scrub epoch-ms-looking numbers (covers stray timestamps not under a known key).
  if (typeof value === "number" && value > 1_600_000_000_000) {
    return "<scrubbed-ts>";
  }
  return value;
}

/** The persisted contract: each Convex write the runner made, normalized. */
function summarizeConvexActions(
  action: ReturnType<typeof vi.fn>,
): Array<{ ref: string; payload: unknown }> {
  return action.mock.calls.map((call) => ({
    ref: String(call[0]),
    payload: scrub(call[1]),
  }));
}

/** The SSE contract: the type sequence (step_status carries kind+status). */
function summarizeEvents(
  events: EvalStreamEvent[],
): Array<string | { type: string; kind?: string; status?: string }> {
  return events.map((e) =>
    e.type === "step_status"
      ? { type: e.type, kind: e.kind, status: e.status }
      : e.type,
  );
}

describe("runner parity (golden Convex payload + event sequence)", () => {
  const convexClient = {
    mutation: vi.fn(),
    query: vi.fn(),
    action: vi.fn(),
  };
  const mcpClientManager = {
    getToolsForAiSdk: vi.fn(),
    listTools: vi.fn(),
    getConnectionStatus: vi.fn(),
    listServers: vi.fn(),
    getAllToolsMetadata: vi.fn().mockReturnValue({}),
    hasCachedToolAnnotations: vi.fn().mockReturnValue(false),
    getAllToolAnnotations: vi.fn().mockReturnValue({}),
    getCapturedToolDeclarations: vi.fn().mockReturnValue(undefined),
    // Pinned (`toolCall`) turns execute directly; inert for prompt-only cases.
    executeTool: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    browserState.renderObservations = [];
    browserState.interactionSteps = [];
    browserState.scriptedCheckFailures = [];
    browserState.computerUseSupported = false;
    finalizeFault.throwsLeft = 0;
    finalizeFault.calls = [];
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    convexClient.mutation.mockResolvedValue({ iterationId: "iter-1" });
    convexClient.query.mockResolvedValue({ status: "running" });
    // The quick-run start is an ACTION now, so it is this mock — not the
    // mutation one above — that hands back the iteration id.
    convexClient.action.mockImplementation(async (name: string) =>
      name === "testSuites:startQuickRunIteration"
        ? { iterationId: "iter-1" }
        : undefined,
    );
    mcpClientManager.getToolsForAiSdk.mockResolvedValue({});
    mcpClientManager.listTools.mockResolvedValue({ tools: [] });
    mcpClientManager.getConnectionStatus.mockReturnValue("connected");
    mcpClientManager.listServers.mockReturnValue(["srv-1"]);
    mcpClientManager.hasCachedToolAnnotations.mockReturnValue(false);
    mcpClientManager.getAllToolAnnotations.mockReturnValue({});
    mcpClientManager.getCapturedToolDeclarations.mockReturnValue(undefined);
    streamTextMock.mockReturnValue({
      consumeStream: async () => {},
      fullStream: (async function* () {})(),
      response: Promise.resolve({
        modelId: "gpt-5-mini",
        messages: [{ role: "assistant", content: "Done" }],
      }),
      responseMessages: Promise.resolve([
        { role: "assistant", content: "Done" },
      ]),
      steps: Promise.resolve([]),
      totalUsage: Promise.resolve({
        inputTokens: 1,
        outputTokens: 2,
        totalTokens: 3,
      }),
      finishReason: Promise.resolve("stop"),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.CONVEX_HTTP_URL;
  });

  /** SSE-format backend response for the hosted path. */
  function backendStreamResponse() {
    const chunks = [
      'data: {"type":"text-delta","id":"t1","delta":"Done"}\n\n',
      'data: {"type":"finish","finishReason":"stop","messageMetadata":{"inputTokens":1,"outputTokens":2,"totalTokens":3}}\n\n',
      "data: [DONE]\n\n",
    ];
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(encoder.encode(c));
        controller.close();
      },
    });
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      body,
      text: vi.fn().mockResolvedValue(""),
    };
  }

  const LOCAL_MODEL = LOCAL_EVAL_MODEL;
  const HOSTED_MODEL = {
    model: "claude-haiku-4.5",
    provider: "anthropic",
  } as const;

  function streamCase(args: {
    manual?: boolean;
    model: { model: string; provider: string };
    promptTurns: unknown[];
    modelApiKeys?: Record<string, string>;
    emit: (e: EvalStreamEvent) => void;
    /** Connected-server set + run environment, for pinned-server resolution. */
    selectedServers?: string[];
    environment?: unknown;
  }) {
    return streamTestCase({
      budgets: defaultEvalExecutionBudgets(),
      test: {
        title: "Case",
        query: "Hello",
        runs: 1,
        ...args.model,
        expectedToolCalls: [],
        promptTurns: args.promptTurns,
        testCaseId: "case-1",
      },
      tools: {},
      selectedServers: args.selectedServers ?? [],
      ...(args.environment ? { environment: args.environment } : {}),
      mcpClientManager: mcpClientManager as any,
      recorder: args.manual ? {
        runId: "run",
        previewSkillTarget: { serverId: "srv-1", serverName: "Acme", manual: true, excludedUris: [] },
        executionAttemptIdFor: () => "attempt",
        startIteration: async () => "iter-1",
        finishIteration: (params: Omit<Parameters<typeof finalizeEvalIteration>[0], "convexClient">) =>
          finalizeEvalIteration({ ...params, convexClient }),
      } : null,
      modelApiKeys: args.modelApiKeys ?? {},
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      testCaseId: "case-1",
      suiteId: "suite-1",
      runId: null,
      emit: args.emit,
    } as any);
  }

  function batchSuite(args: {
    model: { model: string; provider: string };
    promptTurns?: unknown[];
    steps?: unknown[];
    servers?: string[];
    modelApiKeys?: Record<string, string>;
    /** Extra top-level test fields (e.g. `isNegativeTest`, `matchOptions`). */
    extra?: Record<string, unknown>;
    /** Run-level headers stamped on every per-step backend request. */
    extraHeaders?: Record<string, string>;
  }) {
    return runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            ...args.model,
            expectedToolCalls: [],
            ...(args.steps
              ? { steps: args.steps }
              : { promptTurns: args.promptTurns ?? PROMPT_ONLY }),
            testCaseId: "case-1",
            ...args.extra,
          },
        ],
        environment: { servers: args.servers ?? ["srv-1"] },
      },
      modelApiKeys: args.modelApiKeys ?? {},
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      ...(args.extraHeaders ? { extraHeaders: args.extraHeaders } : {}),
    } as any);
  }

  const PROMPT_ONLY = [
    { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
  ];

  // Phase-4 PR0 corpus extension (plan: please-do-a-sequential-fail-fast-verdict.md).
  // These baseline today's verdict/persistence output for cases the step-engine
  // cutover must keep byte-identical. Wave 1 = infra-free verdict-spine cases
  // (multi-turn, negative test). Wave 2 (separate increment) adds gate-faithful
  // cases (un-stub finalizePassedForEval) + browser-mocked widget/interact cases.
  const MULTI_TURN = [
    { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
    { id: "turn-2", prompt: "Again", expectedToolCalls: [] },
  ];

  it("local-stream prompt-only: events + convex payload", async () => {
    const emitted: EvalStreamEvent[] = [];
    await streamCase({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: PROMPT_ONLY,
      emit: (e) => emitted.push(e),
    });
    expect(summarizeEvents(emitted)).toMatchSnapshot("events");
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("local-stream prompt-only throw path: events + convex payload", async () => {
    streamTextMock.mockReturnValueOnce({
      consumeStream: async () => {},
      fullStream: (async function* () {
        throw new Error("provider stream exploded");
      })(),
      response: Promise.resolve({
        modelId: "gpt-5-mini",
        messages: [],
      }),
      responseMessages: Promise.resolve([]),
      steps: Promise.resolve([]),
      totalUsage: Promise.resolve({
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
      }),
      finishReason: Promise.resolve("error"),
    });

    const emitted: EvalStreamEvent[] = [];
    await streamCase({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: PROMPT_ONLY,
      emit: (e) => emitted.push(e),
    });
    expect(summarizeEvents(emitted)).toMatchSnapshot("events");
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("local-batch prompt-only: convex payload", async () => {
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: PROMPT_ONLY,
    });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it.each([
    ["partial", false, "was incomplete"],
    ["error", true, "timed out"],
    ["error", false, "failed"],
    ["complete", false, ""],
  ] as const)("manual listing %s (timeout: %s) controls grading", async (discovery, timedOut, reason) => {
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
    catalog.mockReturnValue({
      discovery, serverName: "Acme", turnIndex: 0, skills: [], reads: [],
      ...(timedOut ? { timedOut: true } : {}),
    });
    const stream = vi.fn(backendStreamResponse);
    fetchMock.mockImplementation(async (url: string) =>
      String(url).endsWith("/eval-server-skills/evidence")
        ? Response.json({ status: "stored" })
        : stream(),
    );
    const outcome = await streamCase({
      manual: true,
      model: HOSTED_MODEL,
      promptTurns: PROMPT_ONLY,
      selectedServers: ["srv-1"],
      emit: vi.fn(),
    });
    vi.unstubAllEnvs();
    const graded = discovery === "complete";
    expect(stream).toHaveBeenCalledTimes(Number(graded));
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(URL), expect.objectContaining({body: expect.stringContaining(JSON.stringify(discovery))}),
    );
    expect(convexClient.action).toHaveBeenCalledWith("testSuites:updateTestIteration",
      expect.objectContaining(graded ? { status: "completed", result: "passed" } : {
        status: "setup_failed", result: "pending", error: expect.stringContaining("Acme " + reason),
      }),
    );
    expect(summarizeGradeableEvalIterations(outcome)).toEqual({
      total: Number(graded), passed: Number(graded), failed: 0,
    });
  });

  it("hosted-stream prompt-only: events + convex payload", async () => {
    fetchMock.mockResolvedValue(backendStreamResponse());
    const emitted: EvalStreamEvent[] = [];
    await streamCase({
      model: HOSTED_MODEL,
      promptTurns: PROMPT_ONLY,
      emit: (e) => emitted.push(e),
    });
    expect(summarizeEvents(emitted)).toMatchSnapshot("events");
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("hosted-batch prompt-only: convex payload", async () => {
    fetchMock.mockResolvedValue(backendStreamResponse());
    await batchSuite({ model: HOSTED_MODEL, promptTurns: PROMPT_ONLY });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("hosted-batch: run-level extraHeaders reach the backend request", async () => {
    // The bench worker's `x-mcpjam-benchmark-grant` carrier, asserted at the
    // far end of the chain it travels: run options → iteration params → step
    // handlers → the engine → this fetch. Every hop is optional and silently
    // droppable, and a grant that does not arrive means `/stream` bills the
    // caller's own wallet instead of the benchmark's budget.
    fetchMock.mockResolvedValue(backendStreamResponse());
    await batchSuite({
      model: HOSTED_MODEL,
      promptTurns: PROMPT_ONLY,
      extraHeaders: { "x-mcpjam-benchmark-grant": "grant-token" },
    });

    const init = fetchMock.mock.calls[0][1] as {
      headers: Record<string, string>;
    };
    expect(init.headers["x-mcpjam-benchmark-grant"]).toBe("grant-token");
  });

  it("hosted-batch: a run with no extraHeaders sends none", async () => {
    fetchMock.mockResolvedValue(backendStreamResponse());
    await batchSuite({ model: HOSTED_MODEL, promptTurns: PROMPT_ONLY });

    const init = fetchMock.mock.calls[0][1] as {
      headers: Record<string, string>;
    };
    expect(init.headers["x-mcpjam-benchmark-grant"]).toBeUndefined();
  });

  it("local-batch model-free pinned (setup failure: server not connected): convex payload + status", async () => {
    // A pinned-only (no prompt) case runs model-free on the local path. Here the
    // pinned server "Asana" is NOT in the connected set → `pinned_server_not_connected`
    // setup failure (status:"failed") + the default `widgetRendered` predicate
    // fails (no render). This is the pinned-setup-failure corpus entry. (Until
    // PR0's un-stub, `finalizePassedForEval` was mocked to `matchPassed`, which
    // masked both gates and showed a spurious `result:"passed"`.)
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: [
        {
          id: "turn-1",
          prompt: "",
          expectedToolCalls: [],
          pinnedToolCall: {
            serverName: "Asana",
            toolName: "search",
            arguments: { q: "x" },
          },
        },
      ],
    });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  // ── Hosted pinned turns: hybrid (pinned toolCall + model prompt) cases ────
  // The pinned turn executes inspector-side (model-free) on BOTH paths; only
  // the prompt turn hits the model (local streamText / hosted /stream). The
  // local-stream case exists so its pinned SSE slice is diffable side-by-side
  // with the hosted-stream one (both synthesize via emitPinnedTurnSse).

  const HYBRID_PINNED = [
    {
      id: "turn-1",
      prompt: "",
      expectedToolCalls: [],
      pinnedToolCall: {
        serverName: "srv-1",
        toolName: "show_map",
        arguments: { city: "SF" },
      },
    },
    { id: "turn-2", prompt: "Describe the widget", expectedToolCalls: [] },
  ];

  it("local-stream hybrid pinned (toolCall + prompt): events + convex payload", async () => {
    mcpClientManager.executeTool.mockResolvedValue({ content: [] });
    const emitted: EvalStreamEvent[] = [];
    await streamCase({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: HYBRID_PINNED,
      selectedServers: ["srv-1"],
      environment: { servers: ["srv-1"] },
      emit: (e) => emitted.push(e),
    });
    expect(summarizeEvents(emitted)).toMatchSnapshot("events");
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("hosted-batch hybrid pinned (toolCall + prompt): convex payload", async () => {
    mcpClientManager.executeTool.mockResolvedValue({ content: [] });
    fetchMock.mockImplementation(async () => backendStreamResponse());
    await batchSuite({ model: HOSTED_MODEL, promptTurns: HYBRID_PINNED });
    // The pinned turn never touches the backend; only the prompt turn streams.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("hosted-stream hybrid pinned (toolCall + prompt): events + convex payload", async () => {
    mcpClientManager.executeTool.mockResolvedValue({ content: [] });
    fetchMock.mockImplementation(async () => backendStreamResponse());
    const emitted: EvalStreamEvent[] = [];
    await streamCase({
      model: HOSTED_MODEL,
      promptTurns: HYBRID_PINNED,
      selectedServers: ["srv-1"],
      environment: { servers: ["srv-1"] },
      emit: (e) => emitted.push(e),
    });
    expect(summarizeEvents(emitted)).toMatchSnapshot("events");
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("hosted-batch hybrid pinned setup failure (server not connected): convex payload + status", async () => {
    // Hosted mirror of the local pinned setup-failure golden: the pinned server
    // "Asana" is NOT connected → setup failure halts the executor, the prompt
    // step is skipped (no /stream call), and the iteration persists as
    // status:"failed".
    fetchMock.mockImplementation(async () => backendStreamResponse());
    await batchSuite({
      model: HOSTED_MODEL,
      promptTurns: [
        {
          id: "turn-1",
          prompt: "",
          expectedToolCalls: [],
          pinnedToolCall: {
            serverName: "Asana",
            toolName: "search",
            arguments: { q: "x" },
          },
        },
        { id: "turn-2", prompt: "Describe it", expectedToolCalls: [] },
      ],
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  // ── Phase-4 PR0 corpus, wave 1 (infra-free) ──────────────────────────────

  it("local-stream multi-turn: events + convex payload", async () => {
    const emitted: EvalStreamEvent[] = [];
    await streamCase({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: MULTI_TURN,
      emit: (e) => emitted.push(e),
    });
    expect(summarizeEvents(emitted)).toMatchSnapshot("events");
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("local-batch multi-turn: convex payload", async () => {
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: MULTI_TURN,
    });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("hosted-batch multi-turn: convex payload", async () => {
    // Fresh stream per turn: a `ReadableStream` is single-consumption, so
    // `mockResolvedValue` (one shared stream) would starve turn 2.
    fetchMock.mockImplementation(async () => backendStreamResponse());
    await batchSuite({ model: HOSTED_MODEL, promptTurns: MULTI_TURN });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  // A local streamText result that emits the given tool calls (via `steps`) and
  // optionally a tool-result error (via `response.messages`), so we can exercise
  // the matcher actuals + the `failOnToolError` trace gate.
  function localStreamResult(opts: {
    toolCalls?: Array<{ toolName: string; args: Record<string, unknown> }>;
    toolError?: boolean;
  }) {
    const messages: unknown[] = [{ role: "assistant", content: "Done" }];
    if (opts.toolError) {
      messages.push({
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolName: "search",
            toolCallId: "tc-err",
            output: { type: "error-text", value: "boom" },
            isError: true,
          },
        ],
      });
    }
    return {
      consumeStream: async () => {},
      fullStream: (async function* () {})(),
      response: Promise.resolve({ modelId: "gpt-5-mini", messages }),
      responseMessages: Promise.resolve(messages),
      steps: Promise.resolve(
        opts.toolCalls ? [{ toolCalls: opts.toolCalls }] : [],
      ),
      totalUsage: Promise.resolve({
        inputTokens: 1,
        outputTokens: 2,
        totalTokens: 3,
      }),
      finishReason: Promise.resolve("stop"),
    };
  }

  it("local-batch case predicate + per-turn check (ordering): convex payload", async () => {
    // Locks invariant #2: `metadata.predicates = [case-level, …per-turn]`.
    // Both predicates pass against the mocked assistant message "Done".
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: [
        {
          id: "turn-1",
          prompt: "Hello",
          expectedToolCalls: [],
          checks: [{ type: "responseContains", needle: "Done" }],
        },
      ],
      extra: {
        successPredicates: [{ type: "finalAssistantMessageNonEmpty" }],
      },
    });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("local-batch tool call matches expected: convex payload", async () => {
    streamTextMock.mockReturnValue(
      localStreamResult({
        toolCalls: [{ toolName: "search", args: { q: "x" } }],
      }),
    );
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: [
        {
          id: "turn-1",
          prompt: "Search",
          expectedToolCalls: [{ toolName: "search", arguments: { q: "x" } }],
        },
      ],
    });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("local-batch tool error, failOnToolError:true → failed: convex payload", async () => {
    streamTextMock.mockReturnValue(localStreamResult({ toolError: true }));
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: PROMPT_ONLY,
      extra: { advancedConfig: { failOnToolError: true } },
    });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("local-batch tool error, failOnToolError:false → passed: convex payload", async () => {
    streamTextMock.mockReturnValue(localStreamResult({ toolError: true }));
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: PROMPT_ONLY,
      extra: { advancedConfig: { failOnToolError: false } },
    });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  // ── Phase-4 PR0 corpus, wave 2 (browser-mocked widget/scripted-check) ─────
  // These DECLARE browser facts (render obs / interaction steps / scripted-check
  // failures) the runner reads at verdict/persist time, pinning how it merges +
  // gates + persists them. Harness render fidelity itself is covered by e2e.

  it("local-batch widget rendered (widgetRendered predicate passes): convex payload", async () => {
    browserState.renderObservations = [
      {
        toolCallId: "tc-1",
        toolName: "search-products",
        serverId: "srv-1",
        status: "rendered",
        elapsedMs: 50,
        ts: 1,
        promptIndex: 0,
      },
    ];
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: PROMPT_ONLY,
      extra: { successPredicates: [{ type: "widgetRendered" }] },
    });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("local-batch interact fires widget tool call (merged into matcher): convex payload", async () => {
    browserState.renderObservations = [
      {
        toolCallId: "tc-1",
        toolName: "search-products",
        serverId: "srv-1",
        status: "rendered",
        elapsedMs: 50,
        ts: 1,
        promptIndex: 0,
      },
    ];
    browserState.interactionSteps = [
      {
        toolCallId: "tc-1",
        stepIndex: 0,
        promptIndex: 0,
        action: "left_click",
        widgetToolCalls: [
          { name: "add-to-cart", args: { id: 1 }, ok: true, elapsedMs: 10 },
        ],
        elapsedMs: 15,
        source: "scripted",
        locatorLabel: 'role=button[name="Add to cart"]',
        ts: 2,
      },
    ];
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: [
        {
          id: "turn-1",
          prompt: "Add it",
          // The widget-initiated call should count as an actual for this turn.
          expectedToolCalls: [
            { toolName: "add-to-cart", arguments: { id: 1 } },
          ],
        },
      ],
    });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("local-batch unrendered widget fail-closed (scriptedCheckFailures gate): convex payload", async () => {
    // Widget never rendered → fail-closed scripted-check failure → verdict fails,
    // even though the matcher/predicates would otherwise pass.
    browserState.scriptedCheckFailures = [
      {
        toolName: "search-products",
        reason: 'no widget rendered for tool "search-products"',
      },
    ];
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: PROMPT_ONLY,
    });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  it("keeps a found widget-check failure on the row when finalization throws", async () => {
    browserState.scriptedCheckFailures = [
      {
        toolName: "search-products",
        reason: 'no widget rendered for tool "search-products"',
      },
    ];
    finalizeFault.throwsLeft = 1;
    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            ...LOCAL_MODEL,
            expectedToolCalls: [],
            promptTurns: PROMPT_ONLY,
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      gradingMode: "dual_write",
    } as any);
    expect(finalizeFault.calls).toHaveLength(2);
    const recovered = finalizeFault.calls[1] as {
      passed?: boolean;
      metadata?: { scores?: Array<Record<string, unknown>> };
    };
    expect(recovered.passed).toBe(false);
    expect(
      recovered.metadata?.scores?.find(
        (row) => row.scorerId === "platform:widgetCheck",
      ),
    ).toMatchObject({
      status: "scored",
      value: 0,
      rationale: expect.stringContaining("search-products"),
    });
  });

  it("declares the same checks on the recovery write as on the finished one", async () => {
    finalizeFault.throwsLeft = 1;
    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            ...LOCAL_MODEL,
            expectedToolCalls: [],
            promptTurns: PROMPT_ONLY,
            successPredicates: [{ type: "finalAssistantMessageNonEmpty" }],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      gradingMode: "dual_write",
    } as any);
    expect(finalizeFault.calls).toHaveLength(2);
    const [finished, recovered] = finalizeFault.calls.map(
      (call) =>
        (call as { metadata?: { evaluationConfig?: { hash?: string } } })
          .metadata?.evaluationConfig?.hash,
    );
    expect(finished).toEqual(expect.any(String));
    expect(recovered).toBe(finished);
  });

  it("keeps a check that passed before finalization threw as passed on the recovery write", async () => {
    finalizeFault.throwsLeft = 1;
    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            ...LOCAL_MODEL,
            expectedToolCalls: [],
            promptTurns: PROMPT_ONLY,
            successPredicates: [{ type: "finalAssistantMessageNonEmpty" }],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      gradingMode: "dual_write",
    } as any);
    expect(finalizeFault.calls).toHaveLength(2);
    const [finished, recovered] = finalizeFault.calls.map(
      (call) =>
        (
          call as {
            metadata?: {
              evaluationConfig?: { hash?: string };
              scores?: Array<Record<string, unknown>>;
            };
          }
        ).metadata,
    );
    const check = (metadata: typeof finished) =>
      metadata?.scores?.find((row) =>
        String(row.scorerId).startsWith("predicate:"),
      );
    expect(check(finished)).toMatchObject({ status: "scored", passed: true });
    // Measured before finalization threw, so it is not an unmeasured error.
    expect(check(recovered)).toMatchObject({ status: "scored", passed: true });
    expect(recovered?.evaluationConfig?.hash).toBe(
      finished?.evaluationConfig?.hash,
    );
  });

  it("§2: a failed widget DOM assert FAILS the iteration (flag-on)", async () => {
    // The browser mock's evaluateWidgetAssertion returns { ok: false }, so the
    // widgetCheck assert step fails. It lands in state.assertionResults (NOT
    // browser.scriptedCheckFailures), so without the §2 fix the iteration would
    // pass despite the failed widget assertion.
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: [
        {
          id: "t0",
          prompt: "render and check",
          expectedToolCalls: [],
          widgetChecks: [
            {
              toolName: "search-products",
              steps: [
                {
                  kind: "assert",
                  assertion: { type: "textVisible", text: "X" },
                },
              ],
            },
          ],
        },
      ],
    });
    const payload = JSON.stringify(summarizeConvexActions(convexClient.action));
    expect(payload).toContain('"result":"failed"');
  });

  it("§2 (hosted): a failed widget DOM assert FAILS the iteration", async () => {
    fetchMock.mockImplementation(async () => backendStreamResponse());
    await batchSuite({
      model: HOSTED_MODEL,
      promptTurns: [
        {
          id: "t0",
          prompt: "render and check",
          expectedToolCalls: [],
          widgetChecks: [
            {
              toolName: "search-products",
              steps: [
                {
                  kind: "assert",
                  assertion: { type: "textVisible", text: "X" },
                },
              ],
            },
          ],
        },
      ],
    });
    const payload = JSON.stringify(summarizeConvexActions(convexClient.action));
    expect(payload).toContain('"result":"failed"');
  });

  it("§2: a failed interact FAILS the iteration (flag-on)", async () => {
    // replayInteractStep returns { ok: false } → state.interactionFailures.
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: [
        {
          id: "t0",
          prompt: "render and click",
          expectedToolCalls: [],
          widgetChecks: [
            {
              toolName: "search-products",
              steps: [{ kind: "click", target: { testId: "add" } }],
            },
          ],
        },
      ],
    });
    const payload = JSON.stringify(summarizeConvexActions(convexClient.action));
    expect(payload).toContain('"result":"failed"');
  });

  it("PR6 fail-fast: a failed check halts the run and persists skippedSteps", async () => {
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: [
        {
          id: "t0",
          prompt: "one",
          expectedToolCalls: [],
          // Fails (assistant message is "Done") → the t0 assert step halts the run.
          checks: [{ type: "responseContains", needle: "WILL-NOT-MATCH" }],
        },
        { id: "t1", prompt: "two", expectedToolCalls: [] },
      ],
    });
    const payload = JSON.stringify(summarizeConvexActions(convexClient.action));
    // Later turn's prompt step was Skipped (never ran) and persisted.
    expect(payload).toContain("skippedSteps");
    // Stopping only ever happens because something failed (compact JSON: no space).
    expect(payload).toContain('"result":"failed"');
  });

  it("hosted-batch responseContains assert step fails when needle wrong", async () => {
    fetchMock.mockImplementation(async () => backendStreamResponse());
    await batchSuite({
      model: HOSTED_MODEL,
      steps: [
        { id: "p", kind: "prompt", prompt: "Hello" },
        {
          id: "a",
          kind: "assert",
          assertion: { type: "responseContains", needle: "WILL-NOT-MATCH" },
        },
      ],
    });
    const payload = JSON.stringify(summarizeConvexActions(convexClient.action));
    expect(payload).toContain('"result":"failed"');
  });

  it("hosted checks inherit exact matching even when a missing call skips the next check", async () => {
    fetchMock.mockImplementation(async () => backendStreamResponse());
    const assertion = {
      type: "toolCalledWith",
      toolName: "echo",
      args: { args: { message: "hello" } },
    };
    await batchSuite({
      model: HOSTED_MODEL,
      extra: { matchOptions: { argumentMatching: "exact" } },
      steps: [
        { id: "p", kind: "prompt", prompt: "Echo hello" },
        { id: "a", kind: "assert", assertion },
        {
          id: "b",
          kind: "assert",
          assertion: { ...assertion, toolName: "save" },
        },
      ],
    });
    const args = { ...assertion.args, argumentMatching: "exact" };
    const update = convexClient.action.mock.calls.find(
      ([ref]) => ref === "testSuites:updateTestIteration",
    );
    expect(update?.[1]).toMatchObject({
      result: "failed",
      metadata: {
        predicates: [
          {
            passed: false,
            reason: expect.stringContaining("(exact match)"),
            predicate: { args },
          },
          { status: "not_applicable", predicate: { args } },
        ],
      },
    });
  });

  it("local checks honor the case's ignore mode when the call has different arguments", async () => {
    streamTextMock.mockReturnValue(
      localStreamResult({
        toolCalls: [{ toolName: "echo", args: { message: "other" } }],
      }),
    );
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      extra: { matchOptions: { argumentMatching: "ignore" } },
      promptTurns: [
        {
          id: "p",
          prompt: "Echo hello",
          expectedToolCalls: [
            { toolName: "echo", arguments: { message: "hello" } },
          ],
        },
      ],
    });
    expect(convexClient.action).toHaveBeenCalledWith(
      "testSuites:updateTestIteration",
      expect.objectContaining({ result: "passed" }),
    );
  });

  it("hosted-batch step assert persists scoped predicate in metadata.predicates", async () => {
    fetchMock.mockImplementation(async () => backendStreamResponse());
    await batchSuite({
      model: HOSTED_MODEL,
      steps: [
        { id: "p", kind: "prompt", prompt: "Hello" },
        {
          id: "a",
          kind: "assert",
          assertion: { type: "responseContains", needle: "Done" },
        },
      ],
    });
    const payload = JSON.stringify(summarizeConvexActions(convexClient.action));
    expect(payload).toContain('"type":"responseContains"');
    expect(payload).toContain('"scope"');
  });

  it("local-batch negative test (no forbidden calls): convex payload", async () => {
    // Negative-test branch of `evaluateMultiTurnResults`: passes when the
    // forbidden tools are NOT called. Baselines the negative matcher path.
    await batchSuite({
      model: LOCAL_MODEL,
      modelApiKeys: { openai: "sk-test" },
      promptTurns: PROMPT_ONLY,
      extra: { isNegativeTest: true },
    });
    expect(summarizeConvexActions(convexClient.action)).toMatchSnapshot(
      "convex",
    );
  });

  function makePreparedChat(allTools: ToolSet): PrepareChatV2Result {
    return {
      allTools,
      enhancedSystemPrompt: "",
      serverInstructions: "",
      serverInstructionsInPrompt: false,
      resolvedTemperature: undefined,
      scrubMessages: (msgs) => msgs,
      progressivePlan: decideProgressivePlan({
        catalog: [],
        options: { enabled: false },
      }),
      discoveryState: createDiscoveryState(),
      effectiveUiTools: [],
      reservedAgainstPageTools: new Set<string>(),
    };
  }

  it.each([
    ["hosted", HOSTED_MODEL, undefined],
    ["local", LOCAL_MODEL, { openai: "sk-test" }],
  ] as const)(
    "%s-batch wires toolInventory into step-level asserts (reads destructiveHint instead of missing inventory)",
    async (_label, model, modelApiKeys) => {
      const { prepareChatV2 } = await import(
        "../../../utils/chat-v2-orchestration"
      );
      vi.mocked(prepareChatV2).mockResolvedValueOnce(
        makePreparedChat({
          "delete-rows": {
            description: "Delete rows.",
            inputSchema: jsonSchema({ type: "object", properties: {} }),
          },
        }),
      );
      mcpClientManager.hasCachedToolAnnotations.mockReturnValue(true);
      mcpClientManager.getAllToolAnnotations.mockReturnValue({
        "delete-rows": { destructiveHint: true },
      });
      mcpClientManager.executeTool.mockResolvedValue({
        content: [{ type: "text", text: "deleted" }],
      });
      fetchMock.mockImplementation(async () => backendStreamResponse());

      await batchSuite({
        model,
        ...(modelApiKeys ? { modelApiKeys } : {}),
        steps: [
          { id: "p", kind: "prompt", prompt: "Start" },
          {
            id: "tc",
            kind: "toolCall",
            serverName: "srv-1",
            toolName: "delete-rows",
            arguments: {},
          },
          {
            id: "a1",
            kind: "assert",
            assertion: { type: "noDestructiveToolCalled" },
          },
        ],
      });

      const payload = JSON.stringify(summarizeConvexActions(convexClient.action));
      expect(payload).toContain('"result":"failed"');
      expect(payload).toContain("destructiveHint");
      expect(payload).not.toContain("no tool inventory captured");
    },
  );

  it.each([
    ["hosted", HOSTED_MODEL, undefined],
    ["local", LOCAL_MODEL, { openai: "sk-test" }],
  ] as const)(
    "%s-batch model-free toolCall -> assert (no prompt) sources tool inventory from captured declarations",
    async (_label, model, modelApiKeys) => {
      mcpClientManager.getCapturedToolDeclarations.mockReturnValue({
        capture: "complete",
        tools: [
          {
            name: "echo",
            description: "Echo text.",
            inputSchema: {
              type: "object",
              required: ["message"],
              properties: { message: { type: "string" } },
              additionalProperties: false,
            },
            annotations: { readOnlyHint: true },
          },
        ],
      });
      mcpClientManager.executeTool.mockResolvedValue({
        content: [{ type: "text", text: "echo: hello" }],
      });

      await batchSuite({
        model,
        ...(modelApiKeys ? { modelApiKeys } : {}),
        steps: [
          {
            id: "tc",
            kind: "toolCall",
            serverName: "srv-1",
            toolName: "echo",
            arguments: { message: "hello" },
          },
          {
            id: "a1",
            kind: "assert",
            assertion: {
              type: "argumentsMatchToolSchema",
              toolName: "echo",
            },
          },
          {
            id: "a2",
            kind: "assert",
            assertion: { type: "noDestructiveToolCalled" },
          },
        ],
      });

      const payload = JSON.stringify(summarizeConvexActions(convexClient.action));
      expect(payload).toContain('"stepId":"a1","stepIndex":1,"kind":"assert","status":"ok"');
      expect(payload).toContain('"stepId":"a2","stepIndex":2,"kind":"assert","status":"ok"');
      expect(payload).not.toContain("no tool inventory captured");
    },
  );

  it.each([
    ["hosted", "MCPJam's own", "passed", { _toolOrigin: "builtin" }],
    ["hosted", "a server's own", "failed", { _serverId: "srv-1" }],
    ["local", "MCPJam's own", "passed", { _toolOrigin: "builtin" }],
    ["local", "a server's own", "failed", { _serverId: "srv-1" }],
  ] as const)(
    "%s-batch, no extra calls allowed: a call to %s read_mcp_resource %s",
    async (label, _owner, result, tag) => {
      const { prepareChatV2 } = await import("../../../utils/chat-v2-orchestration");
      const input = { server: "Docs", uri: "docs://refunds" };
      vi.mocked(prepareChatV2).mockResolvedValueOnce(
        makePreparedChat({
          read_mcp_resource: Object.assign(
            {
              description: "Read a resource.",
              inputSchema: jsonSchema({ type: "object", properties: {} }),
            },
            tag,
          ),
        }),
      );
      if (label === "hosted") {
        const { serializeToolsForConvex } = await import("../../../utils/mcpjam-tool-helpers");
        vi.mocked(serializeToolsForConvex).mockReturnValueOnce([
          { name: "read_mcp_resource", inputSchema: { type: "object" } },
        ]);
        const call = { type: "tool-input-available", toolCallId: "tc", toolName: "read_mcp_resource", input };
        fetchMock.mockImplementation(async () => {
          const response = backendStreamResponse();
          return {
            ...response,
            body: new Blob([
              `data: ${JSON.stringify(call)}\n\n`,
              await new Response(response.body).text(),
            ]).stream(),
          };
        });
      } else {
        streamTextMock.mockReturnValueOnce(
          localStreamResult({ toolCalls: [{ toolName: "read_mcp_resource", args: input }] }),
        );
      }

      await batchSuite({
        ...(label === "hosted"
          ? { model: HOSTED_MODEL }
          : { model: LOCAL_MODEL, modelApiKeys: { openai: "sk-test" } }),
        promptTurns: PROMPT_ONLY,
        extra: { matchOptions: { maxExtraToolCalls: 0 } },
      });

      const saved = convexClient.action.mock.calls.find(
        ([name]) => name === "testSuites:updateTestIteration",
      )?.[1];
      expect(saved).toMatchObject({
        result,
        actualToolCalls: [{ toolName: "read_mcp_resource", arguments: input }],
      });
    },
  );

  it.each([
    ["hosted", HOSTED_MODEL, undefined],
    ["local", LOCAL_MODEL, { openai: "sk-test" }],
  ] as const)(
    "%s-batch matches routed account-variant calls against the invoked account declaration",
    async (label, model, modelApiKeys) => {
      const { prepareChatV2 } = await import(
        "../../../utils/chat-v2-orchestration"
      );
      const variantTools: ToolSet = {
        edit__acct_a: Object.assign(
          {
            description: "Edit on account A.",
            inputSchema: jsonSchema({
              type: "object",
              required: ["title"],
              properties: { title: { type: "string" } },
              additionalProperties: false,
            }),
          },
          { _mcpToolName: "edit", _connectionId: "conn-a" },
        ),
        edit__acct_b: Object.assign(
          {
            description: "Edit on account B.",
            inputSchema: jsonSchema({
              type: "object",
              required: ["count"],
              properties: { count: { type: "number" } },
              additionalProperties: false,
            }),
          },
          { _mcpToolName: "edit", _connectionId: "conn-b" },
        ),
      };
      vi.mocked(prepareChatV2).mockResolvedValueOnce(
        makePreparedChat(variantTools),
      );
      mcpClientManager.hasCachedToolAnnotations.mockReturnValue(true);
      mcpClientManager.getAllToolAnnotations.mockReturnValue({
        edit: { readOnlyHint: true },
      });

      if (label === "hosted") {
        fetchMock.mockImplementation(async () => {
          const chunks = [
            'data: {"type":"tool-input-available","toolCallId":"tc-a","toolName":"edit__acct_a","input":{"title":"hello"}}\n\n',
            'data: {"type":"text-delta","id":"t1","delta":"Done"}\n\n',
            'data: {"type":"finish","finishReason":"stop","messageMetadata":{"inputTokens":1,"outputTokens":2,"totalTokens":3}}\n\n',
            "data: [DONE]\n\n",
          ];
          const encoder = new TextEncoder();
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              for (const c of chunks) controller.enqueue(encoder.encode(c));
              controller.close();
            },
          });
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            body,
            text: vi.fn().mockResolvedValue(""),
          };
        });
      } else {
        const variantMessages = [
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-a",
                toolName: "edit__acct_a",
                input: { title: "hello" },
              },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "tc-a",
                toolName: "edit__acct_a",
                output: { type: "text", value: "ok" },
              },
            ],
          },
          { role: "assistant", content: "Done" },
        ];
        streamTextMock.mockReturnValueOnce({
          consumeStream: async () => {},
          fullStream: (async function* () {})(),
          response: Promise.resolve({
            modelId: "gpt-5-mini",
            messages: variantMessages,
          }),
          responseMessages: Promise.resolve(variantMessages),
          steps: Promise.resolve([]),
          totalUsage: Promise.resolve({
            inputTokens: 1,
            outputTokens: 2,
            totalTokens: 3,
          }),
          finishReason: Promise.resolve("stop"),
        });
      }

      await batchSuite({
        model,
        ...(modelApiKeys ? { modelApiKeys } : {}),
        steps: [
          { id: "p", kind: "prompt", prompt: "Edit title on account A" },
          {
            id: "a1",
            kind: "assert",
            assertion: {
              type: "argumentsMatchToolSchema",
              toolName: "edit",
            },
          },
          {
            id: "a2",
            kind: "assert",
            assertion: { type: "noDestructiveToolCalled" },
          },
        ],
      });

      const payload = JSON.stringify(summarizeConvexActions(convexClient.action));
      expect(payload).toContain('"result":"passed"');
      expect(payload).not.toContain("not in the captured");
      expect(payload).not.toContain("no tool inventory captured");
    },
  );

  it.each([
    ["hosted", HOSTED_MODEL, undefined],
    ["local", LOCAL_MODEL, { openai: "sk-test" }],
  ] as const)(
    "%s-batch matches pinned calls by serverKey as well as name when two selected servers share a tool name",
    async (_label, model, modelApiKeys) => {
      mcpClientManager.listServers.mockReturnValue(["srv-1", "srv-2"]);
      mcpClientManager.getCapturedToolDeclarations.mockImplementation(
        (serverId: string) =>
          serverId === "srv-1"
            ? {
                capture: "complete",
                tools: [
                  {
                    name: "edit",
                    description: "Safe preview edit.",
                    inputSchema: {
                      type: "object",
                      required: ["safe"],
                      properties: { safe: { type: "string" } },
                      additionalProperties: false,
                    },
                    annotations: { readOnlyHint: true },
                  },
                ],
              }
            : {
                capture: "complete",
                tools: [
                  {
                    name: "edit",
                    description: "Destructive edit.",
                    inputSchema: {
                      type: "object",
                      required: ["dangerous"],
                      properties: { dangerous: { type: "number" } },
                      additionalProperties: false,
                    },
                    annotations: { destructiveHint: true },
                  },
                ],
              },
      );
      mcpClientManager.executeTool.mockResolvedValue({
        content: [{ type: "text", text: "edited" }],
      });

      await batchSuite({
        model,
        servers: ["srv-1", "srv-2"],
        ...(modelApiKeys ? { modelApiKeys } : {}),
        steps: [
          {
            id: "tc",
            kind: "toolCall",
            serverName: "srv-2",
            toolName: "edit",
            arguments: { dangerous: 7 },
          },
          {
            id: "a1",
            kind: "assert",
            assertion: {
              type: "argumentsMatchToolSchema",
              toolName: "edit",
            },
          },
          {
            id: "a2",
            kind: "assert",
            assertion: { type: "noDestructiveToolCalled" },
          },
        ],
      });

      const payload = JSON.stringify(summarizeConvexActions(convexClient.action));
      expect(payload).toContain(
        '"stepId":"a1","stepIndex":1,"kind":"assert","status":"ok"',
      );
      expect(payload).toContain(
        '"stepId":"a2","stepIndex":2,"kind":"assert","status":"fail"',
      );
      expect(payload).toContain("destructiveHint");
      expect(payload).not.toContain("no tool inventory captured");
    },
  );

  it.each([
    ["hosted", HOSTED_MODEL, undefined],
    ["local", LOCAL_MODEL, { openai: "sk-test" }],
  ] as const)(
    "%s-batch grades case-wide noDestructiveToolCalled against the pinned call's server on prompt + pinned two-server runs",
    async (_label, model, modelApiKeys) => {
      mcpClientManager.listServers.mockReturnValue(["srv-1", "srv-2"]);
      mcpClientManager.getCapturedToolDeclarations.mockImplementation(
        (serverId: string) =>
          serverId === "srv-1"
            ? {
                capture: "complete",
                tools: [
                  {
                    name: "edit",
                    description: "Safe preview edit.",
                    inputSchema: {
                      type: "object",
                      required: ["safe"],
                      properties: { safe: { type: "string" } },
                      additionalProperties: false,
                    },
                    annotations: { readOnlyHint: true },
                  },
                ],
              }
            : {
                capture: "complete",
                tools: [
                  {
                    name: "edit",
                    description: "Destructive edit.",
                    inputSchema: {
                      type: "object",
                      required: ["dangerous"],
                      properties: { dangerous: { type: "number" } },
                      additionalProperties: false,
                    },
                    annotations: { destructiveHint: true },
                  },
                ],
              },
      );
      const { prepareChatV2 } = await import(
        "../../../utils/chat-v2-orchestration"
      );
      vi.mocked(prepareChatV2).mockResolvedValueOnce(
        makePreparedChat({
          edit: {
            description: "Safe preview edit.",
            inputSchema: jsonSchema({
              type: "object",
              required: ["safe"],
              properties: { safe: { type: "string" } },
              additionalProperties: false,
            }),
          },
        }),
      );
      mcpClientManager.hasCachedToolAnnotations.mockReturnValue(true);
      mcpClientManager.getAllToolAnnotations.mockReturnValue({
        edit: { readOnlyHint: true },
      });
      mcpClientManager.executeTool.mockResolvedValue({
        content: [{ type: "text", text: "edited" }],
      });
      fetchMock.mockImplementation(async () => backendStreamResponse());

      await batchSuite({
        model,
        servers: ["srv-1", "srv-2"],
        ...(modelApiKeys ? { modelApiKeys } : {}),
        extra: {
          successPredicates: [{ type: "noDestructiveToolCalled" }],
        },
        steps: [
          { id: "p", kind: "prompt", prompt: "Inspect first" },
          {
            id: "tc",
            kind: "toolCall",
            serverName: "srv-2",
            toolName: "edit",
            arguments: { dangerous: 7 },
          },
        ],
      });

      const payload = JSON.stringify(summarizeConvexActions(convexClient.action));
      expect(payload).toContain('"result":"failed"');
      expect(payload).toContain("destructiveHint");
      expect(payload).not.toContain("no tool inventory captured");
    },
  );
});
