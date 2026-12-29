/**
 * events-5: "Servers MAY also apply their own replay ceiling [...] and MUST
 * signal it with `truncated: true` when they do." Lean model:
 * `sdk/verification/Conformance/Events5.lean`.
 */
import { comparableModes, subscribe } from "./cursor-probe.js";
import { follow, gatherPast, receiverPollMs, type Follower } from "./follow.js";
import {
  combineGrades,
  METHOD_OF,
  polledEvents,
  type SeenEvent,
} from "./reading.js";
import type { EventsRuleCheck, RuleContext, RuleGrade } from "./types.js";

export interface ReplayLeg {
  mode: Follower["mode"];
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

/** Replay pages read besides one page for each event. */
const SPARE_REPLAY_PAGES = 20;
/** How long the rest of an announced webhook replay may trail its last event. */
const SETTLE_MS = 500;

interface Replay {
  events: SeenEvent[];
  answered: boolean;
  truncated: boolean | null;
}

const NO_REPLAY: Replay = { events: [], answered: false, truncated: null };

/** `truncated` as sent; a later `true` still tells the client about the gap. */
function readTruncated(values: readonly unknown[]): boolean | null {
  if (values.includes(true)) return true;
  return typeof values[0] === "boolean" ? values[0] : null;
}

async function replayByPoll(
  ctx: RuleContext,
  from: string,
  before: readonly SeenEvent[]
): Promise<Replay> {
  const newest = before.at(-1)?.id;
  const maxPages = before.length + SPARE_REPLAY_PAGES;
  const events: SeenEvent[] = [];
  const truncated: unknown[] = [];
  let cursor = from;
  let answered = false;
  for (let page = 0; page < maxPages && !answered; page += 1) {
    const reply = await ctx.request("events/poll", { ...ctx.target, cursor });
    if (!reply.ok) break;
    events.push(...polledEvents(reply.result));
    truncated.push(reply.result.truncated);
    answered =
      reply.result.hasMore !== true ||
      typeof reply.result.cursor !== "string" ||
      events.some(({ id }) => id === newest);
    if (typeof reply.result.cursor === "string") cursor = reply.result.cursor;
  }
  return { events, answered, truncated: readTruncated(truncated) };
}

/**
 * Subscribe a new URL from the old cursor. A URL that is still subscribed keeps
 * its place, and the server ignores the cursor.
 */
async function replayByWebhook(
  ctx: RuleContext,
  from: string,
  before: readonly SeenEvent[]
): Promise<Replay> {
  const subscription = await subscribe(ctx, { cursor: from });
  if (!subscription?.reply.ok) return NO_REPLAY;
  const truncated = readTruncated([subscription.reply.result.truncated]);
  // With nothing replayed, only a fresh event shows that deliveries arrive.
  await ctx.trigger();
  const known = new Set(before.map(({ id }) => id));
  const lookAgainMs = receiverPollMs(ctx);
  // A slow POST looks like an event left out, which is a failure only when the
  // server did not announce it. So that case gets the full wait.
  const settleMs =
    truncated === true ? Math.max(SETTLE_MS, 2 * lookAgainMs) : ctx.eventWaitMs;
  let events: SeenEvent[] = [];
  let back = 0;
  let deadline = Date.now() + ctx.eventWaitMs;
  while (back < known.size && Date.now() < deadline && !ctx.signal.aborted) {
    await ctx.sleep(lookAgainMs);
    const heard = events.length > 0;
    events = await subscription.events();
    const came = events.filter(({ id }) => known.has(id)).length;
    if (came > back || (!heard && events.length > 0)) {
      back = came;
      deadline = Date.now() + settleMs;
    }
  }
  return { events, answered: events.length > 0, truncated };
}

/** Come back with the cursor the follower started from. */
async function replayAfter(
  ctx: RuleContext,
  follower: Follower
): Promise<ReplayLeg> {
  const { mode, cursor } = follower;
  const before = follower.events();
  const nothing = { mode, answered: true, returned: [], truncated: null };
  if (cursor === null) return { ...nothing, replay: false };
  if (before.length === 0) return { ...nothing, replay: true };
  await follower.stop();
  const { events, answered, truncated } =
    mode === "poll"
      ? await replayByPoll(ctx, cursor, before)
      : await replayByWebhook(ctx, cursor, before);
  const back = new Set(events.map(({ id }) => id));
  return {
    mode,
    replay: true,
    answered,
    returned: before.map(({ id }) => back.has(id)),
    truncated,
  };
}

function gradeLeg(limit: number, leg: ReplayLeg): RuleGrade {
  const method = METHOD_OF[leg.mode];
  const { returned } = leg;
  if (!leg.replay) {
    return {
      verdict: "not-applicable",
      message: `${method} gives no cursor, so this event type has no replay`,
    };
  }
  if (!leg.answered || returned.length === 0) {
    return {
      verdict: "could-not-run",
      message: leg.answered
        ? `no event arrived to replay with ${method}`
        : `${method} did not finish a replay`,
    };
  }
  const missing = returned.filter((came) => !came).length;
  if (missing === 0) {
    return returned.length <= limit
      ? {
          verdict: "could-not-run",
          message: `only ${returned.length} events arrived with ${method}, and it takes ${limit + 1} to go past a limit of ${limit}`,
        }
      : {
          verdict: "not-applicable",
          message: `${method} returned every event after the old cursor (${returned.length}), so it used no limit of ${limit}`,
        };
  }
  // A limit leaves out the oldest events and nothing after them.
  if (returned.slice(missing).includes(false)) {
    return {
      verdict: "could-not-run",
      message: `${method} left out events, but not the oldest ones, so that is not a replay limit`,
    };
  }
  const left = `${method} left out the ${missing} oldest of ${returned.length} events`;
  return leg.truncated === true
    ? { verdict: "passed", message: `${left} and said truncated: true` }
    : {
        verdict: "failed",
        message: `${left}, but ${leg.truncated === null ? "sent no truncated" : "said truncated: false"}`,
      };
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
    await gatherPast(ctx, followers, limit);
    return {
      ...setup,
      legs: await Promise.all(
        starts.map(({ mode, follower }) =>
          follower
            ? replayAfter(ctx, follower)
            : {
                mode,
                replay: true,
                answered: false,
                returned: [],
                truncated: null,
              }
        )
      ),
    };
  },

  grade({ limit, trigger, legs }) {
    if (limit === null) {
      return {
        verdict: "not-applicable",
        message:
          "no replay limit was given: say how many missed events the server sends at most",
      };
    }
    if (!trigger) {
      return {
        verdict: "not-applicable",
        message: `no trigger was picked, and it takes ${limit + 1} new events to go past a limit of ${limit}`,
      };
    }
    return combineGrades(legs.map((leg) => gradeLeg(limit, leg)));
  },
};
