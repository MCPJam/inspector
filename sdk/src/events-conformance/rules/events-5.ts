/**
 * events-5: "Servers MAY also apply their own replay ceiling [...] and MUST
 * signal it with `truncated: true` when they do." Lean model:
 * `sdk/verification/Conformance/Events5.lean`.
 */
import { comparableModes } from "./cursor-probe.js";
import { catchUp, follow, gather, type Follower } from "./follow.js";
import { combineGrades, METHOD_OF } from "./reading.js";
import type { EventsRuleCheck, RuleContext, RuleGrade } from "./types.js";

export interface ReplayLeg {
  mode: "poll" | "webhook";
  /** The server answered with a cursor, so the event type supports replay. */
  replay: boolean;
  /** The replay was answered and read to its end. */
  answered: boolean;
  /** For each event seen after the cursor, oldest first: did it come back? */
  returned: boolean[];
  /** `truncated` on the replay's first response, or null when it is not there. */
  truncated: boolean | null;
}

export interface Events5Observation {
  /** How many missed events the server replays at most, when the user says. */
  limit: number | null;
  /** The run can make the server publish events. */
  trigger: boolean;
  legs: ReplayLeg[];
}

/** Come back with the cursor the follower started from, if it could start. */
async function replayAfter(
  ctx: RuleContext,
  mode: ReplayLeg["mode"],
  follower: Follower | undefined
): Promise<ReplayLeg> {
  const leg = { mode, replay: true, returned: [], truncated: null };
  if (!follower) return { ...leg, answered: false };
  const { cursor } = follower;
  if (cursor === null) return { ...leg, answered: true, replay: false };
  // More may have come while the other mode was still catching up.
  await follower.look();
  const before = follower.events();
  if (before.length === 0) return { ...leg, answered: true };
  // The server ignores the cursor of a URL that is still subscribed.
  await follower.stop();
  const again = await follow(ctx, mode, cursor);
  if (!again) return { ...leg, answered: false };
  // With nothing replayed, only a fresh event shows that deliveries arrive.
  if (mode === "webhook") await ctx.trigger();
  const returned = () => {
    const back = new Set(again.events().map(({ id }) => id));
    return before.map(({ id }) => back.has(id));
  };
  // A poll sends the oldest first, while POSTs can overtake each other.
  const finished = () =>
    again.drained() ||
    (mode === "poll" ? returned().at(-1) === true : returned().every(Boolean));
  // A new event is no progress: a busy server never stops sending those.
  await catchUp(ctx, again, finished, () => returned().filter(Boolean).length);
  // A lost POST may come again after minutes, so an event is only left out once
  // the server is done with it. A server that said `truncated: true` can't fail.
  const done = async () =>
    (again.truncated() === true || (await again.settled())) &&
    again.events().length > 0;
  return {
    ...leg,
    answered: finished() || (mode === "webhook" && (await done())),
    returned: returned(),
    truncated: again.truncated(),
  };
}

const skipped = (message: string): RuleGrade => ({
  verdict: "not-applicable",
  message,
});
const couldNotRun = (message: string): RuleGrade => ({
  verdict: "could-not-run",
  message,
});

function gradeLeg(limit: number, leg: ReplayLeg): RuleGrade {
  const method = METHOD_OF[leg.mode];
  const { returned, truncated } = leg;
  const all = returned.length;
  if (!leg.replay) {
    return skipped(
      `${method} gives no cursor, so this event type has no replay`
    );
  }
  if (!leg.answered) return couldNotRun(`${method} did not finish a replay`);
  if (all === 0) {
    return couldNotRun(`no event arrived to replay with ${method}`);
  }
  const missing = returned.filter((came) => !came).length;
  if (missing === 0) {
    return all <= limit
      ? couldNotRun(
          `only ${all} events arrived with ${method}, and it takes ${limit + 1} to go past a limit of ${limit}`
        )
      : skipped(
          `${method} returned every event after the old cursor (${all}), so it used no limit of ${limit}`
        );
  }
  // A limit leaves out the oldest events and nothing after them.
  if (returned.slice(missing).includes(false)) {
    return couldNotRun(
      `${method} left out events, but not the oldest ones, so that is not a replay limit`
    );
  }
  const left = `${method} left out the ${missing} oldest of ${all} events`;
  if (truncated) {
    return { verdict: "passed", message: `${left} and said truncated: true` };
  }
  const said =
    truncated === null ? "sent no truncated" : "said truncated: false";
  return { verdict: "failed", message: `${left}, but ${said}` };
}

export const events5: EventsRuleCheck<Events5Observation> = {
  id: "events-5",
  title: "Server says when it leaves out missed events",
  description:
    "When a client comes back with an old cursor, the server may limit how many missed events it sends. If it leaves some out, it must say truncated: true.",
  specLines: "688",
  modes: ["poll", "webhook"],
  usesReceiver: true,
  usesTrigger: true,
  takesReplayLimit: true,

  async observe(ctx) {
    const limit = ctx.replayLimit ?? null;
    const setup = { limit, trigger: ctx.canTrigger };
    if (limit === null || !ctx.canTrigger) return { ...setup, legs: [] };
    const modes = (["poll", "webhook"] as const).filter((mode) =>
      comparableModes(ctx).includes(mode)
    );
    const starts = await Promise.all(
      modes.map(async (mode) => ({ mode, follower: await follow(ctx, mode) }))
    );
    const followers = starts.flatMap(({ follower }) =>
      follower && follower.cursor !== null ? [follower] : []
    );
    await gather(ctx, followers, limit + 1);
    const legs = await Promise.all(
      starts.map(({ mode, follower }) => replayAfter(ctx, mode, follower))
    );
    return { ...setup, legs };
  },

  grade({ limit, trigger, legs }) {
    if (limit === null) {
      return skipped(
        "no replay limit was given: say how many missed events the server sends at most"
      );
    }
    if (!trigger) {
      return skipped(
        `no trigger was picked, and it takes ${limit + 1} new events to go past a limit of ${limit}`
      );
    }
    return combineGrades(legs.map((leg) => gradeLeg(limit, leg)));
  },
};
