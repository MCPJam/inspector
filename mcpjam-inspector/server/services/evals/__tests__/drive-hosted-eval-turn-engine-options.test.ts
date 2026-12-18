import { registerExperimentTests } from "./experiment-journey-cases.js";
import { registerJourneySkillTests } from "./journey-skill-cases.js";
import { hostedJourneyDriver, runBoundedJourney } from "../bounded-journey.js";
import { buildLiveEffectiveCapabilities } from "../../environments/effective-capabilities";
import { resolveTurnSkills } from "../../environments/turn-skills";
import { jsonSchema } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The exact options a hosted eval turn hands the engine, per route. Pinned so
 * moving the driver onto `runUnifiedAssistantTurn` provably changes nothing the
 * engine can observe: `toEqual` fails on any extra or missing defined key, and
 * the engine reads every optional field by truthiness or definedness, so an
 * `undefined`-valued key is the same as an absent one to it.
 */

const runAssistantTurnMock = vi.fn();
const commitHarnessSessionMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../../../utils/assistant-turn.js", () => ({
  runAssistantTurn: (...args: unknown[]) => runAssistantTurnMock(...args),
  runUnifiedAssistantTurn: (...args: unknown[]) =>
    runAssistantTurnMock(...args),
}));
vi.mock(
  "../../../utils/harness/harness-session-state.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../utils/harness/harness-session-state.js")
    >()),
    commitHarnessSessionState: (...args: unknown[]) =>
      commitHarnessSessionMock(...args),
    releaseHarnessSessionState: vi.fn(async () => {}),
  }),
);

import { driveHostedEvalTurn } from "../drive-hosted-eval-turn";
import type { DriveHostedEvalTurnParams } from "../drive-hosted-eval-turn";
import { buildHostedStepHandlers } from "../step-handlers";
import type { RunAssistantTurnOptions } from "../../../utils/assistant-turn.js";
import { HOSTED_STEP_MAX_OUTPUT_TOKENS } from "../../hosted-step-limits.js";
import type { BrowserSessionContext } from "../../browser-session-context.js";
import { createSessionSecrets } from "../../browser-session-secrets.js";
import type { PrepareChatV2Result } from "../../../utils/chat-v2-orchestration.js";
import { releaseHarnessSessionState } from "../../../utils/harness/harness-session-state.js";
import {
  assertEvalCheckpointMatchesOwner,
  commitEvalHarnessTurnCheckpoint,
  createEvalHarnessOwnerRef,
} from "../../../utils/harness/eval-harness-continuity.js";
import type { EvalHarnessSessionCommitPayload } from "../../../utils/harness/harness-session-state.js";
import {
  createDiscoveryState,
  DEFAULT_TOOL_DISCOVERY_POLICY,
  MCPClientManager,
} from "@mcpjam/sdk";
import type { ToolCallStep } from "@/shared/steps";
import type { TestStep } from "@/shared/steps";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { deadlineClockOf } from "../../../utils/run-supervisor/deadline";
import { createStepExecutionState, executeSteps } from "../step-executor";

const manager = { id: "manager" };
const selection = {
  source: "org",
  modelId: "anthropic/claude-sonnet-4.5",
  connectionRef: { kind: "orgProvider", id: "orgprov_1" },
};

function checkpointFixture() {
  const expectedOwner = createEvalHarnessOwnerRef({
    projectId: "project-1",
    harnessId: "claude-code",
    evalIterationId: "iteration-1",
    evalExecutionAttemptId: "attempt-1",
    evalHostConfigId: "host-config-1",
    modelId: "anthropic/m",
    harnessSandboxBinding: {
      sandboxRowId: "sandbox-row-1",
      sandboxId: "sandbox-1",
    },
  });
  const checkpoint = {
    ownerType: "eval-case",
    projectId: "project-1",
    evalIterationId: "iteration-1",
    evalExecutionAttemptId: "attempt-1",
    evalHostConfigId: "host-config-1",
    evalSandboxRowId: "sandbox-row-1",
    evalSandboxId: "sandbox-1",
    modelId: "anthropic/m",
    harnessId: "claude-code",
    leaseId: "lease-1",
    expectedStateVersion: 1,
    harnessSessionId: "session-1",
    resumeState: { type: "resume-session", data: {} },
    computerId: "sandbox-row-1",
    runtimeFingerprint: "runtime-fingerprint",
  } satisfies EvalHarnessSessionCommitPayload;

  return { checkpoint, expectedOwner };
}

it("rejects crossed harness, computer, iteration, and attempt checkpoints", () => {
  const { checkpoint, expectedOwner } = checkpointFixture();
  expect(() => assertEvalCheckpointMatchesOwner(checkpoint, expectedOwner)).not.toThrow();
  for (const crossed of [
    { ...checkpoint, harnessId: "codex" },
    { ...checkpoint, computerId: "other-computer" },
    { ...checkpoint, evalIterationId: "iteration-2" },
    { ...checkpoint, evalExecutionAttemptId: "attempt-2" },
    { ...checkpoint, evalHostConfigId: "host-config-2" },
    { ...checkpoint, modelId: "openai/gpt-5" },
  ]) {
    expect(() => assertEvalCheckpointMatchesOwner(crossed, expectedOwner)).toThrow(
      "Eval harness checkpoint",
    );
  }
});

it("abandons a stalled credential renewal at the remaining turn deadline without a late commit", async () => {
  vi.useFakeTimers();
  try {
    const { checkpoint, expectedOwner } = checkpointFixture();
    const renewal = Promise.withResolvers<string>();
    const before = commitHarnessSessionMock.mock.calls.length;
    const write = commitEvalHarnessTurnCheckpoint(checkpoint, () => renewal.promise, expectedOwner, undefined, 20);
    const rejected = expect(write).rejects.toMatchObject({ code: "eval_harness_checkpoint_commit_failed" });
    await vi.advanceTimersByTimeAsync(20);
    await rejected;
    renewal.resolve("fixture-authorization");
    await Promise.resolve();
    expect(commitHarnessSessionMock.mock.calls).toHaveLength(before);
  } finally {
    vi.useRealTimers();
  }
});

/** A browser with no page: nothing in these turns renders a widget. */
function browserWithoutWidgets(): BrowserSessionContext {
  const noWidget = async () => ({ ok: false, reason: "no widget mounted" });
  return {
    computerUseSupported: false,
    computerUseVersion: null,
    computerWidgetTools: {},
    widgetRenderObservations: [],
    browserInteractionSteps: [],
    prepareAdvertisedTools: undefined,
    scriptedCheckFailures: [],
    mountedWidgetToolName: null,
    drainFollowUps: () => [],
    getModelContext: () => undefined,
    setActivePromptIndex: vi.fn(),
    setActiveAuthoredStepId: vi.fn(),
    setActiveWidgetChecks: vi.fn(),
    flushActiveWidgetChecks: vi.fn(),
    noteToolCallInput: vi.fn(),
    handleEngineToolResult: vi.fn(async () => {}),
    handleDirectToolResultChunk: vi.fn(async () => {}),
    renderPinnedToolResult: vi.fn(async () => {}),
    replayInteractStep: noWidget,
    evaluateWidgetAssertion: noWidget,
    setKeepWidgetsMountedForSteps: vi.fn(),
    drainNewArtifacts: () => ({ observations: [], steps: [] }),
    dismissCarriedWidget: vi.fn(async () => {}),
    collectVideo: async () => null,
    dispose: async () => {},
    secrets: createSessionSecrets(),
  };
}

/** A prepared turn with no tools and progressive discovery off. */
const PREPARED: PrepareChatV2Result = {
  allTools: {},
  enhancedSystemPrompt: "sys",
  serverInstructions: "# MCP Server Instructions\n\n## srv\nSearch first.",
  resolvedTemperature: undefined,
  scrubMessages: (messages) => messages,
  progressivePlan: {
    enabled: false,
    reasons: [],
    policy: DEFAULT_TOOL_DISCOVERY_POLICY,
    catalog: [],
    totalTokenEstimate: 0,
  },
  discoveryState: createDiscoveryState(),
  effectiveUiTools: [],
  reservedAgainstPageTools: new Set(),
};

function params(
  overrides: Partial<DriveHostedEvalTurnParams>,
): DriveHostedEvalTurnParams {
  return {
    promptIndex: 0,
    prompt: "hello",
    turnTimeoutMs: 5 * 60_000,
    browser: browserWithoutWidgets(),
    prepared: PREPARED,
    modelDefinition: { id: "m", provider: "anthropic" } as never,
    modelId: "anthropic/m",
    selectedServers: ["srv"],
    mcpClientManager: manager as never,
    evalAuthContext: { kind: "user_bearer", token: "t" },
    endpointPath: "/stream",
    extraBodyFields: undefined,
    toolChoice: undefined,
    abortSignal: undefined,
    maxSteps: 5,
    runStartedAt: Date.now(),
    isAborted: () => false,
    extractToolCalls: () => [],
    acc: {
      messageHistory: [],
      traceMessageHistory: [],
      capturedSpans: [],
      accumulatedUsage: {},
      toolsCalledByPrompt: [],
    },
    ...overrides,
  };
}

async function engineOptions(
  overrides: Partial<DriveHostedEvalTurnParams>,
): Promise<Record<string, unknown>> {
  runAssistantTurnMock.mockImplementationOnce(
    async (options: { messages: unknown[] }) => ({
      messages: [...options.messages, { role: "assistant", content: "ok" }],
      usage: {},
      turnResult: { state: "finished", dispatch: "not-started" },
      turnTrace: { spans: [] },
      ...(overrides.harness && overrides.evalIterationId
        ? {
            harnessSessionCommit: {
              ownerType: "eval-case" as const,
              projectId: overrides.projectId ?? "project-1",
              evalIterationId: overrides.evalIterationId,
              evalExecutionAttemptId:
                overrides.evalExecutionAttemptId ?? "attempt-1",
              ...(overrides.evalRunId
                ? { evalRunId: overrides.evalRunId }
                : {}),
              evalHostConfigId: overrides.evalHostConfigId ?? "host-config-1",
              ...(overrides.harnessSandboxBinding?.sandboxRowId
                ? {
                    evalSandboxRowId:
                      overrides.harnessSandboxBinding.sandboxRowId,
                  }
                : {}),
              ...(overrides.harnessSandboxBinding?.sandboxId
                ? { evalSandboxId: overrides.harnessSandboxBinding.sandboxId }
                : {}),
              modelId: "anthropic/m",
              harnessId: overrides.harness,
              leaseId: "lease-1",
              expectedStateVersion: 1,
              harnessSessionId: "native-session-1",
              resumeState: {
                type: "resume-session",
                data: { priorToolResult: "receipt" },
              },
              computerId:
                overrides.harnessSandboxBinding?.sandboxRowId ?? "computer-1",
              runtimeFingerprint: "fp",
            },
          }
        : {}),
    }),
  );
  await driveHostedEvalTurn(params(overrides));
  expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
  return runAssistantTurnMock.mock.calls[0][0];
}

/** What every hosted eval turn hands the engine, whatever its route. */
const COMMON = {
  messages: [{ role: "user", content: "hello" }],
  modelDefinition: { id: "anthropic/m", provider: "anthropic" },
  systemPrompt: "sys",
  // The prepared section rides every engine; a harness uses it on host tools.
  serverInstructions: PREPARED.serverInstructions,
  tools: expect.any(Object),
  selectedServerIds: ["srv"],
  mcpClientManager: manager,
  authContext: { kind: "user_bearer", token: "t" },
  progressivePlan: PREPARED.progressivePlan,
  discoveryState: PREPARED.discoveryState,
  sourceType: "eval",
  origin: "eval",
  streamSink: "none",
  persistMode: "caller",
  approvalMode: "auto-deny",
  abortSignal: expect.any(AbortSignal),
  // A busy model-step admission reads the turn's remaining budget so it can
  // refuse instead of sleeping past the turn's deadline.
  remainingTurnMs: expect.any(Function),
  maxSteps: 5,
  onToolCall: expect.any(Function),
  onToolResult: expect.any(Function),
  onEngineError: expect.any(Function),
  onHarnessEvidenceDecision: expect.any(Function),
  onWebTurnEvidence: expect.any(Function),
};

describe("hosted eval turn engine options", () => {
  beforeEach(() => {
    runAssistantTurnMock.mockReset();
    commitHarnessSessionMock.mockReset().mockResolvedValue(true);
    vi.mocked(releaseHarnessSessionState).mockClear();
  });

  it("records the actual fixed and generated prompts, not the private persona turn", async () => {
    const ctx = params({ extraBodyFields: { maxOutputTokens: 9999 } });
    const snapshot = {
      prefix: ["Find a chair"], revisionId: "rev", revision: 1, system: "Check stock",
      personaModel: "openai/gpt-5.6-luna", maxOutputTokens: 128, maxTurns: 1,
      turnMicros: 20, totalMicros: 20,
    };
    for (const content of ["Oak chair", "In stock? <END_SESSION>", "Yes"]) {
      runAssistantTurnMock.mockImplementationOnce(async (options: RunAssistantTurnOptions) => {
        const newMessages = [{ role: "assistant", content }];
        return {
          messages: [...options.messages, ...newMessages], newMessages, usage: {},
          turnResult: { state: "finished", dispatch: "not-started" }, turnTrace: { spans: [] },
        };
      });
    }
    const result = await runBoundedJourney({
      ...hostedJourneyDriver(ctx, snapshot), snapshot, prompts: snapshot.prefix,
      caps: { maxSteps: 2, maxOutputTokens: 512 }, signal: new AbortController().signal,
      authorizeTurn: async () => "claimed",
      launch: {
        runId: "run", planHash: "plan", inputHash: "input", iterationId: "iteration",
        requestKey: "request", cellIndex: 0, pinIndex: 0,
        pins: [{ testCaseId: "case", evalScenarioRevisionId: "rev" }],
      },
    });
    expect(ctx.acc.messageHistory).toEqual(result.transcript);
    expect(ctx.acc.traceMessageHistory).toEqual(result.transcript);
    expect(result.transcript.map((m) => m.content)).toEqual(["Find a chair", "Oak chair", "In stock?", "Yes"]);
    expect(runAssistantTurnMock.mock.calls.map(([call]) => [call.maxSteps, call.extraBodyFields.maxOutputTokens]))
      .toEqual([[2, 512], [1, 128], [2, 512]]);
  });

  it("emulated /stream: the output ceiling and tool choice ride the body", async () => {
    expect(await engineOptions({ toolChoice: "required" })).toEqual({
      ...COMMON,
      endpointPath: "/stream",
      extraBodyFields: {
        maxOutputTokens: HOSTED_STEP_MAX_OUTPUT_TOKENS,
        toolChoice: "required",
      },
    });
  });

  it("the iteration's trace context plan rides to the engine, whose wrapper sends", async () => {
    const plan = { chatSessionId: "eval_it_1", scheme: "position" as const };
    expect(await engineOptions({ toolTraceContext: plan })).toEqual({
      ...COMMON,
      endpointPath: "/stream",
      extraBodyFields: { maxOutputTokens: HOSTED_STEP_MAX_OUTPUT_TOKENS },
      toolTraceContext: plan,
    });
  });

  it("emulated /stream/org: headers by reference, and no harness selection", async () => {
    const extraHeaders = { "x-mcpjam-benchmark-grant": "grant-1" };
    const options = await engineOptions({
      endpointPath: "/stream/org",
      extraBodyFields: { providerKey: "anthropic" },
      extraHeaders,
      modelSelection: selection as never,
    });

    expect(options).toEqual({
      ...COMMON,
      endpointPath: "/stream/org",
      extraBodyFields: {
        maxOutputTokens: HOSTED_STEP_MAX_OUTPUT_TOKENS,
        providerKey: "anthropic",
      },
      extraHeaders,
    });
    // A rotated benchmark grant is written into this object in place.
    expect(options.extraHeaders).toBe(extraHeaders);
  });

  it("harness: the selection and the harness-only fields ride along", async () => {
    const harnessFields = {
      agentLoop: "codex",
      harnessSandboxBinding: { sandboxRowId: "row-1", sandboxId: "sbx-1" },
      harnessMcpProxy: { plane: "web-authorized", mode: "relay" },
      builtInTools: { web_search: { inputSchema: jsonSchema({}) } },
      projectId: "project-1",
      environmentId: "env-1",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalRunId: "suite-run-1",
      evalHostConfigId: "host-config-1",
      requireToolApproval: true,
      // The run's frozen-and-empty plan: a harness clears its box for it.
      skillPlan: resolveTurnSkills({
        source: {
          kind: "pins",
          pins: [],
          set: buildLiveEffectiveCapabilities({}),
          harnessSkills: [],
        },
        runtime: { kind: "harness", harnessId: "claude-code" },
      }),
      respectToolVisibility: false,
    } satisfies Partial<DriveHostedEvalTurnParams>;
    const options = await engineOptions({
      harness: "claude-code",
      modelSelection: selection as never,
      ...harnessFields,
    });

    expect(options).toEqual({
      ...COMMON,
      ...harnessFields,
      evalRequireResume: false,
      extraHeaders: undefined,
      harnessTurnContext: undefined,
      modelSelectionOrigin: undefined,
      // An eval runs a harness as approval off, as it does MCPJam's engine.
      requireToolApproval: false,
      endpointPath: "/stream",
      extraBodyFields: { maxOutputTokens: HOSTED_STEP_MAX_OUTPUT_TOKENS },
      harness: "claude-code",
      modelSelection: selection,
    });
  });

  it("commits native Eval state and sends only the current prompt on a follow-up", async () => {
    const lifecycle: string[] = [];
    const turnAuthorization = {
      start: vi.fn(),
      getAuthorization: vi.fn(async () => "renewed-bearer"),
      getCleanupAuthorization: vi.fn(async () => "cleanup-bearer"),
      dispose: vi.fn(),
    };
    const checkpoint = {
      ownerType: "eval-case" as const,
      projectId: "project-1",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalRunId: "suite-run-1",
      evalHostConfigId: "host-config-1",
      evalSandboxRowId: "sandbox-row-1",
      evalSandboxId: "sandbox-1",
      modelId: "anthropic/m",
      harnessId: "claude-code" as const,
      leaseId: "lease-1",
      expectedStateVersion: 1,
      harnessSessionId: "native-session-1",
      resumeState: {
        type: "resume-session",
        data: { priorToolResult: "receipt" },
      },
      computerId: "sandbox-row-1",
      runtimeFingerprint: "fp",
    };
    runAssistantTurnMock.mockImplementationOnce(async () => {
      lifecycle.push("engine-returned-checkpoint");
      return {
        messages: [
          { role: "user", content: "second prompt" },
          { role: "assistant", content: "ok" },
        ],
        newMessages: [{ role: "assistant", content: "ok" }],
        usage: {},
        turnResult: { state: "finished", dispatch: "not-started" },
        turnTrace: { spans: [] },
        harnessSessionCommit: checkpoint,
      };
    });
    commitHarnessSessionMock.mockImplementationOnce(async () => {
      lifecycle.push("caller-committed-checkpoint");
      return true;
    });
    const input = params({
      prompt: "second prompt",
      promptIndex: 0,
      harness: "claude-code",
      projectId: "project-1",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalRunId: "suite-run-1",
      evalHostConfigId: "host-config-1",
      harnessSandboxBinding: {
        sandboxRowId: "sandbox-row-1",
        sandboxId: "sandbox-1",
      },
      evalAuthContext: {
        kind: "user_bearer",
        token: "startup-bearer",
        turnAuthorization,
      },
      acc: {
        ...params({}).acc,
        committedNativeCheckpointAttemptId: "attempt-1",
        messageHistory: [
          { role: "assistant", content: "prior turn evidence" },
        ],
      },
    });

    await driveHostedEvalTurn(input);

    expect(runAssistantTurnMock.mock.calls[0][0]).toMatchObject({
      evalRequireResume: true,
      evalExecutionAttemptId: "attempt-1",
      evalRunId: "suite-run-1",
      evalHostConfigId: "host-config-1",
      messages: [{ role: "user", content: "second prompt" }],
    });
    expect(commitHarnessSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: expect.objectContaining({
          ownerType: "eval-case",
          evalIterationId: "iteration-1",
          evalExecutionAttemptId: "attempt-1",
          evalRunId: "suite-run-1",
          evalHostConfigId: "host-config-1",
          evalSandboxRowId: "sandbox-row-1",
          evalSandboxId: "sandbox-1",
          projectId: "project-1",
        }),
        resumeState: checkpoint.resumeState,
        bearer: "renewed-bearer",
        signal: expect.any(AbortSignal),
      }),
    );
    expect(turnAuthorization.getAuthorization).toHaveBeenCalledOnce();
    expect(lifecycle).toEqual([
      "engine-returned-checkpoint",
      "caller-committed-checkpoint",
    ]);
  });

  it("retains caller-owned lease uncertainty when checkpoint commit fails", async () => {
    const checkpoint = {
      ownerType: "eval-case" as const,
      projectId: "project-1",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalRunId: "suite-run-1",
      evalHostConfigId: "host-config-1",
      evalSandboxRowId: "sandbox-row-1",
      evalSandboxId: "sandbox-1",
      modelId: "anthropic/m",
      harnessId: "claude-code" as const,
      leaseId: "lease-1",
      expectedStateVersion: 1,
      harnessSessionId: "native-session-1",
      resumeState: {
        type: "resume-session",
        data: { priorToolResult: "receipt" },
      },
      computerId: "sandbox-row-1",
      runtimeFingerprint: "fp",
    };
    runAssistantTurnMock.mockResolvedValueOnce({
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "ok" },
      ],
      newMessages: [{ role: "assistant", content: "ok" }],
      usage: {},
      turnResult: { state: "finished", dispatch: "not-started" },
      turnTrace: { promptIndex: 0, spans: [] },
      harnessSessionCommit: checkpoint,
    });
    commitHarnessSessionMock.mockResolvedValueOnce(false);
    const input = params({
      harness: "claude-code",
      projectId: "project-1",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalRunId: "suite-run-1",
      evalHostConfigId: "host-config-1",
      harnessSandboxBinding: {
        sandboxRowId: "sandbox-row-1",
        sandboxId: "sandbox-1",
      },
    });

    const state = createStepExecutionState();
    const execution = await executeSteps({
      steps: [
        { id: "first", kind: "prompt", prompt: "hello" },
        { id: "second", kind: "prompt", prompt: "continue" },
      ],
      state,
      browser: input.browser,
      handlers: buildHostedStepHandlers({
        ...input, resolvePinnedServerKey: () => undefined, pinnedToolErrors: [],
      }),
    });
    expect(execution).toMatchObject({
      errorCode: "eval_harness_checkpoint_commit_failed", errorSource: "setup",
    });
    expect(state.skippedSteps).toMatchObject([{ stepId: "second" }]);

    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    expect(commitHarnessSessionMock).toHaveBeenCalledTimes(1);
    expect(releaseHarnessSessionState).not.toHaveBeenCalled();
    expect(input.acc.messageHistory).toEqual([
      { role: "user", content: "hello" },
      { role: "assistant", content: "ok" },
    ]);
  });

  it("classifies checkpoint deadline expiry as a turn timeout", async () => {
    vi.useFakeTimers();
    try {
      const checkpoint = {
        ownerType: "eval-case" as const,
        projectId: "project-1",
        evalIterationId: "iteration-1",
        evalExecutionAttemptId: "attempt-1",
        evalRunId: "suite-run-1",
        evalHostConfigId: "host-config-1",
        evalSandboxRowId: "sandbox-row-1",
        evalSandboxId: "sandbox-1",
        modelId: "anthropic/m",
        harnessId: "claude-code" as const,
        leaseId: "lease-1",
        expectedStateVersion: 1,
        harnessSessionId: "native-session-1",
        resumeState: { type: "resume-session", data: { priorToolResult: "receipt" } },
        computerId: "sandbox-row-1",
        runtimeFingerprint: "fp",
      };
      const toolSpan: EvalTraceSpan = {
        id: "tool-span-1",
        name: "show_map",
        category: "tool",
        startMs: 1,
        endMs: 2,
        status: "ok",
        toolCallId: "call-1",
        toolName: "show_map",
      };
      let checkpointSignal: AbortSignal | undefined;
      runAssistantTurnMock.mockImplementationOnce(async (options: { messages: unknown[]; remainingTurnMs: () => number }) => {
        await vi.advanceTimersByTimeAsync(90);
        expect(options.remainingTurnMs()).toBe(10);
        return {
          messages: [...options.messages, { role: "assistant", content: "ok" }],
          newMessages: [{ role: "assistant", content: "ok" }],
          usage: {},
          turnResult: { state: "finished", dispatch: "not-started" },
          turnTrace: { promptIndex: 0, spans: [] },
          harnessSessionCommit: checkpoint,
        };
      });
      commitHarnessSessionMock.mockImplementationOnce(async (args: { signal?: AbortSignal }) => {
        checkpointSignal = args.signal;
        await vi.advanceTimersByTimeAsync(20);
        if (args.signal?.aborted) throw args.signal.reason;
        return true;
      });

      const input = params({
        harness: "claude-code",
        projectId: "project-1",
        evalIterationId: "iteration-1",
        evalExecutionAttemptId: "attempt-1",
        evalRunId: "suite-run-1",
        evalHostConfigId: "host-config-1",
        harnessSandboxBinding: {
          sandboxRowId: "sandbox-row-1",
          sandboxId: "sandbox-1",
        },
        turnTimeoutMs: 100,
        buildSinks: ({ traceCtx }) => {
          traceCtx.recordedSpans.push(toolSpan);
          return {};
        },
      });
      const outcome = await driveHostedEvalTurn(input);

      expect(commitHarnessSessionMock).toHaveBeenCalledTimes(1);
      expect(checkpointSignal?.aborted).toBe(true);
      expect(deadlineClockOf(checkpointSignal?.reason)).toBe("turn");
      expect(input.acc.capturedSpans.filter((span) => span.id === toolSpan.id)).toHaveLength(1);
      expect(outcome).toMatchObject({
        kind: "failed",
        timeout: { clock: "turn", budgetMs: 100 },
        errorSource: "model",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not infer a native checkpoint from a consumed prompt ordinal", async () => {
    const options = await engineOptions({
      promptIndex: 1,
      harness: "claude-code",
      projectId: "project-1",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalRunId: "suite-run-1",
      evalHostConfigId: "host-config-1",
      harnessSandboxBinding: {
        sandboxRowId: "sandbox-row-1",
        sandboxId: "sandbox-1",
      },
    });

    expect(options).toMatchObject({ evalRequireResume: false });
  });

  it("preserves two prompt-step deltas and the complete Eval transcript", async () => {
    const mcpClientManager = new MCPClientManager({}, { lazyConnect: true });
    const executeTool = vi
      .spyOn(mcpClientManager, "executeTool")
      .mockResolvedValue({
        content: [{ type: "text", text: "opaque receipt" }],
      });
    const input = params({
      harness: "claude-code", mcpClientManager, projectId: "project-1",
      evalIterationId: "iteration-1", evalExecutionAttemptId: "attempt-1",
      evalHostConfigId: "host-config-1",
      harnessSandboxBinding: { sandboxRowId: "box-row", sandboxId: "box" },
    });
    const checkpoint = {
      ownerType: "eval-case", projectId: "project-1", harnessId: "claude-code",
      evalIterationId: "iteration-1", evalExecutionAttemptId: "attempt-1",
      evalHostConfigId: "host-config-1", modelId: "anthropic/m",
      evalSandboxRowId: "box-row", evalSandboxId: "box", computerId: "box-row",
      leaseId: "lease-1", expectedStateVersion: 0, harnessSessionId: "session-1",
      resumeState: { type: "resume-session", data: {} }, runtimeFingerprint: "fp",
    } satisfies EvalHarnessSessionCommitPayload;
    const firstMessages = [
      { role: "user" as const, content: "first prompt" },
      { role: "assistant" as const, content: "first evidence" },
    ];
    const secondMessages = [
      { role: "user" as const, content: "second prompt" },
      { role: "assistant" as const, content: "second evidence" },
    ];
    runAssistantTurnMock
      .mockResolvedValueOnce({
        harnessSessionCommit: checkpoint,
        messages: firstMessages,
        newMessages: firstMessages,
        usage: {},
        finishReason: "stop",
        turnResult: { state: "finished", dispatch: "not-started" },
        turnTrace: { promptIndex: 0, spans: [] },
      })
      .mockResolvedValueOnce({
        harnessSessionCommit: { ...checkpoint, leaseId: "lease-2", expectedStateVersion: 1 },
        messages: secondMessages,
        newMessages: secondMessages,
        usage: {},
        finishReason: "stop",
        turnResult: { state: "finished", dispatch: "not-started" },
        turnTrace: { promptIndex: 0, spans: [] },
      });
    const handlers = buildHostedStepHandlers({
      ...input,
      resolvePinnedServerKey: () => "srv-1",
      pinnedToolErrors: [],
    });

    const first = await handlers.onPrompt({
      step: { id: "first", kind: "prompt", prompt: "first prompt" },
      stepIndex: 0,
      turnOrdinal: 0,
    });
    const pinned = await handlers.onToolCall({
      step: {
        id: "pinned",
        kind: "toolCall",
        serverName: "Weather",
        toolName: "show_map",
        arguments: { city: "SF" },
      } satisfies ToolCallStep,
      stepIndex: 1,
      turnOrdinal: 1,
    });
    const second = await handlers.onPrompt({
      step: { id: "second", kind: "prompt", prompt: "second prompt" },
      stepIndex: 2,
      turnOrdinal: 2,
    });

    expect(first.messages).toEqual(firstMessages);
    expect(first.iterationError).toBeUndefined();
    expect(second.messages).toEqual(secondMessages);
    expect(second.iterationError).toBeUndefined();
    expect(pinned.messages).toEqual([
      { role: "user", content: 'Pinned tool call: show_map on "Weather"' },
      expect.objectContaining({
        role: "assistant",
        content: expect.arrayContaining([
          expect.objectContaining({
            type: "tool-call",
            toolName: "show_map",
            input: { city: "SF" },
          }),
        ]),
      }),
      expect.objectContaining({
        role: "tool",
        content: [
          expect.objectContaining({
            type: "tool-result",
            toolCallId: expect.any(String),
            toolName: "show_map",
            output: {
              type: "json",
              value: { content: [{ type: "text", text: "opaque receipt" }] },
            },
          }),
        ],
      }),
    ]);
    expect(input.acc.messageHistory).toEqual([
      ...firstMessages,
      ...pinned.messages,
      ...secondMessages,
    ]);
    expect(executeTool).toHaveBeenCalledOnce();
    expect(
      runAssistantTurnMock.mock.calls.map(([options]) => options.messages),
    ).toHaveLength(2);
    expect(runAssistantTurnMock.mock.calls[0]![0].messages).toEqual([
      { role: "user", content: "first prompt" },
    ]);
    expect(runAssistantTurnMock.mock.calls[1]![0].messages).toEqual([{
      role: "user", content: [
        { type: "text", text: expect.stringContaining("opaque receipt") },
        { type: "text", text: "second prompt" },
      ],
    }]);
    expect(runAssistantTurnMock.mock.calls[0]![0].evalRequireResume).toBe(false);
    expect(runAssistantTurnMock.mock.calls[1]![0].evalRequireResume).toBe(true);
    expect(commitHarnessSessionMock).toHaveBeenCalledTimes(2);
    expect(input.acc.pendingNativeToolResults).toEqual([]);
  });

  it("stops later prompt steps after a native setup failure", async () => {
    const input = params({ harness: "claude-code" });
    const setupFailure = {
      message: "Provider rate limit",
      rawText: "Provider rate limit details",
      promptIndex: 0,
      phase: "setup" as const,
      httpStatus: 429,
    } satisfies Parameters<
      NonNullable<RunAssistantTurnOptions["onEngineError"]>
    >[0];
    runAssistantTurnMock.mockImplementationOnce(
      async (options: RunAssistantTurnOptions) => {
        options.onEngineError?.(setupFailure);
        return {
          messages: [],
          newMessages: [],
          usage: {},
          turnTrace: { promptIndex: 0, spans: [] },
        };
      },
    );
    const handlers = buildHostedStepHandlers({
      ...input,
      resolvePinnedServerKey: () => "srv-1",
      pinnedToolErrors: [],
    });
    const steps: TestStep[] = [
      { id: "first", kind: "prompt", prompt: "first prompt" },
      { id: "second", kind: "prompt", prompt: "second prompt" },
    ];
    const state = createStepExecutionState();
    const result = await executeSteps({
      steps,
      state,
      browser: input.browser,
      handlers,
    });

    expect(runAssistantTurnMock).toHaveBeenCalledOnce();
    expect(result.iterationError).toContain("Provider rate limit");
    expect(state.skippedSteps).toMatchObject([{ stepId: "second" }]);
  });

  it("preserves setup 429 reason when no checkpoint was returned", async () => {
    const input = params({
      harness: "claude-code",
      projectId: "project-1",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalRunId: "suite-run-1",
      evalHostConfigId: "host-config-1",
    });
    const setupFailure = {
      message: "Provider rate limit",
      rawText: "Provider rate limit details",
      promptIndex: 0,
      phase: "setup" as const,
      httpStatus: 429,
    } satisfies Parameters<
      NonNullable<RunAssistantTurnOptions["onEngineError"]>
    >[0];
    runAssistantTurnMock.mockImplementationOnce(
      async (options: RunAssistantTurnOptions) => {
        options.onEngineError?.(setupFailure);
        return {
          messages: [],
          newMessages: [],
          usage: {},
          turnTrace: undefined,
        };
      },
    );

    const outcome = await driveHostedEvalTurn(input);

    expect(outcome).toMatchObject({
      kind: "failed",
      iterationError: setupFailure.message,
      iterationErrorDetails: setupFailure.rawText,
      errorSource: "setup",
      errorHttpStatus: 429,
    });
    expect(commitHarnessSessionMock).not.toHaveBeenCalled();
  });

  it("adds a pinned policy refusal to the next native prompt without a tool result", async () => {
    runAssistantTurnMock.mockResolvedValueOnce({
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "ok" },
      ],
      newMessages: [{ role: "assistant", content: "ok" }],
      usage: {},
      turnResult: { state: "finished", dispatch: "not-started" },
      turnTrace: { spans: [] },
    });
    const input = params({
      harness: "claude-code",
      acc: {
        ...params({}).acc,
        pendingNativeStatusMessages: [
          "Pinned tool call show_map blocked by tool policy: denyList",
        ],
      },
    });

    await driveHostedEvalTurn(input);

    expect(runAssistantTurnMock.mock.calls[0]?.[0]).toMatchObject({
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Pinned Eval tool call status (no tool was executed): Pinned tool call show_map blocked by tool policy: denyList",
            },
            { type: "text", text: "hello" },
          ],
        },
      ],
    });
    expect(input.acc.pendingNativeStatusMessages).toEqual([]);
  });
});

registerExperimentTests(params, runAssistantTurnMock);
registerJourneySkillTests(params, runAssistantTurnMock);
