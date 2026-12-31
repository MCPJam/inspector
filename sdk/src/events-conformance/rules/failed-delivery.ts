/**
 * What the checks of failed deliveries share: a subscription whose endpoint
 * answers events with an error, and the deliveries that reach it. The Lean
 * model is `sdk/verification/Conformance/EventsFailedDelivery.lean`.
 */
import type { ReceiveResult } from "../../events/memory-inbox.js";
import type { ReceiverAnswerScope, ReceiverObservation } from "../receiver.js";
import { observationsFor, readUntil } from "./reading.js";
import { RuleCouldNotRun, type RuleContext, type RuleGrade } from "./types.js";
import {
  controlProblem,
  openCallback,
  probeReply,
  requireAnswer,
  subscribe,
  type Callback,
} from "./webhook-probe.js";

/** Observe retries only once the first attempt has reached the endpoint. */
export const RETRY_WATCH_MS = 15_000;
/** Time for what the server already sent, or was about to send, to arrive. */
export const SETTLE_MS = 500;
/** Longer than any of these checks takes, so no subscription expires in one. */
const TTL_MS = 10 * 60_000;

export interface FailingEndpoint {
  callback: Callback;
  /** The status its answer to the first event must have. */
  status: number;
  /** The answer to `events/subscribe`. */
  subscribed: Record<string, unknown>;
}

/** Subscribe an endpoint that answers events in `scope` with `answer`. */
export async function subscribeFailing(
  ctx: RuleContext,
  answer: ReceiveResult,
  scope: ReceiverAnswerScope,
  ownCallback?: Callback
): Promise<FailingEndpoint> {
  const callback = ownCallback ?? (await openCallback(ctx));
  if (!ctx.receiver?.answerEvents) {
    throw new RuleCouldNotRun(
      "this check answers a delivery with an error, and the run's webhook receiver can only accept deliveries"
    );
  }
  // Before the subscription, so that the very first delivery gets the answer.
  await ctx.receiver.answerEvents(callback.slotId, answer, scope);
  const reply = await subscribe(ctx, callback, {
    rest: { cursor: null, ttlMs: TTL_MS },
  });
  if (!reply.ok) {
    const problem = controlProblem(probeReply(reply));
    throw new RuleCouldNotRun(problem?.message ?? reply.message);
  }
  return { callback, status: answer.status, subscribed: reply.result };
}

/** The events POSTed to this endpoint so far. */
export async function deliveriesAt(
  ctx: RuleContext,
  { callback }: Pick<FailingEndpoint, "callback">
): Promise<ReceiverObservation[]> {
  const seen = await observationsFor(ctx, callback.slotId);
  return seen.filter(({ bodyKind }) => bodyKind === "event");
}

/** The events POSTed to this endpoint, once `enough`, or what came in time. */
export function deliveriesWhen(
  ctx: RuleContext,
  endpoint: Pick<FailingEndpoint, "callback">,
  enough: (events: readonly ReceiverObservation[]) => boolean,
  timeoutMs: number
): Promise<ReceiverObservation[]> {
  return readUntil(ctx, () => deliveriesAt(ctx, endpoint), enough, timeoutMs);
}

/** Make the server publish an event, and return the first one that arrives. */
export async function firstDelivery(
  ctx: RuleContext,
  endpoint: FailingEndpoint
): Promise<ReceiverObservation> {
  await ctx.trigger();
  const [first] = await deliveriesWhen(
    ctx,
    endpoint,
    (events) => events.length > 0,
    ctx.eventWaitMs
  );
  if (!first) {
    throw new RuleCouldNotRun(
      "no event was delivered before the run ended"
    );
  }
  requireAnswer(ctx, "an event", first, endpoint.status);
  return first;
}

/** Two POSTs of one event, even when a server gives each its own `webhook-id`. */
export function isSameEvent(
  a: ReceiverObservation,
  b: ReceiverObservation
): boolean {
  const sameId = a.webhookId !== undefined && a.webhookId === b.webhookId;
  if (a.eventId === undefined && b.eventId === undefined) return sameId;
  return (
    a.eventId === b.eventId &&
    (sameId ||
      (a.eventTimestamp !== undefined && a.eventTimestamp === b.eventTimestamp))
  );
}

/** What became of an event whose delivery the endpoint refused for good. */
export interface RefusedEvent {
  /** It reached the endpoint again. */
  resent: boolean;
  /**
   * The server sent another event again after a 503, and by twice that time it
   * had not sent the refused one. Without this, "not resent" shows nothing.
   */
  retriesOthers: boolean;
}

/**
 * Answer the first event with `status`. A second subscription answers its own
 * first event with 503, which shows how soon this server retries.
 */
export async function refuseOneEvent(ctx: RuleContext, status: 410 | 413) {
  const body = { error: "refused_by_the_conformance_check" };
  // First, so that every event the other one gets was meant for it as well.
  const endpoint = await subscribeFailing(
    ctx,
    { status, body },
    "first-attempt"
  );
  const other = await subscribeFailing(
    ctx,
    { status: 503, body },
    "first-attempt"
  );
  const refused = await firstDelivery(ctx, endpoint);
  // By this machine's clock. The one of a remote receiver, which `at` uses,
  // may be ahead or behind.
  const seenAt = Date.now();
  const attempts = (events: readonly ReceiverObservation[]) =>
    events.filter((event) => events[0] && isSameEvent(event, events[0]));
  const readAttempts = async () => {
    const [here, there] = await Promise.all([
      deliveriesAt(ctx, endpoint),
      deliveriesAt(ctx, other),
    ]);
    return { resent: attempts(here).length > 1, control: attempts(there) };
  };
  // The 503 clock starts only once its endpoint got a delivery. A forbidden
  // retry at the first endpoint is already decisive, even without a control.
  const first = await readUntil(
    ctx,
    readAttempts,
    ({ resent, control }) => resent || control.length > 0,
    ctx.eventWaitMs
  );
  if (!first.resent && first.control[0]) {
    requireAnswer(ctx, "an event", first.control[0], other.status);
  }
  const { resent, control } =
    first.resent || first.control.length > 1
      ? first
      : await readUntil(
          ctx,
          readAttempts,
          (seen) => seen.resent || seen.control.length > 1,
          RETRY_WATCH_MS
        );
  const [failed, retry] = control;
  if (resent) {
    return { endpoint, other, refused, outcome: { resent, retriesOthers: !!retry } };
  }
  const retryDelay = failed && retry ? retry.at - failed.at : 0;
  const events = await deliveriesWhen(
    ctx,
    endpoint,
    (events) => attempts(events).length > 1,
    seenAt + 2 * retryDelay + SETTLE_MS - Date.now()
  );
  const outcome: RefusedEvent = {
    resent: attempts(events).length > 1,
    retriesOthers: retry !== undefined,
  };
  return { endpoint, other, refused, outcome };
}

/** The part of the rule that 410 and 413 share. Lean model: `gradeRefused`. */
export function gradeRefused(
  status: 410 | 413,
  { resent, retriesOthers }: RefusedEvent
): RuleGrade {
  if (resent) {
    return {
      verdict: "failed",
      message: `the endpoint answered an event with ${status}, and the server sent that event again`,
    };
  }
  return retriesOthers
    ? {
        verdict: "passed",
        message: `the server did not send the event again after a ${status}, though it did after a 503`,
      }
    : {
        verdict: "not-applicable",
        message: `the server did not send an event again after a 503 either, so its ${status} handling does not show`,
      };
}
