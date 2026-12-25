/**
 * The rule checks: one Events check per MUST in the ext-events spec that can
 * be judged from outside the server, with ids `events-1` to `events-21`.
 * Wherever `conformance-events-enabled` is on they replace the original checks
 * in `types.ts`; nothing runs both sets at once.
 *
 * No rule check is registered yet. Each batch adds its ids to
 * `EVENTS_RULE_CHECK_IDS` and its title to `EVENTS_RULE_CHECK_TITLES`.
 */
import { conformanceEventsEnabled } from "./flag.js";
import { EVENTS_CHECK_IDS, type EventsCheckId } from "./types.js";

export const EVENTS_RULE_CHECK_IDS = [] as const satisfies readonly `events-${number}`[];

export type EventsRuleCheckId = (typeof EVENTS_RULE_CHECK_IDS)[number];

export const EVENTS_RULE_CHECK_TITLES: Record<EventsRuleCheckId, string> = {};

/** Every id a run may name: the original checks, or the rule checks when the flag is on. */
export function eventsConformanceCheckIds(
  ruleChecks: boolean = conformanceEventsEnabled()
): readonly (EventsCheckId | EventsRuleCheckId)[] {
  return ruleChecks ? EVENTS_RULE_CHECK_IDS : EVENTS_CHECK_IDS;
}
