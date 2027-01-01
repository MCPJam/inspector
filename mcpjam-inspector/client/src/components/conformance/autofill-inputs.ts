import { stableStringifyJson } from "@mcpjam/sdk/widget-runtime";
import { isRecord } from "@/lib/host-capabilities";
import type {
  ConformanceProbes,
  EventsConformanceModeInput,
} from "@/shared/conformance-settings";

/** A shared probe can hold another account's IDs. Carry a changed probe's
 * selector, but only arguments typed during this account's session. */
function changedValues(
  previous: object,
  current: object,
  kind: "probes" | "probe" | "values" = "values",
): Record<string, unknown> {
  const baseline = new Map<string, unknown>(Object.entries(previous));
  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(current)) {
    // Events are snapshotted separately from the live form.
    if (kind === "probes" && key === "eventsInput") continue;
    const before = baseline.get(key);
    const selector =
      kind === "probe" &&
      ["toolName", "promptName", "eventName", "kind"].includes(key);
    if (!selector && stableStringifyJson(before) === stableStringifyJson(value))
      continue;
    if (!isRecord(value) || !isRecord(before)) {
      entries.push([key, value]);
      continue;
    }
    const overrides = key === "tasksOverrides" || key === "promptOverrides";
    const nested =
      kind !== "probes" ? "values" : overrides ? "probes" : "probe";
    entries.push([key, changedValues(before, value, nested)]);
  }
  return Object.fromEntries(entries);
}

export function editedInputs(
  previous: ConformanceProbes,
  inputs: ConformanceProbes,
): ConformanceProbes {
  return changedValues(previous, inputs, "probes");
}

export function editedEvent(
  previous: EventsConformanceModeInput | undefined,
  current: EventsConformanceModeInput,
): EventsConformanceModeInput {
  if (!previous) return current;
  const { trigger, ...inputs } = current;
  return {
    ...changedValues(previous, inputs, "probe"),
    enabled: true,
    ...(trigger &&
    stableStringifyJson(trigger) !== stableStringifyJson(previous.trigger)
      ? {
          trigger: {
            ...changedValues(previous.trigger ?? {}, trigger, "probe"),
            kind: trigger.kind,
          },
        }
      : {}),
  };
}
