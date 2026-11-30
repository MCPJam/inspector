/**
 * Server-shaped swarm run data for tests, made from overview run fixtures: the
 * Overview's `swarmRuns`, and what `swarmRuns:getSwarmRun` answers for an id.
 *
 * The grouping and the state rule here are the backend's, in miniature
 * (`convex/lib/swarmRunState.ts`, pinned there by its own tests), so a fixture
 * that sets a run's `status` or `cancelRequested` reads the way the server
 * would say it. A test that needs a state the runs cannot say (a launch still
 * starting goals) passes it.
 */
import type { SwarmOverviewRun } from "@/lib/swarm-api";
import type {
  SwarmOverviewSwarmRun,
  SwarmRunGoalRun,
  SwarmRunLaunch,
  SwarmRunState,
  SwarmRunView,
} from "@/lib/swarm-run-view";
import type { SwarmWave } from "../swarm-overview-panel";

const NOT_CLEAN = new Set(["failed", "stale", "partial", "rate_limited"]);

/** A swarm run's runs, by the id they carry, else a run alone. */
function groupId(run: SwarmOverviewRun): string {
  return run.swarmRunGroupId ?? run.runId;
}

/** The state of `runs` and their launch, as the server says it. */
export function stateOf(
  runs: readonly SwarmOverviewRun[],
  launch: SwarmRunLaunch | null = null,
): SwarmRunState {
  if (launch?.state === "launching") return "launching";
  if (runs.some((run) => run.cleanupPending)) return "stopping";
  if (runs.some((run) => run.status === "running")) return "running";
  const issues =
    runs.some((run) => !run.cancelRequested && NOT_CLEAN.has(run.status)) ||
    (launch !== null &&
      launch.state !== "launched" &&
      launch.goals.some(
        (goal) => goal.status === "failed" || goal.status === "not_started",
      ) &&
      launch.stopReason?.code !== "STOPPED_BY_USER");
  if (issues) return "issues";
  return runs.some((run) => run.cancelRequested) ? "stopped" : "complete";
}

/** The Overview's `swarmRuns` for `runs` (newest first), as the server groups them. */
export function overviewSwarmRuns(
  runs: readonly SwarmOverviewRun[],
): SwarmOverviewSwarmRun[] {
  const groups = new Map<string, SwarmOverviewRun[]>();
  for (const run of runs) {
    groups.set(groupId(run), [...(groups.get(groupId(run)) ?? []), run]);
  }
  return [...groups]
    .map(([swarmRunId, members]) => {
      const ordered = [...members].sort((a, b) => a.createdAt - b.createdAt);
      const state = stateOf(ordered);
      return {
        swarmRunId,
        swarmId: null,
        swarmName: null,
        state,
        settled: state !== "running" && state !== "stopping",
        runIds: ordered.map((run) => run.runId),
        createdAt: ordered[0]!.createdAt,
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

function goalRun(run: SwarmOverviewRun): SwarmRunGoalRun {
  const { total, succeeded, failed, rateLimited } = run.summary;
  return {
    runId: run.runId,
    goalId: run.journeyRefId,
    goalName: run.journeyName,
    status: run.status,
    cancelRequested: run.cancelRequested ?? false,
    cleanupPending: run.cleanupPending ?? false,
    sessionsPerTarget: 1,
    environmentIds: [],
    createdAt: run.createdAt,
    sessions: {
      total,
      succeeded,
      errored: failed,
      rateLimited,
      pending: Math.max(0, total - succeeded - failed - rateLimited),
    },
    grading: { status: "none" },
    goalScore: null,
  };
}

/**
 * What `getSwarmRun` answers for `id`: a swarm run's id, or the id of one of
 * its runs, which is how an older link names it. Null when it names neither.
 */
export function swarmRunViewOf(
  runs: readonly SwarmOverviewRun[],
  id: string,
  options: { launch?: SwarmRunLaunch | null; state?: SwarmRunState } = {},
): SwarmRunView | null {
  const launch = options.launch ?? null;
  const match = runs.find((run) => run.runId === id || run.swarmRunGroupId === id);
  const swarmRunId = launch?.swarmRunId === id ? id : match && groupId(match);
  if (!swarmRunId) return null;
  const members = runs
    .filter((run) => groupId(run) === swarmRunId)
    .sort((a, b) => a.createdAt - b.createdAt);
  const totals = members.map(goalRun).map((run) => run.sessions);
  const sum = (key: keyof (typeof totals)[number]) =>
    totals.reduce((all, counts) => all + counts[key], 0);
  const state = options.state ?? stateOf(members, launch);
  return {
    swarmRunId,
    swarmId: launch?.swarmId ?? null,
    swarmName: null,
    createdAt: launch?.createdAt ?? members[0]?.createdAt ?? 0,
    state,
    settled: state !== "running" && state !== "stopping" && state !== "launching",
    totals: {
      runs: members.length,
      sessions: {
        total: sum("total"),
        succeeded: sum("succeeded"),
        errored: sum("errored"),
        rateLimited: sum("rateLimited"),
        pending: sum("pending"),
      },
      grading: {
        pendingSessions: 0,
        passedTrials: 0,
        failedTrials: 0,
        runsDecided: 0,
        runsPending: 0,
        runsNotEstablished: 0,
        runsIntegrityFailed: 0,
      },
      goalScore: { graded: 0, passed: 0, failed: 0, pending: 0 },
    },
    runs: members.map(goalRun),
    launch,
  };
}

/** A wave of `runs` (newest first) for a component that takes one. */
export function waveOf(
  runs: readonly SwarmOverviewRun[],
  state: SwarmRunState = stateOf(runs),
): SwarmWave {
  return {
    waveId: runs[0]!.swarmRunGroupId ?? runs[0]!.runId,
    state,
    settled: state !== "running" && state !== "stopping",
    anchor: runs[0],
    createdAt: runs[0]!.createdAt,
    runs: [...runs],
  };
}
