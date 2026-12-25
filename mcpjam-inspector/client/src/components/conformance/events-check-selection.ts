import { EVENTS_CHECK_CATALOG } from "@mcpjam/sdk/browser";
import type { EventsCheckId } from "@mcpjam/sdk";
import type { EventsConformanceProfileInput } from "@/shared/conformance-events-input";
import { MODE_LABELS, type DeliveryModeKey } from "./events-conformance-draft";

export function eventsCheckSelection(
  profile: EventsConformanceProfileInput,
  hosted: boolean,
  compatibleModes: DeliveryModeKey[],
  picked: ReadonlySet<EventsCheckId>,
) {
  const disabled = new Map<string, string>();
  const catalog = EVENTS_CHECK_CATALOG.map(({ id, title, mode }) => {
    let reason: string | undefined;
    if (id.startsWith("chatgpt-") && profile !== "chatgpt") {
      reason = "ChatGPT only";
    } else if (id === "events-webhook-message-id" && profile !== "beta") {
      reason = "Beta only";
    } else if (
      id === "events-webhook-id-equals-event-id" &&
      profile === "beta"
    ) {
      reason = "Draft or ChatGPT only";
    } else if (mode === "push" && hosted) {
      reason = "Local only";
    } else if (mode && !compatibleModes.includes(mode)) {
      reason =
        profile === "chatgpt" && mode !== "webhook"
          ? "Unavailable on ChatGPT"
          : `${MODE_LABELS[mode]} unavailable`;
    }
    if (reason) disabled.set(id, reason);
    return {
      id,
      title,
      note: reason ?? (mode ? MODE_LABELS[mode] : undefined),
    };
  });
  const active = EVENTS_CHECK_CATALOG.filter(
    ({ id }) => picked.has(id) && !disabled.has(id),
  );
  const selectedModes = compatibleModes.filter((mode) =>
    active.some((check) => check.mode === mode),
  );
  const triggerModes = selectedModes.filter((mode) =>
    active.some((check) => check.mode === mode && check.requiresDelivery),
  );
  return {
    catalog,
    disabled,
    checkIds: active.map(({ id }) => id),
    selectedModes,
    triggerModes,
  };
}
