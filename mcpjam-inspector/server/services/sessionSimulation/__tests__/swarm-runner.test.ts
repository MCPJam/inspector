/**
 * swarm-runner.test.ts — single-host swarm (journey-execution) runner (PR 3c).
 *
 * Stubs the shared host-session core ({@link runSyntheticHostSession}) and the
 * swarm backend-client so these tests isolate the runner's own contract: the
 * claim→run→terminal attempt ordering, terminal-state mapping, per-session
 * failure isolation, and the independent heartbeat lifecycle. The integration
 * test (`swarm-runner.integration.test.ts`) drives the REAL core to prove
 * swarm attribution + persist-before-terminal end-to-end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serverPin } from "../../../test/support/skill-delivery";

const setupTurnMock = vi.fn();
const reportTargetGroundingMock = vi.fn();
const reportAttemptMock = vi.fn();
vi.mock("../swarm-setup-turn", async () => ({
  ...(await vi.importActual<typeof import("../swarm-setup-turn")>(
    "../swarm-setup-turn",
  )),
  runSwarmSetupTurn: (...args: unknown[]) => setupTurnMock(...args),
}));
const swarmPersonaNextTurnMock = vi.fn();
const heartbeatJourneyRunMock = vi.fn();
const runSyntheticHostSessionMock = vi.fn();
const captureWidgetSnapshotsMock = vi.fn();

const finalizePendingAttemptsMock = vi.fn();
const fetchPinnedSkillMock = vi.fn();

vi.mock("../../swarm-agent.js", async () => {
  const actual = await vi.importActual<typeof import("../../swarm-agent.js")>(
    "../../swarm-agent.js",
  );
  return {
    ...actual,
    reportTargetGrounding: (...args: unknown[]) =>
      reportTargetGroundingMock(...args),
    reportAttempt: (...args: unknown[]) => reportAttemptMock(...args),
    swarmPersonaNextTurn: (...args: unknown[]) =>
      swarmPersonaNextTurnMock(...args),
    heartbeatJourneyRun: (...args: unknown[]) =>
      heartbeatJourneyRunMock(...args),
    finalizePendingAttempts: (...args: unknown[]) =>
      finalizePendingAttemptsMock(...args),
    fetchPinnedSkill: (...args: unknown[]) => fetchPinnedSkillMock(...args),
  };
});

vi.mock("../runner.js", async () => {
  const actual =
    await vi.importActual<typeof import("../runner.js")>("../runner.js");
  return {
    ...actual,
    runSyntheticHostSession: (...args: unknown[]) =>
      runSyntheticHostSessionMock(...args),
    captureAndPersistWidgetSnapshotsForSession: (...args: unknown[]) =>
      captureWidgetSnapshotsMock(...args),
  };
});

import {
  startJourneyRun,
  shutdownRunningJourneyRuns,
  getRunningJourneyStreamHub,
  classifyRateLimit,
  MAX_CONCURRENT_HOSTS,
} from "../swarm-runner.js";
import { isCreditExhaustion } from "../../../../shared/credit-exhaustion.js";
import { isAccountLimit } from "../../../../shared/swarm-attempt-error.js";
import { USER_OWNED_DENIAL_CODES } from "../../../utils/mcpjam-stream-handler.js";
import { classifyTurnFailure } from "../../../utils/turn-failure-classification.js";
import { McpAdmissionError } from "../../../utils/mcp-backpressure.js";
import { __clearPinnedSkillCacheForTest } from "../pinned-skill-cache.js";
import type { SyntheticHostSessionAdapter } from "../runner.js";
import { SwarmAgentError } from "../../swarm-agent.js";
import { logger } from "../../../utils/logger.js";
import { buildLegacyLogRow } from "../../../../shared/strict-log.js";
import {
  SdkErrorCode,
  SdkHttpError,
  UnauthorizedError,
} from "@modelcontextprotocol/client";

const HOST = {
  hostId: "host-1",
  hostName: "Host One",
  hostConfigId: "hc-1",
  modelId: "anthropic/claude-haiku-4.5",
  systemPrompt: "sys",
  requireToolApproval: false,
  serverIds: ["server-1"],
};

const HOST_2 = {
  hostId: "host-2",
  hostName: "Host Two",
  hostConfigId: "hc-2",
  modelId: "anthropic/claude-haiku-4.5",
  systemPrompt: "sys",
  requireToolApproval: false,
  serverIds: ["server-2"],
};

function baseOpts(overrides: Record<string, unknown> = {}) {
  return {
    runId: "run-1",
    projectId: "proj-1",
    hosts: [HOST],
    personaSnapshot: {
      personaId: "p1",
      name: "Persona One",
      role: "tester",
      notes: "",
    },
    sessionsPerTarget: 2,
    maxTurns: 3,
    convexHttpUrl: "https://convex.site",
    getBearer: async () => "token",
    managerFactory: async () => ({
      manager: {} as never,
      connectedServerIds: ["server-1"],
      dispose: async () => {},
    }),
    ...overrides,
  };
}

beforeEach(() => {
  setupTurnMock.mockReset();
  reportTargetGroundingMock.mockReset().mockResolvedValue({});
  // Default: every attempt transition APPLIES (a fresh, uncontended claim/
  // terminal). Duplicate-launch tests override with `applied: false`.
  reportAttemptMock.mockReset().mockResolvedValue({ ok: true, applied: true });
  swarmPersonaNextTurnMock.mockReset();
  heartbeatJourneyRunMock.mockReset().mockResolvedValue(undefined);
  finalizePendingAttemptsMock.mockReset().mockResolvedValue(undefined);
  runSyntheticHostSessionMock.mockReset().mockResolvedValue({
    outcome: "succeeded",
  });
  fetchPinnedSkillMock.mockReset();
  __clearPinnedSkillCacheForTest();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("swarm single-host runner — attempt ordering", () => {
  it("claims (running + deterministic chatSessionId) BEFORE running, reports the terminal with the SAME chatSessionId AFTER, for every session", async () => {
    const order: string[] = [];
    reportAttemptMock.mockImplementation(async (_url, _bearer, args: any) => {
      order.push(`${args.status}:${args.sessionIdx}:${args.chatSessionId}`);
      return { ok: true, applied: true };
    });
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      order.push(`run:${adapter.chatSessionId}`);
      return { outcome: "succeeded" };
    });

    await startJourneyRun(baseOpts());

    expect(order).toEqual([
      "running:0:synth_run-1_host-1_0",
      "run:synth_run-1_host-1_0",
      "succeeded:0:synth_run-1_host-1_0",
      "running:1:synth_run-1_host-1_1",
      "run:synth_run-1_host-1_1",
      "succeeded:1:synth_run-1_host-1_1",
    ]);
  });

  it.each([
    { webmcp: false, appWebmcp: true },
    { webmcp: true, appWebmcp: false },
  ])("pins independent WebMCP switches for journeys: %j", async ({ webmcp, appWebmcp }) => {
    await startJourneyRun(baseOpts({
      sessionsPerTarget: 1,
      hosts: [{
        ...HOST,
        mcpProfile: { webmcp, apps: { appTools: { webmcp: appWebmcp } } },
      }],
    }));
    expect(runSyntheticHostSessionMock.mock.calls[0]?.[0]).toMatchObject({
      runtime: { browserWebmcp: webmcp, enableViewTools: appWebmcp },
    });
  });

  it.each([
    [undefined, { list: true, templates: true, read: true, omitUiFromLists: true }],
    [
      { list: true, read: false },
      { list: true, templates: false, read: false, omitUiFromLists: true },
    ],
  ])("gives a session its pinned client's resource setting %j", async (modelResources, expected) => {
    await startJourneyRun(baseOpts({
      sessionsPerTarget: 1,
      hosts: [{ ...HOST, ...(modelResources && { mcpProfile: { modelResources } }) }],
    }));
    expect(runSyntheticHostSessionMock.mock.calls[0]?.[0]).toMatchObject({
      runtime: { modelResources: expected },
    });
  });

  it("applies the pinned host style under sparse MCP Apps overrides", async () => {
    await startJourneyRun(
      baseOpts({
        sessionsPerTarget: 1,
        hosts: [
          {
            ...HOST,
            hostStyle: "chatgpt",
            mcpProfile: { apps: { mcpAppsOverrides: { serverResources: true } } },
          },
        ],
      }),
    );

    const adapter = runSyntheticHostSessionMock.mock.calls[0]![0] as any;
    // ChatGPT's preset plus the override, not only the override's own keys.
    // Messages carrying every OpenAI content type (not just text) is
    // ChatGPT-specific, and so is `downloadFile` among these presets.
    expect(adapter.runtime.hostCapabilities).toMatchObject({
      openLinks: {},
      serverTools: {},
      serverResources: {},
      downloadFile: {},
      message: { text: {}, image: {}, resourceLink: {}, resource: {} },
    });
  });

  it("advertises only the override's own keys while the snapshot has no host style", async () => {
    // Runs created before the backend pins hostStyle onto swarm targets.
    await startJourneyRun(
      baseOpts({
        sessionsPerTarget: 1,
        hosts: [
          {
            ...HOST,
            mcpProfile: { apps: { mcpAppsOverrides: { serverResources: true } } },
          },
        ],
      }),
    );

    const adapter = runSyntheticHostSessionMock.mock.calls[0]![0] as any;
    expect(adapter.runtime.hostCapabilities).toEqual({ serverResources: {} });
  });

  it("passes the pinned host runtime + swarm persist attribution into the shared core", async () => {
    await startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));

    const adapter = runSyntheticHostSessionMock.mock.calls[0]![0] as any;
    expect(adapter.chatSessionId).toBe("synth_run-1_host-1_0");
    expect(adapter.runtime.modelDefinition.id).toBe(
      "anthropic/claude-haiku-4.5",
    );
    // The swarm pins its own per-turn step cap instead of inheriting the
    // engine's Playground default; a persona turn resends every tool result
    // on every step, so this is what bounds turn time and tokens.
    expect(adapter.runtime.maxSteps).toBe(10);
    // …and its own output ceiling: the backend holds credits against it
    // before every step, and the model-sized default overstated the hold.
    expect(adapter.runtime.maxOutputTokens).toBe(16_384);
    expect(adapter.runtime.scenarioId).toBeUndefined();
    // A legacy host target pins no environment, so there is no grant boundary
    // to forward — and inventing one would let a harness turn believe a
    // brokered credential is granted when nothing composed it onto the box.
    expect(adapter.runtime.environmentId).toBeUndefined();
    expect(adapter.persist).toMatchObject({
      sourceType: "swarm",
      origin: "swarm",
      journeyRunId: "run-1",
      hostId: "host-1",
      personaId: "p1",
      personaLabel: "Persona One",
    });
    // Per-turn widget-snapshot capture rides `onTurnPersisted`, through the
    // mutation's DIRECT auth branch: launcher bearer + session id, and NO
    // scenarioId/accessVersion (swarm has no scenario surface).
    expect(adapter.onTurnPersisted).toBeTypeOf("function");
    const fakeMessages = [{ role: "assistant", content: "done" }];
    const fakeManager = { tag: "manager" };
    await adapter.onTurnPersisted({
      messages: fakeMessages,
      manager: fakeManager,
      browser: { tag: "browser" },
      connectedServerIds: ["server-1"],
      promptIndex: 0,
    });
    expect(captureWidgetSnapshotsMock).toHaveBeenCalledTimes(1);
    expect(captureWidgetSnapshotsMock).toHaveBeenCalledWith({
      messages: fakeMessages,
      mcpClientManager: fakeManager,
      convexAuthToken: "token",
      chatSessionId: "synth_run-1_host-1_0",
      capturedToolCallIds: expect.any(Set),
    });
    // The captured-ids set is ATTEMPT-scoped: the same instance rides every
    // turn of this session, so ids marked persisted on turn N are skipped
    // (no readResource/upload) on turn N+1.
    await adapter.onTurnPersisted({
      messages: fakeMessages,
      manager: fakeManager,
      browser: { tag: "browser" },
      connectedServerIds: ["server-1"],
      promptIndex: 1,
    });
    expect(captureWidgetSnapshotsMock).toHaveBeenCalledTimes(2);
    expect(
      captureWidgetSnapshotsMock.mock.calls[0]![0].capturedToolCallIds,
    ).toBe(captureWidgetSnapshotsMock.mock.calls[1]![0].capturedToolCallIds);
    // Persona driver routes through the swarm backend client, carrying the
    // full wire identity: the backend bills the turn against (target, session)
    // and refuses it outright when it cannot resolve one.
    await adapter.nextPersonaTurn([{ role: "user", content: "hi" }]);
    expect(swarmPersonaNextTurnMock).toHaveBeenCalledWith(
      "https://convex.site",
      "token",
      expect.objectContaining({
        runId: "run-1",
        hostId: "host-1",
        sessionIdx: 0,
      }),
    );
  });
});

describe("swarm single-host runner — outcome mapping + isolation", () => {
  it("maps a session failure to a failed terminal and still runs the remaining sessions", async () => {
    runSyntheticHostSessionMock
      .mockResolvedValueOnce({ outcome: "failed", errorMessage: "boom" })
      .mockResolvedValueOnce({ outcome: "succeeded" });

    await startJourneyRun(baseOpts());

    const terminals = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.status !== "running");
    expect(terminals.map((t) => t.status)).toEqual(["failed", "succeeded"]);

    const failed = terminals.find((t) => t.status === "failed")!;
    expect(failed.errorCode).toBe("session_failed");
    expect(failed.errorMessage).toBe("boom");
    expect(failed.chatSessionId).toBe("synth_run-1_host-1_0");
    // Failure of session 0 did not abort the batch.
    expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(2);
  });

  it("stores the engine's failure code as the errorCode, not in the message", async () => {
    runSyntheticHostSessionMock.mockResolvedValueOnce({
      outcome: "failed",
      errorMessage:
        "A tool on your MCP server has an input schema this model can't accept. (invalid_request)",
    });

    await startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));

    const failed = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .find((a) => a.status === "failed")!;
    expect(failed.errorCode).toBe("invalid_request");
    expect(failed.errorMessage).toBe(
      "A tool on your MCP server has an input schema this model can't accept.",
    );
  });

  // A connect-time XAA failure is not a crashed session: the thrown route
  // error classified itself (`details.reason`), the shared core hands that tag
  // back, and it must reach the attempt row as the errorCode — otherwise the
  // run banner can only re-guess it from the sentence it is about to render.
  it("stores the thrown failure's classified reason as the attempt errorCode", async () => {
    const message =
      'Your sign-in no longer proves your identity to "Billing MCP", so its enterprise access token couldn\'t be issued — sign in again, then re-run.';
    runSyntheticHostSessionMock.mockResolvedValue({
      outcome: "failed",
      errorMessage: message,
      errorReason: "xaa_reauth_required",
    });

    await startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));

    const terminal = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .find((a) => a.status !== "running")!;
    expect(terminal.errorCode).toBe("xaa_reauth_required");
    expect(terminal.errorMessage).toBe(message);
  });

  it("maps a rate-limited session to a rate_limited terminal", async () => {
    runSyntheticHostSessionMock.mockResolvedValue({
      outcome: "rate_limited",
      errorMessage: "Daily spend cap reached",
    });

    await startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));

    const terminal = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .find((a) => a.status !== "running")!;
    expect(terminal.status).toBe("rate_limited");
    expect(terminal.errorCode).toBe("rate_limited");
    expect(terminal.chatSessionId).toBe("synth_run-1_host-1_0");
  });

  it("keeps MCPJam's denial code on a rate_limited terminal instead of the generic one", async () => {
    // A bare `rate_limited` tells the run screen the user's PROVIDER throttled
    // their key; the humanized message has already lost the code that says
    // otherwise, so only the producer can keep it.
    runSyntheticHostSessionMock.mockResolvedValue({
      outcome: "rate_limited",
      errorMessage:
        'swarm-agent https://example.convex.site/journey-execution/persona-next-turn failed (429): {"ok":false,"code":"user_rate_limit","error":"Daily MCPJam model limit reached. Use BYOK or try again tomorrow.","details":"Try again in 621 minutes."}',
    });

    await startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));

    const terminal = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .find((a) => a.status !== "running")!;
    expect(terminal.status).toBe("rate_limited");
    expect(terminal.errorCode).toBe("user_rate_limit");
    expect(terminal.errorMessage).toBe(
      "Daily MCPJam model limit reached. Use BYOK or try again tomorrow. Try again in 621 minutes.",
    );
  });

  it("skips a session whose claim fails (can't run without the claim) and still claims the next", async () => {
    reportAttemptMock.mockImplementation(async (_url, _bearer, args: any) => {
      if (args.status === "running" && args.sessionIdx === 0) {
        throw new Error("claim rejected");
      }
      return { ok: true, applied: true };
    });

    await startJourneyRun(baseOpts());

    // Session 0 never ran; session 1 claimed + ran.
    expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(1);
    expect(
      (runSyntheticHostSessionMock.mock.calls[0]![0] as any).chatSessionId,
    ).toBe("synth_run-1_host-1_1");
  });

  it("duplicate launch: a claim the backend reports NOT applied (owned by another runner) skips the session — no run, no persist, no bill, no terminal", async () => {
    // A duplicate-delivered launchKey dedupes to the SAME runId, so a sibling
    // runner iterates the SAME (run, host, sessionIdx) and wins the pending →
    // running transition. The backend returns `applied: false` to THIS runner's
    // claim (a no-op replay). It must NOT execute — running would double-bill.
    // Session 0 loses its claim; session 1 wins its own.
    reportAttemptMock.mockImplementation(async (_url, _bearer, args: any) => {
      if (args.status === "running") {
        return { ok: true, applied: args.sessionIdx !== 0 };
      }
      return { ok: true, applied: true };
    });

    await startJourneyRun(baseOpts());

    // Session 0 (applied:false) never executed; only session 1 (applied:true) ran.
    expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(1);
    expect(
      (runSyntheticHostSessionMock.mock.calls[0]![0] as any).chatSessionId,
    ).toBe("synth_run-1_host-1_1");

    // The lost claim reports NO terminal (only the winning runner does). The one
    // running claim for session 0, the winning claim + terminal for session 1.
    const calls = reportAttemptMock.mock.calls.map((c) => c[2] as any);
    const session0 = calls.filter((a) => a.sessionIdx === 0);
    expect(session0.map((a) => a.status)).toEqual(["running"]); // claim only
    const session1 = calls.filter((a) => a.sessionIdx === 1);
    expect(session1.some((a) => a.status === "running")).toBe(true);
    expect(session1.some((a) => a.status !== "running")).toBe(true); // terminal
  });
});

/**
 * Wait for an observable condition rather than counting microtask ticks.
 *
 * These tests used to advance with a fixed number of `await Promise.resolve()`
 * calls, which pinned them to the exact number of awaits on the runner's path
 * to its first claim. That count is not part of the contract: the bearer
 * re-mint added one, and the tests started shutting the run down before it had
 * claimed anything. Waiting on the thing the test actually depends on is both
 * more robust and more honest about what it is synchronizing with.
 */
async function waitFor(
  predicate: () => boolean,
  label: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe("swarm fan-out runner — shutdown unwinds via cancellable persona", () => {
  it("forwards the run signal into the persona call so a PARKED session unwinds and self-reports its terminal ONCE via the normal path (no eager runner_shutdown race)", async () => {
    // The persona driver models the previously-uncancellable park: it resolves
    // ONLY when its forwarded signal aborts (as `AbortSignal.any` → fetch abort
    // does in prod). We capture the signal to prove it was threaded through.
    let personaSignal: AbortSignal | undefined;
    swarmPersonaNextTurnMock.mockImplementation(
      (_url: unknown, _bearer: unknown, args: any) =>
        new Promise((_resolve, reject) => {
          personaSignal = args.signal;
          args.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );

    const reportTimeline: string[] = [];
    reportAttemptMock.mockImplementation(async (_u, _b, args: any) => {
      reportTimeline.push(args.status);
      return { ok: true, applied: true };
    });

    // The shared core drives the persona, then — because the persona fetch is
    // now cancellable — unwinds to `failed` and returns. The runner reports the
    // terminal only AFTER this resolves (persist-before-terminal).
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      try {
        await adapter.nextPersonaTurn([]);
        return { outcome: "succeeded" };
      } catch {
        return { outcome: "failed" };
      }
    });

    const runPromise = startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));
    // Wait until the claim has resolved and the core has entered the (parked)
    // persona call — that is the state this test is about.
    await waitFor(() => personaSignal !== undefined, "the parked persona call");

    // Graceful shutdown aborts the run — this must cancel the parked persona
    // fetch so the session unwinds promptly.
    await shutdownRunningJourneyRuns(1_000);
    await runPromise;

    // The run's abort signal was forwarded into the persona call.
    expect(personaSignal).toBeInstanceOf(AbortSignal);

    const calls = reportAttemptMock.mock.calls.map((c) => c[2] as any);
    // No eager per-attempt runner_shutdown report races the normal terminal.
    expect(calls.some((a) => a.errorCode === "runner_shutdown")).toBe(false);
    // Exactly one terminal, reported via the normal path AFTER the claim, with
    // the same chatSessionId (persist-before-terminal preserved).
    const terminals = calls.filter((a) => a.status !== "running");
    expect(terminals).toHaveLength(1);
    expect(terminals[0].status).toBe("failed");
    expect(terminals[0].chatSessionId).toBe("synth_run-1_host-1_0");
    expect(reportTimeline).toEqual(["running", "failed"]);
  });

  it("does NOT misclassify a session that SUCCEEDS just as abort fires — its succeeded terminal wins, exactly once, no runner_shutdown", async () => {
    // The core finished all turns (persisted) and returns `succeeded` even
    // though the run is being aborted concurrently.
    runSyntheticHostSessionMock.mockImplementation(async () => {
      return { outcome: "succeeded" };
    });

    const runPromise = startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));
    // Abort once the attempt has been CLAIMED, so the shutdown genuinely races
    // a session that is already running rather than one that never started.
    await waitFor(
      () => reportAttemptMock.mock.calls.length > 0,
      "the attempt claim",
    );
    await shutdownRunningJourneyRuns(1_000);
    await runPromise;

    const calls = reportAttemptMock.mock.calls.map((c) => c[2] as any);
    expect(calls.some((a) => a.errorCode === "runner_shutdown")).toBe(false);
    const terminals = calls.filter((a) => a.status !== "running");
    expect(terminals).toHaveLength(1);
    expect(terminals[0].status).toBe("succeeded");
    expect(terminals[0].chatSessionId).toBe("synth_run-1_host-1_0");
  });
});

describe("swarm fan-out runner — worker pool + host isolation", () => {
  const attemptAdapter = (call: unknown[]) => call[0] as any;
  const executedForHost = (hostId: string) =>
    runSyntheticHostSessionMock.mock.calls
      .map(attemptAdapter)
      .filter((a) => a.persist.hostId === hostId);
  const terminals = () =>
    reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.status !== "running");

  it("fans out sessionsPerTarget sessions per host across a 2-host journey (2/host = 4)", async () => {
    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
    );

    expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(4);
    const sessionIds = runSyntheticHostSessionMock.mock.calls
      .map((c) => (c[0] as any).chatSessionId)
      .sort();
    expect(sessionIds).toEqual([
      "synth_run-1_host-1_0",
      "synth_run-1_host-1_1",
      "synth_run-1_host-2_0",
      "synth_run-1_host-2_1",
    ]);
    // A fresh manager per attempt: managerFactory bound to each host.
    expect(executedForHost("host-1")).toHaveLength(2);
    expect(executedForHost("host-2")).toHaveLength(2);
  });

  it(`runs at most ${MAX_CONCURRENT_HOSTS} hosts concurrently (pool bound)`, async () => {
    let active = 0;
    let maxActive = 0;
    runSyntheticHostSessionMock.mockImplementation(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { outcome: "succeeded" };
    });
    const hosts = Array.from({ length: 5 }, (_, i) => ({
      ...HOST,
      hostId: `host-${i}`,
      serverIds: [`server-${i}`],
    }));

    await startJourneyRun(baseOpts({ hosts, sessionsPerTarget: 1 }));

    expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(5);
    expect(maxActive).toBeLessThanOrEqual(MAX_CONCURRENT_HOSTS);
    expect(maxActive).toBe(MAX_CONCURRENT_HOSTS);
  });

  it("keeps one active session per host (sessions run sequentially within a host)", async () => {
    const activeByHost = new Map<string, number>();
    let maxPerHost = 0;
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      const hostId = adapter.persist.hostId;
      const n = (activeByHost.get(hostId) ?? 0) + 1;
      activeByHost.set(hostId, n);
      maxPerHost = Math.max(maxPerHost, n);
      await new Promise((r) => setTimeout(r, 3));
      activeByHost.set(hostId, n - 1);
      return { outcome: "succeeded" };
    });

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 3 }),
    );

    expect(maxPerHost).toBe(1);
    expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(6);
  });

  it("a forced failure on one host does not stop the other host", async () => {
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      if (adapter.persist.hostId === "host-1") {
        return { outcome: "failed", errorMessage: "boom" };
      }
      return { outcome: "succeeded" };
    });

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
    );

    // Every session on both hosts ran — a failure isolates to its attempt.
    expect(executedForHost("host-1")).toHaveLength(2);
    expect(executedForHost("host-2")).toHaveLength(2);
    const host2 = terminals().filter((t) => t.hostId === "host-2");
    expect(host2.map((t) => t.status)).toEqual(["succeeded", "succeeded"]);
    const host1 = terminals().filter((t) => t.hostId === "host-1");
    expect(host1.every((t) => t.status === "failed")).toBe(true);
    // No run-level finalize on ordinary failures.
    expect(finalizePendingAttemptsMock).not.toHaveBeenCalled();
  });

  it("a PROVIDER rate-limit stops that host's remaining sessions (rate_limited) but not other hosts", async () => {
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      if (adapter.chatSessionId === "synth_run-1_host-1_0") {
        return {
          outcome: "rate_limited",
          errorMessage: "429 provider rate limit exceeded",
        };
      }
      return { outcome: "succeeded" };
    });

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
    );

    // host-1: only session 0 EXECUTED; session 1 short-circuited (never ran).
    expect(executedForHost("host-1")).toHaveLength(1);
    // host-2: both sessions still ran.
    expect(executedForHost("host-2")).toHaveLength(2);
    // host-1 sessions 0 AND 1 reach a rate_limited terminal (0 from its own
    // outcome, 1 from the remaining-attempt sweep).
    const host1RateLimited = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.hostId === "host-1" && a.status === "rate_limited")
      .map((a) => a.sessionIdx)
      .sort();
    expect(host1RateLimited).toEqual([0, 1]);
    // A provider rate-limit is per-host — no whole-run finalize.
    expect(finalizePendingAttemptsMock).not.toHaveBeenCalled();
  });

  it("a refused server sign-in (XAA) stops that host's remaining sessions with the same reason, but not other hosts", async () => {
    const message =
      'The authorization server for "Asana" rejected MCPJam\'s access request (HTTP 429). Check the server\'s auth settings.';
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      if (adapter.chatSessionId === "synth_run-1_host-1_0") {
        return {
          outcome: "failed",
          errorMessage: message,
          errorReason: "xaa_authorization_rejected",
          authorizationServerStatus: 429,
        };
      }
      return { outcome: "succeeded" };
    });

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 3 }),
    );

    // host-1: only session 0 signed in (and was refused); 1 and 2 never ran.
    expect(executedForHost("host-1")).toHaveLength(1);
    expect(executedForHost("host-2")).toHaveLength(3);
    const host1 = terminals().filter((t) => t.hostId === "host-1");
    expect(host1.map((t) => t.sessionIdx).sort()).toEqual([0, 1, 2]);
    for (const terminal of host1) {
      expect(terminal).toMatchObject({
        status: "failed",
        errorCode: "xaa_authorization_rejected",
        errorMessage: message,
      });
    }
    // Never read as the provider throttling the key.
    expect(
      reportAttemptMock.mock.calls.some(
        (c) => (c[2] as any).status === "rate_limited",
      ),
    ).toBe(false);
    expect(finalizePendingAttemptsMock).not.toHaveBeenCalled();
  });

  it.each([
    [
      "an unclassified handshake failure",
      "xaa_handshake_failed",
      "Couldn't complete the handshake.",
      undefined,
    ],
    [
      "a timeout at the authorization server",
      "xaa_authorization_rejected",
      'The authorization server for "Asana" rejected MCPJam\'s access request. Check the server\'s auth settings.',
      undefined,
    ],
    [
      "a 5xx from the authorization server",
      "xaa_authorization_rejected",
      'The authorization server for "Asana" rejected MCPJam\'s access request (HTTP 503). Check the server\'s auth settings.',
      503,
    ],
    [
      "a 408 from the authorization server",
      "xaa_authorization_rejected",
      'The authorization server for "Asana" rejected MCPJam\'s access request (HTTP 408). Check the server\'s auth settings.',
      408,
    ],
    // The decision is the structured status, never the sentence: a server
    // whose NAME reads like a 4xx must not turn a 503 into a standing refusal.
    [
      "a 5xx for a server named like a 4xx",
      "xaa_authorization_rejected",
      'The authorization server for "A (HTTP 400)" rejected MCPJam\'s access request (HTTP 503). Check the server\'s auth settings.',
      503,
    ],
  ])(
    "%s may clear on the next try, so it does not stop the host",
    async (_name, errorReason, errorMessage, authorizationServerStatus) => {
      runSyntheticHostSessionMock.mockImplementation(async (adapter: any) =>
        adapter.chatSessionId === "synth_run-1_host-1_0"
          ? {
              outcome: "failed",
              errorMessage,
              errorReason,
              ...(authorizationServerStatus !== undefined
                ? { authorizationServerStatus }
                : {}),
            }
          : { outcome: "succeeded" },
      );

      await startJourneyRun(baseOpts({ hosts: [HOST], sessionsPerTarget: 3 }));

      expect(executedForHost("host-1")).toHaveLength(3);
    },
  );

  it("does not fail a remaining session another runner already claimed", async () => {
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) =>
      adapter.chatSessionId === "synth_run-1_host-1_0"
        ? {
            outcome: "failed",
            errorMessage:
              'The authorization server for "Asana" rejected MCPJam\'s access request (HTTP 429). Check the server\'s auth settings.',
            errorReason: "xaa_authorization_rejected",
            authorizationServerStatus: 429,
          }
        : { outcome: "succeeded" },
    );
    reportAttemptMock.mockImplementation(async (_u, _b, args: any) =>
      args.sessionIdx === 1 && args.status === "running"
        ? { ok: true, applied: false }
        : { ok: true, applied: true },
    );

    await startJourneyRun(baseOpts({ hosts: [HOST], sessionsPerTarget: 3 }));

    const failedIdx = terminals()
      .filter((t) => t.status === "failed")
      .map((t) => t.sessionIdx)
      .sort();
    // 0 failed itself; 2 was swept; 1 belongs to the runner that claimed it.
    expect(failedIdx).toEqual([0, 2]);
  });

  it("a sign-in that only needs re-running does not stop the host's other sessions", async () => {
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      if (adapter.chatSessionId === "synth_run-1_host-1_0") {
        return {
          outcome: "failed",
          errorMessage: "Your sign-in expired.",
          errorReason: "xaa_reauth_required",
        };
      }
      return { outcome: "succeeded" };
    });

    await startJourneyRun(baseOpts({ hosts: [HOST], sessionsPerTarget: 2 }));

    expect(executedForHost("host-1")).toHaveLength(2);
  });

  it("an ORG spend-cap stops the whole run and finalizes pending attempts", async () => {
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      if (adapter.chatSessionId === "synth_run-1_host-1_0") {
        return {
          outcome: "rate_limited",
          errorMessage: "Org daily spend cap exceeded",
        };
      }
      return { outcome: "succeeded" };
    });

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
    );

    expect(finalizePendingAttemptsMock).toHaveBeenCalledTimes(1);
    const finalizeArgs = finalizePendingAttemptsMock.mock.calls[0]![2] as any;
    expect(finalizeArgs).toMatchObject({
      projectId: "proj-1",
      runId: "run-1",
      terminalStatus: "rate_limited",
      errorCode: "spend_cap_exceeded",
    });
  });

  it("a request that waited too long in MCPJam's own MCP queue fails one session, not the run", async () => {
    const message = `Failed to connect to MCP server "srv_1" using Streamable HTTP. Streamable HTTP error: Version negotiation probe failed: ${new McpAdmissionError("mcp_admission_wait_exhausted").message}`;
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) =>
      adapter.chatSessionId === "synth_run-1_host-1_0"
        ? { outcome: classifyTurnFailure(message), errorMessage: message }
        : { outcome: "succeeded" },
    );

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
    );

    expect(finalizePendingAttemptsMock).not.toHaveBeenCalled();
    const terminals = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.status !== "running");
    expect(terminals.filter((t) => t.status === "succeeded")).toHaveLength(3);
    expect(terminals.filter((t) => t.status !== "succeeded")).toEqual([
      expect.objectContaining({
        status: "failed",
        errorCode: "mcp_queue_wait_exhausted",
        errorMessage: expect.stringContaining("MCPJam's request queue"),
      }),
    ]);
  });

  it("an org cap phrased as 'quota exceeded' / 'budget exhausted' ALSO stops the whole run (finding 6)", async () => {
    for (const capMessage of ["quota exceeded", "monthly budget exhausted"]) {
      finalizePendingAttemptsMock.mockClear();
      runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
        if (adapter.chatSessionId === "synth_run-1_host-1_0") {
          return { outcome: "rate_limited", errorMessage: capMessage };
        }
        return { outcome: "succeeded" };
      });

      await startJourneyRun(
        baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
      );

      expect(
        finalizePendingAttemptsMock,
        `"${capMessage}" should trip the whole-run spend-cap stop`,
      ).toHaveBeenCalledTimes(1);
      expect(finalizePendingAttemptsMock.mock.calls[0]![2]).toMatchObject({
        errorCode: "spend_cap_exceeded",
      });
    }
  });

  it("a real MCPJam account limit stops the whole run even though its copy has no cap-wording", async () => {
    // The wire form `runner.ts` builds: "<message> (<code>, HTTP <status>)".
    // None of MCPJam's limit sentences contain spend/cap/quota/budget, so the
    // account-wide stop has to key on the denial code instead.
    // Each envelope under the outcome it really arrives with: only the
    // `*_rate_limit` codes carry wording `classifyTurnFailure` reads as a
    // rate-limit, so the billing codes land in `failed`.
    for (const { envelope, outcome } of [
      { envelope: "Credits exhausted", outcome: "failed" },
      { envelope: "Daily credit limit reached.", outcome: "failed" },
      {
        envelope: "Daily credit limit reached. (user_rate_limit, HTTP 429)",
        outcome: "rate_limited",
      },
      {
        envelope:
          "Daily MCPJam model limit reached. Use BYOK or try again tomorrow. (org_rate_limit, HTTP 429)",
        outcome: "rate_limited",
      },
      {
        envelope:
          "Your organization's credit limit was reached. (billing_limit_reached, HTTP 402)",
        outcome: "failed",
      },
      {
        envelope:
          "Your plan does not include this model. (billing_feature_not_included, HTTP 403)",
        outcome: "failed",
      },
    ]) {
      finalizePendingAttemptsMock.mockClear();
      runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
        if (adapter.chatSessionId === "synth_run-1_host-1_0") {
          return { outcome, errorMessage: envelope };
        }
        return { outcome: "succeeded" };
      });

      await startJourneyRun(
        baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
      );

      expect(
        finalizePendingAttemptsMock,
        `"${envelope}" should trip the whole-run account-limit stop`,
      ).toHaveBeenCalledTimes(1);
      expect(finalizePendingAttemptsMock.mock.calls[0]![2]).toMatchObject({
        errorCode: "spend_cap_exceeded",
      });
    }
  });

  describe("a swarm mixing Cursor and Claude Code", () => {
    // Cursor runs on the customer's own Cursor account: its spend or credit
    // wording is Cursor's, never MCPJam's cap.
    const CURSOR = {
      ...HOST,
      harness: "cursor" as const,
      modelId: "cursor/auto",
    };
    const CLAUDE_CODE = { ...HOST_2, harness: "claude-code" as const };
    const terminals = () =>
      reportAttemptMock.mock.calls
        .map((c) => c[2] as any)
        .filter((a) => a.status !== "running");
    const stoppedRun = () =>
      finalizePendingAttemptsMock.mock.calls.some(
        (c) => c[2].errorCode === "spend_cap_exceeded",
      ) || terminals().some((t) => t.errorCode === "spend_cap_exceeded");
    const run = async (failingHost: string, failure: Record<string, unknown>) => {
      reportAttemptMock.mockClear();
      finalizePendingAttemptsMock.mockClear();
      runSyntheticHostSessionMock.mockImplementation(async (adapter: any) =>
        adapter.persist.hostId === failingHost
          ? failure
          : { outcome: "succeeded" },
      );
      await startJourneyRun(
        baseOpts({ hosts: [CURSOR, CLAUDE_CODE], sessionsPerTarget: 2 }),
      );
    };

    it("a Cursor target stops it only on MCPJam's own refusal, coded or in MCPJam's words", async () => {
      for (const [failure, stops] of [
        // The simulated user runs on MCPJam: its refusal carries MCPJam's code.
        [
          {
            outcome: "failed",
            errorMessage:
              'swarm-agent https://example.test/journey-execution/persona-next-turn failed (402): {"code":"billing_limit_reached","error":"Your organization\'s credit limit was reached."}',
          },
          true,
        ],
        // The same refusal with its code lost: MCPJam's own sentence.
        [
          {
            outcome: "failed",
            errorMessage:
              "Out of MCPJam credits. Completed results are saved; remaining iterations were skipped. Upgrade the plan or add credits to keep going: https://app.mcpjam.com/billing",
          },
          true,
        ],
        [
          {
            outcome: "rate_limited",
            errorMessage:
              "This organization's spend budget is reached. An owner or admin can raise it in Organization → Budget.",
          },
          true,
        ],
        // Cursor's own account wording ends that target or session only.
        [
          {
            outcome: "rate_limited",
            errorMessage: "Spend limit reached for this team.",
          },
          false,
        ],
        [
          {
            outcome: "failed",
            errorMessage: "Insufficient credits on this account.",
          },
          false,
        ],
      ] as const) {
        await run("host-1", failure);
        expect(stoppedRun(), failure.errorMessage).toBe(stops);
        if (!stops) {
          expect(
            terminals().filter(
              (t) => t.hostId === "host-2" && t.status === "succeeded",
            ),
          ).toHaveLength(2);
        }
      }
    });

    it("the same wording on the Claude Code target still stops it", async () => {
      await run("host-2", {
        outcome: "rate_limited",
        errorMessage: "Spend limit reached for this team.",
      });
      expect(stoppedRun()).toBe(true);
    });
  });

  it("stops the whole run on a native turn refused for the used-up trial", async () => {
    // The message the runner composes for a harness turn's lease refusal.
    runSyntheticHostSessionMock.mockImplementation(
      async (adapter: SyntheticHostSessionAdapter) =>
        adapter.persist.hostId === "host-1"
          ? {
              outcome: "failed",
              errorMessage:
                "This organization has used its 20 free native harness turns. Upgrade your plan to keep using them, or switch to MCPJam Harness. (native_harness_trial_exhausted, HTTP 403)",
            }
          : { outcome: "succeeded" },
    );

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
    );

    expect(finalizePendingAttemptsMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ errorCode: "spend_cap_exceeded" }),
    );
    const refused = reportAttemptMock.mock.calls
      .map((c) => c[2] as Record<string, unknown>)
      .find((a) => a.hostId === "host-1" && a.status !== "running");
    expect(refused).toMatchObject({
      errorCode: "native_harness_trial_exhausted",
    });
  });

  it("recognizes every user-owned backend denial code as an account limit", () => {
    // `isAccountLimit` keeps its own list rather than importing this one: that
    // one answers who is at fault, this one whether another host could escape
    // the limit. A code added to the capture policy must not silently keep
    // burning the run's remaining targets here.
    for (const code of USER_OWNED_DENIAL_CODES) {
      expect(
        isAccountLimit(`Limit reached. (${code}, HTTP 403)`),
        `${code} should stop the whole run`,
      ).toBe(true);
    }
  });

  it("a 429 on the user's own provider key stays a PER-HOST stop", async () => {
    // BB-172: the user's key really was throttled by their provider. Other
    // hosts run on a different key, so the run must not halt.
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      if (adapter.chatSessionId === "synth_run-1_host-1_0") {
        return {
          outcome: "rate_limited",
          errorMessage: "429 Too Many Requests",
        };
      }
      return { outcome: "succeeded" };
    });

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
    );

    expect(executedForHost("host-2")).toHaveLength(2);
    expect(finalizePendingAttemptsMock).not.toHaveBeenCalled();
  });

  it("a 'capacity' rate-limit is a PER-HOST provider stop, NOT a whole-run spend-cap (finding 7)", async () => {
    // "capacity" must not be misread as a spend cap: only THIS host stops; the
    // run does not finalize-pending.
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      if (adapter.chatSessionId === "synth_run-1_host-1_0") {
        return {
          outcome: "rate_limited",
          errorMessage: "rate capacity exceeded",
        };
      }
      return { outcome: "succeeded" };
    });

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
    );

    // No whole-run finalize — it stayed a per-host provider rate-limit.
    expect(finalizePendingAttemptsMock).not.toHaveBeenCalled();
    // host-2 kept running to completion.
    expect(executedForHost("host-2")).toHaveLength(2);
    // host-1 short-circuited after session 0 (session 1 never executed).
    expect(executedForHost("host-1")).toHaveLength(1);
  });

  it("a throwing host worker (e.g. model-less spec) finalizes ITS attempts failed and does not abort the other hosts (finding 8)", async () => {
    // Force a worker-level throw for host-1 (a stand-in for a model-less pinned
    // spec whose modelId can't resolve). host-2's worker must keep running.
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      if (adapter.persist.hostId === "host-1") {
        throw new Error("model-less host: cannot resolve modelId");
      }
      return { outcome: "succeeded" };
    });

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
    );

    // The other host completed all its sessions — the pool was not aborted.
    expect(executedForHost("host-2")).toHaveLength(2);
    const host2Terminals = terminals().filter((t) => t.hostId === "host-2");
    expect(host2Terminals.map((t) => t.status)).toEqual([
      "succeeded",
      "succeeded",
    ]);

    // The failing host's attempts are all finalized failed(host_worker_failed)
    // rather than left dangling.
    const host1Failed = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter(
        (a) =>
          a.hostId === "host-1" &&
          a.status === "failed" &&
          a.errorCode === "host_worker_failed",
      )
      .map((a) => a.sessionIdx)
      .sort();
    expect(host1Failed).toEqual([0, 1]);
  });

  it("hands the worker's thrown Error to logger.error, not the context object", async () => {
    // Sentry captures logger.error's second argument. Passing the context
    // there captured a plain object as "Error: Error" with no throw-site stack
    // (INSPECTOR-HONO-29).
    const errorLog = vi.spyOn(logger, "error").mockImplementation(() => {});
    const thrown = new Error("model-less host: cannot resolve modelId");
    runSyntheticHostSessionMock.mockRejectedValue(thrown);

    try {
      await startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));

      expect(errorLog).toHaveBeenCalledWith(
        "[swarm.runner] target worker failed; finalizing its attempts",
        thrown,
        expect.objectContaining({ runId: "run-1", hostId: "host-1" }),
      );
    } finally {
      errorLog.mockRestore();
    }
  });
});

describe("swarm fan-out runner — spend-cap abort reclassification (finding 5)", () => {
  const HOST_3 = {
    hostId: "host-3",
    hostName: "Host Three",
    hostConfigId: "hc-3",
    modelId: "anthropic/claude-haiku-4.5",
    systemPrompt: "sys",
    requireToolApproval: false,
    serverIds: ["server-3"],
  };

  it("does not stop other targets when temporary admission retries are exhausted", async () => {
    const message =
      'swarm-agent https://example.test/turn failed (429): {"code":"user_rate_limit","refusalReason":"holds_committed","error":"MCPJam model limit reached for the moment: 2 in-flight requests hold the remaining credits."}';
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) =>
      adapter.persist.hostId === "host-1"
        ? { outcome: "rate_limited", errorMessage: message }
        : { outcome: "succeeded" },
    );
    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 2 }),
    );
    const terminals = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.status !== "running");
    expect(
      terminals.filter(
        (t) => t.hostId === "host-2" && t.status === "succeeded",
      ),
    ).toHaveLength(2);
    expect(
      terminals.find((t) => t.hostId === "host-1" && t.sessionIdx === 1),
    ).toMatchObject({
      errorCode: "user_rate_limit",
      errorMessage: expect.stringContaining("in-flight"),
    });
    expect(
      finalizePendingAttemptsMock.mock.calls.some(
        (c) => c[2].errorCode === "spend_cap_exceeded",
      ),
    ).toBe(false);
  });
  // `user_rate_limit` is the credit denial. Stored beside a sentence that is not
  // a hold it reads as an empty wallet, and the run opens the credits dialog
  // and locks hosted models. A busy reservation stops the target the same way
  // but is not about credits, so the sessions it stops keep its own code.
  it("keeps a busy reservation's own code on the sessions it stops", async () => {
    // "spend" in the sentence is what folds the turn into rate_limited.
    const message =
      'Backend stream error: 503 {"code":"spending_reservation_busy","error":"MCPJam could not reserve spend capacity.","isRetryable":true}';
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) =>
      adapter.persist.hostId === "host-1"
        ? {
            outcome: "rate_limited",
            errorMessage: message,
            errorRefusal: {
              code: "spending_reservation_busy",
              httpStatus: 503,
            },
          }
        : { outcome: "succeeded" },
    );
    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 3 }),
    );
    const terminals = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.status !== "running");
    // The session that tripped the stop carries the busy code too, so the run
    // reads the whole stop the same way (a bare `rate_limited` reads as the
    // user's provider throttling their key).
    expect(
      terminals.find((t) => t.hostId === "host-1" && t.sessionIdx === 0),
    ).toMatchObject({
      status: "rate_limited",
      errorCode: "spending_reservation_busy",
    });
    const stopped = terminals.filter(
      (t) => t.hostId === "host-1" && t.sessionIdx > 0,
    );
    expect(stopped.map((t) => t.sessionIdx).sort()).toEqual([1, 2]);
    for (const row of stopped) {
      expect(row).toMatchObject({
        status: "rate_limited",
        errorCode: "spending_reservation_busy",
        errorMessage: expect.stringContaining("could not reserve"),
      });
      // How the run reads the stored pair: not an empty wallet.
      expect(
        isCreditExhaustion({ code: row.errorCode, message: row.errorMessage }),
      ).toBe(false);
    }
    expect(
      terminals.filter(
        (t) => t.hostId === "host-2" && t.status === "succeeded",
      ),
    ).toHaveLength(3);
    expect(
      finalizePendingAttemptsMock.mock.calls.some(
        (c) => c[2].errorCode === "spend_cap_exceeded",
      ),
    ).toBe(false);
  });
  // The core folds a failure into `rate_limited` by its WORDS (`spend`, `cap`,
  // `quota`, ...). The backend's current sentence says "spending capacity", which
  // has none of them, so the core returns `failed` and the stop was never
  // reached for it: whether a busy reservation stopped its target depended on
  // how the backend worded it. Its structured code decides instead, the way a
  // hold's does.
  it("stops the target's remaining sessions on a busy refusal worded as the backend words it today", async () => {
    const message =
      'swarm-agent https://example.test/turn failed (503): {"code":"spending_reservation_busy","isRetryable":true,"retryAfter":2000,"error":"MCPJam could not reserve spending capacity because this organization has many model calls starting at once. The model was not called for this request. Please retry."}';
    // The premise: nothing in it is a word the core folds on.
    expect(classifyTurnFailure(message)).toBe("failed");
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) =>
      adapter.persist.hostId === "host-1"
        ? {
            outcome: "failed",
            errorMessage: message,
            errorRefusal: {
              code: "spending_reservation_busy",
              httpStatus: 503,
            },
          }
        : { outcome: "succeeded" },
    );
    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 3 }),
    );
    const terminals = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.status !== "running");
    // The session that hit it waited on MCPJam, so it is not a failure of its
    // own, and the rest of its target stops the same way.
    const host1 = terminals.filter((t) => t.hostId === "host-1");
    expect(host1.map((t) => t.sessionIdx).sort()).toEqual([0, 1, 2]);
    for (const row of host1) {
      expect(row).toMatchObject({
        status: "rate_limited",
        errorCode: "spending_reservation_busy",
        errorMessage: expect.stringContaining("could not reserve"),
      });
    }
    expect(
      terminals.filter(
        (t) => t.hostId === "host-2" && t.status === "succeeded",
      ),
    ).toHaveLength(3);
    expect(
      finalizePendingAttemptsMock.mock.calls.some(
        (c) => c[2].errorCode === "spend_cap_exceeded",
      ),
    ).toBe(false);
  });
  it("reports an in-flight session that the spend-cap abort cancelled as rate_limited/spend_cap_exceeded (NOT session_failed), while a genuinely-succeeded session keeps its outcome", async () => {
    // Concurrent barrier: host-1 trips the org spend cap while host-2 has a
    // session PARKED in-flight. The cap's `runStop.abort()` cancels host-2's
    // turns and the shared core returns `outcome: "failed"` — an abort artifact,
    // NOT a genuine failure. host-3 genuinely succeeds and must be untouched.
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      const hostId = adapter.persist.hostId;
      if (hostId === "host-1") {
        // Trip the org spend cap.
        return {
          outcome: "rate_limited",
          errorMessage: "Org daily spend cap exceeded",
        };
      }
      if (hostId === "host-3") {
        // Genuinely succeeds (before/independent of the cap).
        return { outcome: "succeeded" };
      }
      // host-2: park until the run-stop aborts this session, then return the
      // abort artifact the real core returns (`{ outcome: "failed" }`).
      return await new Promise((resolve) => {
        const finish = () => resolve({ outcome: "failed" });
        if (adapter.abortSignal?.aborted) {
          finish();
          return;
        }
        adapter.abortSignal?.addEventListener("abort", finish, { once: true });
      });
    });

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2, HOST_3], sessionsPerTarget: 1 }),
    );

    const terminals = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.status !== "running");

    // host-2's aborted attempt: reported terminal rate_limited /
    // spend_cap_exceeded — NOT the generic session_failed.
    const host2 = terminals.find((t) => t.hostId === "host-2")!;
    expect(host2.status).toBe("rate_limited");
    expect(host2.errorCode).toBe("spend_cap_exceeded");
    expect(host2.errorCode).not.toBe("session_failed");
    // Persist-before-terminal invariant preserved: same deterministic id.
    expect(host2.chatSessionId).toBe("synth_run-1_host-2_0");

    // host-3's genuinely-succeeded session is untouched.
    const host3 = terminals.find((t) => t.hostId === "host-3")!;
    expect(host3.status).toBe("succeeded");

    // The whole-run finalize still runs for the spend-cap breach.
    expect(finalizePendingAttemptsMock).toHaveBeenCalledTimes(1);
    expect(finalizePendingAttemptsMock.mock.calls[0]![2]).toMatchObject({
      terminalStatus: "rate_limited",
      errorCode: "spend_cap_exceeded",
    });
  });
  // A busy reservation stops its target as a wait, but a session the run's own
  // stop cancelled is an abort artifact whatever its last refusal was: the run
  // is over because of the cap, not because MCPJam was busy.
  it("keeps a session the spend-cap abort cancelled an abort artifact even when its last refusal was a busy reservation", async () => {
    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      if (adapter.persist.hostId === "host-1") {
        return {
          outcome: "rate_limited",
          errorMessage: "Org daily spend cap exceeded",
        };
      }
      return await new Promise((resolve) => {
        const finish = () =>
          resolve({
            outcome: "failed",
            errorMessage:
              'swarm-agent https://example.test/turn failed (503): {"code":"spending_reservation_busy","error":"MCPJam could not reserve spending capacity."}',
            errorRefusal: {
              code: "spending_reservation_busy",
              httpStatus: 503,
            },
          });
        if (adapter.abortSignal?.aborted) {
          finish();
          return;
        }
        adapter.abortSignal?.addEventListener("abort", finish, { once: true });
      });
    });

    await startJourneyRun(
      baseOpts({ hosts: [HOST, HOST_2], sessionsPerTarget: 1 }),
    );

    const host2 = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .find((a) => a.hostId === "host-2" && a.status !== "running")!;
    expect(host2).toMatchObject({
      status: "rate_limited",
      errorCode: "spend_cap_exceeded",
    });
  });
});

describe("swarm single-host runner — heartbeat", () => {
  it("keeps only one heartbeat in flight when a poll is slow", async () => {
    vi.useFakeTimers();
    try {
      let resolveHeartbeat!: (status: string) => void;
      heartbeatJourneyRunMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveHeartbeat = resolve;
          }),
      );
      runSyntheticHostSessionMock.mockImplementation(
        async (adapter: any) =>
          new Promise((resolve) => {
            adapter.abortSignal.addEventListener("abort", () =>
              resolve({ outcome: "failed" }),
            );
          }),
      );
      const done = startJourneyRun(baseOpts({ sessionsPerTarget: 2 }));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(heartbeatJourneyRunMock).toHaveBeenCalledTimes(1);
      resolveHeartbeat("failed");
      await vi.advanceTimersByTimeAsync(0);
      await done;
      expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(1);
      expect(finalizePendingAttemptsMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not execute a claim that resolves after the backend ends the run", async () => {
    vi.useFakeTimers();
    try {
      let resolveClaim!: (claim: { ok: true; applied: boolean }) => void;
      reportAttemptMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveClaim = resolve;
          }),
      );
      heartbeatJourneyRunMock.mockResolvedValue("failed");
      const done = startJourneyRun(baseOpts({ sessionsPerTarget: 2 }));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(reportAttemptMock).toHaveBeenCalledTimes(1);
      resolveClaim({ ok: true, applied: true });
      await done;

      expect(runSyntheticHostSessionMock).not.toHaveBeenCalled();
      expect(reportAttemptMock).toHaveBeenCalledTimes(1);
      expect(finalizePendingAttemptsMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a delayed heartbeat response after local execution finishes", async () => {
    vi.useFakeTimers();
    try {
      let resolveHeartbeat!: (status: string) => void;
      let resolveSession!: (result: { outcome: string }) => void;
      let sessionSignal: AbortSignal | undefined;
      heartbeatJourneyRunMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveHeartbeat = resolve;
          }),
      );
      runSyntheticHostSessionMock.mockImplementation((adapter: any) => {
        sessionSignal = adapter.abortSignal;
        return new Promise((resolve) => {
          resolveSession = resolve;
        });
      });
      const done = startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));
      await vi.advanceTimersByTimeAsync(5_000);
      resolveSession({ outcome: "succeeded" });
      await done;
      resolveHeartbeat("completed");
      await vi.advanceTimersByTimeAsync(0);

      expect(sessionSignal?.aborted).toBe(false);
      expect(
        reportAttemptMock.mock.calls.map((call) => call[2].status),
      ).toEqual(["running", "succeeded"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["failed", "completed", "partial", "rate_limited", "missing"])(
    "stops in-flight work and queued sessions when the backend reports %s",
    async (status) => {
      vi.useFakeTimers();
      try {
        heartbeatJourneyRunMock.mockResolvedValue(status);
        let signal: AbortSignal | undefined;
        runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
          signal = adapter.abortSignal;
          await new Promise<void>((resolve) => {
            signal!.addEventListener("abort", () => resolve(), { once: true });
          });
          return { outcome: "failed", errorMessage: "aborted" };
        });
        const done = startJourneyRun(baseOpts({ sessionsPerTarget: 2 }));
        await vi.advanceTimersByTimeAsync(5_000);
        await done;

        expect(signal?.aborted).toBe(true);
        expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(1);
        // Preserve Convex's terminal cause rather than replacing it with the
        // local cancellation artifact or claiming the next queued session.
        expect(
          reportAttemptMock.mock.calls.map((call) => call[2].status),
        ).toEqual(["running"]);
        expect(finalizePendingAttemptsMock).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(heartbeatJourneyRunMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("fires the heartbeat on an independent 5s schedule (not gated on turn completion) and stops it on finally", async () => {
    vi.useFakeTimers();
    try {
      let resolveRun!: () => void;
      runSyntheticHostSessionMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveRun = () => resolve({ outcome: "succeeded" });
          }),
      );

      const done = startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));

      // Session is still running (its core promise is pending) — the heartbeat
      // must still fire purely on the interval.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(heartbeatJourneyRunMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(heartbeatJourneyRunMock).toHaveBeenCalledTimes(2);

      // Finish the session; the runner's finally clears the interval.
      resolveRun();
      await done;

      const countAtFinish = heartbeatJourneyRunMock.mock.calls.length;
      await vi.advanceTimersByTimeAsync(90_000);
      expect(heartbeatJourneyRunMock.mock.calls.length).toBe(countAtFinish);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("swarm runner — live stream emit", () => {
  it("publishes attempt_status, session payloads, and run_complete on the hub", async () => {
    const seen: string[] = [];
    let releaseSession!: () => void;
    const sessionGate = new Promise<void>((resolve) => {
      releaseSession = resolve;
    });

    runSyntheticHostSessionMock.mockImplementation(async (adapter: any) => {
      expect(typeof adapter.emit).toBe("function");
      adapter.emit({ type: "session_start" });
      adapter.emit({ type: "text_delta", content: "hi" });
      await sessionGate;
      return { outcome: "succeeded" };
    });

    const runPromise = startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));

    // Wait until the hub is registered and the attempt has been claimed.
    let hub = getRunningJourneyStreamHub("run-1");
    for (let i = 0; i < 50 && !hub; i++) {
      await Promise.resolve();
      hub = getRunningJourneyStreamHub("run-1");
    }
    expect(hub).toBeDefined();
    hub!.subscribe((e) => seen.push(e.type));

    releaseSession();
    await runPromise;

    expect(seen).toContain("attempt_status");
    expect(seen).toContain("session_start");
    expect(seen).toContain("text_delta");
    expect(seen).toContain("run_complete");
    expect(getRunningJourneyStreamHub("run-1")).toBeUndefined();
  });

  // The humanized message the live event carries has dropped the code, so the
  // run screen could not tell a busy reservation (MCPJam's own wait) from the
  // user's provider throttling their key until the attempt row arrived.
  it("carries the code the attempt is stored under on the terminal attempt_status", async () => {
    const events: any[] = [];
    runSyntheticHostSessionMock.mockImplementation(async () => {
      getRunningJourneyStreamHub("run-1")!.subscribe((e) => events.push(e));
      return {
        outcome: "rate_limited",
        errorMessage:
          'Backend stream error: 503 {"code":"spending_reservation_busy","error":"MCPJam is temporarily busy. Please retry.","isRetryable":true}',
        errorRefusal: { code: "spending_reservation_busy", httpStatus: 503 },
      };
    });

    await startJourneyRun(baseOpts({ sessionsPerTarget: 1 }));

    const terminal = events.find(
      (e) => e.type === "attempt_status" && e.status === "rate_limited",
    );
    expect(terminal).toMatchObject({
      errorCode: "spending_reservation_busy",
      errorMessage: "MCPJam is temporarily busy. Please retry.",
    });
    // The same pair the attempt row is written with.
    const row = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .find((a) => a.status === "rate_limited");
    expect(row).toMatchObject({
      errorCode: terminal.errorCode,
      errorMessage: terminal.errorMessage,
    });
  });

  it("wires emit on the adapter for every session", async () => {
    await startJourneyRun(baseOpts({ sessionsPerTarget: 2 }));
    expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(2);
    for (const call of runSyntheticHostSessionMock.mock.calls) {
      expect(typeof (call[0] as { emit?: unknown }).emit).toBe("function");
    }
  });
});

describe("swarm fan-out runner — environment targets (Project Environments)", () => {
  // `targetId` is deliberately OPAQUE and does NOT encode the environment id.
  // The session-id mint must read `environmentRef.environmentId`; a fixture
  // spelling `environment:<envId>` in BOTH fields would let a regression that
  // parses the target id pass unnoticed.
  const ENV_TARGET_A = {
    ...HOST,
    targetId: "target-a",
    environmentRef: { environmentId: "envA", name: "Env A", revision: 1 },
    pinnedSkills: [
      {
        skillId: "sk1",
        name: "sk-one",
        description: "d",
        contentHash: "hash-1",
        sharing: "project" as const,
      },
    ],
  };
  const ENV_TARGET_B = {
    ...HOST, // SAME host as A — two env targets sharing one host.
    targetId: "target-b",
    environmentRef: { environmentId: "envB", name: "Env B", revision: 2 },
    // Skill-less env target: pinned mode with an EMPTY authoritative set.
  };

  const pinnedArtifact = (contentHash: string) => ({
    name: "sk-one",
    description: "d",
    content: "# body",
    contentHash,
  });

  it("two SAME-HOST env targets mint distinct env session ids and claim with their targetId", async () => {
    fetchPinnedSkillMock.mockResolvedValue(pinnedArtifact("hash-1"));

    await startJourneyRun(
      baseOpts({ hosts: [ENV_TARGET_A, ENV_TARGET_B], sessionsPerTarget: 2 }),
    );

    const sessionIds = runSyntheticHostSessionMock.mock.calls
      .map((c) => (c[0] as any).chatSessionId)
      .sort();
    expect(sessionIds).toEqual([
      "synth_run-1_env_envA_0",
      "synth_run-1_env_envA_1",
      "synth_run-1_env_envB_0",
      "synth_run-1_env_envB_1",
    ]);

    // Every claim carried the target's opaque targetId + the shared hostId.
    const claims = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.status === "running");
    expect(claims.every((a) => a.hostId === "host-1")).toBe(true);
    const claimTargets = claims.map((a) => a.targetId).sort();
    expect(claimTargets).toEqual([
      "target-a",
      "target-a",
      "target-b",
      "target-b",
    ]);
    // Terminals echo targetId too.
    const terminals = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.status !== "running");
    expect(terminals.every((a) => typeof a.targetId === "string")).toBe(true);
  });

  it("forwards each target's environment id as the session's secret GRANT BOUNDARY", async () => {
    // What a harness turn scopes its BROKERED external-account credential check
    // to. It has to be the TARGET's own environment: two targets sharing one
    // host can grant different secrets, and `resolveGrantForSandbox` derives
    // exactly this id for the attempt's box from the run snapshot.
    fetchPinnedSkillMock.mockResolvedValue(pinnedArtifact("hash-1"));

    await startJourneyRun(
      baseOpts({ hosts: [ENV_TARGET_A, ENV_TARGET_B], sessionsPerTarget: 1 }),
    );

    const bySession = new Map(
      runSyntheticHostSessionMock.mock.calls.map((c) => [
        (c[0] as any).chatSessionId,
        (c[0] as any).runtime.environmentId,
      ]),
    );
    expect(bySession.get("synth_run-1_env_envA_0")).toBe("envA");
    expect(bySession.get("synth_run-1_env_envB_0")).toBe("envB");
  });

  it("delivers pinned skill BODIES to the session runtime (authoritative set), and an empty pin set as an empty one", async () => {
    fetchPinnedSkillMock.mockResolvedValue(pinnedArtifact("hash-1"));

    await startJourneyRun(
      baseOpts({ hosts: [ENV_TARGET_A, ENV_TARGET_B], sessionsPerTarget: 1 }),
    );

    const adapters = runSyntheticHostSessionMock.mock.calls.map(
      (c) => c[0] as any,
    );
    const a = adapters.find(
      (x) => x.chatSessionId === "synth_run-1_env_envA_0",
    );
    // The copy a harness writes to its box, and the pin every turn plans from:
    // the snapshot's row joined with the fetched body.
    expect(a.runtime.pinnedSkillSource.harnessSkills).toHaveLength(1);
    expect(a.runtime.pinnedSkillSource.harnessSkills[0]).toMatchObject({
      name: "sk-one",
      contentHash: "hash-1",
      content: "# body",
    });
    expect(a.runtime.pinnedSkillSource.pins).toEqual([
      {
        skillId: "sk1",
        name: "sk-one",
        description: "d",
        contentHash: "hash-1",
        sharing: "project",
        content: "# body",
      },
    ]);
    // Persist attribution carries the targetId (chat-ingestion echo).
    expect(a.persist.targetId).toBe("target-a");

    // The body fetch must be routed with THIS target's authorization inputs —
    // an unconditional mock would otherwise return the right body for a
    // wrongly-addressed request.
    expect(fetchPinnedSkillMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({
        projectId: "proj-1",
        runId: "run-1",
        targetId: "target-a",
        contentHash: "hash-1",
      }),
    );

    const b = adapters.find(
      (x) => x.chatSessionId === "synth_run-1_env_envB_0",
    );
    // Skill-less env target: an authoritative EMPTY set — NEVER undefined
    // (undefined would fall back to the live pool).
    expect(b.runtime.pinnedSkillSource.pins).toEqual([]);
    expect(b.runtime.pinnedSkillSource.harnessSkills).toEqual([]);
  });

  it("downloads the pinned supporting file before the swarm starts its sessions", async () => {
    const file = {
      path: "scripts/check.sh",
      contentHash: "file-hash",
      size: 9,
      url: "data:text/plain,echo%20test",
    };
    fetchPinnedSkillMock.mockResolvedValue({
      ...pinnedArtifact("hash-1"),
      files: [file],
    });

    await startJourneyRun(baseOpts({ hosts: [ENV_TARGET_A], sessionsPerTarget: 1 }));

    const session = runSyntheticHostSessionMock.mock.calls[0]?.[0];
    expect(session?.runtime.pinnedSkillSource.harnessSkills[0].files).toEqual([
      { path: file.path, mimeType: "text/plain", content: "echo test" },
    ]);
    const [supporting] = session.runtime.pinnedSkillSource.set.standaloneSkills[0].files;
    expect(new TextDecoder().decode(await supporting.read())).toBe("echo test");
  });

  it("addresses a plugin's skill by the target's pinned plugin version", async () => {
    fetchPinnedSkillMock.mockResolvedValue({
      name: "summarize",
      description: "d",
      content: "# summarize",
      contentHash: "hash-plugin",
    });
    const pluginTarget = {
      ...ENV_TARGET_A,
      pluginVersions: [
        { pluginId: "plg_acme", pluginVersionId: "plv_acme_1", name: "acme" },
      ],
      pinnedSkills: [
        {
          skillId: "sk_summarize",
          name: "summarize",
          description: "d",
          contentHash: "hash-plugin",
          modelRef: "acme/summarize",
          sharing: "project" as const,
          channels: ["plugin" as const],
        },
      ],
    };

    await startJourneyRun(
      baseOpts({ hosts: [pluginTarget], sessionsPerTarget: 1 }),
    );

    const adapter = runSyntheticHostSessionMock.mock.calls[0]![0] as any;
    expect(
      adapter.runtime.pinnedSkillSource.set.pluginSkills.map(
        (skill: any) => skill.ref,
      ),
    ).toEqual(["acme/summarize"]);
  });

  it("gives each target its own server's pin when two servers serve the same skill", async () => {
    // Byte-identical skills from two servers share a hash; their server and
    // URI are what tell the pins apart.
    const { content, name, description, contentHash } = serverPin();
    const capture = (serverId: string, serverLabel: string, slug: string) => ({
      serverSkillId: `ss_${serverId}`,
      serverSkillVersionId: `ssv_${serverId}`,
      serverId,
      serverLabel,
      skillUri: "skill://search",
      serverSkillVersionNumber: 1,
      serverSkillCapturedAt: 1_700_000_000_000,
      name,
      description,
      contentHash,
      modelRef: `${slug}/search`,
      sharing: "project" as const,
      channels: ["mcp-server" as const],
    });
    fetchPinnedSkillMock.mockImplementation(async () => ({
      name,
      description,
      content,
      contentHash,
    }));
    const targetA = {
      ...ENV_TARGET_A,
      pinnedSkills: [capture("srv_a", "Docs A", "docs-a")],
    };
    const targetB = {
      ...ENV_TARGET_A,
      targetId: "target-b",
      environmentRef: { environmentId: "envB", name: "Env B", revision: 1 },
      pinnedSkills: [capture("srv_b", "Docs B", "docs-b")],
    };

    await startJourneyRun(
      baseOpts({ hosts: [targetA, targetB], sessionsPerTarget: 1 }),
    );

    // One fetch per server, each naming its own: the cache never hands one
    // server's pin to the other target.
    expect(fetchPinnedSkillMock).toHaveBeenCalledTimes(2);
    for (const [targetId, serverId] of [
      ["target-a", "srv_a"],
      ["target-b", "srv_b"],
    ]) {
      expect(fetchPinnedSkillMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.objectContaining({
          targetId,
          contentHash,
          serverSkill: { serverId, skillUri: "skill://search" },
        }),
      );
    }
    const servedTo = (environmentId: string) =>
      runSyntheticHostSessionMock.mock.calls
        .map((c) => c[0] as SyntheticHostSessionAdapter)
        .find(
          (adapter) =>
            adapter.chatSessionId === `synth_run-1_env_${environmentId}_0`,
        )
        ?.runtime.pinnedSkillSource?.set.serverSkills.map((skill) => [
          skill.serverId,
          skill.serverLabel,
          skill.ref,
        ]);
    expect(servedTo("envA")).toEqual([["srv_a", "Docs A", "docs-a/search"]]);
    expect(servedTo("envB")).toEqual([["srv_b", "Docs B", "docs-b/search"]]);
  });

  it("caches pinned bodies by (projectId, contentHash): one fetch even across two targets pinning the same hash", async () => {
    fetchPinnedSkillMock.mockResolvedValue(pinnedArtifact("hash-1"));
    const envTargetC = {
      ...ENV_TARGET_A,
      targetId: "target-c",
      environmentRef: { environmentId: "envC", name: "Env C", revision: 1 },
    };

    await startJourneyRun(
      baseOpts({ hosts: [ENV_TARGET_A, envTargetC], sessionsPerTarget: 1 }),
    );

    expect(fetchPinnedSkillMock).toHaveBeenCalledTimes(1);
    // Both targets still ran with the shared cached artifact.
    expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(2);
  });

  it("a persistent pinned-skill fetch failure finalizes THAT target's attempts failed — never a silent skill-less run — and does not stop the sibling target", async () => {
    fetchPinnedSkillMock.mockRejectedValue(
      new SwarmAgentError(404, "", "not found"),
    );

    await startJourneyRun(
      baseOpts({ hosts: [ENV_TARGET_A, ENV_TARGET_B], sessionsPerTarget: 2 }),
    );

    // Env A (the pinned target) never executed a session.
    const executed = runSyntheticHostSessionMock.mock.calls.map(
      (c) => (c[0] as any).chatSessionId,
    );
    expect(executed.some((id) => id.includes("env_envA"))).toBe(false);
    // Its attempts were finalized failed via the worker-catch sweep.
    const envAFailed = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter(
        (a) =>
          a.targetId === "target-a" &&
          a.status === "failed" &&
          a.errorCode === "host_worker_failed",
      )
      .map((a) => a.sessionIdx)
      .sort();
    expect(envAFailed).toEqual([0, 1]);
    // The sibling (skill-less) target ran both its sessions.
    expect(executed.filter((id) => id.includes("env_envB"))).toHaveLength(2);
  });

  it("env targets NEVER trigger a live skills query path: legacy targets keep pinnedSkillSource undefined", async () => {
    await startJourneyRun(baseOpts({ hosts: [HOST], sessionsPerTarget: 1 }));
    const adapter = runSyntheticHostSessionMock.mock.calls[0]![0] as any;
    // Legacy: undefined (live-pool semantics downstream), and no pinned fetch.
    expect(adapter.runtime.pinnedSkillSource).toBeUndefined();
    expect(fetchPinnedSkillMock).not.toHaveBeenCalled();
  });

  it("fails closed on a pre-P0.2 snapshot whose host skillSelection is not represented in the pinned union", async () => {
    const preP02Target = {
      ...ENV_TARGET_A,
      // Host channel wants skills…
      skillSelection: { mode: "explicit" as const, skillIds: ["skX"] },
      // …but the pinned entries carry NO channel provenance (pre-P0.2).
    };
    await startJourneyRun(
      baseOpts({ hosts: [preP02Target], sessionsPerTarget: 1 }),
    );
    // No session executed; attempts finalized failed.
    expect(runSyntheticHostSessionMock).not.toHaveBeenCalled();
    const failed = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.status === "failed");
    expect(failed).toHaveLength(1);
    // With channel provenance present (P0.2 union), the same target runs.
    reportAttemptMock.mockClear();
    runSyntheticHostSessionMock.mockClear();
    fetchPinnedSkillMock.mockResolvedValue({
      name: "sk-one",
      description: "d",
      content: "# body",
      contentHash: "hash-1",
    });
    const p02Target = {
      ...preP02Target,
      pinnedSkills: [
        {
          skillId: "skX",
          name: "sk-one",
          description: "d",
          contentHash: "hash-1",
          sharing: "project" as const,
          channels: ["host" as const],
        },
      ],
    };
    await startJourneyRun(
      baseOpts({ hosts: [p02Target], sessionsPerTarget: 1 }),
    );
    expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the pinned union has provenance but NO host-channel entry", async () => {
    // Provenance EXISTS (so the pre-P0.2 check passes) but every entry is
    // environment-only — the host channel would be silently dropped.
    const envOnlyUnionTarget = {
      ...ENV_TARGET_A,
      skillSelection: { mode: "explicit" as const, skillIds: ["skX"] },
      pinnedSkills: [
        {
          skillId: "skEnv",
          name: "env-skill",
          description: "d",
          contentHash: "hash-1",
          sharing: "project" as const,
          channels: ["environment" as const],
        },
      ],
    };
    await startJourneyRun(
      baseOpts({ hosts: [envOnlyUnionTarget], sessionsPerTarget: 1 }),
    );
    expect(runSyntheticHostSessionMock).not.toHaveBeenCalled();
    expect(fetchPinnedSkillMock).not.toHaveBeenCalled();
  });

  it("fails closed when an id-identified union omits a selected host skill", async () => {
    // Host channel is present, but the selection names TWO skills and only one
    // is in the union — a partially dropped host channel.
    const partialTarget = {
      ...ENV_TARGET_A,
      skillSelection: {
        mode: "explicit" as const,
        skillIds: ["skX", "skY"],
      },
      pinnedSkills: [
        {
          skillId: "skX",
          name: "sk-one",
          description: "d",
          contentHash: "hash-1",
          sharing: "project" as const,
          channels: ["host" as const],
        },
      ],
    };
    await startJourneyRun(
      baseOpts({ hosts: [partialTarget], sessionsPerTarget: 1 }),
    );
    expect(runSyntheticHostSessionMock).not.toHaveBeenCalled();
  });
});

describe("swarm fan-out runner — bearer re-resolution", () => {
  /**
   * A swarm run outlives its token. Delegated JWTs (`sk_`, Slack, Discord
   * callers) live ~2h; a wide fan-out runs longer. The runner used to capture
   * the launch-time string, so every call after expiry — attempt claims,
   * terminal reports, transcript persists, the heartbeat — failed, leaving the
   * run looking half-finished and the backend's stale sweep the only thing
   * that ever settled it.
   *
   * The contract is per UNIT OF WORK, not per outbound call: once per target,
   * once per session attempt, once per run-level finalizer. That bounds
   * staleness to a single session, which is the property that matters.
   */
  it("resolves a fresh bearer for every session attempt, and forwards the latest one", async () => {
    let mints = 0;
    const getBearer = async () => `token-${++mints}`;

    runSyntheticHostSessionMock.mockImplementation(async () => ({
      outcome: "succeeded",
    }));

    await startJourneyRun(baseOpts({ sessionsPerTarget: 3, getBearer }));

    // One per target (setup: harness admission + pinned skills) plus one per
    // session. A single mint for the whole run is the bug this closes.
    expect(mints).toBeGreaterThanOrEqual(4);

    // And the value is actually threaded through, not merely computed: the
    // last claim carries a later token than the first.
    const bearers = reportAttemptMock.mock.calls.map((c) => c[1] as string);
    expect(bearers.length).toBeGreaterThan(1);
    expect(bearers[bearers.length - 1]).not.toBe(bearers[0]);
  });

  it("re-resolves on every heartbeat — a silent heartbeat is what the backend reads as a dead runner", async () => {
    // Fake timers so the heartbeat ACTUALLY TICKS. A version of this test that
    // only asserted the token matched `/^token-\d+$/` passed even when the
    // runner reused its launch-time bearer, because `token-1` matches that
    // too — it proved the shape and nothing about freshness. What has to be
    // true is that a heartbeat carries a LATER mint than the run started with.
    vi.useFakeTimers();
    try {
      let mints = 0;
      const getBearer = async () => `token-${++mints}`;
      let resolveRun!: () => void;
      runSyntheticHostSessionMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveRun = () => resolve({ outcome: "succeeded" });
          }),
      );

      const done = startJourneyRun(
        baseOpts({ sessionsPerTarget: 1, getBearer }),
      );

      // Let the run reach its first session, so the per-target and per-session
      // mints are already spent before any heartbeat fires.
      await vi.advanceTimersByTimeAsync(0);
      const mintsBeforeFirstBeat = mints;
      expect(mintsBeforeFirstBeat).toBeGreaterThan(0);

      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(heartbeatJourneyRunMock.mock.calls.length).toBeGreaterThanOrEqual(
        2,
      );

      const beatTokens = heartbeatJourneyRunMock.mock.calls.map((call) =>
        String(call[1]),
      );
      // Every beat's token was minted AFTER the run's own startup mints — the
      // assertion a captured bearer cannot satisfy.
      for (const token of beatTokens) {
        const mintNumber = Number(token.replace("token-", ""));
        expect(mintNumber).toBeGreaterThan(mintsBeforeFirstBeat);
      }
      // And consecutive beats do not share one.
      expect(new Set(beatTokens).size).toBe(beatTokens.length);

      resolveRun();
      await done;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("classifyRateLimit — a halt needs a real spend signal", () => {
  it("treats spending reservation timeouts as temporary capacity", () => {
    expect(
      classifyRateLimit(
        'Backend stream error: 503 {"code":"spending_reservation_busy","error":"MCPJam could not reserve spend capacity.","isRetryable":true}',
      ),
    ).toBe("transient_capacity");
    expect(
      classifyRateLimit("MCPJam could not reserve spend capacity.", {
        code: "spending_reservation_busy",
        httpStatus: 503,
      }),
    ).toBe("transient_capacity");
  });

  it("keeps transient holds scoped to one target", () => {
    expect(
      classifyRateLimit(
        'swarm-agent https://example.test/turn failed (429): {"code":"user_rate_limit","refusalReason":"holds_committed","isRetryable":true,"error":"MCPJam model limit reached for the moment."}',
      ),
    ).toBe("transient_capacity");
    expect(
      classifyRateLimit("MCPJam model limit", {
        code: "user_rate_limit",
        refusalReason: "holds_committed",
      }),
    ).toBe("transient_capacity");
    expect(
      classifyRateLimit("user_rate_limit", {
        code: "user_rate_limit",
        refusalReason: "allowance_exhausted",
      }),
    ).toBe("org_spend_cap");
  });

  // A declined card refuses every call until the card or the balance changes,
  // so it halts the run like any exhaustion. The runner gets the backend's
  // sentences without the code, so the words alone must say so.
  it("halts the run on a declined card", () => {
    const declined =
      "Your card was declined, so auto-reload is paused and this organization is out of MCPJam credits. Update your payment method in billing and turn auto-reload back on, or top up to keep going.";
    expect(
      classifyRateLimit(declined, {
        code: "user_rate_limit",
        refusalReason: "auto_topup_declined",
      }),
    ).toBe("org_spend_cap");
  });

  // What a stored row or a flattened error keeps: the backend's sentence, with
  // no JSON, no structured reason and no hint. Blaming the user's provider for
  // it (or halting the whole run as a spend cap) would both be wrong.
  it("reads a hold from its sentence alone as temporary capacity", () => {
    const held =
      "MCPJam model limit reached for the moment: 2 in-flight request(s) hold the remaining credits and release them as they finish.";
    expect(classifyRateLimit(held)).toBe("transient_capacity");
    expect(classifyRateLimit(`${held} (user_rate_limit, HTTP 429)`)).toBe(
      "transient_capacity",
    );
    expect(classifyRateLimit(held, { code: "user_rate_limit" })).toBe(
      "transient_capacity",
    );
  });

  // `cap`/`quota`/`budget` were word-anchored from the start so "capacity",
  // "recap" and "escape" could not escalate one host's rate limit into a
  // whole-run stop. `spend` was not, and "suspended" contains it.
  it("does not read an account SUSPENSION as an org spend cap", () => {
    expect(classifyRateLimit("Your account has been suspended")).toBe(
      "provider_rate_limit",
    );
    expect(classifyRateLimit("suspended for non-payment")).toBe(
      "provider_rate_limit",
    );
  });

  it("still escalates real spend-cap wording", () => {
    expect(classifyRateLimit("organization spend cap reached")).toBe(
      "org_spend_cap",
    );
    expect(classifyRateLimit("monthly budget exceeded")).toBe("org_spend_cap");
  });

  // The denial code is matched by `isAccountLimit` one line earlier, so
  // narrowing the prose pattern does not stop it halting the run.
  it("still escalates the spend_budget_reached denial code", () => {
    expect(
      classifyRateLimit("Limit reached. (spend_budget_reached, HTTP 403)"),
    ).toBe("org_spend_cap");
  });

  it("defaults an absent message to the narrower per-host stop", () => {
    expect(classifyRateLimit(undefined)).toBe("provider_rate_limit");
  });
});

describe("target setup before claims", () => {
  const record = {
    status: "completed",
    readiness: "not_needed",
    prefix: "swarm-test-",
    createdEntities: [],
    observedCreatedEntityCount: 0,
    unsupportedClaims: 0,
    missing: [],
    toolCalls: [],
    writeCallsDispatched: 0,
    retried: false,
    admittedWriteTools: [],
    excludedToolCount: 0,
    startedAt: 0,
    durationMs: 0,
    chatSessionId: "setup",
  };
  it("finishes setup before the first attempt claim", async () => {
    const order: string[] = [];
    setupTurnMock.mockImplementation(async () => {
      order.push("setup");
      return record;
    });
    reportAttemptMock.mockImplementation(async (_url, _bearer, args) => {
      order.push(args.status);
      return { ok: true, applied: true };
    });
    await startJourneyRun(
      baseOpts({
        hosts: [{ ...HOST, targetId: "t" }],
        setupWrites: true,
        sessionsPerTarget: 1,
      }),
    );
    expect(order).toEqual(["setup", "running", "succeeded"]);
  });
  it("finishes discovery and grounding for each same-host environment before its first claim", async () => {
    const order = new Map<string, string[]>([
      ["a", []],
      ["b", []],
    ]);
    setupTurnMock.mockImplementation(async ({ target }) => {
      order.get(target.targetId)!.push("setup");
      return record;
    });
    reportTargetGroundingMock.mockImplementation(
      async (_url, _bearer, body) => {
        if (body.probes) {
          await Promise.resolve();
          order.get(body.targetId)!.push("grounded");
        }
        return {};
      },
    );
    reportAttemptMock.mockImplementation(async (_url, _bearer, body) => {
      order.get(body.targetId)!.push(body.status);
      return { ok: true, applied: true };
    });
    const managerFactory = async (target: { targetId: string }) => ({
      connectedServerIds: ["s"],
      dispose: async () => {},
      manager: {
        listTools: async () => ({
          tools: [
            {
              name: "list_projects",
              annotations: { readOnlyHint: true },
              inputSchema: { type: "object" },
            },
          ],
        }),
        executeTool: async () => {
          order.get(target.targetId)!.push("discovery");
          return { structuredContent: { id: target.targetId } };
        },
      },
    });
    await startJourneyRun(
      baseOpts({
        setupWrites: true,
        sessionsPerTarget: 1,
        managerFactory,
        hosts: ["a", "b"].map((id) => ({
          ...HOST,
          targetId: id,
          environmentRef: { environmentId: id, name: id, revision: 1 },
          pinnedSkills: [],
        })),
      }),
    );
    for (const events of order.values())
      expect(events).toEqual([
        "setup",
        "discovery",
        "grounded",
        "running",
        "succeeded",
      ]);
    expect(
      reportTargetGroundingMock.mock.calls
        .filter((c) => c[2].probes)
        .map((c) => c[2].targetId)
        .sort(),
    ).toEqual(["a", "b"]);
    expect(
      new Set(
        runSyntheticHostSessionMock.mock.calls.map((c) => c[0].chatSessionId),
      ).size,
    ).toBe(2);
  });
  it("fails only the unavailable target and leaves siblings runnable", async () => {
    setupTurnMock.mockImplementation(async ({ target }) => ({
      ...record,
      ...(target.targetId === "bad"
        ? { readiness: "unavailable", reason: "model_reported_missing" }
        : {}),
    }));
    await startJourneyRun(
      baseOpts({
        hosts: [
          { ...HOST, targetId: "bad" },
          { ...HOST_2, targetId: "good" },
        ],
        setupWrites: true,
        sessionsPerTarget: 1,
      }),
    );
    // The existing cleanup sweep claims then fails pending attempts; it never runs a session for the failed target.
    expect(
      reportAttemptMock.mock.calls
        .filter((c) => c[2].targetId === "bad")
        .map((c) => c[2].status),
    ).toEqual(["running", "failed"]);
    expect(reportAttemptMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        targetId: "bad",
        status: "failed",
        errorCode: "prerequisites_unavailable",
      }),
    );
    expect(runSyntheticHostSessionMock).toHaveBeenCalledOnce();
  });
  it("stores why a failed setup stopped the target instead of a bare prerequisites code", async () => {
    const { SwarmSetupError } = await import("../swarm-setup-turn");
    setupTurnMock.mockImplementation(async ({ target }) => {
      if (target.targetId !== "bad") return record;
      throw new SwarmSetupError(
        { ...record, status: "failed", readiness: "unavailable", reason: "timeout" },
        undefined,
        new Error("aborted"),
      );
    });
    await startJourneyRun(
      baseOpts({
        hosts: [
          { ...HOST, targetId: "bad" },
          { ...HOST_2, targetId: "good" },
        ],
        setupWrites: true,
        sessionsPerTarget: 1,
      }),
    );
    const bad = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.targetId === "bad" && a.status !== "running");
    expect(bad).toEqual([
      expect.objectContaining({
        status: "failed",
        errorCode: "prerequisites_unavailable",
        errorMessage: expect.stringContaining("Setup ran out of time"),
      }),
    ]);
  });
  // INSPECTOR-HONO-6F: a self-hosted swarm whose MCP server refused the
  // connection paged as an MCPJam error. The target still fails; it just
  // stops reaching Sentry when the cause is the user's own server or config.
  const TARGET_WORKER_FAILED =
    "[swarm.runner] target worker failed; finalizing its attempts";
  const refusedConnection = () =>
    Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:3001"), {
      code: "ECONNREFUSED",
    });
  async function runFailedSetup(cause: unknown, fromTargetServer: boolean) {
    const { SwarmSetupError } = await import("../swarm-setup-turn");
    setupTurnMock.mockImplementation(async () => {
      throw new SwarmSetupError(
        {
          ...record,
          status: "failed",
          readiness: "unavailable",
          reason: "transport_failed",
        },
        undefined,
        cause,
        fromTargetServer,
      );
    });
    const errorLog = vi.spyOn(logger, "error").mockImplementation(() => {});
    const warnLog = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await startJourneyRun(
        baseOpts({
          hosts: [{ ...HOST, targetId: "t" }],
          setupWrites: true,
          sessionsPerTarget: 1,
        }),
      );
      return {
        errors: errorLog.mock.calls.filter(([m]) => m === TARGET_WORKER_FAILED),
        warnings: warnLog.mock.calls.filter(
          ([m]) => m === TARGET_WORKER_FAILED,
        ),
      };
    } finally {
      errorLog.mockRestore();
      warnLog.mockRestore();
    }
  }

  it.each([
    [
      "refused the connection",
      new Error(
        'Failed to connect to MCP server "local" using HTTP transports.',
        { cause: refusedConnection() },
      ),
      "transport/econnrefused",
    ],
    [
      "answered 404",
      new SdkHttpError(
        SdkErrorCode.ClientHttpNotImplemented,
        "Error POSTing to endpoint: Not Found",
        { status: 404, statusText: "Not Found" },
      ),
      "server/http_error",
    ],
    ["answered 401", new UnauthorizedError(), "auth/http_401"],
  ])(
    "warns instead of capturing when the target's server %s during setup",
    async (_label, cause, slug) => {
      const { errors, warnings } = await runFailedSetup(cause, true);

      expect(errors).toEqual([]);
      // The slug is what keeps a wrong downgrade findable in Axiom.
      expect(warnings).toEqual([
        [
          TARGET_WORKER_FAILED,
          expect.objectContaining({
            runId: "run-1",
            setupReason: "transport_failed",
            slug,
          }),
        ],
      ]);
      expect(
        buildLegacyLogRow(TARGET_WORKER_FAILED, {
          ...(warnings[0]![1] as Record<string, unknown>),
          level: "warn",
        }),
      ).toMatchObject({ level: "warn", slug });
    },
  );

  it.each([
    [
      "a Convex lookup before the target connection refused it",
      new TypeError("fetch failed", { cause: refusedConnection() }),
    ],
    [
      "the model call on a credential MCPJam pays for answered 401",
      new UnauthorizedError(),
    ],
  ])(
    "still captures a setup failure from outside the target's servers: %s",
    async (_label, cause) => {
      const { errors, warnings } = await runFailedSetup(cause, false);

      expect(warnings).toEqual([]);
      expect(errors).toEqual([
        [
          TARGET_WORKER_FAILED,
          expect.anything(),
          expect.objectContaining({ runId: "run-1" }),
        ],
      ]);
    },
  );

  it("still captures a target-server failure whose cause is not the user's", async () => {
    const { errors, warnings } = await runFailedSetup(
      new TypeError("Cannot read properties of undefined (reading 'tools')"),
      true,
    );

    expect(warnings).toEqual([]);
    expect(errors).toHaveLength(1);
  });

  it("stores a setup that could not sign in to the server as that sign-in failure, and does not retry it", async () => {
    const { SwarmSetupError } = await import("../swarm-setup-turn");
    const message =
      'The authorization server for "Asana" rejected MCPJam\'s access request (HTTP 429). Check the server\'s auth settings.';
    setupTurnMock.mockImplementation(async ({ target }) => {
      if (target.targetId !== "bad") return record;
      throw new SwarmSetupError(
        { ...record, status: "failed", readiness: "unavailable", reason: "transport_failed" },
        undefined,
        Object.assign(new Error(message), {
          details: {
            reason: "xaa_authorization_rejected",
            authorizationServerStatus: 429,
          },
        }),
      );
    });
    await startJourneyRun(
      baseOpts({
        hosts: [
          { ...HOST, targetId: "bad" },
          { ...HOST_2, targetId: "good" },
        ],
        setupWrites: true,
        sessionsPerTarget: 2,
      }),
    );
    // One setup turn for the refused target: a retry would sign in again.
    expect(
      setupTurnMock.mock.calls.filter((c) => c[0].target.targetId === "bad"),
    ).toHaveLength(1);
    const bad = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.targetId === "bad" && a.status !== "running");
    expect(bad).toHaveLength(2);
    for (const terminal of bad) {
      expect(terminal).toMatchObject({
        status: "failed",
        errorCode: "xaa_authorization_rejected",
        errorMessage: message,
      });
    }
    // The sibling target still ran.
    expect(runSyntheticHostSessionMock).toHaveBeenCalledTimes(2);
  });

  it("reports queue_wait_exhausted with the request-limit message when runTimeoutMs expires during a setup slot wait, and skips it on Stop Run", async () => {
    const { withSetupSlot } = await import("../setup-concurrency");

    // Case 1: runTimeoutMs expires while waiting for the single setup slot at 10 req/min.
    let releaseHolder!: () => void;
    const holderReady = new Promise<void>((resolve) => {
      void withSetupSlot(
        {
          swarmRunId: "swarm-slot-timeout",
          serverIds: ["server-1"],
          requestsPerMinute: 10,
          signal: new AbortController().signal,
        },
        () => {
          resolve();
          return new Promise<void>((r) => {
            releaseHolder = r;
          });
        },
      );
    });
    await holderReady;

    let mints = 0;
    const getBearer = async () => `token-${++mints}`;

    const callOrder: string[] = [];
    reportAttemptMock.mockImplementation(async (_url, _bearer, args: any) => {
      callOrder.push(`report:${args.sessionIdx}:${args.errorCode}`);
      return { ok: true, applied: true };
    });
    finalizePendingAttemptsMock.mockImplementation(
      async (_url, _bearer, args: any) => {
        callOrder.push(`finalize:${args.errorCode}`);
      },
    );

    try {
      await startJourneyRun(
        baseOpts({
          hosts: [{ ...HOST, targetId: "waiting" }],
          setupWrites: true,
          sessionsPerTarget: 2,
          budgets: { runTimeoutMs: 200 },
          getBearer,
          swarmMcpTraffic: {
            swarmRunId: "swarm-slot-timeout",
            requestsPerMinute: 10,
          },
        }),
      );
    } finally {
      releaseHolder();
    }

    // Slot was never acquired: no setup turn ran or retried.
    expect(setupTurnMock).not.toHaveBeenCalled();
    // Both the grounding report and the target-cleanup attempt reports must
    // re-resolve a fresh bearer rather than reusing the pre-wait token-1.
    expect(reportTargetGroundingMock.mock.calls[0]?.[1]).not.toBe("token-1");
    for (const call of reportAttemptMock.mock.calls) {
      expect(call[1]).not.toBe("token-1");
    }
    const terminals = reportAttemptMock.mock.calls
      .map((c) => c[2] as any)
      .filter((a) => a.targetId === "waiting" && a.status !== "running");
    expect(terminals).toHaveLength(2);
    for (const terminal of terminals) {
      expect(terminal).toMatchObject({
        status: "failed",
        errorCode: "prerequisites_unavailable",
      });
      expect(terminal.errorMessage).toContain("10 requests/min");
      expect(terminal.errorMessage).toContain("MCPJam's request queue");
      expect(terminal.errorMessage).not.toContain("Run exceeded its");
    }
    // Terminal setup reports landed BEFORE the run-level run_timeout sweep so
    // the backend's pending-only finalizer cannot replace their message.
    const finalizeIdx = callOrder.indexOf("finalize:run_timeout");
    expect(finalizeIdx).toBeGreaterThan(-1);
    expect(callOrder.indexOf("report:0:prerequisites_unavailable")).toBeLessThan(
      finalizeIdx,
    );
    expect(callOrder.indexOf("report:1:prerequisites_unavailable")).toBeLessThan(
      finalizeIdx,
    );

    // Case 2: Stop Run during the same slot wait must NOT report the request-limit message.
    reportAttemptMock.mockReset().mockResolvedValue({ ok: true, applied: true });
    reportTargetGroundingMock.mockReset().mockResolvedValue({});
    finalizePendingAttemptsMock.mockReset().mockResolvedValue(undefined);
    setupTurnMock.mockReset();

    let releaseHolder2!: () => void;
    const holderReady2 = new Promise<void>((resolve) => {
      void withSetupSlot(
        {
          swarmRunId: "swarm-slot-stop",
          serverIds: ["server-1"],
          requestsPerMinute: 10,
          signal: new AbortController().signal,
        },
        () => {
          resolve();
          return new Promise<void>((r) => {
            releaseHolder2 = r;
          });
        },
      );
    });
    await holderReady2;

    const stopController = new AbortController();
    setTimeout(() => stopController.abort(new Error("stop run")), 50);

    try {
      await startJourneyRun(
        baseOpts({
          hosts: [{ ...HOST, targetId: "waiting" }],
          setupWrites: true,
          sessionsPerTarget: 2,
          budgets: { runTimeoutMs: 10_000 },
          abortSignal: stopController.signal,
          swarmMcpTraffic: {
            swarmRunId: "swarm-slot-stop",
            requestsPerMinute: 10,
          },
        }),
      );
    } finally {
      releaseHolder2();
    }

    expect(setupTurnMock).not.toHaveBeenCalled();
    expect(reportTargetGroundingMock).not.toHaveBeenCalled();
    expect(reportAttemptMock).not.toHaveBeenCalled();
    expect(finalizePendingAttemptsMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ errorCode: "runner_shutdown" }),
    );
    const stopFinalizeMsg =
      (finalizePendingAttemptsMock.mock.calls[0]?.[2] as any)?.errorMessage ??
      "";
    expect(stopFinalizeMsg).not.toContain("10 requests/min");
    expect(stopFinalizeMsg).not.toContain("MCPJam's request queue");
  });
});

describe("swarm durable cancellation response", () => {
  it("aborts the run on a refused canceled claim without executing or claiming another session", async () => {
    reportAttemptMock.mockResolvedValueOnce({
      ok: true,
      applied: false,
      canceled: true,
    });
    await startJourneyRun(baseOpts({ sessionsPerTarget: 2 }));
    expect(runSyntheticHostSessionMock).not.toHaveBeenCalled();
    expect(reportAttemptMock).toHaveBeenCalledTimes(1);
    expect(finalizePendingAttemptsMock).not.toHaveBeenCalled();
  });
});
