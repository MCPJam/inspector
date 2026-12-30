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

/**
 * The checks a user can see. The push-only and SHOULD ones are among them only
 * with `pushAndShoulds`, the `conformance-events-push-and-shoulds` flag.
 */
export function listedEventsChecks(pushAndShoulds: boolean) {
  return EVENTS_RULE_CHECK_CATALOG.filter(
    ({ pushOrShould }) => pushAndShoulds || !pushOrShould,
  );
}

/** The checks the picker lists, and the picked ones that can run. */
export function eventsCheckSelection(
  hosted: boolean,
  compatibleModes: readonly DeliveryModeKey[],
  picked: ReadonlySet<EventsRuleCheckId>,
  pushAndShoulds: boolean,
) {
  const listed = listedEventsChecks(pushAndShoulds);
  const disabled = new Map<string, string>();
  const catalog = listed.map((check) => {
    const { id, title, description, modes, pushOnly } = check;
    if (!modes.some((mode) => compatibleModes.includes(mode))) {
      disabled.set(
        id,
        hosted && pushOnly ? "Local only" : `${modeLabels(modes)} unavailable`,
      );
    }
    const note = disabled.get(id) ?? modeLabels(modes);
    return { id, title, description, note };
  });
  return {
    catalog,
    disabled,
    checkIds: listed
      .filter(({ id }) => picked.has(id) && !disabled.has(id))
      .map(({ id }) => id),
  };
}

/** The trigger each picked check fires, with the title of the check that owns it. */
export function eventsTriggerActions(
  checkIds: readonly EventsRuleCheckId[],
  inputs: EventsCheckInputs,
): Array<EventsConformanceActionPreview & { title: string }> {
  return EVENTS_RULE_CHECK_CATALOG.flatMap(
    ({ id, title, modes, usesTrigger }) => {
      const target = inputs[id];
      if (!usesTrigger || !target?.trigger || !checkIds.includes(id)) return [];
      // One mode carries the trigger: a check fires the same one for all of them.
      return previewEventsConformanceActions({
        [modes[0] ?? "poll"]: target,
      }).actions.map((action) => ({ ...action, groupId: id, title }));
    },
  );
}
