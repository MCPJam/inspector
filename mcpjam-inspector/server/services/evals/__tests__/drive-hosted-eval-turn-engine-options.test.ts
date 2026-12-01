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
import type { PrepareChatV2Result } from "../../../utils/chat-v2-orchestration.js";
import { releaseHarnessSessionState } from "../../../utils/harness/harness-session-state.js";
import {
  createDiscoveryState,
  DEFAULT_TOOL_DISCOVERY_POLICY,
} from "@mcpjam/sdk";

const manager = { id: "manager" };
const selection = {
  source: "org",
  modelId: "anthropic/claude-sonnet-4.5",
  connectionRef: { kind: "orgProvider", id: "orgprov_1" },
};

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
              computerId: "computer-1",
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
};

describe("hosted eval turn engine options", () => {
  beforeEach(() => {
    runAssistantTurnMock.mockReset();
    commitHarnessSessionMock.mockReset().mockResolvedValue(true);
    vi.mocked(releaseHarnessSessionState).mockClear();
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
      computerId: "computer-1",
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
      acc: {
        ...params({}).acc,
        messageHistory: [
          { role: "tool", content: "prior tool result: receipt" },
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
        bearer: "t",
      }),
    );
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
      computerId: "computer-1",
      runtimeFingerprint: "fp",
    };
    runAssistantTurnMock.mockResolvedValueOnce({
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "ok" },
      ],
      newMessages: [{ role: "assistant", content: "ok" }],
      usage: {},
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

    await expect(driveHostedEvalTurn(input)).rejects.toThrow();

    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    expect(commitHarnessSessionMock).toHaveBeenCalledTimes(1);
    expect(releaseHarnessSessionState).not.toHaveBeenCalled();
    expect(input.acc.messageHistory).toEqual([
      { role: "user", content: "hello" },
      { role: "assistant", content: "ok" },
    ]);
  });

  it("preserves two prompt-step deltas and the complete Eval transcript", async () => {
    const input = params({ harness: "claude-code" });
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
        messages: firstMessages,
        newMessages: [firstMessages[1]!],
        usage: {},
        turnTrace: { promptIndex: 0, spans: [] },
      })
      .mockResolvedValueOnce({
        messages: secondMessages,
        newMessages: [secondMessages[1]!],
        usage: {},
        turnTrace: { promptIndex: 0, spans: [] },
      });
    const handlers = buildHostedStepHandlers({
      ...input,
      resolvePinnedServerKey: () => undefined,
      pinnedToolErrors: [],
    });

    const first = await handlers.onPrompt({
      step: { id: "first", kind: "prompt", prompt: "first prompt" },
      stepIndex: 0,
      turnOrdinal: 0,
    });
    input.acc.messageHistory.push({ role: "tool", content: "pinned result" });
    const second = await handlers.onPrompt({
      step: { id: "second", kind: "prompt", prompt: "second prompt" },
      stepIndex: 1,
      turnOrdinal: 1,
    });

    expect(first.messages).toEqual(firstMessages);
    expect(second.messages).toEqual(secondMessages);
    expect(input.acc.messageHistory).toEqual([
      ...firstMessages,
      { role: "tool", content: "pinned result" },
      ...secondMessages,
    ]);
    expect(
      runAssistantTurnMock.mock.calls.map(([options]) => options.messages),
    ).toEqual([
      [{ role: "user", content: "first prompt" }],
      [{ role: "user", content: "second prompt" }],
    ]);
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
});
