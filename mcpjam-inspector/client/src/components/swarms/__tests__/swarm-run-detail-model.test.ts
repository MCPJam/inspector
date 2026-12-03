import { describe, expect, it } from "vitest";
import type { SwarmOverviewRun } from "@/lib/swarm-api";
import {
  DETAIL_TAB_OPTIONS,
  fallbackColumnsFromWave,
  launchedRunsFromWave,
  resolveSwarmRunDetailTab,
  swarmRunLiveProgress,
  swarmRunScope,
} from "../swarm-run-detail-model";
import { swarmRunViewOf, waveOf } from "./swarm-run-fixtures";

const run = (overrides: Partial<SwarmOverviewRun> = {}): SwarmOverviewRun => ({
  runId: "run-1",
  journeyRefId: "journey-1",
  journeyName: "Refund a charge",
  journeyArchived: false,
  personaName: "Maya Chen",
  createdAt: 1,
  status: "running",
  summary: { total: 2, succeeded: 0, failed: 0, rateLimited: 0 },
  findings: [],
  targets: [
    {
      hostName: "Claude",
      modelId: "anthropic/claude-haiku-4.5",
      environmentName: "Prod · Claude",
    },
  ],
  ...overrides,
});

describe("DETAIL_TAB_OPTIONS", () => {
  /**
   * Findings leads because it is what a reader wants from a settled wave;
   * Run trails because it is the watch surface, reached while a wave is in
   * flight through resolveSwarmRunDetailTab rather than by clicking. Pinned
   * because the order is a product decision, not an implementation detail.
   */
  it("puts Run last, after Findings, Insights and Sessions", () => {
    expect(DETAIL_TAB_OPTIONS.map((tab) => tab.value)).toEqual([
      "findings",
      "insights",
      "sessions",
      "run",
    ]);
  });
});

describe("resolveSwarmRunDetailTab", () => {
  it("opens the watch surface for a live wave with no tab", () => {
    expect(
      resolveSwarmRunDetailTab({
        parsed: "findings",
        tabParam: null,
        sessionParam: null,
        live: true,
      }),
    ).toBe("run");
  });

  it("keeps an explicit Findings tab while the wave is live", () => {
    expect(
      resolveSwarmRunDetailTab({
        parsed: "findings",
        tabParam: "findings",
        sessionParam: null,
        live: true,
      }),
    ).toBe("findings");
  });

  it("keeps a session deep-link on Sessions", () => {
    expect(
      resolveSwarmRunDetailTab({
        parsed: "sessions",
        tabParam: null,
        sessionParam: "thread-1",
        live: true,
      }),
    ).toBe("sessions");
  });

  it("keeps ?tab=run on a settled wave so the matrix stays reachable", () => {
    expect(
      resolveSwarmRunDetailTab({
        parsed: "run",
        tabParam: "run",
        sessionParam: null,
        live: false,
      }),
    ).toBe("run");
  });

  it("defaults a settled wave with no tab to Findings", () => {
    expect(
      resolveSwarmRunDetailTab({
        parsed: "findings",
        tabParam: null,
        sessionParam: null,
        live: false,
      }),
    ).toBe("findings");
  });
});

describe("launchedRunsFromWave", () => {
  it("joins persona docs by name and keeps the goal label", () => {
    const [row] = launchedRunsFromWave(
      [run()],
      [
        {
          _id: "persona-1",
          name: "Maya Chen",
          role: "Ops lead",
          avatarShape: 2,
          avatarPalette: 3,
        },
      ],
    );
    expect(row).toMatchObject({
      runId: "run-1",
      journeyId: "journey-1",
      personaId: "persona-1",
      personaName: "Maya Chen",
      personaRole: "Ops lead",
      avatarShape: 2,
      avatarPalette: 3,
      goalLabel: "Refund a charge",
    });
  });

  it("falls back to the persona name when no doc matches", () => {
    const [row] = launchedRunsFromWave([run()], []);
    expect(row?.personaId).toBe("Maya Chen");
    expect(row?.personaRole).toBe("");
  });
});

describe("fallbackColumnsFromWave", () => {
  it("prefers a matching host id and the environment nickname", () => {
    expect(
      fallbackColumnsFromWave(
        [run()],
        [{ hostId: "host-claude", name: "Claude" }],
      ),
    ).toEqual([
      {
        key: "host-claude",
        hostId: "host-claude",
        label: "Prod · Claude",
      },
    ]);
  });

  it("dedupes the same target across goals", () => {
    const columns = fallbackColumnsFromWave(
      [run(), run({ runId: "run-2", journeyRefId: "journey-2" })],
      [{ hostId: "host-claude", name: "Claude" }],
    );
    expect(columns).toHaveLength(1);
  });
});

describe("swarmRunLiveProgress", () => {
  const viewOf = (
    runs: SwarmOverviewRun[],
    options?: Parameters<typeof swarmRunViewOf>[2],
  ) =>
    swarmRunViewOf(
      runs.map((member) => ({ ...member, swarmRunGroupId: "sr_1" })),
      "sr_1",
      options,
    )!;

  it("counts every terminal session while at least one run is live", () => {
    const view = viewOf([
      run({
        runId: "a",
        status: "running",
        summary: { total: 5, succeeded: 1, failed: 0, rateLimited: 0 },
      }),
      run({
        runId: "b",
        status: "completed",
        summary: { total: 5, succeeded: 2, failed: 1, rateLimited: 1 },
      }),
    ]);
    expect(swarmRunLiveProgress(view)).toEqual({ done: 5, total: 10 });
  });

  it("is null once every run is terminal, and live while its fan-out is not known", () => {
    expect(
      swarmRunLiveProgress(viewOf([run({ status: "completed" })])),
    ).toBeNull();
    // A run that has not published its fan-out yet is starting, not finished.
    expect(
      swarmRunLiveProgress(
        viewOf([
          run({
            status: "running",
            summary: { total: 0, succeeded: 0, failed: 0, rateLimited: 0 },
          }),
        ]),
      ),
    ).toEqual({ done: 0, total: 0 });
  });

  it("is live while the launch is still starting goals, with every run it started done", () => {
    const view = viewOf(
      [
        run({
          status: "completed",
          summary: { total: 4, succeeded: 4, failed: 0, rateLimited: 0 },
        }),
      ],
      { state: "launching" },
    );
    expect(swarmRunLiveProgress(view)).toEqual({ done: 4, total: 4 });
  });

  it("is null for a launch that stopped, with nothing running", () => {
    const view = viewOf([run({ status: "completed" })], { state: "stopped" });
    expect(swarmRunLiveProgress(view)).toBeNull();
  });
});

describe("swarmRunScope", () => {
  // Three goal runs of one swarm run; the overview holds only the newest.
  const runs = [
    run({ runId: "run-3", journeyRefId: "goal-3", journeyName: "Three", createdAt: 3 }),
    run({ runId: "run-2", journeyRefId: "goal-2", journeyName: "Two", createdAt: 2 }),
    run({
      runId: "run-1",
      journeyRefId: "goal-1",
      journeyName: "One",
      journeyArchived: true,
      createdAt: 1,
    }),
  ].map((r) => ({ ...r, swarmRunGroupId: "sr_a" }));
  const view = swarmRunViewOf(runs, "sr_a")!;

  it("takes every run and goal name from the server's view, so a run the overview dropped is still in scope", () => {
    const scope = swarmRunScope(view, waveOf([runs[0]!]));

    expect(scope.runIds).toEqual(["run-1", "run-2", "run-3"]);
    expect(Object.fromEntries(scope.runLabels)).toEqual({
      "run-1": "One",
      "run-2": "Two",
      "run-3": "Three",
    });
    expect(Object.fromEntries(scope.goalLabels)).toEqual({
      "goal-1": "One",
      "goal-2": "Two",
      "goal-3": "Three",
    });
  });

  it("says the overview's rows are missing when it holds fewer runs than the view", () => {
    expect(swarmRunScope(view, waveOf([runs[0]!])).rowsMissing).toBe(true);
    expect(swarmRunScope(view, waveOf([runs[0]!, runs[1]!])).rowsMissing).toBe(
      true,
    );
  });

  it("has no rows missing when the overview holds every run, or the swarm run has none", () => {
    expect(swarmRunScope(view, waveOf(runs)).rowsMissing).toBe(false);
    const started = swarmRunViewOf([], "sr_none", {
      launch: {
        swarmRunId: "sr_none",
        swarmId: null,
        sourceSwarmRunId: null,
        state: "launching",
        createdAt: 1,
        goals: [],
        canResume: false,
      },
    })!;
    expect(
      swarmRunScope(started, { ...waveOf(runs), runs: [] }).rowsMissing,
    ).toBe(false);
  });

  it("offers the goals to run again: the overview's unarchived ones, and the view's for runs it dropped", () => {
    // run-1's goal is archived on the row the overview holds.
    const all = swarmRunScope(view, waveOf(runs));
    expect(all.goalIds).toEqual(["goal-3", "goal-2"]);

    const dropped = swarmRunScope(view, waveOf([runs[0]!]));
    expect(dropped.goalIds).toEqual(["goal-3", "goal-1", "goal-2"]);
  });
});
