/** Reading helpers the rule checks share. Pure, or built only on `RuleContext`. */
import type { DeliveryMode } from "../../events/profiles.js";
import type { Callback } from "./webhook-probe.js";
import type { ReceiverObservation } from "../receiver.js";
import { RuleCouldNotRun } from "./types.js";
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

/** A shortened observation is never evidence of silence. */
export function checkRun(ctx: RuleContext): void {
  ctx.signal.throwIfAborted();
  if (ctx.eventWaitMs <= 0) throw new RuleCouldNotRun("Run timed out.");
}

/** Read until evidence arrives or a rule's observation window is complete. */
export async function readUntil<T>(
  ctx: RuleContext,
  read: () => Promise<T>,
  enough: (value: T) => boolean,
  timeoutMs: number,
  everyMs = ctx.receiver?.observationPollIntervalMs ?? LOOK_AGAIN_MS
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    checkRun(ctx);
    // A slow receiver can return an early snapshot after the window ends.
    const finalRead = Date.now() >= deadline;
    const value = await read();
    checkRun(ctx);
    if (enough(value) || finalRead) return value;
    const left = deadline - Date.now();
    if (left <= 0) continue;
    // A hosted receiver may poll every 500 ms. Leave time for one last read.
    const next =
      ctx.eventWaitMs < 2 * everyMs
        ? Math.min(LOOK_AGAIN_MS, everyMs)
        : everyMs;
    await ctx.sleep(Math.min(next, left, ctx.eventWaitMs));
  }
}

/** Keep challenges and retries, excluding deliveries from earlier checks. */
export async function observationsFor(
  ctx: RuleContext,
  { slotId, lease }: Callback
): Promise<ReceiverObservation[]> {
  lease?.check();
  const seen = (await ctx.receiver?.getObservations(slotId)) ?? [];
  return seen.filter(
    ({ bodyKind, eventId }) =>
      bodyKind !== "event" || !eventId || ctx.claimEvent?.(eventId) !== false
  );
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
export function seenEvents(
  ctx: RuleContext,
  values: readonly unknown[]
): SeenEvent[] {
  const seen = new Map<string, SeenEvent>();
  for (const value of values) {
    if (!isRecord(value) || typeof value.eventId !== "string") continue;
    if (ctx.claimEvent?.(value.eventId) === false) continue;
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
export function polledEvents(
  ctx: RuleContext,
  result: Record<string, unknown>
): SeenEvent[] {
  return seenEvents(ctx, Array.isArray(result.events) ? result.events : []);
}

/** The events a stream has delivered so far. */
export function streamedEvents(
  ctx: RuleContext,
  stream: RuleStream
): SeenEvent[] {
  return seenEvents(
    ctx,
    stream.messages.filter(isKind("event")).map((message) => message.params)
  );
}

/** Open a stream and wait until the server confirms or refuses it. */
export async function openStream(
  ctx: RuleContext,
  params: Record<string, unknown>
): Promise<{ stream: RuleStream; active: RuleStreamMessage | undefined }> {
  const stream = ctx.openStream(params);
  const active = await stream.waitFor(isKind("active"), ctx.eventWaitMs);
  checkRun(ctx);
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
