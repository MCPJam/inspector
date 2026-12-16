import { describe, expect, it } from "vitest";
import type { SwarmOverview, SwarmOverviewRun } from "@/lib/swarm-api";
import { overviewWaves, swarmRunWave } from "../swarm-run-wave";

const NOW = 1_700_000_000_000;

function run(overrides: Partial<SwarmOverviewRun> = {}): SwarmOverviewRun {
  return {
    runId: "run-1",
    journeyRefId: "journey-1",
    journeyName: "Export the board",
    journeyArchived: false,
    personaName: "Maya Chen",
    createdAt: NOW,
    status: "completed",
    summary: { total: 4, succeeded: 4, failed: 0, rateLimited: 0 },
    findings: [],
    ...overrides,
  };
}

const summary = {
  swarmRunId: "sr_a",
  state: "complete" as const,
  settled: true,
  createdAt: NOW - 5_000,
};

describe("swarmRunWave", () => {
  it("takes the overview's runs among the swarm run's, newest first, and the server's state", () => {
    const newest = run({ runId: "run-3", createdAt: NOW + 2 });
    const older = run({ runId: "run-2", createdAt: NOW + 1 });
    const other = run({ runId: "run-9" });
    const wave = swarmRunWave(
      { ...summary, state: "issues", settled: false },
      ["run-2", "run-3"],
      [newest, other, older],
    );

    expect(wave.runs.map((r) => r.runId)).toEqual(["run-3", "run-2"]);
    expect(wave.anchor?.runId).toBe("run-3");
    expect(wave).toMatchObject({
      waveId: "sr_a",
      state: "issues",
      settled: false,
      createdAt: NOW - 5_000,
    });
  });

  it("leaves out a run the overview does not hold", () => {
    const wave = swarmRunWave(summary, ["run-1", "run-far-back"], [run()]);
    expect(wave.runs.map((r) => r.runId)).toEqual(["run-1"]);
  });

  it("is a wave with no runs and no anchor while a launch has started none", () => {
    const wave = swarmRunWave(
      { ...summary, state: "launching", settled: false },
      [],
      [run()],
    );
    expect(wave.runs).toEqual([]);
    expect(wave.anchor).toBeUndefined();
    expect(wave.state).toBe("launching");
  });

  it("names the wave for its swarm, trimmed, and not at all for a blank name", () => {
    expect(swarmRunWave(summary, [], [], "  Nightly  ").swarmName).toBe("Nightly");
    expect(swarmRunWave(summary, [], [], "   ")).not.toHaveProperty("swarmName");
    expect(swarmRunWave(summary, [], [], null)).not.toHaveProperty("swarmName");
  });
});

describe("overviewWaves", () => {
  const overview: SwarmOverview = {
    runs: [
      run({ runId: "run-2", createdAt: NOW + 1, swarmName: "From the run" }),
      run({ runId: "run-1" }),
    ],
    swarmRuns: [
      {
        swarmRunId: "sr_new",
        swarmId: "swarm-1",
        swarmName: "Nightly",
        state: "running",
        settled: false,
        runIds: ["run-2"],
        createdAt: NOW + 1,
      },
      {
        swarmRunId: "sr_starting",
        swarmId: null,
        swarmName: null,
        state: "launching",
        settled: false,
        runIds: [],
        createdAt: NOW,
      },
      {
        swarmRunId: "run-1",
        swarmId: "swarm-gone",
        swarmName: null,
        state: "complete",
        settled: true,
        runIds: ["run-1"],
        createdAt: NOW,
      },
    ],
    runsConsidered: 2,
    goalCompletion: {
      gradedCount: 0,
      passedCount: 0,
      passRate: null,
      runsWithGrades: 0,
      trend: [],
    },
  };

  it("makes one wave per swarm run, in the server's order", () => {
    const waves = overviewWaves(overview);
    expect(waves.map((w) => [w.waveId, w.state, w.runs.length])).toEqual([
      ["sr_new", "running", 1],
      ["sr_starting", "launching", 0],
      ["run-1", "complete", 1],
    ]);
  });

  it("names a wave for the swarm its launch was for, and only one the server named", () => {
    const waves = overviewWaves(overview);
    expect(waves[0]!.swarmName).toBe("Nightly");
    // No swarm id, and a swarm with no name: the name its runs carry stays.
    expect(waves[1]).not.toHaveProperty("swarmName");
    expect(waves[2]).not.toHaveProperty("swarmName");
  });

  it("keeps serverAvailabilitySummary from overview swarmRuns and omits it when absent", () => {
    const availabilitySummary = {
      totalSessions: 2,
      analyzedSessions: 2,
      updatedAt: NOW + 2,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: true,
          affectedSessions: 2,
          totalSessions: 2,
          unansweredCalls: 6,
          primaryErrorType: "ECONNREFUSED",
          primaryErrorReason: "unreachable",
        },
      ],
    };
    const waves = overviewWaves({
      ...overview,
      swarmRuns: [
        {
          ...overview.swarmRuns![0]!,
          serverAvailabilitySummary: availabilitySummary,
        },
        overview.swarmRuns![2]!,
      ],
    });
    expect(waves[0]!.serverAvailabilitySummary).toEqual(availabilitySummary);
    expect(waves[1]).not.toHaveProperty("serverAvailabilitySummary");
  });
});
