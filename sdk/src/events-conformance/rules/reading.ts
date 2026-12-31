/** Reading helpers the rule checks share. Pure, or built only on `RuleContext`. */
import type { DeliveryMode } from "../../events/profiles.js";
import type {
  RuleContext,
  RuleEventType,
  RuleGrade,
  RuleReply,
  RuleStream,
  RuleStreamMessage,
  RuleVerdict,
} from "./types.js";

/** `events/list` is read page by page; a server that never ends it stops here. */
export const MAX_LIST_PAGES = 20;
/** How often {@link readUntil} reads again, unless the receiver says so. */
const LOOK_AGAIN_MS = 50;
/** How long a server gets to confirm a stream. */
const OPEN_WAIT_MS = 10_000;

export const METHOD_OF: Record<
  DeliveryMode,
  "events/poll" | "events/stream" | "events/subscribe"
> = {
  poll: "events/poll",
  push: "events/stream",
  webhook: "events/subscribe",
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a stream message is `notifications/events/<kind>`. */
export function isKind(kind: string) {
  return (message: RuleStreamMessage) =>
    message.method === `notifications/events/${kind}`;
}

/** The event types `events/list` offers, as far as it could be read. */
export async function readEventTypes(
  list: (params: Record<string, unknown>) => Promise<RuleReply>
): Promise<{
  eventTypes: RuleEventType[];
  /** There was more to read, so a type that is not here may still be offered. */
  unfinished: boolean;
  /** The page that was refused. */
  refused?: RuleReply & { ok: false };
}> {
  const eventTypes: RuleEventType[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const reply = await list(cursor === undefined ? {} : { cursor });
    if (!reply.ok) return { eventTypes, unfinished: true, refused: reply };
    const { events, nextCursor } = reply.result;
    for (const descriptor of Array.isArray(events) ? events : []) {
      if (!isRecord(descriptor) || typeof descriptor.name !== "string")
        continue;
      const delivery = Array.isArray(descriptor.delivery)
        ? descriptor.delivery.filter((mode) => typeof mode === "string")
        : [];
      eventTypes.push({ name: descriptor.name, delivery, descriptor });
    }
    if (typeof nextCursor !== "string") {
      return { eventTypes, unfinished: false };
    }
    cursor = nextCursor;
  }
  return { eventTypes, unfinished: true };
}

/** Read again and again until `enough`, and return what was read last. */
export async function readUntil<T>(
  ctx: RuleContext,
  read: () => Promise<T>,
  enough: (value: T) => boolean,
  timeoutMs: number,
  everyMs = ctx.receiver?.observationPollIntervalMs ?? LOOK_AGAIN_MS
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!enough(value) && Date.now() < deadline && !ctx.signal.aborted) {
    await ctx.sleep(everyMs);
    value = await read();
  }
  return value;
}

/** The arguments the event type's `inputSchema` says a request must carry. */
export function requiredArguments(type: RuleEventType): string[] {
  const schema = type.descriptor.inputSchema;
  const required = isRecord(schema) ? schema.required : undefined;
  return Array.isArray(required)
    ? required.filter((field): field is string => typeof field === "string")
    : [];
}

/** An event type with no required argument is the one a check can use unasked. */
export function needsNoArguments(type: RuleEventType): boolean {
  return requiredArguments(type).length === 0;
}

/** An event occurrence, as far as the checks compare them. */
export interface SeenEvent {
  id: string;
  /** Its `timestamp` in ms, or NaN when that is not a date. */
  at: number;
}

/** The occurrences in a list of events or event params, without repeats. */
export function seenEvents(values: readonly unknown[]): SeenEvent[] {
  const seen = new Map<string, SeenEvent>();
  for (const value of values) {
    if (!isRecord(value) || typeof value.eventId !== "string") continue;
    seen.set(value.eventId, {
      id: value.eventId,
      at:
        typeof value.timestamp === "string"
          ? Date.parse(value.timestamp)
          : Number.NaN,
    });
  }
  return [...seen.values()];
}

/** The events of a poll result. */
export function polledEvents(result: Record<string, unknown>): SeenEvent[] {
  return seenEvents(Array.isArray(result.events) ? result.events : []);
}

/** The events a stream has delivered so far. */
export function streamedEvents(stream: RuleStream): SeenEvent[] {
  return seenEvents(
    stream.messages.filter(isKind("event")).map((message) => message.params)
  );
}

/** Open a stream and wait until the server confirms or refuses it. */
export async function openStream(
  ctx: RuleContext,
  params: Record<string, unknown>
): Promise<{ stream: RuleStream; active: RuleStreamMessage | undefined }> {
  const stream = ctx.openStream(params);
  const active = await stream.waitFor(isKind("active"), OPEN_WAIT_MS);
  return { stream, active };
}

/**
 * One verdict for a rule read in several delivery modes. The Lean model is
 * `Verdict.combine` in `sdk/verification/Conformance/Verdict.lean`.
 */
export function combineGrades(grades: readonly RuleGrade[]): RuleGrade {
  const order: RuleVerdict[] = ["failed", "passed", "not-applicable"];
  const verdict =
    order.find((v) => grades.some((grade) => grade.verdict === v)) ??
    "could-not-run";
  const deciding = grades.filter((grade) => grade.verdict === verdict);
  return {
    verdict,
    message:
      deciding.map((grade) => grade.message).join("; ") ||
      "no delivery mode could be tried",
  };
}
