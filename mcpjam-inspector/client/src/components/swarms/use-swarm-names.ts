import { useMemo } from "react";
import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { shouldQueryProjectId } from "@/hooks/useProjects";
import { SWARM_QUERIES } from "@/lib/swarm-api";

const listSwarmsQuery = makeFunctionReference<
  "query",
  { projectId: string },
  Array<{ _id: string; name: string }>
>(SWARM_QUERIES.listSwarms);

/**
 * The project's swarms' names by id, for naming the swarm a swarm run was
 * launched for. Empty while loading, and for a swarm that was archived: its
 * swarm run keeps the name its runs carry.
 */
export function useSwarmNames(
  projectId: string | null,
): ReadonlyMap<string, string> {
  const swarms = useQuery(
    listSwarmsQuery,
    shouldQueryProjectId(projectId) && projectId ? { projectId } : "skip",
  );
  return useMemo(
    () => new Map((swarms ?? []).map((swarm) => [swarm._id, swarm.name])),
    [swarms],
  );
}
