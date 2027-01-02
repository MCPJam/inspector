import { CONFORMANCE_EVENTS_ENV } from "./flag.js";
import type { EventsRuleCheckId } from "./rule-checks.js";
import { previewEventsConformanceActions } from "./triggers.js";
import type { EventsConformanceModeTarget } from "./types.js";
import type { DeliveryMode } from "../events/profiles.js";
import {
  EVENTS_CHECK_IDS,
  EVENTS_POLL_CHECK_IDS,
  EVENTS_PUSH_CHECK_IDS,
  EVENTS_WEBHOOK_CHECK_IDS,
  EVENTS_WEBHOOK_DELIVERY_CHECK_IDS,
  type EventsCheckId,
} from "./types.js";

export const EVENTS_CHECK_TITLES: Record<EventsCheckId, string> = {
  "events-capability-declared":
    "Server declares the selected Events capability",
  "events-list-shape": "events/list returns valid descriptors",
  "events-poll-null-cursor": "A null-cursor poll starts from now",
  "events-poll-delivery": "A fresh event arrives via events/poll",
  "events-subscribe-rejects-http-callback":
    "Non-https callback URLs are rejected",
  "events-subscribe-rejects-invalid-secret":
    "Invalid whsec_ secrets are rejected",
  "events-subscribe-result-shape":
    "events/subscribe returns id and refreshBefore",
  "events-subscribe-idempotent":
    "Re-subscribing with the same key is an update",
  "events-granted-lifetime": "refreshBefore is within the requested ttlMs",
  "events-no-expiry-only-when-requested":
    "refreshBefore is null only when ttlMs:null was requested",
  "events-receiver-consent": "Receiver consent precedes any delivery",
  "events-consent-failure-blocks-delivery":
    "A failed challenge blocks the subscription",
  "events-no-redirect-follow": "Deliveries do not follow redirects",
  "events-private-callback-rejected":
    "Private callback destinations are rejected by default",
  "events-delivery-signature": "Deliveries are signed per Standard Webhooks",
  "events-webhook-id-equals-event-id": "webhook-id equals eventId for events",
  "events-webhook-message-id":
    "webhook-id is a separate, header-safe delivery identifier",
  "events-subscription-id-header":
    "X-MCP-Subscription-Id matches the subscription id",
  "events-delivery-content-type": "Deliveries are application/json",
  "events-delivery-body-size": "Delivery bodies are at most 256 KiB",
  "events-unsubscribe-twice":
    "A second unsubscribe returns an empty result or NotFound",
  "events-push-delivery": "A fresh event arrives on an open events/stream",
  "events-push-heartbeat": "Push streams send heartbeats (30 s cadence)",
  "chatgpt-readiness-webhook-listed":
    "At least one event lists webhook delivery",
  "chatgpt-readiness-protocol-version":
    "ChatGPT accepts the negotiated protocol version",
  "chatgpt-readiness-transport":
    "ChatGPT can connect over the server's transport",
};

function modeFor(id: EventsCheckId): DeliveryMode | undefined {
  if (EVENTS_WEBHOOK_CHECK_IDS.some((check) => check === id)) return "webhook";
  if (EVENTS_POLL_CHECK_IDS.some((check) => check === id)) return "poll";
  if (EVENTS_PUSH_CHECK_IDS.some((check) => check === id)) return "push";
  return undefined;
}

/** Browser-safe metadata shared by the picker and the Events runner. */
export const EVENTS_CHECK_CATALOG = EVENTS_CHECK_IDS.map((id) => ({
  id,
  title: EVENTS_CHECK_TITLES[id],
  mode: modeFor(id),
  requiresDelivery:
    id === "events-poll-delivery" ||
    id === "events-push-delivery" ||
    EVENTS_WEBHOOK_DELIVERY_CHECK_IDS.some((check) => check === id),
}));

/** A check owns its listener and action even if another check has identical inputs. */
export function planEventsChecks(
  ids: readonly EventsCheckId[],
  inputs: Partial<Record<EventsCheckId, EventsConformanceModeTarget>>
) {
  return EVENTS_CHECK_CATALOG.filter(({ id }) => ids.includes(id)).map(
    (check) => {
      const input = inputs[check.id];
      const eventName = input?.eventName.trim();
      const target =
        check.mode && input && eventName
          ? {
              ...input,
              eventName,
              trigger: check.requiresDelivery
                ? (input.trigger ?? { kind: "wait" as const })
                : undefined,
            }
          : undefined;
      const action =
        check.mode && target?.trigger
          ? previewEventsConformanceActions({ [check.mode]: target }).actions[0]
          : undefined;
      return {
        ...check,
        target,
        action: action && { ...action, groupId: check.id },
      };
    }
  );
}

/** The ids of a run of the original checks. A rule check id belongs to the other set. */
export function originalCheckIds(
  ids: readonly (EventsCheckId | EventsRuleCheckId)[] | undefined
): EventsCheckId[] | undefined {
  const isOriginal = (id: string): id is EventsCheckId =>
    EVENTS_CHECK_IDS.some((known) => known === id);
  const other = ids?.filter((id) => !isOriginal(id)) ?? [];
  if (other.length > 0) {
    throw new Error(
      `${other.join(", ")} ${other.length === 1 ? "is a rule check" : "are rule checks"}. ` +
        `Set ${CONFORMANCE_EVENTS_ENV}=1 to run the rule checks.`
    );
  }
  return ids?.filter(isOriginal);
}
