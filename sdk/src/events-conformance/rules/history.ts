/**
 * Events seen before a check makes its real request, so that a replay can be
 * told from a fresh start.
 */
import type { RuleContext } from "./types.js";
import {
  isKind,
  openStream,
  polledEvents,
  streamedEvents,
  type SeenEvent,
} from "./reading.js";

/** The bounds put on a server's `nextPollMs`, so one page cannot eat the wait. */
const MIN_POLL_MS = 50;
const DEFAULT_POLL_MS = 1_000;

export interface EventHistory {
  /** Where the events start, or null when the event type has no replay. */
  cursor: string | null;
  /** The events published after `cursor`, oldest first. */
  events: SeenEvent[];
}

async function polledHistory(
  ctx: RuleContext,
  count: number
): Promise<EventHistory | undefined> {
  const start = await ctx.request("events/poll", {
    ...ctx.target,
    cursor: null,
  });
  if (!start.ok) return undefined;
  const { cursor } = start.result;
  if (typeof cursor !== "string") return { cursor: null, events: [] };
  const events: SeenEvent[] = [];
  let next = cursor;
  let page = start.result;
  while (events.length < count && !ctx.signal.aborted) {
    const before = events.length;
    const deadline = Date.now() + ctx.eventWaitMs;
    await ctx.trigger();
    while (events.length === before) {
      const left = deadline - Date.now();
      if (left <= 0 || ctx.signal.aborted) return { cursor, events };
      const asked =
        typeof page.nextPollMs === "number" ? page.nextPollMs : DEFAULT_POLL_MS;
      await ctx.sleep(Math.min(left, Math.max(MIN_POLL_MS, asked)));
      const reply = await ctx.request("events/poll", {
        ...ctx.target,
        cursor: next,
      });
      if (!reply.ok) return { cursor, events };
      page = reply.result;
      if (typeof page.cursor === "string") next = page.cursor;
      const known = new Set(events.map(({ id }) => id));
      events.push(...polledEvents(page).filter(({ id }) => !known.has(id)));
    }
  }
  return { cursor, events };
}

async function streamedHistory(
  ctx: RuleContext,
  count: number
): Promise<EventHistory | undefined> {
  const { stream, active } = await openStream(ctx, {
    ...ctx.target,
    cursor: null,
  });
  if (!active) return undefined;
  const { cursor } = active.params;
  if (typeof cursor !== "string") {
    await stream.close();
    return { cursor: null, events: [] };
  }
  while (streamedEvents(stream).length < count && !ctx.signal.aborted) {
    const from = stream.messages.length;
    await ctx.trigger();
    if (!(await stream.waitFor(isKind("event"), ctx.eventWaitMs, from))) break;
  }
  const events = streamedEvents(stream);
  await stream.close();
  return { cursor, events };
}

/**
 * Take a cursor for "now" and watch until `count` events have followed it, or
 * until none arrives in time. Undefined when the server refused to start.
 */
export function readHistory(
  ctx: RuleContext,
  mode: "poll" | "push",
  count: number
): Promise<EventHistory | undefined> {
  return mode === "poll"
    ? polledHistory(ctx, count)
    : streamedHistory(ctx, count);
}
