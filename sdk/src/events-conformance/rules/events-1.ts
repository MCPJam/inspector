/**
 * events-1: "Purely additive changes MUST NOT terminate subscriptions."
 * Lean model: `sdk/verification/Conformance/Events1.lean`.
 */
import {
  checkRun,
  isKind,
  isRecord,
  openStream,
  readEventTypes,
  streamedEvents,
} from "./reading.js";
import { descriptorChange, type SchemaChange } from "./schema-change.js";
import {
  RuleCouldNotRun,
  type EventsRuleCheck,
  type RuleContext,
  type RuleStreamMessage,
} from "./types.js";

export interface Events1Observation {
  /** The stream was confirmed with `notifications/events/active`. */
  opened: boolean;
  change: SchemaChange;
  /** What the stream did after the change. */
  after:
    | { kind: "event" }
    | { kind: "terminated"; code: number | null }
    | { kind: "nothing" };
}

/** Terminations that name a cause other than a schema change. */
const OTHER_CAUSES: ReadonlyMap<number | null, string> = new Map([
  [-32023, "the event type was removed"],
  [-32024, "access was revoked"],
]);

const LIST_AGAIN_MS = 500;
/** No schema change during this window means there is no change to test. */
const SCHEMA_WATCH_MS = 5_000;
/** How long a termination may trail the next event and still be seen. */
const SETTLE_MS = 500;

function terminationCode(message: RuleStreamMessage): number | null {
  const { error } = message.params;
  return isRecord(error) && typeof error.code === "number" ? error.code : null;
}

/** The type's descriptor now: undefined when it is gone, null when unreadable. */
async function readDescriptor(ctx: RuleContext) {
  const { eventTypes, unfinished } = await readEventTypes((params) =>
    ctx.request("events/list", params)
  );
  const type = eventTypes.find(({ name }) => name === ctx.target.name);
  return type?.descriptor ?? (unfinished ? null : undefined);
}

export const events1: EventsRuleCheck<Events1Observation> = {
  id: "events-1",
  title: "Subscriptions Survive New Optional Fields",
  description:
    "Adding an optional field to an event type must not end an existing subscription. The check waits for the field to appear and then for the next event.",
  specLines: "205",
  modes: ["push"],
  usesTrigger: true,

  async observe(ctx) {
    const before = await readDescriptor(ctx);
    if (!before) {
      throw new RuleCouldNotRun("events/list no longer names the event type");
    }
    const { stream, active } = await openStream(ctx, {
      ...ctx.target,
      cursor: null,
    });
    if (!active) {
      return { opened: false, change: "none", after: { kind: "nothing" } };
    }
    const terminated = () => stream.messages.find(isKind("terminated"));

    // The run's trigger may be what makes the server change the type.
    await ctx.trigger();
    const deadline = Date.now() + SCHEMA_WATCH_MS;
    let change: SchemaChange = "none";
    for (;;) {
      // Read before listing, so a termination is judged by a later list.
      checkRun(ctx);
      const over =
        terminated() !== undefined || !!stream.end || Date.now() >= deadline;
      const now = await readDescriptor(ctx);
      if (now !== null) {
        change = now ? descriptorChange(before, now) : "other";
      } else if (over) {
        throw new RuleCouldNotRun("events/list failed while the check watched");
      }
      if (change !== "none" || over) break;
      const waitMs = Math.min(LIST_AGAIN_MS, deadline - Date.now());
      await stream.waitFor(isKind("terminated"), waitMs);
    }
    const beforeChange = new Set(
      streamedEvents(ctx, stream).map(({ id }) => id)
    );
    const from = stream.messages.length;
    const isNewEvent = (message: RuleStreamMessage) =>
      isKind("event")(message) &&
      (typeof message.params.eventId !== "string" ||
        (!beforeChange.has(message.params.eventId) &&
          ctx.claimEvent?.(message.params.eventId) !== false));
    if (change === "additive" && !terminated()) {
      await ctx.trigger();
      const next = await stream.waitFor(
        (message) => isNewEvent(message) || isKind("terminated")(message),
        ctx.eventWaitMs,
        from
      );
      if (next) await stream.waitFor(isKind("terminated"), SETTLE_MS);
    }
    checkRun(ctx);
    const ended = terminated();
    if (ended) {
      const code = terminationCode(ended);
      return { opened: true, change, after: { kind: "terminated", code } };
    }
    const event = stream.messages.slice(from).some(isNewEvent);
    return {
      opened: true,
      change,
      after: { kind: event ? "event" : "nothing" },
    };
  },

  grade({ opened, change, after }) {
    if (!opened) {
      return { verdict: "could-not-run", message: "the stream never opened" };
    }
    if (change !== "additive") {
      return {
        verdict: "not-applicable",
        message:
          change === "none"
            ? "the event type did not change while the check watched"
            : "the event type changed in more ways than gaining an optional field",
      };
    }
    if (after.kind === "event") {
      return {
        verdict: "passed",
        message:
          "the event type gained an optional field and the stream delivered the next event",
      };
    }
    if (after.kind === "nothing") {
      return {
        verdict: "could-not-run",
        message:
          "the event type gained an optional field, but no event arrived after that",
      };
    }
    const cause = OTHER_CAUSES.get(after.code);
    return cause
      ? {
          verdict: "could-not-run",
          message: `the stream was terminated because ${cause}, not because of the new field`,
        }
      : {
          verdict: "failed",
          message: `the event type only gained an optional field, but the server sent notifications/events/terminated${after.code === null ? "" : ` with ${after.code}`}`,
        };
  },
};
