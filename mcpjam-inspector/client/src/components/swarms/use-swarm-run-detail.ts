import { useMemo } from "react";
import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { shouldQueryProjectId } from "@/hooks/useProjects";
import { SWARM_QUERIES, type SwarmOverview } from "@/lib/swarm-api";
import type { SwarmRunView } from "@/lib/swarm-run-view";
import type { SwarmWave } from "./swarm-overview-panel";
import { swarmRunWave } from "./swarm-run-wave";

const swarmRunQuery = makeFunctionReference<
  "query",
  { projectId: string; swarmRunId: string },
  SwarmRunView | null
>(SWARM_QUERIES.getSwarmRun);

const overviewQuery = makeFunctionReference<
  "query",
  { projectId: string },
  SwarmOverview
>(SWARM_QUERIES.getSwarmOverview);

/**
 * The swarm run `swarmId` names, read live: the server's view of it (state,
 * counts, launch), and its wave, which adds the overview's rows for its goal
 * runs. `swarmId` may be a swarm run id or, from an older link, a goal run's.
 *
 * `view` is undefined while it loads and null when nothing matches. `wave` is
 * null until the overview has loaded as well.
 */
export function useSwarmRunDetail(
  projectId: string | null,
  swarmId: string,
): {
  view: SwarmRunView | null | undefined;
  wave: SwarmWave | null;
} {
  const queryable = shouldQueryProjectId(projectId) && projectId;
  const view = useQuery(
    swarmRunQuery,
    queryable ? { projectId: projectId as string, swarmRunId: swarmId } : "skip",
  );
  const overview = useQuery(
    overviewQuery,
    queryable ? { projectId: projectId as string } : "skip",
  );
  const wave = useMemo(() => {
    if (!view || !overview) return null;
    const overviewSwarmRun = (overview.swarmRuns ?? []).find(
      (sr) => sr.swarmRunId === view.swarmRunId,
    );
    return swarmRunWave(
      {
        ...view,
        ...(overviewSwarmRun?.serverAvailabilitySummary
          ? {
              serverAvailabilitySummary:
                overviewSwarmRun.serverAvailabilitySummary,
            }
          : {}),
      },
      view.runs.map((run) => run.runId),
      overview.runs,
      view.swarmName,
    );
  }, [view, overview]);
  return { view, wave };
}
