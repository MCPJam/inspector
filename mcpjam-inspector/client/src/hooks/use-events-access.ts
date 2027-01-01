import { getFunctionName } from "convex/server";
import { EVENT_SUBSCRIPTIONS_API } from "@/lib/apis/mcp-events-api";
import type { EventsAccess } from "@/shared/events-api";
import { shouldQueryProjectId } from "./useProjects";
import { useSoftQuery } from "./use-soft-query";

export function useEventsAccess(projectId: string | null | undefined) {
  const queryProjectId = projectId?.trim();
  return useSoftQuery<EventsAccess | null>(
    getFunctionName(EVENT_SUBSCRIPTIONS_API.access),
    shouldQueryProjectId(queryProjectId)
      ? { projectId: queryProjectId }
      : "skip",
  );
}
