import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const acquireLocalSlotMock = vi.hoisted(() => vi.fn(async (_signal?: AbortSignal) => () => {}));
const prepareLocalHarnessRunMock = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/harness/local/run-resources.js", async () => ({ ...(await vi.importActual("../../../utils/harness/local/run-resources.js")), isLocalHarnessVenue: () => false, acquireLocalHarnessSlot: (signal?: AbortSignal) => acquireLocalSlotMock(signal), prepareLocalHarnessRun: (...args: unknown[]) => prepareLocalHarnessRunMock(...args) }));
/**
 * swarm-runner.sandbox.test.ts — the per-attempt ephemeral sandbox (B-isolation).
 *
 * Drives the REAL swarm runner and the real shared core, mocking only the
 * control-plane HTTP client, so what these tests assert is the actual
 * provision → bind → release ordering the runner performs.
 *
 * The properties that matter, and why:
 *   - two sessions of one target get TWO DISTINCT boxes. This is the whole
 *     point: sharing one box is the contamination bug #3595 suppressed bash to
 *     avoid;
 *   - release fires on success, on session failure, AND on run abort. A leaked
 *     box costs money until the GC cron reaps it;
 *   - a provision failure fails THAT ATTEMPT rather than running it bash-less.
 *     A degraded-but-green run is harder to notice than a red one;
 *   - a harness target never reaches the harness turn under the flag. It would
 *     otherwise reserve the launcher's shared personal computer while the bash
 *     path looked isolated.
 */

const runAssistantTurnMock = vi.fn();
const resolveSyntheticModelSourceMock = vi.fn();
const persistChatSessionToConvexMock = vi.fn();
const prepareChatV2Mock = vi.fn();
type BrowserSessionContextOptions = Parameters<
  typeof import("../../browser-session-context.js").createBrowserSessionContext
>[0];
type BrowserSessionContextFactory = (
  options: BrowserSessionContextOptions,
) => unknown;
const createBrowserSessionContextMock = vi.fn<BrowserSessionContextFactory>();
const reportAttemptMock = vi.fn();
const swarmPersonaNextTurnMock = vi.fn();
const heartbeatJourneyRunMock = vi.fn();
const provisionJourneySandboxMock = vi.fn();
const releaseSandboxMock = vi.fn();
const touchSandboxMock = vi.fn(async () => ({ outcome: "touched" as const }));
const resolveHostToolsMock = vi.fn();
const resolveBrowserSecretsMock = vi.fn();
const resolveHarnessSandboxMock = vi.fn();
const dataPlaneConfiguredMock = vi.fn(() => true);
const finalizePendingAttemptsMock = vi.fn(async () => undefined);
const sharedInterfaceEnabledMock = vi.hoisted(() =>
  vi.fn(async (_authHeader?: string) => false),
);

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
    resolveHostModelDefinition: async ({ modelId }: { modelId: string }) =>
      actual.buildSyntheticModelDefinition(modelId),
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
    persistChatSessionToConvex: (...args: unknown[]) =>
      persistChatSessionToConvexMock(...args),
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

vi.mock("../../../utils/secrets/browser-secrets.js", () => ({
  resolveBrowserSecrets: (...args: unknown[]) =>
    resolveBrowserSecretsMock(...args),
}));

vi.mock("../../browser-session-context.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../browser-session-context.js")
  >("../../browser-session-context.js");
  return {
    ...actual,
    createBrowserSessionContext: (options: BrowserSessionContextOptions) =>
      createBrowserSessionContextMock(options),
  };
});

vi.mock("../../swarm-agent.js", async () => {
  const actual = await vi.importActual<typeof import("../../swarm-agent.js")>(
    "../../swarm-agent.js"
  );
  return {
    ...actual,
    reportTargetGrounding: vi.fn(async () => ({})),
    reportAttempt: (...args: unknown[]) => reportAttemptMock(...args),
    swarmPersonaNextTurn: (...args: unknown[]) =>
      swarmPersonaNextTurnMock(...args),
    heartbeatJourneyRun: (...args: unknown[]) =>
      heartbeatJourneyRunMock(...args),
    finalizePendingAttempts: (...args: unknown[]) =>
      finalizePendingAttemptsMock(...(args as [])),
  };
});

// The hosted recording: an attempt's box is the only place its video ever
// exists, so the collect has to happen while that box is still alive.
const collectHostedRecordingMock = vi.fn();
vi.mock("../../browserd/hosted-recording.js", () => ({
  collectHostedRecordingBeforeRelease: (...args: unknown[]) =>
    collectHostedRecordingMock(...args),
}));

// The outbox the collected video is staged on — the SAME one the local
// harness's replay rides.
const stageVideoMock = vi.fn();
const outboxFlushMock = vi.fn();
vi.mock("../../browser-artifact-outbox.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../browser-artifact-outbox.js")
  >("../../browser-artifact-outbox.js");
  return {
    ...actual,
    createBrowserArtifactOutbox: (...args: unknown[]) => {
      const real = (
        actual.createBrowserArtifactOutbox as never as (
          ...a: unknown[]
        ) => Record<string, unknown>
      )(...args);
      return {
        ...real,
        stageVideo: (...a: unknown[]) => stageVideoMock(...a),
        flush: (...a: unknown[]) => {
          // THE SPY'S ANSWER WINS when a test gives it one. Returning the real
          // flush unconditionally would discard a `mockImplementation`, and a
          // test that stubs a never-settling flush would silently exercise the
          // real one instead — passing while testing nothing.
          const stubbed = outboxFlushMock(...a);
          if (stubbed !== undefined) return stubbed;
          return (real.flush as (...b: unknown[]) => unknown)(...a);
        },
      };
    },
  };
});

vi.mock("../../../utils/computers/control-plane-client.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/computers/control-plane-client.js")
  >("../../../utils/computers/control-plane-client.js");
  return {
    ...actual,
    // The runner gates on this before touching the sandbox path at all: a
    // server that can provision but not release would burn paid boxes.
    isComputersDataPlaneConfigured: () => dataPlaneConfiguredMock(),
    provisionJourneySandbox: (...args: unknown[]) =>
      provisionJourneySandboxMock(...args),
    releaseSandbox: (...args: unknown[]) => releaseSandboxMock(...args),
    touchSandbox: (...args: unknown[]) => touchSandboxMock(...(args as [])),
  };
});

// Whether this replica could advertise a hosted browser: the backend's
// exposure verdict, which the desktop trigger asks before booking a box.
const hostedBrowserAdvertisableMock = vi.hoisted(() => vi.fn(() => true));
vi.mock("../../../utils/computers/runtime-config.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/computers/runtime-config.js")
  >("../../../utils/computers/runtime-config.js");
  return {
    ...actual,
    hostedBrowserAdvertisable: () => hostedBrowserAdvertisableMock(),
  };
});

// Spy on the tool resolver so we can inspect the ctx the shared core builds —
// specifically, whether the trusted binding arrived.
vi.mock("../../../utils/built-in-tools/registry.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/built-in-tools/registry.js")
  >("../../../utils/built-in-tools/registry.js");
  return {
    ...actual,
    resolveHostTools: (...args: unknown[]) => {
      resolveHostToolsMock(...args);
      return (actual.resolveHostTools as never as (...a: unknown[]) => unknown)(
        ...args
      );
    },
  };
});

vi.mock("../../../utils/shared-client-rollout.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/shared-client-rollout.js")
  >("../../../utils/shared-client-rollout.js");
  return { ...actual, sharedInterfaceEnabled: sharedInterfaceEnabledMock };
});

// The harness sandbox resolver is the thing a harness target must NEVER reach:
// it reserves the launcher's PERSONAL computer.
//
// Mocked at its DEFINING module. `run-harness-turn.ts` imports it locally and
// never re-exports it, so mocking that namespace would intercept nothing and
// this assertion would pass no matter what the runner did — false confidence on
// exactly the guarantee that matters most here.
vi.mock("../../../utils/harness/resolve-sandbox.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/harness/resolve-sandbox.js")
  >("../../../utils/harness/resolve-sandbox.js");
  return {
    ...actual,
    resolveHarnessSandbox: (...args: unknown[]) =>
      resolveHarnessSandboxMock(...args),
  };
});

import {
  startJourneyRun,
  type StartJourneyRunOptions,
} from "../swarm-runner.js";
import type { PinnedHostExecutionSpec } from "../../swarm-agent.js";
import { provisionAttemptSandbox } from "../swarm-sandbox.js";
import { harnessBoxHeartbeatIntervalMs } from "../../../utils/harness/harness-box.js";
import { nativeMcpApprovalDriver } from "../../../utils/harness/scoped-native-approval.js";
import { registerSwarmNativeWidgetPolicyCases } from "./swarm-runner-native-widget-policy.cases.js";
import { CLIENT_PAGE_VERSION } from "../../../../shared/client-page-version";
import { resolveClientPresentation } from "../../../../shared/client-presentation/resolve";
import { HARNESS_CLIENT_PAGE_BUNDLE_HASH } from "../../../utils/browser-harness/HarnessPageBundle.generated";

const TURN_TRACE = {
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
    collectVideo: vi.fn(async () => null),
    dismissCarriedWidget: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
  };
}

/** Per-test tweaks to the single pinned target. Typed against the real spec so
 * a rename can't silently make an override a no-op. */
type TargetOverrides = Partial<PinnedHostExecutionSpec>;

function baseOpts(
  target: TargetOverrides = {},
  sessionsPerTarget = 1
): StartJourneyRunOptions {
  return {
    runId: "run-1",
    projectId: "proj-1",
    hosts: [
      {
        hostId: "host-1",
        targetId: "environment:env-1",
        hostName: "Host One",
        hostConfigId: "hc-1",
        modelId: "anthropic/claude-haiku-4.5",
        systemPrompt: "sys",
        requireToolApproval: false,
        serverIds: ["server-1"],
        builtInToolIds: ["bash"],
        computer: { kind: "personal" as const },
        computerEnvironment: {
          environmentId: "env-img-1",
          environmentBuildId: "bld-1",
        },
        ...target,
      },
    ],
    personaSnapshot: {
      personaId: "p1",
      name: "Persona One",
      role: "tester",
      notes: "",
    },
    sessionsPerTarget,
    maxTurns: 3,
    convexHttpUrl: "https://convex.site",
    getBearer: async () => "token",
    managerFactory: async () => ({
      manager: {
        hasServer: () => false,
        getManagedClient: vi.fn().mockReturnValue({}),
        listTools: async () => ({
          tools: ["open_view_a", "open_view_b"].map(name => ({
            name, annotations: { readOnlyHint: true },
          })),
        }),
        executeTool: vi.fn(),
        getAllToolsMetadata: vi.fn().mockReturnValue({}),
      } as never,
      connectedServerIds: ["server-1"],
      dispose: async () => {},
    }),
  };
}

function runBudgets(
  runTimeoutMs: number
): NonNullable<StartJourneyRunOptions["budgets"]> {
  return {
    turnTimeoutMs: 5 * 60_000,
    unitTimeoutMs: 20 * 60_000,
    runTimeoutMs,
    turnRetries: 2,
    sources: {
      turnTimeoutMs: "default",
      unitTimeoutMs: "default",
      runTimeoutMs: "default",
      turnRetries: "default",
    },
  };
}

/** Two independent targets in one run, so blast radius is observable. */
function twoTargetOpts(
  first: TargetOverrides,
  second: TargetOverrides
): StartJourneyRunOptions {
  const base = baseOpts();
  const template = base.hosts[0]!;
  return {
    ...base,
    hosts: [
      {
        ...template,
        hostId: "host-1",
        targetId: "environment:env-1",
        ...first,
      },
      {
        ...template,
        hostId: "host-2",
        targetId: "environment:env-2",
        ...second,
      },
    ],
  };
}

/** Every ctx `resolveHostTools` was called with, in order. */
function resolverContexts(): Array<Record<string, unknown>> {
  return resolveHostToolsMock.mock.calls.map(
    (call) => call[1] as Record<string, unknown>
  );
}

/** Every terminal (non-`running`) attempt report the runner made. */
function terminalReports(): Array<Record<string, unknown>> {
  return reportAttemptMock.mock.calls
    .map((call) => call[2] as Record<string, unknown>)
    .filter((body) => body.status !== "running");
}

beforeEach(() => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://convex.site");
  acquireLocalSlotMock.mockReset().mockImplementation(async () => () => {});
  prepareLocalHarnessRunMock.mockReset();
  // A deployment that CAN run hosted browsers — see the "declines to book a
  // desktop" case for the other side of it.
  hostedBrowserAdvertisableMock.mockReset().mockReturnValue(true);
  sharedInterfaceEnabledMock.mockReset().mockResolvedValue(false);
  let seq = 0;
  provisionJourneySandboxMock.mockReset().mockImplementation(async (...args) => {
    seq += 1;
    const requested = (args[0] as { runtimeKind?: string } | undefined)
      ?.runtimeKind;
    return {
      ok: true,
      value: {
        sandboxId: `sbx_${seq}`,
        sandboxRowId: `row_${seq}`,
        workdir: "/home/user",
        // A current control plane answers with the kind it ACTUALLY booted.
        // Echoing the request is what that looks like; a backend that predates
        // per-run desktops omits the field, which the runner now refuses
        // rather than silently accepting a browser-less box.
        ...(requested ? { runtimeKind: requested } : {}),
      },
    };
  });
  releaseSandboxMock.mockReset().mockResolvedValue(undefined);
  collectHostedRecordingMock.mockReset().mockResolvedValue(null);
  stageVideoMock.mockReset().mockResolvedValue(undefined);
  outboxFlushMock.mockReset();
  dataPlaneConfiguredMock.mockReset().mockReturnValue(true);
  resolveHostToolsMock.mockReset();
  resolveBrowserSecretsMock.mockReset().mockResolvedValue([]);
  resolveHarnessSandboxMock.mockReset();
  reportAttemptMock.mockReset().mockResolvedValue({ ok: true, applied: true });
  heartbeatJourneyRunMock.mockReset().mockResolvedValue(undefined);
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
              updateId: "sandbox-trace-update",
              previousUpdateId: options.turnTraceExpectedPreviousUpdateId ?? null,
            },
          }
        : {}),
    }));
  resolveSyntheticModelSourceMock
    .mockReset()
    .mockResolvedValue({ source: "mcpjam" });
  prepareChatV2Mock.mockReset().mockResolvedValue({
    allTools: {},
    enhancedSystemPrompt: "enhanced",
    resolvedTemperature: undefined,
    progressivePlan: undefined,
    discoveryState: undefined,
  });
  createBrowserSessionContextMock
    .mockReset()
    // A FACTORY, not a fixed value: the two-session test would otherwise hand
    // both sessions the same context object and the same spies.
    .mockImplementation(() => fakeBrowserContext());
  swarmPersonaNextTurnMock
    .mockReset()
    .mockResolvedValue({ message: "", endSession: true });
  runAssistantTurnMock.mockReset().mockImplementation(async (opts: never) => ({
    messages: [
      ...(opts as { messages: unknown[] }).messages,
      { role: "assistant", content: "hi" },
    ],
    assistantMessages: [],
    toolCalls: [],
    toolResults: [],
    turnTrace: TURN_TRACE,
    turnResult: { state: "finished", dispatch: "not-started" },
  }));
});

afterEach(() => {
  // Unconditionally, so a run that rejects between `useFakeTimers()` and its
  // matching restore can't leak a frozen clock into the next test and produce
  // a confusing cascade. Cheap, and it covers every fake-timer test here.
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

/** A successful fixture must send a message and exercise the assistant. */
function personaDrivesOneTurn(): void {
  // Keyed on the transcript, not a counter: a counter would be shared across
  // the run's sessions and silently end the second one before its first turn.
  swarmPersonaNextTurnMock.mockImplementation(
    async (_url: unknown, _bearer: unknown, args: unknown) => {
      const transcript =
        (args as { transcriptSoFar?: unknown[] })?.transcriptSoFar ?? [];
      return transcript.length === 0
        ? { message: "hello", endSession: false }
        : { message: "", endSession: true };
    }
  );
}

/** The handler options of the Nth executed turn. */
function turnOptions(index = 0): Record<string, unknown> {
  const call = runAssistantTurnMock.mock.calls[index];
  if (!call)
    throw new Error(`no assistant turn was executed at index ${index}`);
  return call[0] as Record<string, unknown>;
}

describe("swarm runner — per-attempt ephemeral sandbox", () => {
  it.each([undefined, false, true])(
    "carries pinned hosted=%s into assistant turns",
    async (hosted) => {
      personaDrivesOneTurn();
      await startJourneyRun(baseOpts({ modelId: "gpt-5-nano", hosted }));
      // What this pins is the `hosted` flag reaching the turn. The source mock
      // answers `mcpjam` for every row, so each turn takes the `/stream` rail
      // and its id is canonicalized; in production `hosted: false` resolves to
      // the org's own key and keeps the bare id (runner.dispatch.test.ts).
      expect(turnOptions().modelDefinition).toMatchObject({
        id: "openai/gpt-5-nano",
        provider: "openai",
      });
      expect((turnOptions().modelDefinition as { hosted?: boolean }).hosted).toBe(
        hosted,
      );
    },
  );

  it("records the pinned id on the session row while /stream runs the canonical one", async () => {
    // The split is deliberate: the row says what the target pinned, the wire
    // says what the hosted catalog serves. A change to either side should
    // change this test, not drift silently.
    personaDrivesOneTurn();
    await startJourneyRun(baseOpts({ modelId: "gpt-5-nano" }));

    expect(turnOptions().modelDefinition).toMatchObject({
      id: "openai/gpt-5-nano",
    });
    const persistedModelIds = persistChatSessionToConvexMock.mock.calls.map(
      ([args]) => (args as { modelId?: string }).modelId,
    );
    expect(persistedModelIds.length).toBeGreaterThan(0);
    expect(new Set(persistedModelIds)).toEqual(new Set(["gpt-5-nano"]));
  });

  it("provisions after the claim, binds the box, and releases it", async () => {
    await startJourneyRun(baseOpts());

    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    expect(provisionJourneySandboxMock.mock.calls[0]![0]).toMatchObject({
      runId: "run-1",
      targetId: "environment:env-1",
      sessionIdx: 0,
    });

    // The trusted binding reached the resolver on `ctx` — never on `config`.
    const ctxs = resolverContexts();
    expect(ctxs).toHaveLength(1);
    expect(ctxs[0]!.sandboxBinding).toEqual({
      sandboxId: "sbx_1",
      // The control-plane row and the image class ride along: a browser
      // session is recorded against the row, and a browser on a terminal
      // image would fail with nothing saying why.
      sandboxRowId: "row_1",
      runtimeKind: "terminal",
      workdir: "/home/user",
    });
    expect(ctxs[0]!.isJourneySession).toBe(true);

    expect(releaseSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row_1" })
    );
  });

  it("bounds the release call with its own deadline", async () => {
    // Release runs in the attempt's `finally`, so an unbounded call to a
    // control plane that never responds would stall the target worker and
    // leave the run alive forever. It must not use the RUN signal (cleanup has
    // to survive a cancel) — but it must still have a deadline.
    await startJourneyRun(baseOpts());
    const arg = releaseSandboxMock.mock.calls[0]![0];
    expect(arg.sandboxRowId).toBe("row_1");
    expect(arg.signal).toBeInstanceOf(AbortSignal);
  });

  it("retries a 2xx whose body is unusable instead of throwing", async () => {
    personaDrivesOneTurn();
    // `postJson` swallows a body-parse failure and returns
    // `{ok: true, value: null}` on any 2xx — reachable when the request
    // deadline fires after the headers arrive. Dereferencing that would throw
    // straight past the bounded retry.
    let calls = 0;
    provisionJourneySandboxMock.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return { ok: true, value: null };
      return {
        ok: true,
        value: { sandboxId: "sbx_9", sandboxRowId: "row_9" },
      };
    });

    // Fake timers, like the 503 sibling: the retry sleeps a real jittered
    // backoff otherwise, costing seconds of wall clock for nothing.
    vi.useFakeTimers();
    const run = startJourneyRun(baseOpts());
    await vi.runAllTimersAsync();
    await run;
    vi.useRealTimers();

    expect(calls).toBe(2);
    const ctxs = resolverContexts();
    expect(ctxs[0]!.sandboxBinding).toEqual({
      sandboxId: "sbx_9",
      sandboxRowId: "row_9",
      runtimeKind: "terminal",
    });
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
  });

  it("provisions a DESKTOP box for a browser-only target, and binds it", async () => {
    // A browser target boots the STOCK desktop image, so it needs no
    // environment pin at all — `pinImage: false` is the normal shape here,
    // not a degraded one.
    await startJourneyRun(
      baseOpts({
        builtInToolIds: ["browser"],
        browserToolPolicy: { mode: "allow_all" },
        computerEnvironment: undefined,
        computer: undefined,
      })
    );

    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    expect(provisionJourneySandboxMock.mock.calls[0]![0]).toMatchObject({
      runtimeKind: "desktop-browser",
    });
    expect(resolverContexts()[0]!.sandboxBinding).toMatchObject({
      sandboxId: "sbx_1",
      sandboxRowId: "row_1",
    });
  });

  it("declines to book a desktop when this replica cannot advertise a browser", async () => {
    // The box is booked before the tool resolver runs, so without this gate a
    // replica whose verdict says the browser is not exposable would hold a
    // paid desktop for the whole attempt and then suppress every tool it
    // exists for. The backend refuses its own half of this, but does not
    // refuse a reservation on `exposable: false`.
    hostedBrowserAdvertisableMock.mockReturnValue(false);

    await startJourneyRun(
      baseOpts({
        builtInToolIds: ["browser"],
        browserToolPolicy: { mode: "allow_all" },
        computerEnvironment: undefined,
        computer: undefined,
      })
    );

    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
  });

  it("FAILS the attempt when the control plane answers with a TERMINAL box", async () => {
    // Version skew: a backend that predates per-run desktops ignores the
    // requested kind and answers without one. Accepting it would run the whole
    // session on a box where the registry suppresses `browser` — no tools, no
    // error, and an attempt that reads as "the model never chose to browse".
    provisionJourneySandboxMock.mockImplementation(async () => ({
      ok: true,
      value: { sandboxId: "sbx_t", sandboxRowId: "row_t", workdir: "/home/user" },
    }));

    await startJourneyRun(
      baseOpts({
        builtInToolIds: ["browser"],
        browserToolPolicy: { mode: "allow_all" },
        computerEnvironment: undefined,
        computer: undefined,
      })
    );

    const terminal = terminalReports()[0]!;
    expect(terminal.status).toBe("failed");
    expect(JSON.stringify(terminal)).toContain("does not support per-run");
    // The box we could not use is handed back rather than left to the GC.
    expect(releaseSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row_t" })
    );
    // Not retried: the answer cannot change.
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
  });

  it("gives two SESSIONS of one browser target two DISTINCT desktop boxes", async () => {
    await startJourneyRun(
      baseOpts(
        {
          builtInToolIds: ["browser"],
          browserToolPolicy: { mode: "allow_all" },
          computerEnvironment: undefined,
          computer: undefined,
        },
        2
      )
    );

    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(2);
    const bindings = resolverContexts().map(
      (c) => c.sandboxBinding as { sandboxId: string }
    );
    // The entire point of per-attempt scoping: two cookie jars, two tabs.
    expect(bindings[0]!.sandboxId).not.toBe(bindings[1]!.sandboxId);
  });

  it("provisions NOTHING for a browser target with no policy", async () => {
    // Nothing in a swarm session can approve a click, so a policy-less
    // `browser` advertises no tools at all — a box booted for it would be paid
    // and unused, and refused a moment later as `desktop_not_advertised`.
    await startJourneyRun(
      baseOpts({
        builtInToolIds: ["browser"],
        computerEnvironment: undefined,
        computer: undefined,
      })
    );
    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
  });

  it("fails the attempt with the backend's SENTENCE on a pin conflict", async () => {
    // The refusal is written for a human and names the fix; a bare 409 tells
    // the author nothing they can act on.
    const conflict =
      "This target uses a custom computer environment AND advertises the " +
      "browser tool. Browsers run on the stock desktop image today, so a " +
      "target cannot have both — remove the environment pin, or drop the " +
      "browser tool from this host config.";
    provisionJourneySandboxMock.mockImplementation(async () => ({
      ok: false,
      status: 409,
      code: "desktop_pin_conflict",
      error: conflict,
    }));

    await startJourneyRun(
      baseOpts({
        builtInToolIds: ["browser"],
        browserToolPolicy: { mode: "allow_all" },
      })
    );

    const terminal = terminalReports()[0]!;
    expect(terminal.status).toBe("failed");
    expect(JSON.stringify(terminal)).toContain("stock desktop image");
  });

  /** A pinned box plus the desktop the backend paired with it. */
  function answerWithPair(): void {
    provisionJourneySandboxMock.mockImplementation(async () => ({
      ok: true,
      value: {
        sandboxId: "sbx_pinned",
        sandboxRowId: "row_pinned",
        runtimeKind: "terminal",
        workdir: "/workspace",
        browser: {
          sandboxId: "sbx_desktop",
          sandboxRowId: "row_desktop",
          runtimeKind: "desktop-browser",
        },
      },
    }));
  }

  it("runs a pinned browser target on its pinned box plus a paired desktop", async () => {
    personaDrivesOneTurn();
    answerWithPair();
    // The take lives on the desktop, so that is the row it is collected from.
    collectHostedRecordingMock.mockImplementation(async (row: string) =>
      row === "row_desktop"
        ? {
            bytes: new Uint8Array([1]),
            mime: "video/webm",
            fps: 1,
            durationMs: 1,
            distinctFrames: 1,
            truncated: false,
          }
        : null,
    );

    await startJourneyRun(
      baseOpts({
        builtInToolIds: ["bash", "browser"],
        browserToolPolicy: { mode: "allow_all" },
      })
    );

    expect(provisionJourneySandboxMock.mock.calls[0]![0]).toMatchObject({
      runtimeKind: "desktop-browser",
      pairBrowser: true,
    });
    const ctx = resolverContexts()[0]!;
    // Bash stays on the pinned image; Browser gets the desktop.
    expect(ctx.sandboxBinding).toEqual({
      sandboxId: "sbx_pinned",
      sandboxRowId: "row_pinned",
      runtimeKind: "terminal",
      workdir: "/workspace",
    });
    expect(ctx.browserSandboxBinding).toEqual({
      sandboxId: "sbx_desktop",
      sandboxRowId: "row_desktop",
      runtimeKind: "desktop-browser",
    });
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
    expect(collectHostedRecordingMock).toHaveBeenCalledWith("row_desktop");
    expect(stageVideoMock).toHaveBeenCalledTimes(1);
    // Both boxes are handed back on the attempt's way out.
    const released = releaseSandboxMock.mock.calls.map(
      (call) => (call[0] as { sandboxRowId: string }).sandboxRowId
    );
    expect(released.sort()).toEqual(["row_desktop", "row_pinned"]);
  });

  it("runs a pinned harness target's harness on the pinned box, not the desktop", async () => {
    personaDrivesOneTurn();
    answerWithPair();

    await startJourneyRun(
      baseOpts({
        harness: "claude-code",
        builtInToolIds: ["browser"],
        browserToolPolicy: { mode: "allow_all" },
      })
    );

    expect(resolveHarnessSandboxMock).not.toHaveBeenCalled();
    expect(turnOptions().harnessSandboxBinding).toEqual({
      sandboxRowId: "row_pinned",
      sandboxId: "sbx_pinned",
      runtimeKind: "terminal",
      workdir: "/workspace",
    });
    expect(resolverContexts()[0]!.browserSandboxBinding).toMatchObject({
      sandboxRowId: "row_desktop",
    });
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
  });

  it("names the DESKTOP budget when capacity is what it waited on", async () => {
    // A desktop refusal is a different sentence — and a different remedy —
    // from "this deployment is full": the message names WHICH budget ran out
    // and passes the backend's own ceiling through, rather than restating a
    // number this side does not own.
    provisionJourneySandboxMock.mockImplementation(async () => ({
      ok: false,
      status: 503,
      code: "at_capacity",
      resource: "desktop",
      error: "This organization already has 4 desktop (browser) sandboxes in flight.",
    }));

    vi.useFakeTimers();
    const run = startJourneyRun(
      baseOpts({
        builtInToolIds: ["browser"],
        browserToolPolicy: { mode: "allow_all" },
        computerEnvironment: undefined,
        computer: undefined,
      })
    );
    await vi.runAllTimersAsync();
    await run;
    vi.useRealTimers();

    const terminal = terminalReports()[0]!;
    expect(terminal.status).toBe("failed");
    expect(JSON.stringify(terminal)).toMatch(/desktop \(browser\) capacity/);
  });

  it("threads the target's declared browser policy to the tool resolver", async () => {
    // A swarm session never pauses to ask, so approval — the gate every
    // interactive surface uses — does not exist here, and this DECLARED policy
    // is the only thing that can authorize a browser tool. Before it was
    // threaded, `browser` on a journey target was unreachable no matter what
    // the host config said: the resolver saw no delivery and advertised
    // nothing, silently.
    await startJourneyRun(
      baseOpts({
        builtInToolIds: ["bash", "browser"],
        browserToolPolicy: {
          mode: "allowlist",
          originAllowlist: ["example.com"],
        },
      })
    );

    expect(resolverContexts()[0]!.browserApprovalDelivery).toEqual({
      kind: "unattended",
      policy: { mode: "allowlist", originAllowlist: ["example.com"] },
    });
  });

  it("wires onBrowserSecretDelivered only when browser secrets resolved", async () => {
    const opts = {
      builtInToolIds: ["browser"],
      browserToolPolicy: {
        mode: "allowlist",
        originAllowlist: ["example.com"],
      },
    };
    await startJourneyRun(baseOpts(opts));
    expect(resolverContexts()[0]!.onBrowserSecretDelivered).toBeUndefined();

    resolveHostToolsMock.mockClear();
    resolveBrowserSecretsMock.mockResolvedValue([{ name: "PW", value: "x" }]);
    await startJourneyRun(baseOpts(opts));
    expect(resolverContexts()[0]!.browserSecrets).toEqual([
      { name: "PW", value: "x" },
    ]);
    expect(typeof resolverContexts()[0]!.onBrowserSecretDelivered).toBe(
      "function"
    );
  });

  it("passes NO delivery when the target declares no policy (fail-closed)", async () => {
    await startJourneyRun(baseOpts({ builtInToolIds: ["bash", "browser"] }));
    expect(resolverContexts()[0]!.browserApprovalDelivery).toBeUndefined();
  });

  it("passes NO delivery for a malformed policy — never a permissive default", async () => {
    await startJourneyRun(
      baseOpts({
        builtInToolIds: ["browser"],
        // `allowlist` naming nothing would mean "everything".
        browserToolPolicy: { mode: "allowlist" },
      })
    );
    expect(resolverContexts()[0]!.browserApprovalDelivery).toBeUndefined();
  });

  it("gives two sessions of ONE target two DISTINCT boxes", async () => {
    await startJourneyRun(baseOpts({}, 2));

    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(2);
    const bindings = resolverContexts().map((c) => c.sandboxBinding);
    expect(bindings).toHaveLength(2);
    // The entire point of per-attempt scoping: one session's writes can never
    // be visible to the next.
    expect((bindings[0] as { sandboxId: string }).sandboxId).not.toBe(
      (bindings[1] as { sandboxId: string }).sandboxId
    );
    expect(releaseSandboxMock.mock.calls.map((c) => c[0].sandboxRowId)).toEqual(
      ["row_1", "row_2"]
    );
  });

  it("releases the box even when the session fails", async () => {
    // The shared core breaks out BEFORE `runAssistantTurn` on `endSession:
    // true`, so the default persona mock would make this pass through the
    // ordinary success path and prove nothing. Drive one real turn, then fail
    // it.
    swarmPersonaNextTurnMock.mockResolvedValue({
      message: "go",
      endSession: false,
    });
    runAssistantTurnMock.mockRejectedValue(new Error("model exploded"));

    await startJourneyRun(baseOpts());

    expect(runAssistantTurnMock).toHaveBeenCalled();
    expect(terminalReports()[0]).toMatchObject({ status: "failed" });
    expect(releaseSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row_1" })
    );
  });

  it("releases the box when the run is aborted mid-flight", async () => {
    const controller = new AbortController();
    swarmPersonaNextTurnMock.mockResolvedValue({
      message: "go",
      endSession: false,
    });
    runAssistantTurnMock.mockImplementation(async () => {
      controller.abort();
      throw new Error("aborted");
    });

    await startJourneyRun({
      ...baseOpts(),
      abortSignal: controller.signal,
    });

    // The abort path is the one most likely to skip a `finally`; a box leaked
    // here costs money until the GC cron reaps it.
    expect(runAssistantTurnMock).toHaveBeenCalled();
    expect(releaseSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row_1" })
    );
  });

  it("leaves an attempt aborted DURING provisioning to the run-level finalizer", async () => {
    // A shutdown / spend-cap short-circuit that lands inside provisioning is an
    // abort artifact, not this attempt's failure. `finalizeRunPendingAttempts`
    // sweeps `running` attempts too, so stamping a terminal here would out-race
    // it and record a misleading cause.
    const controller = new AbortController();
    provisionJourneySandboxMock.mockImplementation(async () => {
      controller.abort();
      return { ok: false, status: 0, error: "network error" };
    });

    await startJourneyRun({
      ...baseOpts(),
      abortSignal: controller.signal,
    });

    expect(terminalReports()).toHaveLength(0);
    expect(releaseSandboxMock).not.toHaveBeenCalled();
  });

  it("fails the attempt (rather than running it bash-less) when provisioning is refused", async () => {
    provisionJourneySandboxMock.mockResolvedValue({
      ok: false,
      status: 409,
      error: "This target pinned no computer environment.",
    });

    await startJourneyRun(baseOpts());

    // The session never ran — a silently bash-less run would be a validity
    // change nobody would notice.
    expect(resolveHostToolsMock).not.toHaveBeenCalled();
    const terminals = terminalReports();
    expect(terminals).toHaveLength(1);
    expect(terminals[0]).toMatchObject({
      status: "failed",
      errorCode: "sandbox_error",
    });
    // Nothing was booted, so nothing is released.
    expect(releaseSandboxMock).not.toHaveBeenCalled();
  });

  const trialRefusal = {
    ok: false,
    status: 409,
    error:
      "This organization has used its 20 free native harness turns. Upgrade your plan to keep using them, or switch to MCPJam Harness.",
    code: "native_harness_trial_exhausted",
  };

  it("stops the whole run when the organization's native harness trial is used up", async () => {
    // The backend's pre-check, before a computer boots: no other target
    // escapes it, so the run stops as it does when the lease refuses.
    provisionJourneySandboxMock.mockResolvedValue(trialRefusal);

    await startJourneyRun(baseOpts({}, 2));

    const terminals = terminalReports();
    expect(terminals[0]).toMatchObject({
      status: "failed",
      errorCode: "native_harness_trial_exhausted",
    });
    // One refusal, then the stop: the second session never asked for a box.
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    expect(finalizePendingAttemptsMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ errorCode: "spend_cap_exceeded" }),
    );
  });

  it("still runs another target's sponsored conversation when the refusal stops credit-funded ones mid-provision", async () => {
    // Target 2's credit-funded box is still on its way when target 1's refusal
    // stops credit-funded conversations. That stop cancels the box, and target
    // 2's sponsored conversation still runs.
    personaDrivesOneTurn();
    let target2Asked!: () => void;
    const asked = new Promise<void>((resolve) => (target2Asked = resolve));
    const provisionBox = provisionJourneySandboxMock.getMockImplementation()!;
    provisionJourneySandboxMock.mockImplementation(async (...args) => {
      const request = args[0] as {
        targetId: string;
        sessionIdx: number;
        signal: AbortSignal;
      };
      if (request.targetId === "environment:env-1") {
        await asked;
        return trialRefusal;
      }
      if (request.sessionIdx === 1) return provisionBox(...args);
      target2Asked();
      await new Promise((resolve) =>
        request.signal.addEventListener("abort", resolve, { once: true }),
      );
      return { ok: false, status: 0, error: "aborted" };
    });

    await startJourneyRun({
      ...twoTargetOpts({}, {}),
      sessionsPerTarget: 2,
      sessionFunding: [
        { targetId: "environment:env-2", sessionIdx: 1, funding: "starter" },
      ],
    });

    expect(provisionJourneySandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ targetId: "environment:env-2", sessionIdx: 1 }),
    );
    expect(terminalReports()).toContainEqual(
      expect.objectContaining({
        targetId: "environment:env-2",
        sessionIdx: 1,
        status: "succeeded",
      }),
    );
    expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
  });

  it("takes a local target on to its sponsored conversation when the refusal stops credit-funded ones while it waits for a slot", async () => {
    // The local target's credit-funded conversation is queued for a local
    // harness slot when the other target's refusal stops credit-funded ones.
    personaDrivesOneTurn();
    prepareLocalHarnessRunMock.mockResolvedValue({
      target: {
        kind: "local-native",
        machineId: "machine-1",
        workspaceGrantId: "grant-1",
        harnessId: "claude-code",
        runtimeId: "runtime-1",
        permissionProfile: "workspace-edits",
        policyVersion: "1",
        localSessionId: "local-1",
      },
      cleanup: async () => {},
    });
    let slotQueued!: () => void;
    const queued = new Promise<void>((resolve) => (slotQueued = resolve));
    acquireLocalSlotMock.mockImplementationOnce(
      (signal?: AbortSignal) =>
        new Promise((_resolve, reject) => {
          slotQueued();
          signal?.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
    );
    provisionJourneySandboxMock.mockImplementation(async () => {
      await queued;
      return trialRefusal;
    });

    await startJourneyRun({
      ...twoTargetOpts(
        {},
        { harness: "claude-code", builtInToolIds: [], computerEnvironment: undefined },
      ),
      sessionsPerTarget: 2,
      localHarnessActor: { credential: "authkit", userId: "user-1", subject: "sub-1" },
      localHarnessIds: ["claude-code"],
      sessionFunding: [
        { targetId: "environment:env-2", sessionIdx: 1, funding: "starter" },
      ],
    });

    // The local target went on to its sponsored conversation, which ends the
    // way a sponsored step on a harness always does, not as a worker failure.
    expect(acquireLocalSlotMock).toHaveBeenCalledTimes(2);
    expect(terminalReports()).toContainEqual(
      expect.objectContaining({
        targetId: "environment:env-2",
        sessionIdx: 1,
        errorCode: "swarm_sponsorship_rejected",
      }),
    );
    expect(terminalReports()).not.toContainEqual(
      expect.objectContaining({ errorCode: "host_worker_failed" }),
    );
  });

  it("waits for a sibling slot and recovers without exceeding the synthetic quota", async () => {
    vi.useFakeTimers();
    personaDrivesOneTurn();
    let inFlight = 1;
    let peakInFlight = inFlight;
    setTimeout(() => {
      inFlight -= 1;
    }, 75_000);
    releaseSandboxMock.mockImplementation(async () => {
      inFlight -= 1;
    });
    provisionJourneySandboxMock.mockImplementation(async () => {
      if (inFlight >= 1) {
        return {
          ok: false,
          status: 503,
          code: "at_capacity",
          resource: "org",
          retryAfterMs: 30_000,
          error: "This organization already has its sandbox slots in flight.",
        };
      }
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      return {
        ok: true,
        value: {
          sandboxId: "sbx_recovered",
          sandboxRowId: "row_recovered",
          runtimeKind: "terminal",
        },
      };
    });
    const run = startJourneyRun(baseOpts());
    await vi.advanceTimersByTimeAsync(0);
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(3);
    expect(terminalReports()).toHaveLength(0);
    expect(inFlight).toBe(1);

    await vi.advanceTimersByTimeAsync(30_000);
    await run;
    vi.useRealTimers();

    expect(provisionJourneySandboxMock.mock.calls.length).toBeGreaterThan(3);
    expect(peakInFlight).toBe(1);
    expect(inFlight).toBe(0);
    expect(terminalReports()).toContainEqual(
      expect.objectContaining({ status: "succeeded" }),
    );
  });

  it("a 409 is NOT retried — the answer cannot change", async () => {
    provisionJourneySandboxMock.mockResolvedValue({
      ok: false,
      status: 409,
      error: "This attempt is succeeded; only a running attempt may hold one.",
    });
    await startJourneyRun(baseOpts());
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
  });
});

describe("swarm runner — targets that want no sandbox", () => {
  it("skips provisioning entirely when the target does not advertise bash", async () => {
    await startJourneyRun(baseOpts({ builtInToolIds: ["web_search"] }));
    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    expect(resolverContexts()[0]!.sandboxBinding).toBeUndefined();
  });

  it("skips provisioning when no image is pinned, and surfaces the frozen reason", async () => {
    personaDrivesOneTurn();
    await startJourneyRun(
      baseOpts({
        computerEnvironment: undefined,
        computerUnavailableReason:
          "This environment has no computer image configured, so bash is unavailable in this run.",
      })
    );
    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    // The session still runs — a missing image is a configuration state, not
    // an error — and the notice names the real problem.
    expect(resolveHostToolsMock).toHaveBeenCalled();
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
  });

  it("treats a PRE-B-isolation snapshot (both fields absent) as legacy, not as unavailable", async () => {
    personaDrivesOneTurn();
    // Absence alone cannot distinguish an old backend from a new backend with
    // no image; the old backend must keep today's silent suppression.
    await startJourneyRun(
      baseOpts({
        computerEnvironment: undefined,
        computerUnavailableReason: undefined,
      })
    );
    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
  });

  it("FAILS the attempt when the data plane is unconfigured", async () => {
    // A target that asked for a reproducible shell must not run without one
    // just because this server can't provision. That is the degraded-but-green
    // outcome the whole design refuses — and it is the same shape as the
    // harness gate, which is keyed on the flag alone for exactly this reason.
    dataPlaneConfiguredMock.mockReturnValue(false);

    await startJourneyRun(baseOpts());

    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    expect(resolveHostToolsMock).not.toHaveBeenCalled();
    expect(terminalReports()[0]).toMatchObject({
      status: "failed",
      errorCode: "sandbox_unavailable",
    });
  });

  it("an unconfigured data plane does NOT fail a target that wants no shell", async () => {
    personaDrivesOneTurn();
    // Only targets that would have provisioned are affected; everything else
    // runs exactly as before.
    dataPlaneConfiguredMock.mockReturnValue(false);

    await startJourneyRun(baseOpts({ builtInToolIds: ["web_search"] }));

    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
  });
});

describe("swarm runner — harness targets run on an ephemeral box (phase 6)", () => {
  it("provisions a box, hands it to the harness, and NEVER reserves the personal computer", async () => {
    personaDrivesOneTurn();
    await startJourneyRun(baseOpts({ harness: "claude-code" }));

    // THE assertion, unchanged in spirit from F4: `runHarnessTurn` does not go
    // through `resolveHostTools`, and without an explicit binding it reserves
    // the launcher's PERSONAL computer — one machine shared by every session in
    // the run. Phase 6 gives it a box instead; it must still never fall back.
    expect(resolveHarnessSandboxMock).not.toHaveBeenCalled();

    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    // The binding reached the harness on the HANDLER OPTIONS (its equivalent of
    // `ctx.sandboxBinding`), carrying the control-plane row id the egress
    // broker leases against.
    const turnOpts = turnOptions();
    expect(turnOpts.harnessSandboxBinding).toEqual({
      sandboxRowId: "row_1",
      sandboxId: "sbx_1",
      runtimeKind: "terminal",
      workdir: "/home/user",
    });
    expect(turnOpts.harness).toBe("claude-code");

    const terminals = terminalReports();
    expect(terminals).toHaveLength(1);
    expect(terminals[0]!.status).toBe("succeeded");
    expect(releaseSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row_1" })
    );
  });

  it("gives two sessions of a harness target two DISTINCT boxes", async () => {
    personaDrivesOneTurn();
    await startJourneyRun(baseOpts({ harness: "claude-code" }, 2));
    const bindings = runAssistantTurnMock.mock.calls.map(
      (call) =>
        (call[0] as { harnessSandboxBinding?: { sandboxRowId?: string } })
          .harnessSandboxBinding
    );
    expect(bindings).toHaveLength(2);
    expect(bindings[0]!.sandboxRowId).not.toBe(bindings[1]!.sandboxRowId);
  });

  it("provisions for a harness target that advertises NO bash tool", async () => {
    personaDrivesOneTurn();
    // A harness executes on a machine whether or not the host also exposes a
    // shell, so `bash` in the tool list is not what decides this.
    await startJourneyRun(
      baseOpts({ harness: "claude-code", builtInToolIds: [] })
    );
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    expect(resolveHarnessSandboxMock).not.toHaveBeenCalled();
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
  });

  it("FAILS CLOSED when the data plane is UNCONFIGURED", async () => {
    // The refusal is gated on the FLAG ALONE, never on provision capability.
    // Tying it to availability would mean a broken or unconfigured sandbox
    // service silently re-enables the contamination path: no box to isolate
    // into, so the harness quietly lands back on the launcher's shared
    // computer. Availability must not widen what is allowed.
    dataPlaneConfiguredMock.mockReturnValue(false);

    await startJourneyRun(baseOpts({ harness: "claude-code" }));

    expect(resolveHarnessSandboxMock).not.toHaveBeenCalled();
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
    expect(terminalReports()[0]).toMatchObject({ status: "failed" });
  });

  it("FAILS CLOSED when provisioning fails, rather than using the personal computer", async () => {
    provisionJourneySandboxMock.mockResolvedValue({
      ok: false,
      status: 409,
      error: "image_unavailable",
    });

    await startJourneyRun(baseOpts({ harness: "claude-code" }));

    expect(resolveHarnessSandboxMock).not.toHaveBeenCalled();
    expect(terminalReports()[0]).toMatchObject({ status: "failed" });
  });

  it("FAILS CLOSED, without provisioning, when the target's pinned image cannot boot", async () => {
    // Knowable per TARGET, so it is refused before any box is booted — a
    // harness-blocked session would pay for a box purely to release it unused.
    // The target ASKED for that image, so it does not quietly fall back to
    // the default template either.
    await startJourneyRun(
      baseOpts({
        harness: "claude-code",
        computerEnvironment: undefined,
        computerUnavailableReason:
          "This environment's computer image has no successful build yet, so this run has no sandbox to execute in.",
      })
    );

    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    expect(releaseSandboxMock).not.toHaveBeenCalled();
    expect(resolveHarnessSandboxMock).not.toHaveBeenCalled();
    const terminals = terminalReports();
    expect(terminals[0]!.status).toBe("failed");
    // The message names the ACTUAL configuration problem, not "swarms don't
    // support harnesses".
    expect(String(terminals[0]!.errorMessage)).toMatch(/computer image/i);
    expect(String(terminals[0]!.errorMessage)).toMatch(
      /execute in\. Choose an available computer image for this environment, then run the swarm again\.$/
    );
  });

  it("FAILS CLOSED, without provisioning, when the target has no computer attached", async () => {
    await startJourneyRun(
      baseOpts({ harness: "claude-code", computer: undefined })
    );
    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    expect(resolveHarnessSandboxMock).not.toHaveBeenCalled();
    expect(String(terminalReports()[0]!.errorMessage)).toMatch(
      /needs a computer.*Attach a computer/i
    );
  });

  it("runs a harness target that pinned NO image on a terminal box (the default template)", async () => {
    // Both pin fields absent: nothing pinned and nothing unavailable. A harness
    // has to run on a machine, so it gets a disposable terminal box on the
    // deployment default — the control plane picks the image, so the request
    // names none and stays byte-identical to a pinned one.
    personaDrivesOneTurn();
    await startJourneyRun(
      baseOpts({
        harness: "claude-code",
        builtInToolIds: [],
        computerEnvironment: undefined,
        computerUnavailableReason: undefined,
      })
    );
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    expect(provisionJourneySandboxMock.mock.calls[0]![0]).not.toHaveProperty(
      "runtimeKind"
    );
    // Still never the launcher's personal computer.
    expect(resolveHarnessSandboxMock).not.toHaveBeenCalled();
    expect(turnOptions().harnessSandboxBinding).toMatchObject({
      sandboxRowId: "row_1",
      sandboxId: "sbx_1",
    });
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
    expect(releaseSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row_1" })
    );
  });

  it("a bash-only target that pinned nothing still provisions nothing", async () => {
    // Only a HARNESS gets the default template. A shell does not have to
    // exist, so an unpinned bash target keeps today's silent suppression.
    personaDrivesOneTurn();
    await startJourneyRun(
      baseOpts({
        computerEnvironment: undefined,
        computerUnavailableReason: undefined,
      })
    );
    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
  });

  it.each([
    ["a pinned image", {}],
    ["no pinned image", { builtInToolIds: [], computerEnvironment: undefined, computerUnavailableReason: undefined }],
  ])("boots no box for a web client target with a computer and %s", async (_label, target) => {
    // The vendor's app runs on the vendor's site, so nothing would run on it.
    personaDrivesOneTurn();
    await startJourneyRun(
      baseOpts({ harness: "claude-web", modelId: "anthropic/claude-sonnet-4.5", ...target }),
    );
    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    expect(turnOptions().harness).toBe("claude-web");
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
  });
});

/**
 * The harness preflight the INTERACTIVE path already ran, now applied to swarm
 * targets too.
 *
 * Until phase 6 the swarm path refused every harness outright, so it never
 * needed one. Admitting harness targets means inheriting every rule chat
 * enforces — and the failure mode for missing one is not a red run: it is a
 * paid box booted for a session that then quietly does something else.
 *
 * These go through the SHARED `checkHarnessRuntimeAvailable`, so a rule added
 * to the chat preflight later applies here without a second edit.
 */
describe("swarm runner — harness preflight parity with interactive chat", () => {
  it("refuses an explicitly BYOK hosted alias before provisioning a brokered harness", async () => {
    await startJourneyRun(
      baseOpts({ harness: "claude-code", modelId: "gpt-5-nano", hosted: false }),
    );
    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
    expect(terminalReports()[0]).toMatchObject({
      status: "failed",
      errorMessage: expect.stringMatching(/supported model and an eligible Anthropic connection/i),
    });
  });

  it("refuses a BYOK / non-catalog model before booting anything", async () => {
    // `resolveTurnRuntime` sends a non-MCPJam model on a local-runtime BYOK
    // provider to the DIRECT engine, whose branch never forwards `harness` or
    // `harnessSandboxBinding`. Admitting it would boot a paid box and then run
    // the emulated engine with the box untouched — degraded AND expensive, and
    // invisible in the run.
    await startJourneyRun(
      baseOpts({ harness: "claude-code", modelId: "acme/private-llm" })
    );

    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    expect(releaseSandboxMock).not.toHaveBeenCalled();
    expect(resolveHarnessSandboxMock).not.toHaveBeenCalled();
    const terminals = terminalReports();
    expect(terminals[0]!.status).toBe("failed");
    expect(String(terminals[0]!.errorMessage)).toMatch(/supported model and an eligible Anthropic connection/i);
  });

  it("refuses an enterprise-managed (XAA) target", async () => {
    // The harness reaches MCP servers through a signed proxy whose token
    // carries no host, so it cannot enforce the host's authorization policy —
    // a harness turn could bypass it. Chat rejects this; so must a swarm.
    await startJourneyRun(
      baseOpts({
        harness: "claude-code",
        mcpProfile: {
          extensions: {
            "com.mcpjam/enterprise-managed-auth": { idp: "mcpjam" },
          },
        } as never,
      })
    );

    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    expect(resolveHarnessSandboxMock).not.toHaveBeenCalled();
    expect(String(terminalReports()[0]!.errorMessage)).toMatch(
      /authorization policy/i
    );
  });

  // A swarm keeps the target's switch, and nobody answers: the harness pauses
  // on each gated call and MCPJam denies it with the engine's own result, so
  // the session carries on. Launched on every runtime that can pause, with or
  // without (plugin) servers.
  it.each([
    ["Codex with App server tools disabled", { harness: "codex", modelId: "gpt-5-nano", serverIds: ["server-1"], hostCapabilitiesOverride: { serverTools: false } }],
    ["Claude Code with App server tools disabled", { harness: "claude-code", serverIds: ["server-1"], hostCapabilitiesOverride: { serverTools: false } }],
    ["Claude Code plugin-only with App server tools disabled", { harness: "claude-code", serverIds: [], pluginServerIds: ["plugin-server-1"], hostCapabilitiesOverride: { serverTools: false } }],
    ["Claude Code with no MCP servers", { harness: "claude-code", serverIds: [], pluginServerIds: [] }],
  ] as const)("runs an approval-on target, denying what it asks (%s)", async (_label, target) => {
    personaDrivesOneTurn();
    await startJourneyRun(baseOpts({ requireToolApproval: true, ...target }));

    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    expect(turnOptions()).toMatchObject({
      requireToolApproval: true,
      approvalMode: "auto-deny",
    });
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
  });

  it("requires persona approvals for mounted App server tools with no saved capability profile", async () => {
    sharedInterfaceEnabledMock.mockResolvedValue(false);
    await startJourneyRun(baseOpts({
      harness: "codex",
      modelId: "gpt-5-nano",
      serverIds: ["server-1"],
      requireToolApproval: true,
    }));

    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
    expect(finalizePendingAttemptsMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ errorCode: "persona_approval_unavailable" }),
    );
  });

  it.each([{ sharedInterface: false }, { sharedInterface: true }])(
    "gates persona approvals for an Apps-enabled target on the shared interface rollout alone ($sharedInterface)",
    async ({ sharedInterface }) => {
      // A leftover deployment switch must not matter: the rollout flag decides.
      vi.stubEnv("MCPJAM_SWARM_PERSONA_CLIENT_ACTIONS", String(!sharedInterface));
      sharedInterfaceEnabledMock.mockResolvedValue(sharedInterface);
      personaDrivesOneTurn();
      const startWorkspace = vi.fn();
      const performClientAction = vi.fn();
      createBrowserSessionContextMock.mockImplementation(() => ({
        ...fakeBrowserContext(),
        startWorkspace,
        performClientAction,
        listPersonaAppControls: vi.fn(async () => []),
      }));
      const personaTurn = swarmPersonaNextTurnMock.getMockImplementation()!;
      swarmPersonaNextTurnMock.mockImplementation((url, bearer, args) =>
        args.clientAction?.kind === "approval"
          ? Promise.resolve({
              message: JSON.stringify({
                action: args.clientAction.tool === "open_view_a" ? "approve" : "deny",
              }),
            })
          : personaTurn(url, bearer, args),
      );
      const assistantTurn = runAssistantTurnMock.getMockImplementation()!;
      const decisions: boolean[] = [];
      runAssistantTurnMock.mockImplementation(async (options) => {
        const approve = nativeMcpApprovalDriver();
        if (!approve) throw new Error("Missing native approval driver");
        decisions.push(
          await approve({
            serverId: "server-1",
            toolName: "open_view_a",
            invocationId: "call-a",
            input: {},
          }),
          await approve({
            serverId: "server-1",
            toolName: "open_view_a",
            invocationId: "call-a-again",
            input: { page: 2 },
          }),
          await approve({
            serverId: "server-1",
            toolName: "open_view_b",
            invocationId: "call-b",
            input: { transition: "from-app" },
          }),
        );
        return assistantTurn(options);
      });

      await startJourneyRun(baseOpts({
        harness: "codex",
        modelId: "gpt-5-nano",
        hostStyle: "codex-cli",
        hostCapabilitiesOverride: { serverTools: true, message: true },
        requireToolApproval: true,
      }));

      expect(sharedInterfaceEnabledMock).toHaveBeenCalled();
      if (sharedInterface) {
        expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
        expect(runAssistantTurnMock).toHaveBeenCalledTimes(1);
        expect(startWorkspace).toHaveBeenCalledWith(
          expect.objectContaining({ hasClientDecisions: true }),
        );
        expect(decisions).toEqual([true, true, "denied"]);
        expect(persistChatSessionToConvexMock).toHaveBeenCalledWith(expect.objectContaining({
          turnTrace: expect.objectContaining({
            clientActions: [
              expect.objectContaining({
                actor: "persona", kind: "approval", outcome: "approved",
                serverId: "server-1", toolName: "open_view_a", invocationId: "call-a",
              }),
              expect.objectContaining({
                actor: "persona", kind: "approval", outcome: "denied",
                serverId: "server-1", toolName: "open_view_b", invocationId: "call-b",
              }),
            ],
          }),
        }));
        expect(performClientAction).toHaveBeenCalledTimes(2);
        const [terminal] = terminalReports();
        expect(terminal.status, String(terminal.errorMessage)).toBe("succeeded");
      } else {
        expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
        expect(swarmPersonaNextTurnMock).not.toHaveBeenCalled();
        expect(runAssistantTurnMock).not.toHaveBeenCalled();
        expect(reportAttemptMock).not.toHaveBeenCalled();
        expect(finalizePendingAttemptsMock).toHaveBeenCalledWith(
          expect.any(String),
          expect.any(String),
          expect.objectContaining({
            targetId: "environment:env-1",
            terminalStatus: "failed",
            errorCode: "persona_approval_unavailable",
            errorMessage:
              "Swarms can't answer this client's tool approval prompts for your account yet. Turn off Require tool approval for this client, then run the swarm again.",
          }),
        );
      }
    },
  );

  it("admits a BARE hosted model id (provider comes from the resolved definition)", async () => {
    // The mirror image of the BYOK case: deciding eligibility on the raw
    // pinned string is provider-blind, so `gpt-5-nano` reads as non-hosted and
    // a perfectly legitimate target gets refused before it can boot a box.
    // The gate derives both eligibility and the canonical id from the SAME
    // resolved `ModelDefinition` the turn runs on.
    personaDrivesOneTurn();
    await startJourneyRun(
      baseOpts({ harness: "codex", modelId: "gpt-5-nano", serverIds: [] })
    );

    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
  });

  it("leaves NON-harness targets untouched by the preflight", async () => {
    personaDrivesOneTurn();
    // The gate is scoped to harness targets; a plain bash target on a BYOK
    // model is none of its business.
    await startJourneyRun(baseOpts({ modelId: "acme/private-llm" }));
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    expect(terminalReports()[0]).toMatchObject({ status: "succeeded" });
  });
});

describe("swarm runner — server-executed built-ins reach the harness", () => {
  it.each([
    ["the shared interface rollout is off", false],
    ["the shared interface rollout is on", true],
  ] as const)(
    "includes mounted app tools for native turns when %s",
    async (_case, sharedInterfaceEnabled) => {
      personaDrivesOneTurn();
      sharedInterfaceEnabledMock.mockResolvedValue(sharedInterfaceEnabled);
      const viewTools = {
        widget_tools: { execute: vi.fn() },
        widget_call_tool: { execute: vi.fn() },
      };
      const computerWidgetTools = {
        computer: { execute: vi.fn() },
        finish_widget: { execute: vi.fn() },
      };
      const preparedMcpTool = { execute: vi.fn() };
      createBrowserSessionContextMock.mockImplementation(() => ({
        ...fakeBrowserContext(),
        computerUseSupported: true,
        computerWidgetTools,
        viewTools,
        // With the rollout on, the persona drives the client's own controls.
        startWorkspace: vi.fn(),
        performClientAction: vi.fn(),
        listPersonaAppControls: vi.fn(async () => []),
      }));
      prepareChatV2Mock.mockResolvedValue({
        allTools: { mcp__server_duplicate: preparedMcpTool },
        enhancedSystemPrompt: "enhanced",
        resolvedTemperature: undefined,
        progressivePlan: undefined,
        discoveryState: undefined,
      });
      await startJourneyRun(
        baseOpts({
          harness: "claude-code",
          builtInToolIds: ["web_search"],
          requireToolApproval: false,
        })
      );

      const builtIns = turnOptions().builtInTools as
        | Record<string, unknown>
        | undefined;
      expect(builtIns).toBeDefined();
      expect(Object.keys(builtIns!)).toContain("web_search");
      expect(builtIns!.widget_tools).toBe(viewTools.widget_tools);
      expect(builtIns!.widget_call_tool).toBe(viewTools.widget_call_tool);
      expect(builtIns!.computer).toBe(computerWidgetTools.computer);
      expect(builtIns!.finish_widget).toBe(computerWidgetTools.finish_widget);
      expect(builtIns!.mcp__server_duplicate).toBeUndefined();
      expect(sharedInterfaceEnabledMock).toHaveBeenCalled();
    },
  );

  it("does NOT set builtInTools on a non-harness target", async () => {
    // The emulated engine already receives them merged into `tools` via
    // prepareChatV2's `allTools`; setting both would advertise each twice.
    personaDrivesOneTurn();
    await startJourneyRun(baseOpts({ builtInToolIds: ["web_search"] }));
    expect(turnOptions().builtInTools).toBeUndefined();
  });

  registerSwarmNativeWidgetPolicyCases({
    startJourneyRun,
    runnerOptions: () => {
      const options = baseOpts({ harness: "claude-code" });
      options.maxTurns = 1;
      return options;
    },
    personaDrivesOneTurn,
    fakeBrowserContext,
    beforeAssistantTurn: (callback) => {
      const runAssistant = runAssistantTurnMock.getMockImplementation()!;
      runAssistantTurnMock.mockImplementation(async (options) => {
        await callback();
        return runAssistant(options);
      });
    },
    setBrowserFactory: (factory) => {
      createBrowserSessionContextMock.mockImplementation(factory);
    },
  });
});

describe("swarm runner — a bad target cannot take the run down with it", () => {
  it("refuses ONLY its own target when the enterprise policy is malformed", async () => {
    // Blast radius. `runTarget` is awaited inside `worker()` and the workers
    // are combined with `Promise.all`, which rejects on the FIRST rejection —
    // so anything that escapes `runTarget` fails the whole run AND abandons
    // sibling targets already in flight. The run-level catch's contract is
    // that per-target work is already guarded, and that contract is only as
    // strong as the newest line inside `runTarget`.
    const malformed = {
      // `idp` is not a supported value ⇒ the policy reader's `invalid` arm.
      extensions: { "com.mcpjam/enterprise-managed-auth": { idp: "nope" } },
    } as never;
    personaDrivesOneTurn();

    await startJourneyRun(
      twoTargetOpts(
        { harness: "claude-code", mcpProfile: malformed },
        { harness: "claude-code" }
      )
    );

    const byHost = new Map(terminalReports().map((r) => [String(r.hostId), r]));
    // The malformed target is refused...
    // `session_failed`, NOT `host_worker_failed`. That distinction IS the
    // finding: the latter is the code the worker catch stamps when something
    // escaped `runTarget`, and it is what this produced before the policy read
    // stopped throwing. The message alone cannot tell the two apart — the old
    // 409 also said "enterprise-managed".
    expect(byHost.get("host-1")).toMatchObject({
      status: "failed",
      errorCode: "session_failed",
    });
    // INVALID is treated exactly like ON — never more permissive than a policy
    // that parses.
    expect(String(byHost.get("host-1")!.errorMessage)).toMatch(
      /authorization policy/i
    );
    // ...while its sibling runs to completion.
    expect(byHost.get("host-2")).toMatchObject({ status: "succeeded" });
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
  });

  it("refuses ONLY its own target when the harness id is unknown to this build", async () => {
    // `getHarnessAdapter` throws on an id a newer backend could have written
    // into the snapshot. Same requirement: a stated per-target refusal, not an
    // exception, and siblings unaffected.
    personaDrivesOneTurn();

    await startJourneyRun(
      twoTargetOpts(
        { harness: "future-harness" as never },
        { harness: "claude-code" }
      )
    );

    const byHost = new Map(terminalReports().map((r) => [String(r.hostId), r]));
    expect(byHost.get("host-1")).toMatchObject({
      status: "failed",
      errorCode: "session_failed",
    });
    expect(String(byHost.get("host-1")!.errorMessage)).toMatch(
      /could not be validated/i
    );
    expect(byHost.get("host-2")).toMatchObject({ status: "succeeded" });
  });

  it("a VALID enterprise policy and a malformed one are refused the same way", async () => {
    // The invariant stated directly: malformed must not be a softer outcome.
    personaDrivesOneTurn();
    await startJourneyRun(
      twoTargetOpts(
        {
          harness: "claude-code",
          mcpProfile: {
            extensions: {
              "com.mcpjam/enterprise-managed-auth": { idp: "mcpjam" },
            },
          } as never,
        },
        {
          harness: "claude-code",
          mcpProfile: {
            extensions: {
              "com.mcpjam/enterprise-managed-auth": { idp: "nope" },
            },
          } as never,
        }
      )
    );

    const terminals = terminalReports();
    expect(terminals).toHaveLength(2);
    for (const t of terminals) {
      // Same status AND same error code for both — a malformed policy is not a
      // different KIND of outcome from a valid one, which is what it was while
      // the read could throw.
      expect(t.status).toBe("failed");
      expect(t.errorCode).toBe("session_failed");
      expect(String(t.errorMessage)).toMatch(/authorization policy/i);
    }
    expect(provisionJourneySandboxMock).not.toHaveBeenCalled();
  });
});

/**
 * R-3. Video evidence for an unattended attempt.
 *
 * The file only ever exists on the attempt's box, so the collect has to run
 * BEFORE the release — and it must never be able to prevent one. A swarm leaks
 * money for as long as a box outlives its attempt.
 */
describe("swarm runner — the attempt's recording comes off before the box does", () => {
  const RECORDING = {
    bytes: Buffer.from("mp4-bytes"),
    mime: "video/mp4" as const,
    durationMs: 9_000,
    distinctFrames: 42,
    fps: 15,
    truncated: true,
    startedAtMs: 1_700_000_000_000,
  };

  it("collects before the release, and stages it on the outbox", async () => {
    collectHostedRecordingMock.mockResolvedValue(RECORDING);

    await startJourneyRun(baseOpts());

    expect(collectHostedRecordingMock).toHaveBeenCalledWith("row_1");
    // ORDER, not just presence: after the release there is nothing to read.
    expect(
      collectHostedRecordingMock.mock.invocationCallOrder[0]!,
    ).toBeLessThan(releaseSandboxMock.mock.invocationCallOrder[0]!);

    expect(stageVideoMock).toHaveBeenCalledWith(RECORDING.bytes, {
      mime: "video/mp4",
      meta: {
        source: "hosted",
        fps: 15,
        durationMs: 9_000,
        distinctFrames: 42,
        truncated: true,
      },
    });
    expect(outboxFlushMock).toHaveBeenCalled();
  });

  it("stages nothing for an attempt that never recorded", async () => {
    collectHostedRecordingMock.mockResolvedValue(null);
    await startJourneyRun(baseOpts());
    expect(stageVideoMock).not.toHaveBeenCalled();
    expect(releaseSandboxMock).toHaveBeenCalled();
  });

  it("still releases the box when the collect throws", async () => {
    // The collector is contractually total, but the release must not DEPEND on
    // that: a leaked box costs money until the GC cron reaps it.
    collectHostedRecordingMock.mockRejectedValue(new Error("daemon gone"));

    await startJourneyRun(baseOpts());

    expect(releaseSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row_1" }),
    );
  });

  it("still releases the box when the artifact flush never settles", async () => {
    // THE MONEY ONE. `ConvexHttpClient.mutation` carries no timeout, and this
    // flush sits inside the `finally` that must reach `releaseAttemptSandbox`.
    // Unbounded, a hung attach holds a paid box open for as long as it hangs.
    collectHostedRecordingMock.mockResolvedValue(RECORDING);
    // Releasable, so the cleanup below can let the run finish. A flush that
    // can only ever hang would strand the run in the FAILING case, which is
    // exactly the case this test is written to report clearly.
    let flushReleased = false;
    const waiting: Array<() => void> = [];
    outboxFlushMock.mockImplementation(() =>
      flushReleased
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            waiting.push(resolve);
          }),
    );
    const releaseFlush = () => {
      flushReleased = true;
      for (const resolve of waiting.splice(0)) resolve();
    };

    // CAPTURED BEFORE THE CLOCK IS FAKED. `vi.useFakeTimers()` replaces the
    // global, so a `setTimeout` called below would be a FAKE timer — and in
    // the one case this guard exists for (the run never settles) nothing is
    // left to advance the fake clock, so the guard would never fire and the
    // test would hang to vitest's own timeout with no useful message.
    const realSetTimeout = setTimeout;
    vi.useFakeTimers();
    // Declared out here so the `finally` can await it.
    let run: Promise<unknown> = Promise.resolve();
    try {
      run = startJourneyRun(baseOpts());
      // ADVANCED BY A BOUNDED AMOUNT, not drained. `runAllTimersAsync()` walks
      // the timer chain until it is empty, and an unbounded flush keeps that
      // chain alive — so it aborts on its own 10k-timer heuristic before the
      // guard below ever runs, reporting "infinite loop" instead of naming
      // what broke. This is simply long enough to clear the runner's own
      // flush deadline.
      await vi.advanceTimersByTimeAsync(120_000);
      // RACED, not simply awaited. Without the deadline in the runner, `run`
      // never settles — and a test that hangs stalls CI with no failure
      // signal, which is a worse regression report than none.
      await Promise.race([
        run,
        new Promise((_resolve, reject) => {
          realSetTimeout(
            () =>
              reject(
                new Error(
                  "the attempt never finished: the artifact flush is unbounded again, so `releaseAttemptSandbox` is unreachable",
                ),
              ),
            2_000,
          ).unref?.();
        }),
      ]);
    } finally {
      vi.useRealTimers();
      // LET THE RUN END EVEN WHEN THE GUARD WON. `startJourneyRun` drops its
      // entry from the runner's module-level `runningJourneyRuns` only in its
      // own `finally`, which an unreleased flush never reaches — so a failing
      // test would leave a live run behind for every test after it, turning
      // one clear regression report into a cascade of confusing ones. Bounded
      // on the real clock so cleanup itself can never hang the suite.
      releaseFlush();
      await Promise.race([
        run.catch(() => {}),
        new Promise((resolve) => {
          realSetTimeout(resolve, 1_000).unref?.();
        }),
      ]);
    }

    expect(releaseSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row_1" }),
    );
  }, 15_000);

  it("still releases the box when staging the video throws", async () => {
    collectHostedRecordingMock.mockResolvedValue(RECORDING);
    stageVideoMock.mockRejectedValue(new Error("convex down"));

    await startJourneyRun(baseOpts());

    expect(releaseSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row_1" }),
    );
  });
});

describe("swarm attempt box — the attempt's signal", () => {
  it("a stopped run stops the box's heartbeat, and the release still tears it down", async () => {
    vi.useFakeTimers();
    const attempt = new AbortController();
    const provisioned = await provisionAttemptSandbox({
      bearer: "bearer",
      runId: "run-1",
      targetId: "environment:env-1",
      sessionIdx: 0,
      signal: attempt.signal,
    });
    if (!provisioned.ok) throw new Error("expected a box");
    const beat = harnessBoxHeartbeatIntervalMs("swarm");
    await vi.advanceTimersByTimeAsync(beat);
    expect(touchSandboxMock).toHaveBeenCalledTimes(1);

    // A session that never unwinds to its `finally` must not keep the box
    // live: the stop alone ends the beat.
    attempt.abort();
    await vi.advanceTimersByTimeAsync(beat * 8);
    expect(touchSandboxMock).toHaveBeenCalledTimes(1);
    expect(releaseSandboxMock).not.toHaveBeenCalled();

    await provisioned.sandbox.release();
    expect(releaseSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row_1" }),
    );
  });

  it("cancels a capacity waiter without acquiring a sibling's slot", async () => {
    vi.useFakeTimers();
    const attempt = new AbortController();
    provisionJourneySandboxMock.mockResolvedValue({
      ok: false,
      status: 503,
      code: "at_capacity",
      resource: "org",
      retryAfterMs: 30_000,
      error: "This organization already has its sandbox slots in flight.",
    });
    const pending = provisionAttemptSandbox({
      bearer: "bearer",
      runId: "run-1",
      targetId: "environment:env-1",
      sessionIdx: 0,
      signal: attempt.signal,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
    attempt.abort();
    await vi.advanceTimersByTimeAsync(0);

    await expect(pending).resolves.toMatchObject({
      ok: false,
      retryable: false,
      code: "aborted",
    });
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
  });

  it("maps unknown upstream refusal codes to a stable sandbox error", async () => {
    provisionJourneySandboxMock.mockResolvedValue({
      ok: false,
      status: 503,
      code: "maintenance",
      error: "The gateway is under maintenance.",
    });

    const result = await provisionAttemptSandbox({
      bearer: "bearer",
      runId: "run-1",
      targetId: "environment:env-1",
      sessionIdx: 0,
      timeoutMs: 1_000,
    });

    expect(result).toEqual({
      ok: false,
      retryable: true,
      code: "sandbox_error",
      message: "The gateway is under maintenance.",
    });
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: "typed at_capacity",
      result: {
        ok: false,
        status: 503,
        code: "at_capacity",
        error: "The sandbox pool is full.",
      },
      errorCode: "sandbox_at_capacity",
    },
    {
      name: "untyped infrastructure 503",
      result: {
        ok: false,
        status: 503,
        resource: "desktop",
        error: "The gateway is temporarily unavailable.",
      },
      errorCode: "sandbox_error",
    },
  ])("reports $name truthfully at the session boundary", async ({ result, errorCode }) => {
    vi.useFakeTimers();
    provisionJourneySandboxMock.mockResolvedValue(result);

    const run = startJourneyRun({
      ...baseOpts(),
      budgets: runBudgets(1_000),
    });
    await vi.advanceTimersByTimeAsync(0);
    await run;

    const terminal = terminalReports()[0]!;
    expect(terminal).toMatchObject({ status: "failed", errorCode });
    if (errorCode === "sandbox_error") {
      expect(JSON.stringify(terminal)).not.toMatch(/capacity/i);
    }
    expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
  });

  it("reports the final network failure after capacity and transport retries", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    provisionJourneySandboxMock.mockImplementation(async () => {
      attempts += 1;
      if (attempts <= 6) {
        return {
          ok: false,
          status: 503,
          code: "at_capacity",
          retryAfterMs: 1_000,
          error: "The sandbox pool is full.",
        };
      }
      return {
        ok: false,
        status: 0,
        error: "The computers service could not be reached.",
      };
    });

    const run = startJourneyRun({
      ...baseOpts(),
      budgets: runBudgets(10 * 60_000),
    });
    await vi.advanceTimersByTimeAsync(240_000);
    await run;

    expect(attempts).toBe(11);
    expect(terminalReports()).toContainEqual(
      expect.objectContaining({
        status: "failed",
        errorCode: "sandbox_error",
        errorMessage: expect.stringContaining("could not be reached"),
      }),
    );
    expect(JSON.stringify(terminalReports())).not.toMatch(/capacity/i);
  });

  it("finishes the fourth Claude Code session when sandbox capacity stays full", async () => {
    vi.useFakeTimers();
    personaDrivesOneTurn();
    const startedAt = Date.now();
    const provision = provisionJourneySandboxMock.getMockImplementation()!;
    provisionJourneySandboxMock.mockImplementation(async (args) =>
      args.sessionIdx === 3
        ? {
            ok: false,
            status: 503,
            code: "at_capacity",
            retryAfterMs: 30_000,
            error: "The sandbox pool is full.",
          }
        : provision(args),
    );

    const run = startJourneyRun({
      ...baseOpts({ harness: "claude-code", builtInToolIds: [] }, 4),
      getBearer: async () =>
        Date.now() - startedAt >= 60_000 ? "renewed-token" : "initial-token",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    const whileWaiting = terminalReports();
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    const afterCapacityBudget = terminalReports();
    await vi.runAllTimersAsync();
    await run;

    expect(whileWaiting.map(({ status }) => status)).toEqual([
      "succeeded",
      "succeeded",
      "succeeded",
    ]);
    expect(afterCapacityBudget).toHaveLength(4);
    expect(afterCapacityBudget[3]).toMatchObject({
      sessionIdx: 3,
      status: "failed",
      errorCode: "sandbox_at_capacity",
      errorMessage: expect.stringMatching(/at capacity.*try/i),
    });
    expect(reportAttemptMock).toHaveBeenCalledWith(
      "https://convex.site",
      "renewed-token",
      expect.objectContaining({ sessionIdx: 3, status: "failed" }),
    );
  });
});


it("runs an agent-loop target with its MCPJam client selection", async () => {
  personaDrivesOneTurn();
  await startJourneyRun(baseOpts({ agentLoop: "claude-code", computer: { kind: "personal" } }));
  expect(provisionJourneySandboxMock).toHaveBeenCalledTimes(1);
  expect(turnOptions()).toMatchObject({ agentLoop: "claude-code" });
  expect(turnOptions().harness).toBe("claude-code");
  expect(terminalReports()).toEqual(expect.arrayContaining([
    expect.objectContaining({ status: "succeeded" }),
  ]));
});

describe("the client page switch (HARN-266)", () => {
  // A target MCPJam's own loop runs, with no box, whose client saved an
  // OpenAI form claim that its plugin setting turns off.
  const emulated: TargetOverrides = {
    builtInToolIds: [],
    computer: undefined,
    computerEnvironment: undefined,
    hostStyle: "chatgpt",
    mcpProfile: {
      profileVersion: 1,
      apps: { pluginExtensions: { enabled: false } },
    },
    clientCapabilities: {
      elicitation: { form: {} },
      extensions: {
        "io.modelcontextprotocol/ui": {},
        "openai/elicitation": { form: {} },
      },
    },
  };
  // A Playground tool, which no client page's model gets, and a server's tool.
  const preparedTools = {
    list_project_servers: { _toolOrigin: "builtin", _toolOwner: "playground" },
    search_flights: { _serverId: "server-1" },
  };

  /** One session of one target, keeping what each of its parts was given. */
  async function runOneSession(target: TargetOverrides, clientPage?: boolean) {
    personaDrivesOneTurn();
    prepareChatV2Mock.mockResolvedValue({
      allTools: preparedTools,
      enhancedSystemPrompt: "enhanced",
      resolvedTemperature: undefined,
      progressivePlan: undefined,
      discoveryState: undefined,
    });
    createBrowserSessionContextMock.mockImplementation(() => ({
      ...fakeBrowserContext(),
      startWorkspace: vi.fn(async () => {}),
      listPersonaAppControls: vi.fn(async () => []),
      performClientAction: vi.fn(),
    }));
    const opts = baseOpts(target);
    const connectedFor: PinnedHostExecutionSpec[] = [];
    await startJourneyRun({
      ...opts,
      ...(clientPage !== undefined ? { clientPage } : {}),
      managerFactory: (host, hooks) => {
        connectedFor.push(host);
        return opts.managerFactory(host, hooks);
      },
    });
    const traces = persistChatSessionToConvexMock.mock.calls.flatMap(
      ([options]) => {
        const { turnTrace } = options as { turnTrace?: Record<string, unknown> };
        return turnTrace ? [turnTrace] : [];
      },
    );
    expect(traces.length).toBeGreaterThan(0);
    return {
      pinned: opts.hosts[0]!,
      connectedFor,
      traces,
      page: createBrowserSessionContextMock.mock.calls[0]![0],
      tools: turnOptions().tools as Record<string, unknown>,
    };
  }

  it("V14: off, a session presents today's client: its pinned capabilities, today's page, every tool and unstamped turns", async () => {
    sharedInterfaceEnabledMock.mockResolvedValue(true);
    const run = await runOneSession(emulated);

    // Each connection, the persona's grounding and the session alike.
    expect(run.connectedFor.length).toBeGreaterThan(1);
    for (const host of run.connectedFor) expect(host).toBe(run.pinned);
    expect(run.page).toMatchObject({ clientPage: false });
    expect(run.page.presentedClient).toBeUndefined();
    expect(Object.keys(run.tools)).toEqual([
      "list_project_servers",
      "search_flights",
    ]);
    for (const trace of run.traces) expect(trace).not.toHaveProperty("clientPage");
    // Off, the shared interface is read per target and per session, as before.
    expect(sharedInterfaceEnabledMock).toHaveBeenCalled();
  });

  it("on, a session presents its client through the resolver, as the Playground does, and stamps each turn", async () => {
    const run = await runOneSession(emulated, true);

    // Every connection the target makes, the persona's grounding included.
    expect(run.connectedFor.length).toBeGreaterThan(1);
    for (const host of run.connectedFor) {
      expect(host).toEqual({
        ...run.pinned,
        clientCapabilities: resolveClientPresentation(run.pinned, "playground")
          .mcpCapabilities,
      });
      expect(host.clientCapabilities).toEqual({
        elicitation: { form: {} },
        extensions: { "io.modelcontextprotocol/ui": {} },
      });
    }
    expect(run.page).toMatchObject({
      clientPage: true,
      presentedClient: {
        mcpProfile: emulated.mcpProfile,
        hostContext: resolveClientPresentation(run.pinned, "swarms").hostContext,
      },
    });
    expect(Object.keys(run.tools)).toEqual(["search_flights"]);
    for (const trace of run.traces) {
      expect(trace).toMatchObject({
        clientPage: {
          version: CLIENT_PAGE_VERSION,
          bundle: HARNESS_CLIENT_PAGE_BUNDLE_HASH,
        },
      });
    }
    // The launch read the shared interface once for the run.
    expect(sharedInterfaceEnabledMock).not.toHaveBeenCalled();
  });

  it("keeps today's path for a real client harness, whatever the switch says", async () => {
    const run = await runOneSession(
      { harness: "codex", modelId: "gpt-5-nano", hostStyle: "codex-cli" },
      true,
    );

    expect(run.connectedFor.length).toBeGreaterThan(0);
    for (const host of run.connectedFor) expect(host).toBe(run.pinned);
    expect(run.page.clientPage).not.toBe(true);
    expect(run.page.presentedClient).toBeUndefined();
    expect(Object.keys(run.tools)).toEqual([
      "list_project_servers",
      "search_flights",
    ]);
    for (const trace of run.traces) expect(trace).not.toHaveProperty("clientPage");
    // Its target reads the shared interface itself, as every target did.
    expect(sharedInterfaceEnabledMock).toHaveBeenCalled();
  });
});
