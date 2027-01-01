import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  report: vi.fn(),
  setup: vi.fn(),
  probe: vi.fn(),
}));
vi.mock("../../swarm-agent", () => ({ reportTargetGrounding: mocks.report }));
vi.mock("../swarm-setup-turn", () => ({
  runSwarmSetupTurn: mocks.setup,
  swarmSetupChatSessionId: (runId: string, target: { targetId?: string; hostId: string }) =>
    `swarm-setup:${runId}:${target.targetId ?? target.hostId}`,
  SwarmSetupError: class extends Error {
    constructor(
      public partial: unknown,
      public platformFailure?: unknown,
      public cause?: unknown,
      public fromTargetServer = false,
    ) {
      super("setup failed");
    }
  },
}));
vi.mock("../target-discovery", () => ({
  probeReadOnlyTools: mocks.probe,
  abortable: (promise: Promise<unknown>) => promise,
}));
import { prepareTargetGrounding } from "../target-grounding";
import { SwarmSetupError } from "../swarm-setup-turn";
import { logger } from "../../../utils/logger";
import type { SetupRecord } from "../../../../shared/swarm-grounding";
const empty: SetupRecord = {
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
function args() {
  const dispose = vi.fn(async () => {});
  return {
    runId: "run",
    projectId: "p",
    target: { hostId: "h", targetId: "env-a" },
    persona: {},
    modelDefinition: {},
    managerFactory: vi.fn(async () => ({
      manager: {},
      connectedServerIds: ["s"],
      dispose,
    })),
    convexHttpUrl: "https://test",
    bearer: "token",
    signal: new AbortController().signal,
    setupWrites: true,
  } as unknown as Parameters<typeof prepareTargetGrounding>[0];
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.setup.mockResolvedValue(empty);
  mocks.report.mockResolvedValue({});
  mocks.probe.mockResolvedValue({ probes: [], probedTools: [] });
});
describe("target preparation", () => {
  it("reports setup before discovery and skips setup when absent", async () => {
    const a = args();
    await prepareTargetGrounding(a);
    expect(mocks.report.mock.calls[0][2]).toMatchObject({
      targetId: "env-a",
      setup: empty,
    });
    expect(mocks.report.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.probe.mock.invocationCallOrder[0],
    );
    mocks.setup.mockClear();
    await prepareTargetGrounding({ ...a, setupWrites: undefined });
    expect(mocks.setup).not.toHaveBeenCalled();
  });
  it("does not retry after a write; records partial evidence and blocks sessions", async () => {
    const partial = {
      ...empty,
      status: "failed",
      readiness: "unavailable",
      writeCallsDispatched: 1,
    } as SetupRecord;
    mocks.setup.mockRejectedValue(new SwarmSetupError(partial));
    await expect(prepareTargetGrounding(args())).rejects.toThrow();
    expect(mocks.setup).toHaveBeenCalledTimes(1);
    expect(mocks.probe).not.toHaveBeenCalled();
    expect(mocks.report.mock.calls[0][2].setup).toBe(partial);
  });
  it("marks setup and grounding sponsored only when the target has sponsored conversations", async () => {
    await prepareTargetGrounding({ ...args(), sponsored: true });
    expect(mocks.setup.mock.calls[0][0].sponsored).toBe(true);
    expect(mocks.report.mock.calls.every((call) => call[4] === true)).toBe(
      true,
    );

    mocks.setup.mockClear();
    mocks.report.mockClear();
    await prepareTargetGrounding(args());
    expect(mocks.setup.mock.calls[0][0].sponsored).toBeFalsy();
    expect(mocks.report.mock.calls.every((call) => !call[4])).toBe(true);
  });
  it("never retries a setup the platform refused, and carries the platform failure to the caller", async () => {
    const platformFailure = {
      code: "platform_capacity" as const,
      message: "capacity",
    };
    mocks.setup.mockRejectedValue(
      new SwarmSetupError(
        { ...empty, status: "failed", readiness: "unavailable" },
        platformFailure,
      ),
    );
    const error = await prepareTargetGrounding({
      ...args(),
      sponsored: true,
    }).catch((e) => e);
    expect(mocks.setup).toHaveBeenCalledTimes(1);
    expect(error).toMatchObject({ platformFailure });
  });
  it("retries once before any write and proceeds after recovery", async () => {
    mocks.setup
      .mockRejectedValueOnce(
        new SwarmSetupError({
          ...empty,
          status: "failed",
          readiness: "unavailable",
        }),
      )
      .mockResolvedValueOnce(empty);
    await prepareTargetGrounding(args());
    expect(mocks.setup).toHaveBeenCalledTimes(2);
    expect(mocks.setup.mock.calls[1][0].retried).toBe(true);
    expect(mocks.probe).toHaveBeenCalledTimes(1);
  });
  it("permits skipped/not-assessed, rejects completed/unavailable", async () => {
    mocks.setup.mockResolvedValueOnce({
      ...empty,
      status: "skipped",
      readiness: "not_assessed",
      reason: "no_eligible_write_tools",
    });
    await prepareTargetGrounding(args());
    mocks.setup.mockResolvedValueOnce({
      ...empty,
      readiness: "unavailable",
      reason: "invalid_model_report",
    });
    await expect(prepareTargetGrounding(args())).rejects.toThrow();
  });
  it("runs a target whose model report was off and logs no model text", async () => {
    const info = vi.spyOn(logger, "info");
    mocks.setup.mockResolvedValueOnce({
      ...empty,
      reason: "model_reported_missing",
      missing: [{ kind: "Quarterly deliverable.pdf", why: "not found" }],
    });
    await prepareTargetGrounding(args());
    expect(mocks.probe).toHaveBeenCalledTimes(1);
    const logged = info.mock.calls.find(
      ([message]) => message === "[swarm.runner] setup report disregarded",
    );
    expect(logged?.[1]).toEqual({
      projectId: "p",
      runId: "run",
      targetId: "env-a",
      hostId: "h",
      setupReason: "model_reported_missing",
      missingCount: 1,
      unsupportedClaims: 0,
    });
    expect(JSON.stringify(logged)).not.toContain("Quarterly");
  });
  it("disposes discovery managers and degrades on probe/report failures", async () => {
    const a = args();
    const built = await a.managerFactory(a.target);
    mocks.probe.mockRejectedValue(new Error("read failed"));
    mocks.report.mockRejectedValue(new Error("backend offline"));
    await expect(
      prepareTargetGrounding({
        ...a,
        setupWrites: false,
        managerFactory: async () => built,
      }),
    ).resolves.toBeUndefined();
    expect(built.dispose).toHaveBeenCalledTimes(1);
  });
  it("never prepares legacy targets or cancelled runs", async () => {
    const a = args();
    await prepareTargetGrounding({
      ...a,
      target: { ...a.target, targetId: undefined },
    });
    await prepareTargetGrounding({ ...a, signal: AbortSignal.abort() });
    expect(mocks.setup).not.toHaveBeenCalled();
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it("does not retry into the same queue when queue_full or queue_wait_exhausted stops setup", async () => {
    for (const reason of ["queue_full", "queue_wait_exhausted"] as const) {
      mocks.setup.mockReset();
      mocks.setup.mockRejectedValue(
        new SwarmSetupError({
          ...empty,
          status: "failed",
          readiness: "unavailable",
          reason,
        }),
      );
      await expect(prepareTargetGrounding(args())).rejects.toThrow();
      expect(mocks.setup).toHaveBeenCalledTimes(1);
    }
  });

  it("retries once after a short wait when queue_unavailable stops setup", async () => {
    vi.useFakeTimers();
    try {
      mocks.setup
        .mockRejectedValueOnce(
          new SwarmSetupError({
            ...empty,
            status: "failed",
            readiness: "unavailable",
            reason: "queue_unavailable",
          }),
        )
        .mockResolvedValueOnce(empty);
      const pending = prepareTargetGrounding(args());
      await vi.advanceTimersByTimeAsync(3_500);
      await pending;
      expect(mocks.setup).toHaveBeenCalledTimes(2);
      expect(mocks.setup.mock.calls[1][0].retried).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting setups immediately when the run is aborted", async () => {
    const ac = new AbortController();
    let releaseFirst!: () => void;
    mocks.setup.mockImplementationOnce(
      () =>
        new Promise<SetupRecord>((resolve) => {
          releaseFirst = () => resolve(empty);
        }),
    );
    const shared = {
      ...args(),
      target: { hostId: "h", targetId: "env-a", serverIds: ["srv-1"] },
      signal: ac.signal,
      swarmMcpTraffic: { swarmRunId: "sr-abort-test", requestsPerMinute: 10 },
    } as unknown as Parameters<typeof prepareTargetGrounding>[0];

    const first = prepareTargetGrounding(shared);
    const second = prepareTargetGrounding(shared);
    await Promise.resolve();
    ac.abort(new DOMException("Run stopped", "AbortError"));
    await expect(second).rejects.toThrow("Run stopped");
    expect(mocks.setup).toHaveBeenCalledTimes(1);
    releaseFirst();
    await first;
  });

  it("serializes setups that share only a plugin server under a rate limit", async () => {
    let active = 0;
    let peak = 0;
    let releaseFirst!: () => void;
    mocks.setup
      .mockImplementationOnce(
        () =>
          new Promise<SetupRecord>((resolve) => {
            active++;
            peak = Math.max(peak, active);
            releaseFirst = () => {
              active--;
              resolve(empty);
            };
          }),
      )
      .mockImplementationOnce(async () => {
        active++;
        peak = Math.max(peak, active);
        active--;
        return empty;
      });
    const sharedPlugin = {
      ...args(),
      target: {
        hostId: "h",
        targetId: "env-plugin",
        serverIds: [],
        pluginServerIds: ["plugin-srv-1"],
      },
      swarmMcpTraffic: { swarmRunId: "sr-plugin-slot", requestsPerMinute: 10 },
    } as unknown as Parameters<typeof prepareTargetGrounding>[0];

    const p1 = prepareTargetGrounding(sharedPlugin);
    const p2 = prepareTargetGrounding(sharedPlugin);
    await Promise.resolve();
    expect(mocks.setup).toHaveBeenCalledTimes(1);
    releaseFirst();
    await Promise.all([p1, p2]);
    expect(peak).toBe(1);
    expect(mocks.setup).toHaveBeenCalledTimes(2);
  });

  it("gives a goal its full setup time even after waiting >15 min for a setup slot", async () => {
    vi.useFakeTimers();
    try {
      let releaseFirst!: () => void;
      let secondStartedAt = 0;
      mocks.setup
        .mockImplementationOnce(
          () =>
            new Promise<SetupRecord>((resolve) => {
              releaseFirst = () => resolve(empty);
            }),
        )
        .mockImplementationOnce(async () => {
          secondStartedAt = Date.now();
          await new Promise((r) => setTimeout(r, 60_000));
          return empty;
        });

      const startedAt = Date.now();
      const shared = {
        ...args(),
        target: { hostId: "h", targetId: "env-long-slot", serverIds: ["srv-long"] },
        swarmMcpTraffic: { swarmRunId: "sr-long-slot", requestsPerMinute: 10 },
      } as unknown as Parameters<typeof prepareTargetGrounding>[0];

      const first = prepareTargetGrounding(shared);
      const second = prepareTargetGrounding(shared);
      // First goal holds the single slot for 20 minutes (> 15-minute setup cap).
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      releaseFirst();
      await first;
      // Second goal now gets its slot and runs a full 60s setup cleanly.
      await vi.advanceTimersByTimeAsync(60_000);
      await second;
      expect(secondStartedAt - startedAt).toBeGreaterThanOrEqual(20 * 60_000);
      expect(mocks.setup).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("classifies runTimeoutMs during a slot wait as queue_wait_exhausted with fromTargetServer=false and no retry", async () => {
    const ac = new AbortController();
    let releaseFirst!: () => void;
    mocks.setup.mockImplementationOnce(
      () =>
        new Promise<SetupRecord>((resolve) => {
          releaseFirst = () => resolve(empty);
        }),
    );
    const base = {
      ...args(),
      target: { hostId: "h", targetId: "env-timeout", serverIds: ["srv-timeout"] },
      swarmMcpTraffic: { swarmRunId: "sr-run-timeout", requestsPerMinute: 10 },
    } as unknown as Parameters<typeof prepareTargetGrounding>[0];

    const first = prepareTargetGrounding(base);
    const second = prepareTargetGrounding({
      ...base,
      signal: ac.signal,
      isRunTimeout: () => true,
    });
    await Promise.resolve();
    ac.abort(new DOMException("run timed out", "AbortError"));
    const err = await second.catch((e) => e);
    expect(err).toBeInstanceOf(SwarmSetupError);
    expect(err.partial.reason).toBe("queue_wait_exhausted");
    expect(err.partial.writeCallsDispatched).toBe(0);
    expect(err.fromTargetServer).toBe(false);
    expect(mocks.setup).toHaveBeenCalledTimes(1);
    releaseFirst();
    await first;
  });

  it("refreshes bearer via getBearer after slot wait, on retry, and before grounding reports", async () => {
    let token = "stale-token";
    let releaseFirst!: () => void;
    mocks.setup
      .mockImplementationOnce(
        () =>
          new Promise<SetupRecord>((resolve) => {
            releaseFirst = () => resolve(empty);
          }),
      )
      .mockRejectedValueOnce(
        new SwarmSetupError({
          ...empty,
          status: "failed",
          readiness: "unavailable",
          reason: "transport_failed",
        }),
      )
      .mockResolvedValueOnce(empty);

    const base = {
      ...args(),
      bearer: "stale-token",
      getBearer: async () => token,
      target: { hostId: "h", targetId: "env-tok", serverIds: ["srv-tok"] },
      swarmMcpTraffic: { swarmRunId: "sr-tok", requestsPerMinute: 10 },
    } as unknown as Parameters<typeof prepareTargetGrounding>[0];

    const first = prepareTargetGrounding(base);
    const second = prepareTargetGrounding(base);
    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf("function"));
    token = "after-wait-token";
    releaseFirst();
    await first;
    // Wait for first setup attempt of `second` to fail and enter retry.
    await new Promise((r) => setTimeout(r, 10));
    await second;

    // `second`'s setup turn received the refreshed token acquired after the slot wait.
    expect(mocks.setup.mock.calls[1]?.[0]?.authHeader).toBe(
      "Bearer after-wait-token",
    );
    expect(mocks.setup.mock.calls[2]?.[0]?.authHeader).toBe(
      "Bearer after-wait-token",
    );
    // Grounding reports for `second` used the refreshed token, never the stale one.
    const reportBearers = mocks.report.mock.calls.map((c) => c[1]);
    expect(reportBearers).toContain("after-wait-token");
    expect(reportBearers.at(-1)).toBe("after-wait-token");
  });

  it("refreshes bearer via getBearer before reporting queue_wait_exhausted on runTimeoutMs", async () => {
    const ac = new AbortController();
    let token = "expired-token";
    let releaseFirst!: () => void;
    mocks.setup.mockImplementationOnce(
      () =>
        new Promise<SetupRecord>((resolve) => {
          releaseFirst = () => resolve(empty);
        }),
    );
    const base = {
      ...args(),
      bearer: "expired-token",
      getBearer: async () => token,
      target: { hostId: "h", targetId: "env-tok-to", serverIds: ["srv-tok-to"] },
      swarmMcpTraffic: { swarmRunId: "sr-tok-to", requestsPerMinute: 10 },
    } as unknown as Parameters<typeof prepareTargetGrounding>[0];

    const first = prepareTargetGrounding(base);
    const second = prepareTargetGrounding({
      ...base,
      signal: ac.signal,
      isRunTimeout: () => true,
    });
    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf("function"));
    token = "fresh-timeout-token";
    ac.abort(new DOMException("run timed out", "AbortError"));
    await expect(second).rejects.toBeInstanceOf(SwarmSetupError);
    expect(mocks.report).toHaveBeenCalledWith(
      expect.any(String),
      "fresh-timeout-token",
      expect.objectContaining({
        setup: expect.objectContaining({ reason: "queue_wait_exhausted" }),
      }),
      undefined,
      undefined,
    );
    releaseFirst();
    await first;
  });
});
