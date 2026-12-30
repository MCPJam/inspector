/**
 * events-20: `webhook-id` "MUST NOT be derived from `eventId`, which […] is
 * shared by every subscription the event matches". Lean model:
 * `sdk/verification/Conformance/Events20.lean`.
 */
import type { ReceiverObservation } from "../receiver.js";
import { deliveriesWhen } from "./failed-delivery.js";
import { readUntil } from "./reading.js";
import { RuleCouldNotRun, type EventsRuleCheck } from "./types.js";
import {
  controlProblem,
  openCallback,
  probeReply,
  subscribe,
} from "./webhook-probe.js";

/** A shorter `eventId` can be inside a random `webhook-id` by chance. */
export const MIN_TELLING_LENGTH = 6;

export interface Events20Observation {
  /** How many characters the `eventId` has. */
  eventIdLength: number;
  /** Both subscriptions got this event with one `webhook-id`. */
  sameWebhookId: boolean;
  /** How many of the two `webhook-id` values contain the `eventId`. */
  containing: number;
}

interface DeliveredEvent {
  eventId: string;
  webhookId: string;
}

function identified(events: readonly ReceiverObservation[]): DeliveredEvent[] {
  return events.flatMap(({ eventId, webhookId }) =>
    eventId !== undefined && webhookId ? [{ eventId, webhookId }] : []
  );
}

export const events20: EventsRuleCheck<Events20Observation> = {
  id: "events-20",
  title: "Each webhook gets its own webhook-id for the same event",
  description:
    "When one event goes to two webhooks, each delivery must have a different webhook-id. The server must not make it from the eventId, which is the same for both.",
  specLines: "626",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  async observe(ctx) {
    const first = { callback: await openCallback(ctx) };
    const second = { callback: await openCallback(ctx) };
    for (const { callback } of [first, second]) {
      const problem = controlProblem(
        probeReply(await subscribe(ctx, callback))
      );
      if (problem) throw new RuleCouldNotRun(problem.message);
    }
    await ctx.trigger();
    const shared = await readUntil(
      ctx,
      async () => {
        const ours = identified(
          await deliveriesWhen(ctx, first, () => true, 0)
        );
        const theirs = identified(
          await deliveriesWhen(ctx, second, () => true, 0)
        );
        return ours.flatMap((a) => {
          const b = theirs.find(({ eventId }) => eventId === a.eventId);
          return b ? [{ ...a, webhookIds: [a.webhookId, b.webhookId] }] : [];
        })[0];
      },
      (found) => found !== undefined,
      ctx.eventWaitMs
    );
    if (!shared) {
      throw new RuleCouldNotRun(
        `no event was delivered to both subscriptions in ${ctx.eventWaitMs} ms`
      );
    }
    const { eventId, webhookIds } = shared;
    return {
      eventIdLength: eventId.length,
      sameWebhookId: webhookIds[0] === webhookIds[1],
      containing: webhookIds.filter((id) => id.includes(eventId)).length,
    };
  },

  grade({ eventIdLength, sameWebhookId, containing }) {
    if (sameWebhookId) {
      return {
        verdict: "failed",
        message: `two subscriptions got one event with the same webhook-id${containing > 0 ? ", which holds the eventId" : ""}`,
      };
    }
    if (containing === 0) {
      return {
        verdict: "passed",
        message:
          "two subscriptions got one event with two webhook-id values, and neither holds the eventId",
      };
    }
    return eventIdLength >= MIN_TELLING_LENGTH
      ? { verdict: "failed", message: "the webhook-id holds the eventId" }
      : {
          verdict: "could-not-run",
          message:
            "the webhook-id holds the eventId, but that is so short that it can be there by chance",
        };
  },
};
