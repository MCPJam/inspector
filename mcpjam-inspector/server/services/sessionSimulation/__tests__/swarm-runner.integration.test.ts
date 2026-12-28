/**
 * swarm-runner.integration.test.ts — drives the REAL shared host-session core
 * ({@link runSyntheticHostSession}) from the swarm runner, mocking only the
 * leaf engine (`runAssistantTurn`), the model-source resolver, the transcript
 * persist, prepareChatV2 / the browser context, and the swarm backend client.
 *
 * Proves the two swarm invariants end-to-end: (1) transcripts persist with
 * swarm attribution (`sourceType/origin: "swarm"`, `journeyRunId`, `hostId`,
 * persona tags, no scenarioId/synthesisRunId), and (2) the terminal attempt is
 * reported AFTER the transcript is persisted (persist-before-terminal), with
 * the same deterministic chatSessionId used to claim it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelMessage } from "ai";

// This suite covers hosted boxes; local native execution has separate fixtures.
vi.mock("../../../config.js", async () => ({
  ...(await vi.importActual("../../../config.js")), HOSTED_MODE: true,
}));

const localFixture = vi.hoisted(() => ({ enabled: false, cleanup: vi.fn(async () => {}) }));
vi.mock("../../../utils/harness/local/run-resources.js", async () => ({
  ...(await vi.importActual("../../../utils/harness/local/run-resources.js")),
  isLocalHarnessVenue: (harness: string) => localFixture.enabled && harness === "claude-code",
  prepareLocalHarnessRun: vi.fn(async () => ({
    target: { kind: "local-native", localSessionId: "local-swarm-session", grantId: "grant", workspaceGrantId: "workspace", machineId: "machine" },
    cleanup: localFixture.cleanup,
  })),
}));

const runAssistantTurnMock = vi.fn();
const resolveSyntheticModelSourceMock = vi.fn();
const persistChatSessionToConvexMock = vi.fn();
const prepareChatV2Mock = vi.fn();
const createBrowserSessionContextMock = vi.fn();
const reportAttemptMock = vi.fn();
const swarmPersonaNextTurnMock = vi.fn();
const heartbeatJourneyRunMock = vi.fn();
const finalizePendingAttemptsMock = vi.fn();
const provisionJourneySandboxMock = vi.fn();
const releaseSandboxMock = vi.fn();

const callOrder: string[] = [];
let useRealPersistence = false;

// Phase 6: a harness runs on the attempt's OWN disposable box, so the harness
// case below goes through the control plane. Mocked here for the same reason
// the engine is — this suite exercises the real core, not real HTTP.
vi.mock("../../../utils/computers/control-plane-client.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/computers/control-plane-client.js")
  >("../../../utils/computers/control-plane-client.js");
  return {
    ...actual,
    isComputersDataPlaneConfigured: () => true,
    provisionJourneySandbox: (...args: unknown[]) =>
      provisionJourneySandboxMock(...args),
    releaseSandbox: (...args: unknown[]) => releaseSandboxMock(...args),
  };
});

vi.mock("../../../utils/assistant-turn.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/assistant-turn.js")
  >("../../../utils/assistant-turn.js");
  return {
    ...actual,
    runAssistantTurn: async (opts: { firstPersonaMessage?: () => Promise<string> }) => {
      await opts.firstPersonaMessage?.();
      return runAssistantTurnMock(opts);
    },
  };
});

vi.mock("../../../utils/org-model-config.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/org-model-config.js")
  >("../../../utils/org-model-config.js");
  return {
    ...actual,
    resolveSyntheticModelSource: (...args: unknown[]) =>
      resolveSyntheticModelSourceMock(...args),
  };
});

vi.mock("../../../utils/chat-ingestion.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/chat-ingestion.js")
  >("../../../utils/chat-ingestion.js");
  return {
    ...actual,
    persistChatSessionToConvex: (...args: unknown[]) => {
      callOrder.push("persist");
      return useRealPersistence
        ? actual.persistChatSessionToConvex(
            ...(args as Parameters<typeof actual.persistChatSessionToConvex>),
          )
        : persistChatSessionToConvexMock(...args);
    },
  };
});

vi.mock("../../../utils/chat-v2-orchestration.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/chat-v2-orchestration.js")
  >("../../../utils/chat-v2-orchestration.js");
  return {
    ...actual,
    prepareChatV2: (...args: unknown[]) => prepareChatV2Mock(...args),
  };
});

vi.mock("../../browser-session-context.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../browser-session-context.js")
  >("../../browser-session-context.js");
  return {
    ...actual,
    createBrowserSessionContext: (...args: unknown[]) =>
      createBrowserSessionContextMock(...args),
  };
});

vi.mock("../../swarm-agent.js", async () => {
  const actual = await vi.importActual<typeof import("../../swarm-agent.js")>(
    "../../swarm-agent.js"
  );
  return {
    ...actual,
    reportTargetGrounding: vi.fn(async () => ({})),
    reportAttempt: (...args: unknown[]) => {
      callOrder.push(`attempt:${(args[2] as any).status}`);
      return reportAttemptMock(...args);
    },
    swarmPersonaNextTurn: (...args: unknown[]) =>
      swarmPersonaNextTurnMock(...args),
    heartbeatJourneyRun: (...args: unknown[]) =>
      heartbeatJourneyRunMock(...args),
    finalizePendingAttempts: (...args: unknown[]) =>
      finalizePendingAttemptsMock(...args),
  };
});

import { startJourneyRun } from "../swarm-runner.js";
import { logger } from "../../../utils/logger.js";

const TURN_TRACE = {
  requestPayloads: [
    {
      turnId: "trace-turn",
      promptIndex: 0,
      stepIndex: 0,
      payload: { system: "swarm system", tools: {}, messages: [] },
    },
  ],
  turnId: "turn-1",
  promptIndex: 0,
  startedAt: 0,
  endedAt: 1,
  spans: [],
};

function fakeBrowserContext() {
  return {
    computerUseSupported: false,
    computerUseVersion: null,
    computerWidgetTools: {},
    widgetRenderObservations: [],
    browserInteractionSteps: [],
    prepareAdvertisedTools: undefined,
    setActivePromptIndex: vi.fn(),
    noteToolCallInput: vi.fn(),
    handleEngineToolResult: vi.fn(),
    handleDirectToolResultChunk: vi.fn(),
    drainNewArtifacts: vi.fn(() => ({ observations: [], steps: [] })),
    drainFollowUps: vi.fn(async () => []),
    // Terminal-artifact hook the shared core calls before teardown.
    collectVideo: vi.fn(async () => null),
    dismissCarriedWidget: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
  };
}

function baseOpts() {
  return {
    runId: "run-1",
    projectId: "proj-1",
    hosts: [
      {
        hostId: "host-1",
        hostName: "Host One",
        hostConfigId: "hc-1",
        modelId: "anthropic/claude-haiku-4.5",
        systemPrompt: "sys",
        requireToolApproval: false,
        serverIds: ["server-1"],
      },
    ],
    personaSnapshot: {
      personaId: "p1",
      name: "Persona One",
      role: "tester",
      notes: "",
    },
    sessionsPerTarget: 1,
    maxTurns: 3,
    convexHttpUrl: "https://convex.site",
    getBearer: async () => "token",
    managerFactory: async () => ({
      manager: {
        hasServer: () => false,
        executeTool: vi.fn(),
        getAllToolsMetadata: vi.fn().mockReturnValue({}),
      } as never,
      connectedServerIds: ["server-1"],
      dispose: async () => {},
    }),
  };
}

beforeEach(() => {
  useRealPersistence = false;
  localFixture.enabled = false;
  localFixture.cleanup.mockClear();
  callOrder.length = 0;
  vi.stubEnv("CONVEX_HTTP_URL", "https://convex.site");
  vi.stubGlobal("fetch", async () => Response.json({ ok: true, providers: [] }));
  reportAttemptMock.mockReset().mockResolvedValue({ ok: true, applied: true });
  heartbeatJourneyRunMock.mockReset().mockResolvedValue(undefined);
  finalizePendingAttemptsMock.mockReset().mockResolvedValue(undefined);
  let sandboxSeq = 0;
  provisionJourneySandboxMock.mockReset().mockImplementation(async () => {
    sandboxSeq += 1;
    return {
      ok: true,
      value: {
        sandboxId: `sbx_${sandboxSeq}`,
        sandboxRowId: `row_${sandboxSeq}`,
        workdir: "/home/user",
      },
    };
  });
  releaseSandboxMock.mockReset().mockResolvedValue(undefined);
  persistChatSessionToConvexMock
    .mockReset()
    .mockImplementation((options: {
      chatSessionId?: string;
      requireTraceReceipt?: boolean;
      turnTrace?: { turnId?: string };
      turnTraceExpectedPreviousUpdateId?: string | null;
    }) => Promise.resolve({
      outcome: "saved",
      version: 1,
      ...(options.requireTraceReceipt && options.turnTrace?.turnId
        ? {
            turnTraceReceipt: {
              chatSessionId: options.chatSessionId ?? "test-session",
              sessionId: "test-session-doc",
              turnId: options.turnTrace.turnId,
              updateId: "integration-trace-update",
              previousUpdateId: options.turnTraceExpectedPreviousUpdateId ?? null,
            },
          }
        : {}),
    }));
  resolveSyntheticModelSourceMock.mockReset().mockResolvedValue({
    source: "mcpjam",
  });
  prepareChatV2Mock.mockReset().mockResolvedValue({
    allTools: { search: { description: "noop" } },
    enhancedSystemPrompt: "enhanced",
    resolvedTemperature: undefined,
    progressivePlan: undefined,
    discoveryState: undefined,
  });
  createBrowserSessionContextMock
    .mockReset()
    .mockReturnValue(fakeBrowserContext());
  // One persona user turn, then end the session.
  swarmPersonaNextTurnMock
    .mockReset()
    .mockResolvedValueOnce({ message: "hello", endSession: false })
    .mockResolvedValue({ message: "", endSession: true });
  runAssistantTurnMock.mockReset().mockImplementation(async (opts: any) => ({
    messages: [...opts.messages, { role: "assistant", content: "hi back" }],
    assistantMessages: [],
    toolCalls: [],
    toolResults: [],
    turnTrace: TURN_TRACE,
    turnResult: { state: "finished", dispatch: "not-started" },
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("passes the project's provider for a bare override to the assistant", async () => {
  const modelId = "vendor/router";
  const opts = baseOpts();
  const lookup = vi.fn(async () =>
    Response.json({
      ok: true,
      providers: [{ providerKey: "custom:acme", modelIds: [modelId] }],
    }),
  );
  vi.stubGlobal("fetch", lookup);
  await startJourneyRun({
    ...opts,
    projectId: "routing-project",
    hosts: [
      {
        ...opts.hosts[0]!,
        modelId,
        resolvedSelection: { source: "legacy", modelId },
      },
    ],
  });
  expect(lookup).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      body: JSON.stringify({ projectId: "routing-project" }),
      headers: expect.objectContaining({ Authorization: "Bearer token" }),
    }),
  );
  expect(runAssistantTurnMock).toHaveBeenCalledWith(
    expect.objectContaining({
      modelDefinition: expect.objectContaining({
        id: modelId,
        provider: "custom",
        customProviderName: "acme",
        hosted: false,
      }),
    }),
  );
});

describe("swarm runner — sponsored conversation, real core", () => {
  const sponsoredOpts = () => ({
    ...baseOpts(),
    hosts: [{ ...baseOpts().hosts[0]!, targetId: "target-1" }],
    sessionFunding: [
      { targetId: "target-1", sessionIdx: 0, funding: "starter" as const },
    ],
  });

  it("puts the platform claim on the host step and the service-token flag on the persona call", async () => {
    await startJourneyRun(sponsoredOpts());

    const turnOpts = runAssistantTurnMock.mock.calls[0]![0] as any;
    expect(turnOpts.extraBodyFields).toMatchObject({
      billingFeature: "swarm_starter",
      journeyRunId: "run-1",
      hostId: "host-1",
      targetId: "target-1",
      sessionIdx: 0,
    });
    expect(swarmPersonaNextTurnMock.mock.calls[0]![2]).toMatchObject({
      sponsored: true,
    });
    const terminal = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .find((a) => a.status !== "running")!;
    expect(terminal.status).toBe("succeeded");
  });

  it("sends no claim for a credit-funded conversation of the same run", async () => {
    await startJourneyRun({
      ...sponsoredOpts(),
      sessionFunding: [
        { targetId: "target-1", sessionIdx: 0, funding: "credits" as const },
      ],
    });

    const turnOpts = runAssistantTurnMock.mock.calls[0]![0] as any;
    expect(turnOpts.extraBodyFields).not.toHaveProperty("billingFeature");
    expect(
      swarmPersonaNextTurnMock.mock.calls[0]![2].sponsored,
    ).toBeUndefined();
  });

  it("ends a platform-capacity refusal as failed with platform copy, once, never as an org cap or a paid retry", async () => {
    runAssistantTurnMock
      .mockReset()
      .mockRejectedValue(
        new Error("MCPJam capacity is exhausted (platform_capacity, HTTP 429)"),
      );

    await startJourneyRun(sponsoredOpts());

    // One attempt at the step: capacity is never a transient admission wait.
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
    const terminal = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .find((a) => a.status !== "running")!;
    expect(terminal).toMatchObject({
      status: "failed",
      errorCode: "platform_capacity",
    });
    expect(terminal.errorMessage).toMatch(/sponsored capacity/i);
    expect(terminal.errorMessage).not.toMatch(/credit|upgrade|top.?up/i);
    expect(
      finalizePendingAttemptsMock.mock.calls.some(
        (c) => c[2].errorCode === "spend_cap_exceeded",
      ),
    ).toBe(false);
  });

  it("refuses a sponsored step whose model resolves to BYOK instead of running it on the org's key", async () => {
    resolveSyntheticModelSourceMock.mockReset().mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });

    await startJourneyRun(sponsoredOpts());

    expect(runAssistantTurnMock).not.toHaveBeenCalled();
    const terminal = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .find((a) => a.status !== "running")!;
    expect(terminal).toMatchObject({
      status: "failed",
      errorCode: "swarm_sponsorship_rejected",
    });
  });
});

describe("swarm runner — real core integration", () => {
  it("shows the persona only the latest OpenCode turn's redacted tool observations", async () => {
    const firstTurn: ModelMessage[] = [
      {
        role: "assistant",
        content: [
          { type: "tool-call", toolCallId: "call-1", toolName: "record_marker", input: {} },
          { type: "tool-call", toolCallId: "call-2", toolName: "read_marker", input: {} },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "record_marker",
            output: {
              type: "json",
              value: { receipt: "marker-001", access_token: "fixture-secret", extra: "x".repeat(800) + "past-limit" },
            },
          },
          {
            type: "tool-result",
            toolCallId: "call-2",
            toolName: "read_marker",
            output: { type: "error-text", value: "read failed" },
          },
        ],
      },
      { role: "assistant", content: "I recorded it." },
    ];
    runAssistantTurnMock.mockImplementationOnce(async (opts: { messages: ModelMessage[] }) => ({
      messages: [...opts.messages, ...firstTurn],
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      turnTrace: TURN_TRACE,
      turnResult: { state: "finished", dispatch: "not-started" },
    }));
    swarmPersonaNextTurnMock
      .mockReset()
      .mockResolvedValueOnce({ message: "record a marker", endSession: false })
      .mockResolvedValueOnce({ message: "thanks", endSession: false })
      .mockResolvedValue({ message: "", endSession: true });
    const opts = baseOpts();
    await startJourneyRun({
      ...opts,
      hosts: [{
        ...opts.hosts[0]!,
        harness: "opencode",
        computer: { kind: "personal" },
        computerEnvironment: { environmentId: "env-img-1", environmentBuildId: "bld-1" },
      }],
    });

    expect(swarmPersonaNextTurnMock).toHaveBeenCalledTimes(3);
    const secondRequest = swarmPersonaNextTurnMock.mock.calls[1]?.[2].transcriptSoFar;
    const reply = secondRequest.at(-1).content;
    expect(reply).toContain("I recorded it.");
    expect(reply).toContain("Current-turn tool observations");
    expect(reply).toContain('Tool "record_marker" — success: {"receipt":"marker-001"');
    expect(reply).toContain('Tool "read_marker" — failure: "read failed"');
    expect(reply).toContain("[REDACTED]");
    expect(reply).not.toContain("fixture-secret");
    expect(reply).not.toContain("past-limit");
    expect(swarmPersonaNextTurnMock.mock.calls[2]?.[2].transcriptSoFar).toEqual([
      { role: "user", content: "record a marker" },
      { role: "assistant", content: "I recorded it." },
      { role: "user", content: "thanks" },
      { role: "assistant", content: "hi back" },
    ]);
    expect(persistChatSessionToConvexMock.mock.calls.at(-1)?.[0].sessionMessages).toEqual([
      { role: "user", content: "record a marker" },
      ...firstTurn,
      { role: "user", content: "thanks" },
      { role: "assistant", content: "hi back" },
    ]);
  });

  it("persists the transcript with swarm attribution before reporting the terminal", async () => {
    await startJourneyRun(baseOpts());

    // Transcript persisted with swarm attribution + the claim chatSessionId.
    expect(persistChatSessionToConvexMock).toHaveBeenCalled();
    const persistArgs = persistChatSessionToConvexMock.mock.calls.at(-1)![0];
    expect(persistArgs).toMatchObject({
      chatSessionId: "synth_run-1_host-1_0",
      sourceType: "swarm",
      origin: "swarm",
      journeyRunId: "run-1",
      hostId: "host-1",
      personaId: "p1",
      personaLabel: "Persona One",
      synthetic: true,
    });
    // Swarm carries no scenario surface identifiers.
    expect(persistArgs.scenarioId).toBeUndefined();
    expect(persistArgs.synthesisRunId).toBeUndefined();

    // The hosted turn body forwarded journeyRunId (backend spend attribution).
    const turnOpts = runAssistantTurnMock.mock.calls[0]![0] as any;
    expect(turnOpts.extraBodyFields?.journeyRunId).toBe("run-1");
    expect(turnOpts.synthesisRunId).toBeUndefined();

    // Ordering: claim (running) → persist → terminal (succeeded).
    expect(callOrder).toEqual([
      "attempt:running",
      "persist",
      "attempt:succeeded",
    ]);

    // Terminal reuses the claim chatSessionId.
    const terminal = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .find((a) => a.status === "succeeded")!;
    expect(terminal.chatSessionId).toBe("synth_run-1_host-1_0");
  });

  it("harness host: SUPPLIES a harnessMcpProxy + threads swarm continuity identity into the turn, and rides the swarm-chat resume-state commit into the transcript persist", async () => {
    // A harness turn returns a §3 resume-state commit as its 3rd
    // onConversationComplete arg; runAssistantTurn surfaces it on the result.
    // For swarm it carries ownerType "swarm-chat" (the backend derives the
    // lane's journeyRunId/hostId from the ingest's top-level swarm attribution).
    const swarmCommit = {
      ownerType: "swarm-chat" as const,
      chatSessionId: "synth_run-1_host-1_0",
      leaseId: "lease-1",
      expectedStateVersion: 1,
      harnessId: "claude-code" as const,
      harnessSessionId: "hs-1",
      resumeState: { cursor: 7 },
      computerId: "computer-1",
      runtimeFingerprint: "fp-1",
    };
    runAssistantTurnMock.mockReset().mockImplementation(async (opts: any) => ({
      messages: [...opts.messages, { role: "assistant", content: "hi back" }],
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      turnTrace: TURN_TRACE,
      turnResult: { state: "finished", dispatch: "not-started" },
      harnessSessionCommit: swarmCommit,
    }));

    // UN-SKIPPED by phase 6. The flag removal briefly made harness targets
    // unconditionally refused (no ephemeral binding existed for them yet), so
    // this case was parked rather than rewritten — its assertions are the only
    // coverage of the harness proxy plane, the swarm continuity identity, and
    // the resume-state commit riding /ingest-chat. A harness now runs on the
    // attempt's own disposable box, so the turn happens again and they hold.
    const opts = baseOpts();
    await startJourneyRun({
      ...opts,
      hosts: [
        {
          ...opts.hosts[0]!,
          harness: "claude-code" as const,
          // Phase 6 preconditions for a harness to get a box at all: a computer
          // attached, and an image the run froze at launch. Without both the
          // target is refused before the turn — which is the point of the rule.
          computer: { kind: "personal" as const },
          computerEnvironment: {
            environmentId: "env-img-1",
            environmentBuildId: "bld-1",
          },
        },
      ],
    } as any);

    // (a) The harness turn was SUPPLIED a MCP-proxy plane strategy (without it
    // runHarnessTurn throws for a harness host with MCP servers) + the swarm
    // continuity identity (journeyRunId + hostId) for the swarm-chat owner lane.
    const turnOpts = runAssistantTurnMock.mock.calls[0]![0] as any;
    expect(turnOpts.harness).toBe("claude-code");
    expect(turnOpts.harnessMcpProxy).toBeDefined();
    expect(turnOpts.harnessMcpProxy.plane).toBe("web-authorized");
    expect(turnOpts.journeyRunId).toBe("run-1");
    expect(turnOpts.hostId).toBe("host-1");

    // (b) The swarm-chat resume-state commit rides /ingest-chat atomically with
    // the transcript (the caller-persist path — nothing else commits it).
    const persistArgs = persistChatSessionToConvexMock.mock.calls.at(-1)![0];
    expect(persistArgs.harnessSessionCommit).toMatchObject({
      ownerType: "swarm-chat",
      chatSessionId: "synth_run-1_host-1_0",
      harnessSessionId: "hs-1",
    });
  });
});

it("waits for a transient persona refusal and completes the same session", async () => {
  vi.useFakeTimers();
  swarmPersonaNextTurnMock
    .mockReset()
    .mockRejectedValueOnce(
      new Error(
        'swarm-agent https://example.test/turn failed (429): {"code":"user_rate_limit","refusalReason":"holds_committed","retryAfter":15000,"error":"MCPJam model limit reached for the moment."}',
      ),
    )
    .mockResolvedValueOnce({ message: "hello", endSession: false })
    .mockResolvedValue({ message: "", endSession: true });
  const run = startJourneyRun(baseOpts());
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(swarmPersonaNextTurnMock).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(15000);
  await run;
  expect(
    reportAttemptMock.mock.calls.some((c) => c[2].status === "succeeded"),
  ).toBe(true);
  expect(swarmPersonaNextTurnMock).toHaveBeenCalledTimes(3);
  expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
});

it("runs a local Claude swarm through the shared core without reserving a cloud box", async () => {
  localFixture.enabled = true;
  const opts = baseOpts();
  await startJourneyRun({
    ...opts,
    hosts: [{ ...opts.hosts[0]!, harness: "claude-code" }],
    localHarnessActor: { credential: "authkit", subject: "user", userId: "authkit:user" },
  } as any);
  expect(runAssistantTurnMock).toHaveBeenCalled();
  const turn = runAssistantTurnMock.mock.calls[0]![0] as any;
  expect(turn.harness).toBe("claude-code");
  expect(turn.harnessExecutionTarget).toMatchObject({ localSessionId: "local-swarm-session" });
  expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
  expect(localFixture.cleanup).toHaveBeenCalledOnce();
  expect(persistChatSessionToConvexMock).toHaveBeenCalled();
});

const PERSISTENCE_COMMIT = {
  ownerType: "swarm-chat" as const,
  chatSessionId: "synth_run-1_host-1_0",
  leaseId: "lease-1",
  expectedStateVersion: 1,
  harnessId: "claude-code" as const,
  harnessSessionId: "hs-1",
  resumeState: { cursor: 7 },
  computerId: "computer-1",
  runtimeFingerprint: "fp-1",
};
const UNKNOWN_RESULT_MESSAGE =
  "Couldn't confirm this turn's result. Verify whether the original tool action completed before starting another run; another run could repeat that action.";
const UNSAVED_RESULT_MESSAGE =
  "Couldn't save this turn's result. Verify whether the original tool action completed before starting another run; another run could repeat that action.";

function persistenceHarnessOptions(requestId = "request-1") {
  runAssistantTurnMock.mockImplementation(async (opts: { messages: unknown[] }) => ({
    messages: [...opts.messages, { role: "assistant", content: "hi back" }],
    assistantMessages: [], toolCalls: [], toolResults: [], turnTrace: TURN_TRACE,
    turnResult: { state: "finished", dispatch: "not-started" },
    ...(requestId ? { harnessRequestId: requestId } : {}),
    harnessSessionCommit: PERSISTENCE_COMMIT,
  }));
  const opts = baseOpts();
  return {
    ...opts,
    hosts: [{
      ...opts.hosts[0]!, harness: "claude-code" as const,
      computer: { kind: "personal" as const },
      computerEnvironment: { environmentId: "env-img-1", environmentBuildId: "bld-1" },
    }],
  };
}

describe("swarm harness persistence HTTP boundary", () => {
  it.each([
    {
      kind: "duplicate",
      response: { skipped: true, duplicateTurn: true, version: 1 },
      status: 200,
      failed: true,
      unknown: true,
    },
    {
      kind: "legacy skip",
      response: { skipped: true, version: 1 },
      status: 200,
      failed: true,
    },
    {
      kind: "version conflict",
      response: { code: "VERSION_CONFLICT", currentVersion: 2 },
      status: 409,
      failed: true,
    },
    {
      kind: "validation failure",
      response: { error: "invalid transcript" },
      status: 400,
      failed: true,
    },
  ])(
    "$kind stops or continues according to the persisted receipt",
    async ({ response, status, failed, unknown = false }) => {
      useRealPersistence = true;
      const fetchMock = vi.fn(
        async (input: string | URL | Request, init?: RequestInit) => {
          if (!String(input).endsWith("/ingest-chat")) {
            return Response.json({ ok: true });
          }
          const request = JSON.parse(String(init?.body));
          const turnTraceReceipt = request.turnTraceUpdateId
            ? {
                chatSessionId: request.chatSessionId,
                sessionId: "session-doc",
                turnId: request.turnId,
                updateId: request.turnTraceUpdateId,
                previousUpdateId:
                  request.turnTraceExpectedPreviousUpdateId ?? null,
              }
            : undefined;
          return Response.json(
            {
              ...response,
              sessionId: "session-doc",
              ...(turnTraceReceipt ? { turnTraceReceipt } : {}),
            },
            { status },
          );
        },
      );
      vi.stubGlobal("fetch", fetchMock);
      await startJourneyRun(persistenceHarnessOptions());

      expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
      expect(swarmPersonaNextTurnMock).toHaveBeenCalledTimes(failed ? 1 : 2);
      const calls = fetchMock.mock.calls.map(([url, init]) => ({
        url: String(url),
        body: JSON.parse(String(init?.body)),
      }));
      const ingests = calls.filter(({ url }) => url.endsWith("/ingest-chat"));
      expect(ingests).toHaveLength(1);
      expect(ingests[0]?.body.harnessSessionCommit).toEqual(PERSISTENCE_COMMIT);
      const releases = calls.filter(({ url }) =>
        url.endsWith("/session-state/release"),
      );
      expect(releases).toHaveLength(0);
      const unknownResults = calls.filter(({ url }) =>
        url.endsWith("/session-state/unknown-result"),
      );
      expect(unknownResults).toHaveLength(failed ? 1 : 0);
      if (failed) {
        expect(unknownResults[0]?.body).toEqual({
          projectId: "proj-1",
          ownerType: "swarm-chat",
          chatSessionId: PERSISTENCE_COMMIT.chatSessionId,
          harnessId: "claude-code",
          leaseId: "lease-1",
          requestId: "request-1",
          journeyRunId: "run-1",
          hostId: "host-1",
        });
        expect(reportAttemptMock).toHaveBeenLastCalledWith(
          expect.anything(),
          expect.anything(),
          expect.objectContaining({
            status: "failed",
            errorCode: unknown
              ? "harness_persistence_unknown"
              : "harness_persistence_failed",
            errorMessage: unknown
              ? UNKNOWN_RESULT_MESSAGE
              : UNSAVED_RESULT_MESSAGE,
          }),
        );
      } else {
        expect(reportAttemptMock).toHaveBeenLastCalledWith(
          expect.anything(),
          expect.anything(),
          expect.objectContaining({ status: "succeeded" }),
        );
      }
      expect(
        calls.some(({ url }) => url.endsWith("/session-state/commit")),
      ).toBe(false);
    },
  );
});

describe("swarm harness persistence failures without a usable receipt", () => {
  const UNSAVED = expect.objectContaining({
    status: "failed",
    errorCode: "harness_persistence_failed",
    errorMessage: UNSAVED_RESULT_MESSAGE,
  });

  /** Fake Convex: `/ingest-chat` and the lane fence answer as told. */
  function stubConvex(answers: {
    ingest?: () => Response;
    release?: () => Response;
  }) {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/ingest-chat") && answers.ingest)
        return answers.ingest();
      if (url.endsWith("/session-state/release") && answers.release) {
        return answers.release();
      }
      return Response.json({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    const posted = (suffix: string) =>
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith(suffix));
    return { posted };
  }

  it("marks the lane unknown and fails the session after exhausted 5xx retries", async () => {
    useRealPersistence = true;
    const { posted } = stubConvex({
      ingest: () => Response.json({ error: "down" }, { status: 503 }),
    });

    await startJourneyRun(persistenceHarnessOptions());

    const ingests = posted("/ingest-chat").map(([, init]) => JSON.parse(String(init?.body)));
    expect(ingests.filter((body) => body.harnessSessionCommit)).toHaveLength(3);
    for (const body of ingests.filter((body) => !body.harnessSessionCommit)) {
      expect(body.sessionMessages).toEqual([]);
      expect(body.turnTrace).toBeUndefined();
    }
    expect(posted("/session-state/unknown-result")).toHaveLength(1);
    expect(posted("/session-state/release")).toHaveLength(0);
    expect(swarmPersonaNextTurnMock).toHaveBeenCalledTimes(1);
    expect(reportAttemptMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      UNSAVED,
    );
  }, 10_000);

  it("marks the lane unknown when the ingest body cannot be serialized", async () => {
    useRealPersistence = true;
    const opts = persistenceHarnessOptions();
    const resumeState: Record<string, unknown> = {};
    resumeState.self = resumeState;
    runAssistantTurnMock.mockImplementation(
      async (turn: { messages: unknown[] }) => ({
        messages: [...turn.messages, { role: "assistant", content: "hi back" }],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: TURN_TRACE,
        turnResult: { state: "finished", dispatch: "not-started" },
        harnessRequestId: "request-1",
        // JSON.stringify throws on a cycle, so the save throws before any request.
        harnessSessionCommit: { ...PERSISTENCE_COMMIT, resumeState },
      }),
    );
    const { posted } = stubConvex({});

    await startJourneyRun(opts);

    // Nothing carrying the commit was sent; the lane was fenced instead.
    for (const [, init] of posted("/ingest-chat")) {
      expect(
        JSON.parse(String(init?.body)).harnessSessionCommit,
      ).toBeUndefined();
    }

    expect(posted("/session-state/unknown-result")).toHaveLength(1);
    expect(posted("/session-state/release")).toHaveLength(0);
    expect(swarmPersonaNextTurnMock).toHaveBeenCalledTimes(1);
    expect(reportAttemptMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      UNSAVED,
    );
  });

  it("fails closed when a harness turn omits its disposition", async () => {
    const opts = persistenceHarnessOptions();
    runAssistantTurnMock.mockImplementationOnce(
      async (turn: { messages: unknown[] }) => ({
        messages: [...turn.messages, { role: "assistant", content: "hi back" }],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: TURN_TRACE,
        harnessSessionCommit: PERSISTENCE_COMMIT,
      }),
    );
    const { posted } = stubConvex({});

    await startJourneyRun(opts);

    expect(posted("/ingest-chat")).toHaveLength(0);
    expect(reportAttemptMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        status: "failed",
        errorMessage: "turn result is missing",
      }),
    );
  });

  it("keeps the session failed without releasing the lane after an unsaved transcript", async () => {
    useRealPersistence = true;
    const { posted } = stubConvex({
      ingest: () =>
        Response.json({ error: "invalid transcript" }, { status: 400 }),
    });

    await startJourneyRun(persistenceHarnessOptions());

    expect(posted("/session-state/unknown-result")).toHaveLength(1);
    expect(posted("/session-state/release")).toHaveLength(0);
    expect(reportAttemptMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      UNSAVED,
    );
  });

  it("leaves an emulated turn's persist throw as it was", async () => {
    persistChatSessionToConvexMock.mockRejectedValue(new Error("boom"));
    const { posted } = stubConvex({});

    await startJourneyRun(baseOpts());

    expect(posted("/session-state/release")).toHaveLength(0);
    expect(reportAttemptMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.not.objectContaining({ errorCode: "harness_persistence_failed" }),
    );
  });
});
