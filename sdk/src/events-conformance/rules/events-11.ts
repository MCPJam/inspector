/**
 * events-11: "The server MUST treat `410` as a non-retryable failure for that
 * delivery […] without affecting the subscription itself." Lean model:
 * `sdk/verification/Conformance/Events11.lean`.
 */
import type { ReceiverObservation } from "../receiver.js";
import {
  deliveriesWhen,
  gradeRefused,
  isSameEvent,
  refuseOneEvent,
  SETTLE_MS,
  type RefusedEvent,
} from "./failed-delivery.js";
import type { EventsRuleCheck } from "./types.js";

/**
 * Where the next event arrived. `only-elsewhere`: at a second subscription to
 * the same events, but not at the endpoint that sent the 410.
 */
export type NextEvent = "arrived" | "only-elsewhere" | "none";

export interface Events11Observation extends RefusedEvent {
  next: NextEvent;
}

export const events11: EventsRuleCheck<Events11Observation> = {
  id: "events-11",
  title:
    "A delivery answered with 410 is not retried, and new events still arrive",
  description:
    "After your webhook answers 410, the server must not resend that event, but must still send new ones.",
  specLines: "524",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  async observe(ctx) {
    const { endpoint, other, refused, outcome } = await refuseOneEvent(
      ctx,
      410
    );
    const settled = refused.at + SETTLE_MS;
    /** Events first seen once the server had time to act on the 410. */
    const newOnes = (events: readonly ReceiverObservation[]) => {
      const known = [refused, ...events.filter(({ at }) => at <= settled)];
      return events.filter(
        (event) => !known.some((old) => isSameEvent(event, old))
      );
    };
    const waitForNext = () =>
      deliveriesWhen(
        ctx,
        endpoint,
        (events) => newOnes(events).length > 0,
        ctx.eventWaitMs
      );
    await ctx.trigger();
    let here = await waitForNext();
    if (newOnes(here).length > 0) return { ...outcome, next: "arrived" };
    const missed = newOnes(
      await deliveriesWhen(ctx, other, () => true, 0)
    ).filter((event) => !here.some((seen) => isSameEvent(event, seen)));
    if (missed.length === 0) return { ...outcome, next: "none" };
    // It may have been published just now, so give this endpoint its time.
    here = await waitForNext();
    return {
      ...outcome,
      next: newOnes(here).length > 0 ? "arrived" : "only-elsewhere",
    };
  },

  grade({ next, ...refused }) {
    const grade = gradeRefused(410, refused);
    if (grade.verdict === "failed") return grade;
    if (next === "only-elsewhere") {
      return {
        verdict: "failed",
        message:
          "after a 410 this endpoint got no more events, while a second subscription did",
      };
    }
    if (grade.verdict !== "passed") return grade;
    return next === "arrived"
      ? { verdict: "passed", message: `${grade.message}; the next event came` }
      : {
          verdict: "could-not-run",
          message:
            "no other event came after the 410, so nothing shows that the subscription lives on",
        };
  },
};
