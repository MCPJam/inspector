/**
 * events-14: "Each retry attempt MUST regenerate the timestamp and signature".
 * Lean model: `sdk/verification/Conformance/Events14.lean`.
 */
import type { ReceiverObservation } from "../receiver.js";
import {
  deliveriesWhen,
  firstDelivery,
  isSameEvent,
  RETRY_WATCH_MS,
  subscribeFailing,
} from "./failed-delivery.js";
import {
  RuleCouldNotRun,
  type EventsRuleCheck,
  type RuleGrade,
} from "./types.js";

/**
 * `webhook-timestamp` counts seconds, so a retry within the same second may
 * carry the same one. Two seconds leave one for the network.
 */
const NEW_SECOND_MS = 2_000;

/** One POST of the event whose first delivery failed. */
export interface Attempt {
  /** `webhook-timestamp` as sent, or null when it was missing. */
  timestamp: string | null;
  /** The signature is right for this POST's own id, timestamp and body. */
  signed: boolean;
  /** How long after the first attempt it arrived. */
  afterMs: number;
}

export interface Events14Observation {
  attempts: Attempt[];
}

function attemptsOf(
  first: ReceiverObservation,
  events: readonly ReceiverObservation[]
): Attempt[] {
  return events
    .filter((event) => isSameEvent(event, first))
    .map(({ webhookTimestamp = null, signatureValid = false, at }) => ({
      timestamp: webhookTimestamp,
      signed: signatureValid,
      afterMs: at - first.at,
    }));
}

function gradeAttempts({ attempts }: Events14Observation): RuleGrade {
  const [first, ...retries] = attempts;
  if (!first || retries.length === 0) {
    return {
      verdict: "not-applicable",
      message: "the server did not send the event again after a 503",
    };
  }
  const old = retries.find(
    ({ timestamp, afterMs }) =>
      timestamp !== null &&
      timestamp === first.timestamp &&
      afterMs >= NEW_SECOND_MS
  );
  if (old) {
    return {
      verdict: "failed",
      message: `a retry ${old.afterMs} ms after the first attempt has the same webhook-timestamp`,
    };
  }
  if (first.signed && retries.some(({ signed }) => !signed)) {
    return {
      verdict: "failed",
      message:
        "the signature of the first attempt was right, but the signature of a retry is wrong for its own timestamp and body",
    };
  }
  if (
    retries.some(
      ({ timestamp, signed }) => signed && timestamp !== first.timestamp
    )
  ) {
    return {
      verdict: "passed",
      message: "a retry had a new webhook-timestamp and the right signature",
    };
  }
  return {
    verdict: "could-not-run",
    message: first.signed
      ? "every retry came so soon that it may have the same webhook-timestamp"
      : "the signature of the first attempt was already wrong, so a wrong one on a retry shows nothing",
  };
}

export const events14: EventsRuleCheck<Events14Observation> = {
  id: "events-14",
  title: "Webhook retries get a new timestamp and signature",
  description:
    "When a webhook delivery fails and the server sends the event again, the retry has a new timestamp and a signature that matches it.",
  specLines: "630",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  async observe(ctx) {
    const endpoint = await subscribeFailing(
      ctx,
      { status: 503, body: { error: "refused_by_the_conformance_check" } },
      "first-event"
    );
    const first = await firstDelivery(ctx, endpoint);
    if (first.signatureValid === undefined) {
      throw new RuleCouldNotRun(
        "the run's webhook receiver does not say whether a signature is right"
      );
    }
    const events = await deliveriesWhen(
      ctx,
      endpoint,
      (events) => {
        const { verdict } = gradeAttempts({
          attempts: attemptsOf(first, events),
        });
        return verdict === "passed" || verdict === "failed";
      },
      RETRY_WATCH_MS
    );
    return { attempts: attemptsOf(first, events) };
  },

  grade: gradeAttempts,
};
