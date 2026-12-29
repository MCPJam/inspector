/**
 * Watching an event type from a cursor for "now" until a wanted number of
 * events has followed it, by poll and by webhook at the same time.
 */
import { subscribe } from "./cursor-probe.js";
import { polledEvents, type SeenEvent } from "./reading.js";
import type { RuleContext } from "./types.js";

/** The bounds put on a server's `nextPollMs`, so one page cannot eat the wait. */
const MIN_POLL_MS = 50;
const DEFAULT_POLL_MS = 1_000;
/** How often the in-memory receiver is read again. */
const LOOK_AGAIN_MS = 50;
/** Triggers fired before looking again. */
const TRIGGERS_AT_ONCE = 25;
/** Triggers fired for each wanted event, at most. */
const TRIGGERS_PER_EVENT = 2;

export interface Follower {
  mode: "poll" | "webhook";
  /** Where it started, or null when the event type has no replay. */
  cursor: string | null;
  /** The events that followed `cursor` so far, oldest first. */
  events(): readonly SeenEvent[];
  /** How long to wait before the next `look`, in ms. */
  waitMs(): number;
  look(): Promise<void>;
  stop(): Promise<void>;
}

/** Undefined when the server refused to start. */
async function followByPoll(ctx: RuleContext): Promise<Follower | undefined> {
  const start = await ctx.request("events/poll", {
    ...ctx.target,
    cursor: null,
  });
  if (!start.ok) return undefined;
  const cursor =
    typeof start.result.cursor === "string" ? start.result.cursor : null;
  const seen = new Map<string, SeenEvent>();
  let page = start.result;
  let next = cursor;
  return {
    mode: "poll",
    cursor,
    events: () => [...seen.values()],
    waitMs() {
      if (page.hasMore === true) return 0;
      const asked =
        typeof page.nextPollMs === "number" ? page.nextPollMs : DEFAULT_POLL_MS;
      return Math.max(MIN_POLL_MS, asked);
    },
    async look() {
      const reply = await ctx.request("events/poll", {
        ...ctx.target,
        cursor: next,
      });
      if (!reply.ok) return;
      page = reply.result;
      if (typeof page.cursor === "string") next = page.cursor;
      for (const event of polledEvents(page)) {
        if (!seen.has(event.id)) seen.set(event.id, event);
      }
    },
    async stop() {},
  };
}

/** Undefined when the server refused to start. */
async function followByWebhook(
  ctx: RuleContext
): Promise<Follower | undefined> {
  const subscription = await subscribe(ctx, { cursor: null });
  if (!subscription?.reply.ok) return undefined;
  const { cursor } = subscription.reply.result;
  let events: SeenEvent[] = [];
  return {
    mode: "webhook",
    cursor: typeof cursor === "string" ? cursor : null,
    events: () => events,
    waitMs: () => receiverPollMs(ctx),
    async look() {
      // POSTs can overtake each other, so arrival order is only the tie-break.
      events = (await subscription.events()).sort((a, b) => a.at - b.at || 0);
    },
    stop: subscription.stop,
  };
}

export function receiverPollMs(ctx: RuleContext): number {
  return ctx.receiver?.observationPollIntervalMs ?? LOOK_AGAIN_MS;
}

export function follow(
  ctx: RuleContext,
  mode: Follower["mode"]
): Promise<Follower | undefined> {
  return mode === "poll" ? followByPoll(ctx) : followByWebhook(ctx);
}

/** Look until `count` events are there, or none has come for `eventWaitMs`. */
async function catchUp(
  ctx: RuleContext,
  follower: Follower,
  count: number
): Promise<void> {
  let deadline = Date.now() + ctx.eventWaitMs;
  while (follower.events().length < count && !ctx.signal.aborted) {
    const left = deadline - Date.now();
    if (left <= 0) return;
    await ctx.sleep(Math.min(left, follower.waitMs()));
    const had = follower.events().length;
    await follower.look();
    if (follower.events().length > had) {
      deadline = Date.now() + ctx.eventWaitMs;
    }
  }
}

/**
 * Fire the run's trigger until every follower has seen more than `limit`
 * events. Events are counted, not triggers: a trigger may publish none, or
 * several. A follower that saw nothing new after a round is given up on.
 */
export async function gatherPast(
  ctx: RuleContext,
  followers: readonly Follower[],
  limit: number
): Promise<void> {
  const wanted = limit + 1;
  let triggersLeft = wanted * TRIGGERS_PER_EVENT;
  let behind = [...followers];
  while (behind.length > 0 && triggersLeft > 0 && !ctx.signal.aborted) {
    const had = new Map(behind.map((one) => [one, one.events().length]));
    // More than `limit` at once could run into the limit while still watching.
    const round = Math.min(
      wanted - Math.min(...had.values()),
      limit,
      TRIGGERS_AT_ONCE,
      triggersLeft
    );
    triggersLeft -= round;
    for (let fired = 0; fired < round && !ctx.signal.aborted; fired += 1) {
      await ctx.trigger();
    }
    await Promise.all(
      behind.map((one) =>
        catchUp(ctx, one, Math.min(wanted, had.get(one)! + round))
      )
    );
    behind = behind.filter((one) => {
      const count = one.events().length;
      return count > had.get(one)! && count < wanted;
    });
  }
}
