import { getFunctionName } from "convex/server";
import { EVENT_SUBSCRIPTIONS_API } from "@/lib/apis/mcp-events-api";
import type { EventsAccess } from "@/shared/events-api";
import { useSoftQuery } from "./use-soft-query";

export function useEventsAccess(projectId: string | null | undefined) {
  return useSoftQuery<EventsAccess | null>(
    getFunctionName(EVENT_SUBSCRIPTIONS_API.access),
    projectId ? { projectId } : "skip",
  );
}
