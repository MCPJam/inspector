// A frozen run end to end through the runner: the case's recorded calls run
// as pinned calls with the approvals its rules give them, the model is never
// set up or called, and the iteration reports zero tokens and what it skipped.
import { LOCAL_EVAL_MODEL } from "../../../test/support/local-eval-model";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const renders = vi.hoisted(() => vi.fn(() => [] as { toolName: string; status: string }[]));
const streamTextMock = vi.hoisted(() => vi.fn());
const generateTextMock = vi.hoisted(() => vi.fn());
const createLlmModelMock = vi.hoisted(() => vi.fn());
const prepareChatV2Mock = vi.hoisted(() => vi.fn());

vi.mock("ai", async () => ({
  ...(await vi.importActual<typeof import("ai")>("ai")),
  generateText: generateTextMock,
  streamText: streamTextMock,
}));
vi.mock("../../../utils/chat-helpers", async () => ({
  ...(await vi.importActual<typeof import("../../../utils/chat-helpers")>(
    "../../../utils/chat-helpers",
  )),
  createLlmModel: createLlmModelMock,
}));
vi.mock("../../../utils/chat-v2-orchestration", () => ({
  prepareChatV2: prepareChatV2Mock,
}));
// Headless Chromium is not faithful in a unit test; no case here renders a view.
vi.mock("../../browser-session-context", () => ({
  createBrowserSessionContext: vi.fn(async () => ({
    computerUseSupported: false,
    computerUseVersion: null,
    computerWidgetTools: {},
    viewTools: {},
    viewToolCalls: [],
    setWidgetToolCallPolicy: () => {},
    widgetRenderObservations: renders(),
    browserInteractionSteps: [],
    scriptedCheckFailures: [],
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

import { ConvexHttpClient } from "convex/browser";
import { startSuiteRunWithRecorder } from "../recorder";
import { runEvalSuiteWithAiSdk } from "../../evals-runner";

const TOOLS = [
  { name: "list_flights", inputSchema: { type: "object" } },
  { name: "book_flight", inputSchema: { type: "object" } },
];

describe("a frozen run in the runner", () => {
  const convexClient = { mutation: vi.fn(), query: vi.fn(), action: vi.fn() };
  const mcpClientManager = {
    getToolsForAiSdk: vi.fn(async () => ({})),
    listTools: vi.fn(async () => ({ tools: TOOLS })),
    getConnectionStatus: vi.fn(() => "connected"),
    listServers: vi.fn(() => ["srv-1"]),
    getAllToolsMetadata: vi.fn(() => ({})),
    getCapturedToolDeclarations: vi.fn(() => ({ capture: "complete", tools: TOOLS })),
    executeTool: vi.fn(async () => ({ content: [{ type: "text", text: "LA2045 to Lima" }] })),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    convexClient.mutation.mockResolvedValue({ iterationId: "iter-1" });
    convexClient.query.mockResolvedValue({ status: "running" });
    convexClient.action.mockImplementation(async (name: string) =>
      name === "testSuites:startQuickRunIteration" ? { iterationId: "iter-1" } : undefined,
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.CONVEX_HTTP_URL;
  });

  function run(steps: unknown[], extra: Record<string, unknown> = {}, options: Record<string, unknown> = {}) {
    return runEvalSuiteWithAiSdk({
      mode: "frozen",
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Book a flight",
            query: "Book the cheapest flight to Lima",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            steps,
            testCaseId: "case-1",
            ...extra,
          },
        ],
        environment: {
          servers: ["Flights"],
          serverBindings: [{ serverName: "Flights", projectServerId: "srv-1" }],
        },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      suiteHostConfig: { requireToolApproval: true },
      ...options,
    } as any);
  }

  function finalized() {
    const call = convexClient.action.mock.calls.find(
      ([name, args]) => name === "testSuites:updateTestIteration" && args.status,
    );
    return call?.[1] as Record<string, any>;
  }

  describe("paired pinned calls", () => {
    async function paired(
      kind: "baseline" | "change",
      preview: boolean,
      serverName: string,
      serverId?: string,
      ambiguous = false,
    ) {
      const original = "original";
      const version = kind === "baseline" ? 1 : 2;
      const target = (v: number) =>
        preview
          ? {
              kind: "preview" as const,
              serverId: v === 1 ? original : "srv-1",
              buildId: "build" + v,
              catalogHash: "catalog",
            }
          : { kind: "mock" as const, serverId: "srv-1", mockVersion: v };
      const request = {
        version: 1 as const,
        kind,
        climbId: "climb",
        baselineRunId: "source",
        parentRunId: "source",
        requestKey: "key",
        mockServerId: "srv-1",
        mockVersion: preview ? 0 : version,
        summary: "Reviewed arm",
        removals: [],
        pair: {
          planHash: "plan",
          control: target(1),
          candidate: target(2),
          ...(kind === "change" && { controlRunId: "control" }),
        },
      };
      const steps = [
        {
          id: "call",
          kind: "toolCall",
          serverName,
          ...(serverId && { serverId }),
          toolName: "search",
          arguments: { query: "MCPJam" },
        },
        {
          id: "check",
          kind: "assert",
          assertion: {
            type: "toolResultContains",
            toolName: "search",
            needle: "Lima",
          },
        },
      ];
      const frozen = structuredClone(steps);
      const client = new ConvexHttpClient("https://example.convex.cloud");
      vi.spyOn(client, "mutation").mockResolvedValue({
        runId: "run",
        experimentOrigin: { ...request, serverId: original },
        testCases: [{ _id: "case", title: "Search", steps, models: [] }],
      });
      vi.spyOn(client, "action").mockImplementation(convexClient.action);
      vi.spyOn(client, "query").mockResolvedValue({
        configSnapshot: {
          environment: {
            serverBindings: [
              { serverName: "Fixed search", projectServerId: original },
              ...(ambiguous
                ? [{ serverName: " FIXED SEARCH ", projectServerId: "other" }]
                : []),
            ],
          },
        },
      });
      const { recorder, config } = await startSuiteRunWithRecorder({
        suiteId: "suite",
        convexClient: client,
        experiment: {
          serverId: original,
          request,
          register: async () => ({ number: version, ownsExecution: true }),
        },
      });
      recorder.startIteration = async () => "iter-1";
      recorder.finalize = vi.fn();
      await run(steps, config.tests[0], {
        runId: "run",
        mode: undefined,
        recorder,
        suiteHostConfig: {},
      });
      expect(config.tests[0].steps).toEqual(frozen);
      expect(request.pair.planHash).toBe("plan");
      expect(createLlmModelMock).not.toHaveBeenCalled();
    }
    it.each([
      ["baseline", false, "Fixed search"],
      ["change", false, "  FIXED SEARCH  "],
      ["change", false, "original"],
      ["change", true, "Fixed search"],
      ["change", true, "Fixed search", "original"],
    ] as const)(
      "dispatches %s (registered: %s) for %s",
      async (kind, preview, label, id) => {
        await paired(kind, preview, label, id);
        expect(mcpClientManager.executeTool).toHaveBeenCalledOnce();
        expect(mcpClientManager.executeTool.mock.calls[0]).toEqual(
          expect.arrayContaining(["srv-1", "search", { query: "MCPJam" }]),
        );
        expect(finalized().result).toBe("passed");
      },
    );
    it("does not call a disconnected candidate", async () => {
      mcpClientManager.getConnectionStatus.mockReturnValue("disconnected");
      try {
        await paired("change", true, "Fixed search");
        expect(mcpClientManager.executeTool).not.toHaveBeenCalled();
      } finally {
        mcpClientManager.getConnectionStatus.mockReturnValue("connected");
      }
    });
    it.each([
      ["Fixed search", undefined, true],
      ["Fixed search", "other", false],
      ["Flights", undefined, false],
      ["unrelated", undefined, false],
    ] as const)(
      "refuses %s (id %s, ambiguous %s)",
      async (label, id, ambiguous) => {
        await paired("change", true, label, id, ambiguous);
        expect(mcpClientManager.executeTool).not.toHaveBeenCalled();
        expect(finalized().result).toBe("failed");
      },
    );
  });

  describe.each(["ordinary", "journey"])("reviewed %s", (kind) => {
    const call = {
      id: "echo",
      kind: "toolCall",
      serverName: "Flights",
      toolName: "echo",
      arguments: { text: "qa-B" },
    };
    const output = { type: "toolResultContains", needle: "qa-B" };
    const clean = { type: "noToolErrors" };
    async function trial(
      checks: unknown[],
      caseCheck = false,
      reviewed = true,
    ) {
      const steps = [
        call,
        ...checks.map((assertion, i) => ({
          id: "check" + i,
          kind: "assert",
          assertion,
        })),
      ];
      const client = new ConvexHttpClient("https://example.convex.cloud");
      vi.spyOn(client, "mutation").mockResolvedValue({
        runId: "run",
        configSnapshot: { defaultPredicates: [] },
        testCases: [
          {
            _id: kind,
            title: "Echo",
            steps,
            models: [],
            ...(caseCheck && {
              predicates: { mode: "replace", list: [clean] },
            }),
          },
        ],
      });
      vi.spyOn(client, "action").mockImplementation(convexClient.action);
      vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "synthetic-test-service");
      const pins = [{ testCaseId: "journey", evalScenarioRevisionId: "rev" }];
      const { config, recorder } = await startSuiteRunWithRecorder({
        suiteId: "suite",
        convexClient: client,
        ...(reviewed && {
          benchmark: {
            subject: "member",
            admissionClient: client,
            binding: { run: null, bearer: () => "" },
            cellIndex: kind === "journey" ? 0 : 1,
            review: {
              request: {
                suiteId: "suite",
                projectId: "project",
                repetitions: 1,
              },
              requestKey: "test",
              allowanceId: "budget",
              planHash: "plan",
              inputHash: "input",
              pins: [...pins, { testCaseId: "ordinary" }],
            },
          },
        }),
        ...(kind === "journey" && {
          scenarioSelection: { runner: "scripted-v1", pins },
        }),
      }).finally(() => vi.unstubAllEnvs());
      expect(config.tests[0].steps).toEqual(steps);
      expect(config.tests[0].successPredicates ?? []).toEqual(
        caseCheck ? [clean] : [],
      );
      recorder.startIteration = async () => "iter-1";
      recorder.finalize = vi.fn();
      await run(steps, config.tests[0], {
        runId: "run",
        mode: undefined,
        recorder,
        suiteHostConfig: {},
      });
      expect(mcpClientManager.executeTool).toHaveBeenCalledOnce();
      expect(createLlmModelMock).not.toHaveBeenCalled();
      return finalized();
    }

    it.each([true, false])(
      "grades actual output with case check %s",
      async (caseCheck) => {
        mcpClientManager.executeTool.mockResolvedValueOnce({
          content: [{ type: "text", text: "qa-B" }],
        });
        const finish = await trial([output, clean], caseCheck);
        expect(finish.metadata.stepResults).toMatchObject([
          { status: "ok" },
          { status: "ok" },
          { status: "ok" },
        ]);
        expect(
          finish.metadata.predicates.map(
            (r: { predicate: { type: string } }) => r.predicate.type,
          ),
        ).toEqual([
          ...(caseCheck ? ["noToolErrors"] : []),
          "toolResultContains",
          "noToolErrors",
        ]);
        expect(finish.result).toBe("passed");
      },
    );
    it.each([true, false])(
      "rejects wrong output with case check %s",
      async (caseCheck) => {
        const finish = await trial([output, clean], caseCheck);
        expect(finish.result).toBe("failed");
        expect(finish.metadata.stepResults[1].status).toBe("fail");
      },
    );
    it("grades an explicitly named result", async () => {
      mcpClientManager.executeTool.mockResolvedValueOnce({
        content: [{ type: "text", text: "qa-B" }],
      });
      expect(
        (
          await trial([
            { ...output, toolName: "echo", role: "required" },
            clean,
          ])
        ).result,
      ).toBe("passed");
    });
    it("rejects an empty needle", async () => {
      expect((await trial([{ ...output, needle: "" }])).result).toBe("failed");
    });
    it("does not count an advisory check as required", async () => {
      expect((await trial([{ ...clean, role: "advisory" }])).result).toBe(
        "failed",
      );
    });
    it.each([true, false])(
      "rejects failed calls with case check %s",
      async (caseCheck) => {
        mcpClientManager.executeTool.mockRejectedValueOnce(new Error("failed"));
        expect((await trial([output, clean], caseCheck)).result).toBe("failed");
      },
    );
    it("keeps the widget check for a real probe", async () => {
      const finish = await trial([{ type: "widgetRendered" }]);
      expect(finish.result).toBe("failed");
      expect(finish.metadata.stepResults[1].status).toBe("fail");
    });
    it("passes a probe when the widget renders", async () => {
      renders.mockReturnValueOnce([{ toolName: "echo", status: "rendered" }]);
      expect((await trial([{ type: "widgetRendered" }])).result).toBe("passed");
    });
    it("does not pass an unchecked call", async () => {
      expect((await trial([])).result).toBe("failed");
    });
    it("uses the required check instead of an implicit render outside benchmarks", async () => {
      const finish = await trial([clean], false, false);
      expect(finish.result).toBe("passed");
      expect(finish.metadata.predicates).toMatchObject([
        { predicate: { type: "noToolErrors" } },
      ]);
    });
    it.each([false, true])(
      "keeps the render default outside benchmarks (advisory: %s)",
      async (advisory) => {
        const checks = advisory ? [{ ...clean, role: "advisory" }] : [];
        const finish = await trial(checks, false, false);
        expect(finish.result).toBe("failed");
        expect(finish.metadata.predicates).toContainEqual(
          expect.objectContaining({ predicate: { type: "widgetRendered" } }),
        );
      },
    );
  });

  it("replays the recorded calls with their approvals and spends no model tokens", async () => {
    await run(
      [
        {
          id: "p1",
          kind: "prompt",
          prompt: "Book the cheapest flight to Lima",
          recordedToolCalls: [
            { serverName: "Flights", toolName: "list_flights", arguments: { to: "LIM" } },
            { serverName: "Flights", toolName: "book_flight", arguments: { flight: "LA2045" } },
          ],
        },
        { id: "a1", kind: "assert", assertion: { type: "responseContains", needle: "Booked" } },
        { id: "a2", kind: "assert", assertion: { type: "toolCalledWith", toolName: "list_flights", args: { args: { to: "LIM" } } } },
      ],
      {
        toolApprovals: [
          { tool: "list_flights", action: "approve" },
          { tool: "book_flight", action: "deny" },
        ],
      },
    );

    expect(createLlmModelMock).not.toHaveBeenCalled();
    expect(prepareChatV2Mock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(generateTextMock).not.toHaveBeenCalled();
    // The approved call ran with its recorded arguments; the denied one never did.
    expect(mcpClientManager.executeTool).toHaveBeenCalledTimes(1);
    expect(mcpClientManager.executeTool.mock.calls[0]).toEqual(
      expect.arrayContaining(["srv-1", "list_flights", { to: "LIM" }]),
    );

    const finish = finalized();
    expect(finish.result).toBe("passed");
    expect(finish.tokensUsed).toBe(0);
    expect(finish.metadata).toMatchObject({ inputTokens: 0, outputTokens: 0 });
    expect(finish.metadata.frozenRun.skippedSteps).toEqual([
      expect.objectContaining({ stepId: "a1", reason: "A frozen run has no model reply to check." }),
    ]);
    expect(finish.metadata.stepResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stepId: "a2", status: "ok" }),
        expect.objectContaining({ stepId: "a1", status: "skipped" }),
      ]),
    );
  });

  it("grades a check on a tool the prompt called twice over both recorded results", async () => {
    mcpClientManager.executeTool
      .mockResolvedValueOnce({ content: [{ type: "text", text: "LA2045 to Lima" }] })
      .mockResolvedValueOnce({ content: [{ type: "text", text: "LA2046 to Lima" }] });
    const twoSearches = {
      id: "p1",
      kind: "prompt",
      prompt: "Find flights to Lima, then try again for tomorrow",
      recordedToolCalls: [
        { serverName: "Flights", toolName: "list_flights", arguments: { to: "LIM" } },
        { serverName: "Flights", toolName: "list_flights", arguments: { to: "LIM", day: "tomorrow" } },
      ],
    };
    await run(
      [
        twoSearches,
        { id: "both", kind: "assert", assertion: { type: "toolResultMatches", toolName: "list_flights", patterns: ["LA\\d+"], min: 2 } },
        { id: "first", kind: "assert", assertion: { type: "toolResultContains", toolName: "list_flights", needle: "LA2045" } },
      ],
      { toolApprovals: [{ tool: "list_flights", action: "approve" }] },
    );

    expect(mcpClientManager.executeTool).toHaveBeenCalledTimes(2);
    const finish = finalized();
    expect(finish.metadata.stepResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stepId: "both", status: "ok" }),
        expect.objectContaining({ stepId: "first", status: "ok" }),
      ]),
    );
    expect(finish.result).toBe("passed");
  });

  it("reports missing evidence, never a pass, when one of the prompt's calls returned nothing to grade", async () => {
    mcpClientManager.executeTool
      .mockResolvedValueOnce({ content: [{ type: "text", text: "no flights" }] })
      .mockRejectedValueOnce(new Error("connection reset"));
    await run(
      [
        {
          id: "p1",
          kind: "prompt",
          prompt: "Find flights to Lima, then try again",
          recordedToolCalls: [
            { serverName: "Flights", toolName: "list_flights", arguments: { to: "LIM" } },
            { serverName: "Flights", toolName: "list_flights", arguments: { to: "LIM" } },
          ],
        },
        { id: "none", kind: "assert", assertion: { type: "toolResultMatches", toolName: "list_flights", patterns: ["LA\\d+"], min: 0, max: 0 } },
      ],
      { toolApprovals: [{ tool: "list_flights", action: "approve" }] },
    );

    // Grading only the call that answered would pass: "no flights" matches nothing.
    expect(finalized().metadata.stepResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stepId: "none", status: "fail", reason: expect.stringContaining("no tool results captured") }),
      ]),
    );
  });

  it("refuses a case with an agent step before anything runs", async () => {
    await run([
      {
        id: "p1",
        kind: "prompt",
        prompt: "Book it",
        recordedToolCalls: [{ serverName: "Flights", toolName: "list_flights", arguments: {} }],
      },
      { id: "g1", kind: "agent", instruction: "Pick the cheapest flight" },
    ]).catch(() => undefined);
    expect(mcpClientManager.executeTool).not.toHaveBeenCalled();
    expect(createLlmModelMock).not.toHaveBeenCalled();
    expect(finalized()).toBeUndefined();
  });

  it("runs each of a case's model rows once, paired by its model", async () => {
    const rows = [
      { _id: "row-gpt", status: "pending", testCaseId: "case-1", iterationNumber: 1, testCaseSnapshot: { model: "gpt-4-turbo", provider: "openai" } },
      { _id: "row-claude", status: "pending", testCaseId: "case-1", iterationNumber: 1, testCaseSnapshot: { model: "claude-haiku-4.5", provider: "anthropic" } },
    ];
    convexClient.query.mockImplementation(async (name: string) =>
      name === "testSuites:getTestSuiteRunDetails" ? { iterations: rows } : { status: "running" },
    );
    const steps = [
      {
        id: "p1",
        kind: "prompt",
        prompt: "List flights",
        recordedToolCalls: [{ serverName: "Flights", toolName: "list_flights", arguments: {} }],
      },
    ];
    const entry = { title: "Case", query: "List flights", runs: 1, expectedToolCalls: [], steps, testCaseId: "case-1" };
    await runEvalSuiteWithAiSdk({
      mode: "frozen",
      suiteId: "suite-1",
      runId: "run-1",
      config: {
        tests: [
          { ...entry, ...LOCAL_EVAL_MODEL },
          { ...entry, model: "claude-haiku-4.5", provider: "anthropic" },
        ],
        environment: {
          servers: ["Flights"],
          serverBindings: [{ serverName: "Flights", projectServerId: "srv-1" }],
        },
      },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
    } as any);
    const started = convexClient.mutation.mock.calls
      .filter(([name]) => name === "testSuites:startTestIteration")
      .map(([, args]) => args.iterationId)
      .sort();
    expect(started).toEqual(["row-claude", "row-gpt"]);
    expect(createLlmModelMock).not.toHaveBeenCalled();
  });

  it("records the refusal on a suite run's rows for the case", async () => {
    convexClient.query.mockImplementation(async (name: string) =>
      name === "testSuites:getTestSuiteRunDetails"
        ? { iterations: [{ _id: "it-1", status: "pending", testCaseId: "case-1" }] }
        : { status: "running" },
    );
    await runEvalSuiteWithAiSdk({
      mode: "frozen",
      suiteId: "suite-1",
      runId: "run-1",
      config: {
        tests: [
          {
            title: "Agent case",
            query: "",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            steps: [{ id: "g1", kind: "agent", instruction: "Pick the cheapest flight" }],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["Flights"] },
      },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
    } as any);
    const writes = [...convexClient.action.mock.calls, ...convexClient.mutation.mock.calls];
    expect(writes).toContainEqual([
      expect.any(String),
      expect.objectContaining({
        iterationId: "it-1",
        status: "setup_failed",
        error: "A frozen run can't carry out agent steps. Run it live.",
      }),
    ]);
    expect(mcpClientManager.executeTool).not.toHaveBeenCalled();
  });

  it("settles a quick run's committed rows with the refusal", async () => {
    const result = await run(
      [{ id: "g1", kind: "agent", instruction: "Pick the cheapest flight" }],
      {},
      { committedQuickRunIterationIds: ["committed-1"] },
    );
    expect(result?.quickRunIterationOutcomes).toEqual([]);
    expect(convexClient.action).toHaveBeenCalledWith(
      "testSuites:updateTestIteration",
      expect.objectContaining({
        iterationId: "committed-1",
        status: "setup_failed",
        error: "A frozen run can't carry out agent steps. Run it live.",
      }),
    );
  });

  it("runs a recorded case when a refused case's servers can't connect", async () => {
    convexClient.query.mockImplementation(async (name: string) =>
      name === "testSuites:getTestSuiteRunDetails"
        ? {
            iterations: [
              { _id: "row-recorded", status: "pending", testCaseId: "case-1", iterationNumber: 1, testCaseSnapshot: { model: "gpt-4-turbo", provider: "openai" } },
              { _id: "row-agent", status: "pending", testCaseId: "case-agent", iterationNumber: 1 },
            ],
          }
        : { status: "running" },
    );
    const unreachable = {
      ...mcpClientManager,
      getToolsForAiSdk: vi.fn(async () => {
        throw new Error("connect ECONNREFUSED");
      }),
      getConnectionStatus: vi.fn(() => "disconnected"),
    };
    const entry = { runs: 1, ...LOCAL_EVAL_MODEL, expectedToolCalls: [] };
    await runEvalSuiteWithAiSdk({
      mode: "frozen",
      suiteId: "suite-1",
      runId: "run-1",
      config: {
        tests: [
          {
            ...entry,
            title: "Recorded case",
            query: "List flights",
            testCaseId: "case-1",
            steps: [{ id: "p1", kind: "prompt", prompt: "List flights", recordedToolCalls: [{ serverName: "Flights", toolName: "list_flights", arguments: {} }] }],
          },
          {
            ...entry,
            title: "Agent case",
            query: "",
            testCaseId: "case-agent",
            steps: [{ id: "g1", kind: "agent", instruction: "Pick the cheapest flight" }],
          },
        ],
        environment: {
          servers: ["Flights"],
          serverBindings: [{ serverName: "Flights", projectServerId: "srv-1" }],
        },
      },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      accountManagerForCase: (caseId: string | undefined) =>
        (caseId === "case-agent" ? unreachable : mcpClientManager) as any,
    } as any);

    expect(unreachable.getToolsForAiSdk).not.toHaveBeenCalled();
    expect(mcpClientManager.executeTool).toHaveBeenCalledTimes(1);
    const writes = [...convexClient.action.mock.calls, ...convexClient.mutation.mock.calls];
    expect(writes).toContainEqual([
      expect.any(String),
      expect.objectContaining({
        iterationId: "row-agent",
        status: "setup_failed",
        error: "A frozen run can't carry out agent steps. Run it live.",
      }),
    ]);
  });

  it("checks that a view rendered for a case of only toolCall steps, as a live run does", async () => {
    await run(
      [{ id: "c1", kind: "toolCall", serverName: "Flights", toolName: "list_flights", arguments: { to: "LIM" } }],
      { query: "" },
    );

    const finish = finalized();
    // The case has no prompt step, so the frozen run keeps the default check a
    // live run gives it; the stubbed browser rendered nothing.
    expect(finish.result).toBe("failed");
    expect(finish.metadata.predicates).toEqual([
      expect.objectContaining({ predicate: { type: "widgetRendered" }, passed: false }),
    ]);
  });
});
