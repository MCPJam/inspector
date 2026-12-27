/**
 * events-3: "An absent `cursor` field MUST be treated identically to an
 * explicit `cursor: null`." Lean model:
 * `sdk/verification/Conformance/Events3.lean`.
 */
import type { DeliveryMode } from "../../events/profiles.js";
import {
  comparableModes,
  compareCursor,
  methodsOf,
  subscribeFromNow,
  type CursorCall,
  type CursorLeg,
} from "./cursor-probe.js";
import { readHistory } from "./history.js";
import { combineGrades, METHOD_OF, type SeenEvent } from "./reading.js";
import {
  RuleCouldNotRun,
  type EventsRuleCheck,
  type RuleContext,
  type RuleGrade,
} from "./types.js";

/**
 * Where a call started delivering from. With "no-replay" the event type has no
 * old events to start from, so there is nothing to compare.
 */
export type CursorStart =
  "now" | "replayed" | "refused" | "unclear" | "no-replay";

/** An event a call delivered, next to the ones seen before the call. */
export type SeenKind = "known" | "older" | "fresh";

export interface Events3Observation {
  legs: CursorLeg<CursorStart>[];
}

const LOOK_AGAIN_MS = 50;
/** How long a replay may trail the first fresh event and still be seen. */
const SETTLE_MS = 500;

export function kindOf(
  event: SeenEvent,
  before: readonly SeenEvent[]
): SeenKind {
  if (before.some(({ id }) => id === event.id)) return "known";
  const latest = Math.max(...before.map(({ at }) => at));
  return event.at >= latest ? "fresh" : "older";
}

/** The Lean model's `start`. */
export function startOf(
  mode: DeliveryMode,
  events: readonly SeenKind[]
): CursorStart {
  if (events.includes("known")) return "replayed";
  // `null` starts a poll from now, and such a poll returns no events at all.
  if (mode === "poll") return events.length === 0 ? "now" : "replayed";
  if (events.includes("older")) return "unclear";
  return events.includes("fresh") ? "now" : "unclear";
}

/** At least one event from before the requests that are compared. */
async function seenBefore(ctx: RuleContext): Promise<SeenEvent[]> {
  for (const mode of ["poll", "push"] as const) {
    if (!ctx.modes.includes(mode)) continue;
    const history = await readHistory(ctx, mode, 1);
    if (history && history.events.length > 0) return history.events;
  }
  if (ctx.modes.some((mode) => mode !== "webhook")) return [];
  const subscription = await subscribeFromNow(ctx);
  if (!subscription.replay) return [];
  await ctx.trigger();
  return eventsWhen(ctx, subscription, (events) => events.length > 0);
}

/** The call's events once they satisfy `enough`, or whatever came in time. */
async function eventsWhen(
  ctx: RuleContext,
  call: CursorCall,
  enough: (events: readonly SeenEvent[]) => boolean
): Promise<SeenEvent[]> {
  const deadline = Date.now() + ctx.eventWaitMs;
  let events = await call.events();
  while (
    call.reply === "accepted" &&
    !enough(events) &&
    Date.now() < deadline &&
    !ctx.signal.aborted
  ) {
    await ctx.sleep(ctx.receiver?.observationPollIntervalMs ?? LOOK_AGAIN_MS);
    events = await call.events();
  }
  return events;
}

/** Wait until the call has shown an event that settles where it started. */
async function readStart(
  ctx: RuleContext,
  mode: DeliveryMode,
  call: CursorCall,
  before: readonly SeenEvent[]
): Promise<CursorStart> {
  if (call.reply !== "accepted") return call.reply;
  const kinds = (events: readonly SeenEvent[]) =>
    events.map((event) => kindOf(event, before));
  if (mode === "poll") return startOf(mode, kinds(await call.events()));
  const first = await eventsWhen(ctx, call, (events) =>
    kinds(events).some((kind) => kind !== "older")
  );
  if (first.length > 0) await ctx.sleep(SETTLE_MS);
  return startOf(mode, kinds(await call.events()));
}

function gradeLeg({ mode, control, probe }: CursorLeg<CursorStart>): RuleGrade {
  const method = METHOD_OF[mode];
  if (control === "no-replay") {
    return {
      verdict: "not-applicable",
      message: `${method} gives no cursor, so this event type has no replay`,
    };
  }
  if (control !== "now") {
    return {
      verdict: "could-not-run",
      message: {
        replayed: `${method} replays old events even with cursor: null`,
        refused: `${method} was refused even with cursor: null`,
        unclear: `${method} showed no event that tells where it started`,
      }[control],
    };
  }
  if (probe === "unclear" || probe === "no-replay") {
    return {
      verdict: "could-not-run",
      message: `${method} with no cursor showed no event that tells where it started`,
    };
  }
  if (probe === "now") {
    return { verdict: "passed", message: `${method} starts from now` };
  }
  return {
    verdict: "failed",
    message:
      probe === "replayed"
        ? `${method} with no cursor delivers old events, but with cursor: null it starts from now`
        : `${method} with no cursor is refused, but with cursor: null it starts from now`,
  };
}

export const events3: EventsRuleCheck<Events3Observation> = {
  id: "events-3",
  title: "A request with no cursor delivers only new events",
  description:
    "Subscribing with no cursor must send only new events, never old ones. The event must happen at least twice during the check.",
  specLines: "680",
  modes: ["poll", "push", "webhook"],
  usesReceiver: true,
  usesTrigger: true,

  async observe(ctx) {
    const modes = comparableModes(ctx);
    const before = await seenBefore(ctx);
    const legs: Events3Observation["legs"] = [];
    for (const mode of modes) {
      const { control, probe } = await compareCursor(ctx, mode);
      if (control.reply === "accepted") {
        if (!control.replay) {
          const refused = probe.reply === "refused";
          legs.push({
            mode,
            control: "no-replay",
            probe: refused ? "refused" : "unclear",
          });
          continue;
        }
        if (before.length === 0) {
          throw new RuleCouldNotRun(
            "no event arrived to tell a replay from a fresh start"
          );
        }
      }
      if (mode !== "poll" && probe.reply === "accepted") await ctx.trigger();
      const [first, second] = await Promise.all([
        readStart(ctx, mode, control, before),
        readStart(ctx, mode, probe, before),
      ]);
      legs.push({ mode, control: first, probe: second });
    }
    return { legs };
  },

  grade({ legs }) {
    const grade = combineGrades(legs.map(gradeLeg));
    if (grade.verdict !== "passed") return grade;
    const same = legs.filter((leg) => gradeLeg(leg).verdict === "passed");
    return {
      verdict: "passed",
      message: `with no cursor these start from now, as with cursor: null: ${methodsOf(same)}`,
    };
  },
};
