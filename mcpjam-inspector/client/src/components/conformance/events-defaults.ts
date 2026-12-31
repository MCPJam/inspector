import type { EventsRuleCheckId, McpProtocolVersion } from "@mcpjam/sdk/browser";
import { loadEventsCatalog } from "@/lib/apis/mcp-events-api";
import type { EventsConformanceProfileInput } from "@/shared/conformance-events-input";
import type { EventDescriptorView, EventsListResponse } from "@/shared/events-api";
import { extractServerDeliveryModes, type DeliveryModeKey } from "./events-conformance-draft";

export function canDefaultToPush(
  hosted: boolean,
  pushAndShoulds: boolean,
  profile?: EventsConformanceProfileInput,
) {
  return !hosted && pushAndShoulds && profile !== "chatgpt";
}

export function eventsProfile(
  saved: EventsConformanceProfileInput | undefined,
  beta?: boolean,
): EventsConformanceProfileInput {
  if (beta) return "beta";
  if (saved === "chatgpt") return saved;
  return beta === false ? "draft" : (saved ?? "draft");
}

export function defaultEventsPicks(modes?: DeliveryModeKey[] | null) {
  return new Set<EventsRuleCheckId>(
    modes?.includes("push") ? ["events-1", "events-2"] : [],
  );
}

/** Use the same advertised modes and profile in setup and pinned runs. */
export async function discoverEvents(
  serverName: string,
  protocolVersion?: McpProtocolVersion,
  isCurrent = () => true,
) {
  const events: EventDescriptorView[] = [];
  const seen = new Set<string>();
  let first: EventsListResponse | undefined;
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await loadEventsCatalog(serverName, cursor, protocolVersion);
    if (!isCurrent()) return;
    first ??= result;
    if (Array.isArray(result.events)) events.push(...result.events);
    cursor = result.nextCursor;
    if (!cursor || seen.has(cursor)) break;
    seen.add(cursor);
  }
  const support = first?.support;
  const modes = extractServerDeliveryModes({ events, support });
  return {
    events,
    modes: modes.length ? modes : null,
    localCallbackBase: first?.localCallbackBase,
    beta: support?.declared || support?.beta ? Boolean(support.beta) : undefined,
  };
}
