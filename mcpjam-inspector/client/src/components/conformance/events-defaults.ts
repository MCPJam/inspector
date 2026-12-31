import type { EventsRuleCheckId, McpProtocolVersion } from "@mcpjam/sdk/browser";
import { loadEventsCatalog } from "@/lib/apis/mcp-events-api";
import type { EventsConformanceProfileInput } from "@/shared/conformance-events-input";
import type { EventDescriptorView, EventsListResponse } from "@/shared/events-api";
import { extractServerDeliveryModes, type DeliveryModeKey } from "./events-conformance-draft";

export function canDiscoverPushDefaults(
  hosted: boolean,
  pushAndShoulds: boolean,
) {
  // A beta handshake can override a saved ChatGPT profile.
  return !hosted && pushAndShoulds;
}

export function eventsProfile(
  saved: EventsConformanceProfileInput | undefined,
  beta?: boolean,
): EventsConformanceProfileInput {
  if (beta) return "beta";
  if (saved === "chatgpt") return saved;
  return beta === false ? "draft" : (saved ?? "draft");
}

export function defaultEventsPicks(
  profile: EventsConformanceProfileInput,
  modes?: DeliveryModeKey[] | null,
) {
  return new Set<EventsRuleCheckId>(
    profile !== "chatgpt" && modes?.includes("push") ? ["events-1", "events-2"] : [],
  );
}

/** Use the same advertised modes and profile in setup and pinned runs. */
export async function discoverEvents(
  serverName: string,
  protocolVersion?: McpProtocolVersion,
  isCurrent = () => true,
  onFirstPage?: (beta: boolean | undefined, localCallbackBase?: string) => void,
) {
  const events: EventDescriptorView[] = [];
  const seen = new Set<string>();
  let first: EventsListResponse | undefined;
  let beta: boolean | undefined;
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await loadEventsCatalog(serverName, cursor, protocolVersion);
    if (!isCurrent()) return;
    if (!first) {
      first = result;
      const { support } = first;
      if (support?.declared || support?.beta) beta = Boolean(support.beta);
      // The handshake stays valid even if a later catalog page fails.
      onFirstPage?.(beta, first.localCallbackBase);
    }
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
    beta,
  };
}
