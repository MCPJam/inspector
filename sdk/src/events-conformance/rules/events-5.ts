/**
 * events-5: "Servers MAY also apply their own replay ceiling [...] and MUST
 * signal it with `truncated: true` when they do." Lean model:
 * `sdk/verification/Conformance/Events5.lean`.
 */
import { readHistory, type EventHistory } from "./history.js";
import {
  combineGrades,
  isKind,
  METHOD_OF,
  openStream,
  polledEvents,
  streamedEvents,
  type SeenEvent,
} from "./reading.js";
import type { EventsRuleCheck, RuleContext, RuleGrade } from "./types.js";

export interface ReplayLeg {
  mode: "poll" | "push";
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
  legs: ReplayLeg[];
}

/** Enough events to go past a limit of one or two. */
const EVENTS_TO_REPLAY = 3;
const MAX_REPLAY_PAGES = 20;

interface Replay {
  events: SeenEvent[];
  answered: boolean;
  truncated: boolean | null;
}

/** `truncated` as sent; a later `true` still tells the client about the gap. */
function readTruncated(values: readonly unknown[]): boolean | null {
  if (values.includes(true)) return true;
  return typeof values[0] === "boolean" ? values[0] : null;
}

async function replayByPoll(
  ctx: RuleContext,
  from: string,
  newest: string
): Promise<Replay> {
  const events: SeenEvent[] = [];
  const truncated: unknown[] = [];
  let cursor = from;
  let answered = false;
  for (let page = 0; page < MAX_REPLAY_PAGES && !answered; page += 1) {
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

async function replayByStream(
  ctx: RuleContext,
  cursor: string,
  before: readonly SeenEvent[]
): Promise<Replay> {
  const { stream, active } = await openStream(ctx, { ...ctx.target, cursor });
  if (!active) return { events: [], answered: false, truncated: null };
  // A stream keeps its order, so the newest event seen before, or any event
  // not seen before, means the replay is over.
  const older = new Set(before.slice(0, -1).map(({ id }) => id));
  await ctx.trigger();
  const last = await stream.waitFor(
    (message) =>
      isKind("event")(message) && !older.has(String(message.params.eventId)),
    ctx.eventWaitMs
  );
  const result: Replay = {
    events: streamedEvents(stream),
    answered: last !== undefined,
    truncated: readTruncated(
      stream.messages
        .filter(isKind("active"))
        .map((message) => message.params.truncated)
    ),
  };
  await stream.close();
  return result;
}

async function replayIn(
  ctx: RuleContext,
  mode: ReplayLeg["mode"]
): Promise<ReplayLeg> {
  const nothing = { mode, returned: [], truncated: null };
  const history: EventHistory | undefined = await readHistory(
    ctx,
    mode,
    EVENTS_TO_REPLAY
  );
  if (!history) return { ...nothing, replay: true, answered: false };
  if (history.cursor === null)
    return { ...nothing, replay: false, answered: true };
  const newest = history.events.at(-1);
  if (!newest) return { ...nothing, replay: true, answered: true };
  const { events, answered, truncated } =
    mode === "poll"
      ? await replayByPoll(ctx, history.cursor, newest.id)
      : await replayByStream(ctx, history.cursor, history.events);
  const back = new Set(events.map(({ id }) => id));
  return {
    mode,
    replay: true,
    answered,
    returned: history.events.map(({ id }) => back.has(id)),
    truncated,
  };
}

function gradeLeg(leg: ReplayLeg): RuleGrade {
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
    return {
      verdict: "not-applicable",
      message: `${method} returned every event after the old cursor, so no limit was used`,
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
  title: "A replay limit is reported with truncated: true",
  specLines: "688",
  modes: ["poll", "push"],
  usesTrigger: true,

  async observe(ctx) {
    const modes = (["poll", "push"] as const).filter((mode) =>
      ctx.modes.includes(mode)
    );
    return {
      legs: await Promise.all(modes.map((mode) => replayIn(ctx, mode))),
    };
  },

  grade: ({ legs }) => combineGrades(legs.map(gradeLeg)),
};
