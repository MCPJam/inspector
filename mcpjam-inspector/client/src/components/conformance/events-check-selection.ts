import {
  EVENTS_RULE_CHECK_CATALOG,
  previewEventsConformanceActions,
  type EventsConformanceActionPreview,
  type EventsConformanceModeTarget,
  type EventsRuleCheckId,
} from "@mcpjam/sdk/browser";
import type { EventDescriptorView } from "@/shared/events-api";
import {
  MODE_LABELS,
  eventsInModes,
  parseJsonObject,
  replayLimitNeeds,
  type DeliveryModeKey,
  type InputNeeds,
  type ModeDraft,
} from "./events-conformance-draft";
import type { SavedEventPost } from "./SavedEventPosts";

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

/** What a check with a replay limit still needs, if it needs anything. */
export function eventsInputNeeds(
  check: (typeof EVENTS_RULE_CHECK_CATALOG)[number],
  draft: ModeDraft,
  {
    events,
    posts,
  }: {
    /** The server's events, once listed. */
    events?: readonly EventDescriptorView[];
    /** The saved POST triggers: undefined while they load. */
    posts?: { saved: readonly SavedEventPost[] | undefined };
  },
): InputNeeds | undefined {
  if (!check.takesReplayLimit) return undefined;
  // With no event to choose, the result says why the check does not apply.
  if (events && !eventsInModes(events, check.modes).length) return undefined;
  // A saved trigger that is still loading is not missing.
  const savedPost =
    posts &&
    (!posts.saved || posts.saved.some(({ checkId }) => checkId === check.id));
  const needs = replayLimitNeeds(
    draft,
    Boolean(savedPost) && !draft.replacingPost,
  );
  return Object.keys(needs).length ? needs : undefined;
}

/** What to fill in before a check can run, if something is missing. */
export function eventsMissingInput(
  check: (typeof EVENTS_RULE_CHECK_CATALOG)[number],
  draft: ModeDraft,
  {
    events,
    modes,
    noWebhookUrl,
    needs,
  }: {
    /** The server's events, once listed. */
    events: readonly EventDescriptorView[];
    modes: readonly DeliveryModeKey[];
    /** The server has no webhook URL it can send to. */
    noWebhookUrl: boolean;
    needs?: InputNeeds;
  },
): string | undefined {
  if (check.needsReceiver && noWebhookUrl)
    return "Set an HTTPS webhook URL before this check can run.";
  const name = draft.eventName.trim();
  if (check.namesOffLimits && !name)
    return "Choose an event this connection has no permission for before this check can run.";
  if (needs)
    return "Fill in the event, the replay limit and the trigger before this check can run.";
  const parsed = parseJsonObject(name ? draft.argumentsJson : "", "Arguments");
  const args: Record<string, unknown> = (parsed.ok && parsed.value) || {};
  // With no event chosen, the check takes one that needs no arguments.
  const offered = events.filter(
    (event) =>
      (!name || event.name === name) &&
      Array.isArray(event.delivery) &&
      check.modes.some(
        (mode) => modes.includes(mode) && event.delivery.includes(mode),
      ),
  );
  // The form sends a required field that is still empty as "".
  const lacksArguments = ({ inputSchema }: EventDescriptorView) => {
    const required = inputSchema?.required;
    return (
      Array.isArray(required) &&
      required.some((field) => (args[String(field)] ?? "") === "")
    );
  };
  return offered.length > 0 && offered.every(lacksArguments)
    ? "Choose an event and fill in its required arguments before this check can run."
    : undefined;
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
