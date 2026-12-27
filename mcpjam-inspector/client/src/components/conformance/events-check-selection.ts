import {
  EVENTS_RULE_CHECK_CATALOG,
  previewEventsConformanceActions,
  type EventsConformanceActionPreview,
  type EventsConformanceModeTarget,
  type EventsRuleCheckId,
} from "@mcpjam/sdk/browser";
import { MODE_LABELS, type DeliveryModeKey } from "./events-conformance-draft";

export type EventsCheckInputs = Partial<
  Record<EventsRuleCheckId, EventsConformanceModeTarget>
>;

export function modeLabels(modes: readonly DeliveryModeKey[]): string {
  return modes.map((mode) => MODE_LABELS[mode]).join(", ");
}

export function eventsCheckSelection(
  hosted: boolean,
  compatibleModes: readonly DeliveryModeKey[],
  picked: ReadonlySet<EventsRuleCheckId>,
) {
  const disabled = new Map<string, string>();
  const catalog = EVENTS_RULE_CHECK_CATALOG.map((check) => {
    const { id, title, description, modes } = check;
    if (!modes.some((mode) => compatibleModes.includes(mode))) {
      disabled.set(
        id,
        hosted && modes.every((mode) => mode === "push")
          ? "Local only"
          : `${modeLabels(modes)} unavailable`,
      );
    }
    const note = disabled.get(id) ?? modeLabels(modes);
    return { id, title, description, note };
  });
  return {
    catalog,
    disabled,
    checkIds: EVENTS_RULE_CHECK_CATALOG.filter(
      ({ id }) => picked.has(id) && !disabled.has(id),
    ).map(({ id }) => id),
  };
}

/** The trigger each picked check fires, named after the check that owns it. */
export function eventsTriggerActions(
  checkIds: readonly EventsRuleCheckId[],
  inputs: EventsCheckInputs,
): EventsConformanceActionPreview[] {
  return EVENTS_RULE_CHECK_CATALOG.flatMap(({ id, modes, usesTrigger }) => {
    const target = inputs[id];
    if (!usesTrigger || !target?.trigger || !checkIds.includes(id)) return [];
    // One mode carries the trigger: a check fires the same one for all of them.
    return previewEventsConformanceActions({
      [modes[0] ?? "poll"]: target,
    }).actions.map((action) => ({ ...action, groupId: id }));
  });
}
