/**
 * A swarm run as the Overview and the run page show it: the server's state
 * for it (`swarmRuns:getSwarmRun`, the Overview's `swarmRuns`), with the
 * overview's rows for its goal runs, which carry what those reads do not
 * (findings, personas, targets).
 *
 * The server groups the runs, so a swarm run is never rebuilt here from run
 * times. A run launched before swarm run ids is a swarm run of its own.
 */
import type {
  RunServerAvailabilitySummary,
  SwarmOverview,
  SwarmOverviewRun,
} from "@/lib/swarm-api";
import type { SwarmWave } from "./swarm-overview-panel";

/** What names a swarm run: both reads carry these. */
export interface SwarmRunSummary {
  swarmRunId: string;
  state: SwarmWave["state"];
  settled: boolean;
  createdAt: number;
  serverAvailabilitySummary?: RunServerAvailabilitySummary;
}

/**
 * The wave of `summary`, from the overview runs among `runIds`. A run the
 * overview has not got in its window is left out; a launch that has started
 * no goal run has a wave with none.
 */
export function swarmRunWave(
  summary: SwarmRunSummary,
  runIds: readonly string[],
  overviewRuns: readonly SwarmOverviewRun[],
  swarmName?: string | null,
): SwarmWave {
  const wanted = new Set(runIds);
  // The overview lists runs newest first, which the wave keeps.
  const runs = overviewRuns.filter((run) => wanted.has(run.runId));
  return {
    waveId: summary.swarmRunId,
    state: summary.state,
    settled: summary.settled,
    ...(swarmName?.trim() ? { swarmName: swarmName.trim() } : {}),
    anchor: runs[0],
    createdAt: summary.createdAt,
    runs,
    ...(summary.serverAvailabilitySummary
      ? { serverAvailabilitySummary: summary.serverAvailabilitySummary }
      : {}),
  };
}

/**
 * The Overview's swarm runs as waves, newest first. A swarm run launched for a
 * swarm is named for it; one without a name keeps the name its runs carry.
 */
export function overviewWaves(overview: SwarmOverview): SwarmWave[] {
  // A backend that has not shipped `swarmRuns` yet answers without it: an
  // empty list is better than a page that throws.
  return (overview.swarmRuns ?? []).map((swarmRun) =>
    swarmRunWave(
      swarmRun,
      swarmRun.runIds,
      overview.runs,
      swarmRun.swarmName,
    ),
  );
}
