/**
 * The rule checks: one Events check per MUST in the ext-events spec that can
 * be judged from outside the server, with ids `events-1` to `events-21`.
 * Wherever `conformance-events-enabled` is on they replace the original checks
 * in `types.ts`; nothing runs both sets at once.
 *
 * Each batch adds its checks to `EVENTS_RULE_CHECKS`, in id order.
 */
import { conformanceEventsEnabled } from "./flag.js";
import { events1 } from "./rules/events-1.js";
import { events2 } from "./rules/events-2.js";
import { events3 } from "./rules/events-3.js";
import { events4 } from "./rules/events-4.js";
import { events5 } from "./rules/events-5.js";
import type { EventsRuleCheck, EventsRuleCheckId } from "./rules/types.js";
import { EVENTS_CHECK_IDS, type EventsCheckId } from "./types.js";

export type { EventsRuleCheckId };

export const EVENTS_RULE_CHECKS: readonly EventsRuleCheck[] = [
  events1,
  events2,
  events3,
  events4,
  events5,
];

export const EVENTS_RULE_CHECK_IDS: readonly EventsRuleCheckId[] =
  EVENTS_RULE_CHECKS.map((check) => check.id);

export const EVENTS_RULE_CHECK_TITLES: Readonly<
  Record<EventsRuleCheckId, string>
> = Object.fromEntries(
  EVENTS_RULE_CHECKS.map((check) => [check.id, check.title])
);

/** Browser-safe metadata for the picker, shaped like `EVENTS_CHECK_CATALOG`. */
export const EVENTS_RULE_CHECK_CATALOG = EVENTS_RULE_CHECKS.map((check) => ({
  id: check.id,
  title: check.title,
  ...(check.description ? { description: check.description } : {}),
  modes: check.modes,
  needsReceiver: check.needsReceiver === true,
  usesReceiver: check.needsReceiver === true || check.usesReceiver === true,
  usesTrigger: check.usesTrigger === true,
  takesReplayLimit: check.takesReplayLimit === true,
}));

/** Every id a run may name: the original checks, or the rule checks when the flag is on. */
export function eventsConformanceCheckIds(
  ruleChecks: boolean = conformanceEventsEnabled()
): readonly (EventsCheckId | EventsRuleCheckId)[] {
  return ruleChecks ? EVENTS_RULE_CHECK_IDS : EVENTS_CHECK_IDS;
}
