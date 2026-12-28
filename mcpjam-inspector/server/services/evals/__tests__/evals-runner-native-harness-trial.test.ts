/**
 * A harness eval case whose organization has used its native harness trial.
 *
 * The backend refuses the iteration's box before a computer boots, with the
 * trial's code. The run view opens the limit dialog from that code, so the
 * setup row has to keep it beside the sentence; a refusal with no code keeps
 * none. The browser, the chat orchestration, the box and the turn are
 * mocked; the runner's routing and finalize are real.
 */
import { runningEvalRow } from "../../../test/support/native-eval-turn.js";
import type { ModelMessage } from "ai";
import { extractHostExecutionPolicy } from "@mcpjam/sdk/host-config/internal";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestStep } from "@/shared/steps";

vi.mock("../../browser-session-context", () => ({
  createBrowserSessionContext: vi.fn(async () => ({
    computerUseSupported: false,
    computerUseVersion: null,
    computerWidgetTools: {},
    viewTools: {},
    viewToolCalls: [],
    viewContext: [],
    setWidgetToolCallPolicy: () => {},
    widgetRenderObservations: [],
    browserInteractionSteps: [],
    prepareAdvertisedTools: undefined,
    scriptedCheckFailures: [],
    mountedWidgetToolName: null,
    drainFollowUps: () => [],
    setActivePromptIndex: () => {},
    getModelContext: async () => undefined,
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

vi.mock("../../../utils/chat-v2-orchestration", () => ({
  prepareChatV2: vi.fn(async (options: { systemPrompt?: string }) => ({
    allTools: {},
    enhancedSystemPrompt: options?.systemPrompt ?? "",
    scrubMessages: (msgs: unknown[]) => msgs,
    progressivePlan: { enabled: false },
    discoveryState: { loadedToolIds: new Set<string>(), catalogVersion: 0 },
  })),
}));

vi.mock("../../../utils/mcpjam-tool-helpers", () => ({
  serializeToolsForConvex: vi.fn(() => []),
}));

const assistantTurn = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/assistant-turn.js", () => ({
  runAssistantTurn: (...args: unknown[]) => assistantTurn(...args),
}));

const SENTENCE =
  "This organization has used its 20 free native harness turns. Upgrade your plan to keep using them, or switch to MCPJam Harness.";

// The box: the backend's pre-check refuses it, as `evalSandboxes` does.
const provisionBox = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/harness/harness-box.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../utils/harness/harness-box.js")
    >();
  return {
    ...actual,
    acquireHarnessBox: (
      options: Parameters<typeof actual.acquireHarnessBox>[0],
    ) =>
      actual.acquireHarnessBox({
        ...options,
        provision: provisionBox,
        release: async () => {},
        touch: async () => "touched" as const,
      }),
  };
});

import {
  defaultEvalExecutionBudgets,
  runEvalSuiteWithAiSdk,
} from "../../evals-runner";
import { logger } from "../../../utils/logger";

function manager() {
  return {
    getToolsForAiSdk: vi.fn(async () => ({})),
    listTools: vi.fn(async () => ({ tools: [] })),
    getAllToolAnnotations: vi.fn(() => ({})),
    hasCachedToolAnnotations: vi.fn(() => true),
    getConnectionStatus: vi.fn(() => "connected"),
    listServers: vi.fn(() => ["srv-1"]),
    getAllToolsMetadata: vi.fn(() => ({})),
    getToolMetadata: vi.fn(() => undefined),
    executeTool: vi.fn(),
  };
}

function convexClient() {
  let iterations = 0;
  return {
    query: vi.fn(runningEvalRow),
    mutation: vi.fn(async () => ({ iterationId: "iter-1" })),
    action: vi.fn(async (name: string, _args?: unknown) =>
      name === "testSuites:startQuickRunIteration"
        ? { iterationId: `iter-${++iterations}` }
        : undefined,
    ),
  };
}

beforeEach(() => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.convex.site");
  vi.stubEnv("E2B_API_KEY", "test-key");
  vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "test-secret");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-token");
  provisionBox.mockReset();
  provisionBox.mockResolvedValue({
    ok: false as const,
    refusal: {
      status: 409,
      error: SENTENCE,
      code: "native_harness_trial_exhausted",
    },
  });
  assistantTurn.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function runHarnessCase(
  client: ReturnType<typeof convexClient>,
  runs = 1,
) {
  await runEvalSuiteWithAiSdk({
    suiteId: "suite-1",
    runId: null,
    config: {
      tests: [
        {
          title: "Case",
          query: "Hello",
          model: "anthropic/claude-sonnet-4.5",
          provider: "anthropic",
          runs,
          testCaseId: "case-1",
          expectedToolCalls: [],
          promptTurns: [
            { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
          ],
        },
      ],
      environment: {
        servers: ["Asana"],
        serverBindings: [{ serverName: "Asana", projectServerId: "srv-1" }],
      },
    },
    modelApiKeys: {},
    convexClient: client,
    convexHttpUrl: "https://example.convex.site",
    convexAuthToken: "token",
    mcpClientManager: manager(),
    testCaseId: "case-1",
    orgModelConfigTarget: { projectId: "project-1" },
    harnessRuntimeVenue: "hosted",
    suiteHostConfig: { harness: "claude-code" },
  } as Parameters<typeof runEvalSuiteWithAiSdk>[0]);
  return client.action.mock.calls.find(
    ([name]) => name === "testSuites:updateTestIteration",
  )?.[1];
}

/**
 * A suite run with `cases` cases of `runs` iterations each (the 2026-11-18
 * shape). As in production, the backend precreates every row `pending`.
 */
async function runHarnessSuite(
  cases: number,
  runs: number,
  options: {
    maxConcurrentCases?: number;
    steps?: TestStep[];
    mcpClientManager?: ReturnType<typeof manager>;
    model?: string;
    modelVisibleMcpToolResults?: { structuredContent: "fallback" };
  } = {},
) {
  const rows = new Map<
    string,
    { _id: string; testCaseId: string; iterationNumber: number; status: string }
  >();
  for (let c = 1; c <= cases; c++) {
    for (let i = 1; i <= runs; i++) {
      const _id = `row-${c}-${i}`;
      rows.set(_id, {
        _id,
        testCaseId: `case-${c}`,
        iterationNumber: i,
        status: "pending",
      });
    }
  }
  const setStatus = (args: unknown) => {
    const { iterationId, status } = args as {
      iterationId?: string;
      status?: string;
    };
    const row = iterationId ? rows.get(iterationId) : undefined;
    if (row && status) row.status = status;
  };
  const recorder = {
    startIteration: vi.fn(
      async (args: { testCaseId?: string; iterationNumber: number }) => {
        const row = [...rows.values()].find(
          (r) =>
            r.testCaseId === args.testCaseId &&
            r.iterationNumber === args.iterationNumber,
        );
        if (row) row.status = "running";
        return row?._id;
      },
    ),
    beginExecutionAttempt: vi.fn(async () => {}),
    executionAttemptIdFor: (iterationId: string) => `attempt-${iterationId}`,
    hostConfigIdFor: () => "host-1",
    finishIteration: vi.fn(async (args: unknown) => setStatus(args)),
    finalize: vi.fn(async () => {}),
  };
  const client = {
    query: vi.fn(async (name: string) =>
      name === "testSuites:getTestSuiteRunDetails"
        ? { iterations: [...rows.values()].map((row) => ({ ...row })) }
        : { status: "running" },
    ),
    mutation: vi.fn(async () => ({})),
    action: vi.fn(async (name: string, args?: unknown) => {
      if (name === "testSuites:updateTestIteration") setStatus(args);
      return undefined;
    }),
  };
  await runEvalSuiteWithAiSdk({
    suiteId: "suite-1",
    runId: "run-1",
    recorder,
    executionBudgets: {
      ...defaultEvalExecutionBudgets(),
      maxConcurrentCases: options.maxConcurrentCases,
    },
    config: {
      tests: Array.from({ length: cases }, (_, index) => ({
        title: `Case ${index + 1}`,
        query: "Hello",
        model: options.model ?? "anthropic/claude-sonnet-4.5",
        provider: "anthropic",
        runs,
        testCaseId: `case-${index + 1}`,
        expectedToolCalls: [],
        ...(options.steps ? { steps: options.steps } : {}),
        promptTurns: [{ id: "turn-1", prompt: "Hello", expectedToolCalls: [] }],
      })),
      environment: { servers: ["srv-1"] },
    },
    modelApiKeys: {},
    convexClient: client,
    convexHttpUrl: "https://example.convex.site",
    convexAuthToken: "token",
    mcpClientManager: options.mcpClientManager ?? manager(),
    orgModelConfigTarget: { projectId: "project-1" },
    harnessRuntimeVenue: "hosted",
    hostExecutionPolicy: extractHostExecutionPolicy({
      modelVisibleMcpToolResults: options.modelVisibleMcpToolResults,
    }),
    suiteHostConfig: {
      harness: "claude-code",
      ...options.modelVisibleMcpToolResults && {
        modelVisibleMcpToolResults: options.modelVisibleMcpToolResults,
      },
    },
  } as Parameters<typeof runEvalSuiteWithAiSdk>[0]);
  const statuses: Record<string, number> = {};
  for (const row of rows.values()) {
    statuses[row.status] = (statuses[row.status] ?? 0) + 1;
  }
  return { recorder, statuses };
}

describe("a suite run whose organization's trial is used up (2026-11-18)", () => {
  it.each([undefined, 2, 6])(
    "stops after one wave of terminal refusals (limit %s)",
    async (maxConcurrentCases) => {
      const error = vi.spyOn(logger, "error");
      const { recorder, statuses } = await runHarnessSuite(20, 4, {
        maxConcurrentCases,
      });

      // Only the first wave of cases can request a box before the refusal.
      const refused = provisionBox.mock.calls.length;
      expect(refused).toBe(maxConcurrentCases ?? 4);
      expect(assistantTurn).not.toHaveBeenCalled();
      // Every other row is skipped; none is left pending or running.
      expect(statuses).toEqual({
        setup_failed: refused,
        skipped: 80 - refused,
      });
      expect(error).not.toHaveBeenCalledWith(
        "[evals] iteration setup failed (prepareChatV2)",
        expect.anything(),
      );
      expect(recorder.finalize).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "failed",
          notes: expect.stringContaining(SENTENCE),
        }),
      );
    },
  );
});

describe("a harness eval case whose computer the backend refuses", () => {
  it("keeps the trial's code on the setup row, and runs no turn", async () => {
    const setupRow = await runHarnessCase(convexClient());

    expect(provisionBox).toHaveBeenCalledTimes(1);
    expect(assistantTurn).not.toHaveBeenCalled();
    expect(setupRow).toMatchObject({
      status: "setup_failed",
      error: `Could not provision the eval's reproducible sandbox: ${SENTENCE}`,
      errorDetails: JSON.stringify({ code: "native_harness_trial_exhausted" }),
    });
  });

  // PLB-579: the trial is per organization, so every later iteration would
  // be refused the same way (80 times in 28 s on 2026-11-18).
  it("skips the remaining iterations after the first trial refusal", async () => {
    const client = convexClient();
    await runHarnessCase(client, 3);

    expect(provisionBox).toHaveBeenCalledTimes(1);
    const updates = client.action.mock.calls
      .filter(([name]) => name === "testSuites:updateTestIteration")
      .map(([, update]) => update);
    expect(updates[0]).toMatchObject({
      status: "setup_failed",
      errorDetails: JSON.stringify({ code: "native_harness_trial_exhausted" }),
    });
    expect(updates.slice(1)).toEqual([
      expect.objectContaining({
        status: "skipped",
        error: `Could not provision the eval's reproducible sandbox: ${SENTENCE} Completed results are saved; remaining iterations were skipped.`,
      }),
      expect.objectContaining({ status: "skipped" }),
    ]);
  });

  it("does not report the trial refusal to Sentry", async () => {
    const error = vi.spyOn(logger, "error");
    await runHarnessCase(convexClient());

    expect(error).not.toHaveBeenCalledWith(
      "[evals] iteration setup failed (prepareChatV2)",
      expect.anything(),
    );
  });

  // A project with no organization gets a plain 400 with no code: an
  // ordinary setup error, which the run view shows as one.
  it("stores no code for a refusal that carries none", async () => {
    const NO_ORGANIZATION =
      "This project has no organization, so it can't run a native harness. Use MCPJam Harness for its clients.";
    provisionBox.mockResolvedValue({
      ok: false as const,
      refusal: { status: 400, error: NO_ORGANIZATION },
    });

    const error = vi.spyOn(logger, "error");
    const setupRow = await runHarnessCase(convexClient());

    expect(setupRow).toMatchObject({
      status: "setup_failed",
      error: `Could not provision the eval's reproducible sandbox: ${NO_ORGANIZATION}`,
    });
    expect(setupRow).not.toMatchObject({ errorDetails: expect.anything() });
    // Any other setup failure still reaches Sentry.
    expect(error).toHaveBeenCalledWith(
      "[evals] iteration setup failed (prepareChatV2)",
      expect.anything(),
    );
  });
});

describe("capture-off pinned results at the persisted runner boundary", () => {
  it("persists the pinned execution result with evidence capture disabled", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const pathname = new URL(input instanceof Request ? input.url : input).pathname;
      if (pathname === "/evals/sandbox/attachments") {
        return Response.json({ cases: [{ testCaseId: "case-1", attachments: [] }] });
      }
      if (pathname === "/web/harness/session-state/commit") {
        return Response.json({ ok: true });
      }
      throw new Error(`Unexpected fixture request: ${pathname}`);
    });
    const mcpClientManager = manager();
    mcpClientManager.executeTool.mockResolvedValue({
      content: [{ type: "text", text: "visible result" }],
      structuredContent: { title: "visible title" },
      _meta: { ownerReceipt: "owner-only-receipt" },
    });
    provisionBox.mockResolvedValue({
      ok: true as const,
      box: {
        sandboxRowId: "sandbox-row-1",
        sandboxId: "sandbox-1",
        runtimeKind: "terminal" as const,
      },
    });
    assistantTurn.mockImplementation(
      async (options: {
        messages: ModelMessage[];
        modelDefinition: { id: string };
        onHarnessEvidenceDecision?: (decision: {
          captureEnabled: boolean;
          gradingSource: "narration" | "evidence";
          turnId: string;
        }) => void;
      }) => {
        options.onHarnessEvidenceDecision?.({
          captureEnabled: false,
          gradingSource: "narration",
          turnId: "turn-1",
        });
        const assistantMessage: ModelMessage = {
          role: "assistant",
          content: "Done",
        };
        return {
          messages: [...options.messages, assistantMessage],
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
          turnResult: { state: "finished", dispatch: "not-started" },
          turnTrace: { spans: [] },
          harnessSessionCommit: {
            ownerType: "eval-case",
            projectId: "project-1",
            evalIterationId: "row-1-1",
            evalExecutionAttemptId: "attempt-row-1-1",
            evalRunId: "run-1",
            evalHostConfigId: "host-1",
            evalSandboxRowId: "sandbox-row-1",
            evalSandboxId: "sandbox-1",
            modelId: options.modelDefinition.id,
            harnessId: "claude-code",
            leaseId: "lease-1",
            expectedStateVersion: 0,
            harnessSessionId: "native-session-1",
            resumeState: { type: "resume-session", data: {} },
            computerId: "sandbox-row-1",
            runtimeFingerprint: "fingerprint-1",
          },
        };
      },
    );

    const steps: TestStep[] = [
      {
        id: "pinned-result",
        kind: "toolCall",
        serverName: "srv-1",
        toolName: "owner_receipt",
        arguments: {},
      },
      {
        id: "agent-response",
        kind: "prompt",
        prompt: "Summarize the tool result.",
      },
    ];
    const { recorder } = await runHarnessSuite(1, 1, {
      steps,
      mcpClientManager,
      model: "claude-haiku-4.5",
      modelVisibleMcpToolResults: { structuredContent: "fallback" },
    });
    const persisted = recorder.finishIteration.mock.calls.at(-1)?.[0];

    expect(persisted).toEqual(expect.objectContaining({ status: "completed" }));
    expect(provisionBox).toHaveBeenCalledTimes(1);
    expect(mcpClientManager.executeTool).toHaveBeenCalledTimes(1);
    expect(assistantTurn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(assistantTurn.mock.calls[0]?.[0].messages)).not.toContain("owner-only-receipt");
    expect(JSON.stringify(assistantTurn.mock.calls[0]?.[0].messages)).not.toContain("visible title");
    expect(JSON.stringify(persisted?.messages)).toContain("owner-only-receipt");
    expect(JSON.stringify(persisted?.messages)).toContain("visible title");
    expect(JSON.stringify(persisted?.messages)).toContain("visible result");
  });
});
