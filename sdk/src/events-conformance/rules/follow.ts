/**
 * Watching an event type from a cursor, in any delivery mode: from "now" until
 * a wanted number of events has followed it, or again from an old cursor.
 */
import type { DeliveryMode } from "../../events/profiles.js";
import { subscribeWith } from "./cursor-probe.js";
import {
  openStream,
  polledEvents,
  streamedEvents,
  type SeenEvent,
} from "./reading.js";
import type { RuleContext, RuleReply } from "./types.js";

/** The bounds put on a server's `nextPollMs`, so one page cannot eat the wait. */
const MIN_POLL_MS = 50;
const DEFAULT_POLL_MS = 1_000;
/** How often a stream or the in-memory receiver is read again. */
const LOOK_AGAIN_MS = 50;
/** Triggers fired, and time spent on them, before looking again. */
const TRIGGERS_AT_ONCE = 25;
const FIRE_FOR_MS = 10_000;
/** Triggers fired for each wanted event, at most. */
const TRIGGERS_PER_EVENT = 2;

export interface Follower {
  /** The cursor it got at the start, or null when there is no replay. */
  cursor: string | null;
  /** The events that followed so far, oldest first. */
  events(): SeenEvent[];
  /** `truncated` as sent, or null when it is not there. */
  truncated(): boolean | null;
  /** The server says there is nothing more for now. Only a poll can tell. */
  drained(): boolean;
  /** Webhook only: the server is done with every event up to now. */
  settled?(): Promise<boolean>;
  /** How long to wait before the next `look`, in ms. */
  waitMs(): number;
  look(): Promise<void>;
  stop(): Promise<void>;
}

const cursorOf = (value: unknown) => (typeof value === "string" ? value : null);
const flagOf = (value: unknown) => (typeof value === "boolean" ? value : null);
const cursorIn = (reply: RuleReply) =>
  reply.ok ? cursorOf(reply.result.cursor) : null;

async function followByPoll(
  ctx: RuleContext,
  from: string | null
): Promise<Follower | undefined> {
  const seen = new Map<string, SeenEvent>();
  const truncated: unknown[] = [];
  let next = from;
  const read = async () => {
    const params = { ...ctx.target, cursor: next };
    const reply = await ctx.request("events/poll", params);
    if (!reply.ok) return undefined;
    next = cursorOf(reply.result.cursor) ?? next;
    truncated.push(reply.result.truncated);
    for (const event of polledEvents(reply.result)) {
      if (!seen.has(event.id)) seen.set(event.id, event);
    }
    return reply.result;
  };
  let page = await read();
  if (!page) return undefined;
  // What a start from now returns did not follow its cursor.
  if (from === null) seen.clear();
  const drained = () => page?.hasMore !== true || !cursorOf(page.cursor);
  return {
    cursor: next,
    events: () => [...seen.values()],
    // A later `true` still tells the client about the gap.
    truncated: () => truncated.includes(true) || flagOf(truncated[0]),
    drained,
    waitMs() {
      const asked = page?.nextPollMs;
      const ms = typeof asked === "number" ? asked : DEFAULT_POLL_MS;
      return drained() ? Math.max(MIN_POLL_MS, ms) : MIN_POLL_MS;
    },
    async look() {
      page = (await read()) ?? page;
    },
    async stop() {},
  };
}

async function followByPush(
  ctx: RuleContext,
  from: string | null
): Promise<Follower | undefined> {
  const params = { ...ctx.target, cursor: from };
  const { stream, active } = await openStream(ctx, params);
  if (!active) return undefined;
  return {
    cursor: cursorOf(active.params.cursor),
    events: () => streamedEvents(stream),
    truncated: () => flagOf(active.params.truncated),
    drained: () => false,
    waitMs: () => LOOK_AGAIN_MS,
    async look() {},
    stop: () => stream.close(),
  };
}

async function followByWebhook(
  ctx: RuleContext,
  from: string | null
): Promise<Follower | undefined> {
  const subscription = await subscribeWith(ctx, { cursor: from });
  if (!subscription.reply.ok) return undefined;
  const { cursor, truncated } = subscription.reply.result;
  let events: SeenEvent[] = [];
  const look = async () => {
    // POSTs can overtake each other, so arrival order is only the tie-break.
    events = (await subscription.events()).sort((a, b) => a.at - b.at || 0);
  };
  return {
    cursor: cursorOf(cursor),
    events: () => events,
    truncated: () => flagOf(truncated),
    drained: () => false,
    async settled() {
      if (truncated === true) return events.length > 0;
      // A lost POST may come again after minutes. A URL from now is past every
      // old event: once this one has the same cursor, none is on its way.
      const now = await subscribeWith(ctx, { cursor: null });
      const here = cursorIn(await subscription.refresh());
      const there = cursorIn(await now.refresh());
      await look();
      return events.length > 0 && here !== null && here === there;
    },
    waitMs: () => receiverPollMs(ctx),
    look,
    stop: subscription.stop,
  };
}

export function receiverPollMs(ctx: RuleContext): number {
  return ctx.receiver?.observationPollIntervalMs ?? LOOK_AGAIN_MS;
}

const FOLLOW = {
  poll: followByPoll,
  push: followByPush,
  webhook: followByWebhook,
};

/** Watch from a cursor, or from now. Undefined when the server refused. */
export function follow(
  ctx: RuleContext,
  mode: DeliveryMode,
  from: string | null = null
): Promise<Follower | undefined> {
  return FOLLOW[mode](ctx, from);
}

/** Look until it is `done`, or `progress` has not grown for `eventWaitMs`. */
export async function catchUp(
  ctx: RuleContext,
  follower: Follower,
  done: () => boolean,
  progress = () => follower.events().length
): Promise<void> {
  let deadline = Date.now() + ctx.eventWaitMs;
  while (!done() && !ctx.signal.aborted) {
    const left = deadline - Date.now();
    if (left <= 0) return;
    await ctx.sleep(Math.min(left, follower.waitMs()));
    const had = progress();
    await follower.look();
    if (progress() > had) deadline = Date.now() + ctx.eventWaitMs;
  }
}

/**
 * Fire the run's trigger until every follower has seen `wanted` events. Events
 * are counted, not triggers: a trigger may publish none, or several. A follower
 * that saw nothing new after a round is given up on.
 */
export async function gather(
  ctx: RuleContext,
  followers: readonly Follower[],
  wanted: number
): Promise<void> {
  let triggersLeft = wanted * TRIGGERS_PER_EVENT;
  let behind = [...followers];
  while (behind.length > 0 && triggersLeft > 0 && !ctx.signal.aborted) {
    const had = new Map(behind.map((one) => [one, one.events().length]));
    // All of them at once could run into a replay limit while still watching.
    const round = Math.min(
      wanted - Math.min(...had.values()),
      Math.max(1, wanted - 1),
      TRIGGERS_AT_ONCE,
      triggersLeft
    );
    const lookBy = Date.now() + FIRE_FOR_MS;
    let fired = 0;
    while (fired < round && Date.now() < lookBy && !ctx.signal.aborted) {
      await ctx.trigger();
      fired += 1;
    }
    triggersLeft -= fired;
    await Promise.all(
      followers.map((one) => {
        const from = had.get(one);
        // One that is done still looks, which keeps its subscription alive.
        if (from === undefined) return one.look();
        const enough = Math.min(wanted, from + fired);
        return catchUp(ctx, one, () => one.events().length >= enough);
      })
    );
    behind = behind.filter((one) => {
      const count = one.events().length;
      return count > had.get(one)! && count < wanted;
    });
  }
}
