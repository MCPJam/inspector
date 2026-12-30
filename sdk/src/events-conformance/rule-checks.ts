/**
 * The rule checks: one Events check per MUST in the ext-events spec that can
 * be judged from outside the server, with ids `events-1` to `events-21`, and
 * after them the SHOULD rules that the original checks grade.
 * Wherever `conformance-events-enabled` is on they replace the original checks
 * in `types.ts`; nothing runs both sets at once.
 *
 * Each batch adds its checks to `EVENTS_RULE_CHECKS`, in id order.
 */
import { conformanceEventsEnabled } from "./flag.js";
import { events1 } from "./rules/events-1.js";
import { events10 } from "./rules/events-10.js";
import { events11 } from "./rules/events-11.js";
import { events12 } from "./rules/events-12.js";
import { events13 } from "./rules/events-13.js";
import { events14 } from "./rules/events-14.js";
import { events15 } from "./rules/events-15.js";
import { events16 } from "./rules/events-16.js";
import { events17 } from "./rules/events-17.js";
import { events18 } from "./rules/events-18.js";
import { events19 } from "./rules/events-19.js";
import { events20 } from "./rules/events-20.js";
import { events21 } from "./rules/events-21.js";
import { events22 } from "./rules/events-22.js";
import { events23 } from "./rules/events-23.js";
import { events2 } from "./rules/events-2.js";
import { events3 } from "./rules/events-3.js";
import { events4 } from "./rules/events-4.js";
import { events5 } from "./rules/events-5.js";
import { events6 } from "./rules/events-6.js";
import { events7 } from "./rules/events-7.js";
import { events8 } from "./rules/events-8.js";
import { events9 } from "./rules/events-9.js";
import type { EventsRuleCheck, EventsRuleCheckId } from "./rules/types.js";
import { EVENTS_CHECK_IDS, type EventsCheckId } from "./types.js";

export type { EventsRuleCheckId };

export const EVENTS_RULE_CHECKS: readonly EventsRuleCheck[] = [
  events1,
  events2,
  events3,
  events4,
  events5,
  events6,
  events7,
  events8,
  events9,
  events10,
  events11,
  events12,
  events13,
  events14,
  events15,
  events16,
  events17,
  events18,
  events19,
  events20,
  events21,
  events22,
  events23,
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
  namesOffLimits: check.namesOffLimits === true,
  takesReplayLimit: check.takesReplayLimit === true,
}));

/** Every id a run may name: the original checks, or the rule checks when the flag is on. */
export function eventsConformanceCheckIds(
  ruleChecks: boolean = conformanceEventsEnabled()
): readonly (EventsCheckId | EventsRuleCheckId)[] {
  return ruleChecks ? EVENTS_RULE_CHECK_IDS : EVENTS_CHECK_IDS;
}
