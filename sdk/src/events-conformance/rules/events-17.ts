/**
 * events-17: "A server therefore MUST NOT begin delivering to a callback URL
 * until the endpoint's intent to receive deliveries is confirmed". Lean model:
 * `sdk/verification/Conformance/Events17.lean`.
 */
import type { ReceiverObservation } from "../receiver.js";
import {
  deliveriesAt,
  deliveriesWhen,
  isSameEvent,
} from "./failed-delivery.js";
import { readUntil } from "./reading.js";
import { RuleCouldNotRun, type EventsRuleCheck } from "./types.js";
import {
  controlProblem,
  openCallback,
  probeReply,
  subscribe,
  subscribeForDelivery,
  wasChallenged,
  type ProbeReply,
} from "./webhook-probe.js";

/** How long an event may take longer to one endpoint than to the other. */
const LATE_MS = 2_000;

export interface Events17Observation {
  /** The answer to the subscription whose endpoint gives the wrong answer. */
  reply: ProbeReply;
  /** That endpoint got a challenge. */
  challenged: boolean;
  /** That endpoint got an event. */
  delivered: boolean;
  /** Afterwards a second endpoint, which did confirm, got a new event. */
  published: boolean;
}

export const events17: EventsRuleCheck<Events17Observation> = {
  id: "events-17",
  title: "Server gets the webhook URL's consent before sending events",
  description:
    "Before sending events, the server asks the webhook URL to confirm with a one-time code. If the URL sends back the wrong code, the server must send it no events.",
  specLines: "607",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  async observe(ctx) {
    const confirmed = { callback: await openCallback(ctx) };
    const refused = { callback: await openCallback(ctx) };
    const control = controlProblem(
      probeReply(await subscribeForDelivery(ctx, confirmed.callback))
    );
    if (control) throw new RuleCouldNotRun(control.message);

    await ctx.receiver?.refuseChallenge(refused.callback.slotId);
    const reply = probeReply(
      await subscribe(ctx, refused.callback, {
        rest: { cursor: null, ttlMs: Math.ceil(ctx.eventWaitMs) },
      })
    );
    const challenged = await wasChallenged(ctx, refused.callback);
    if (!challenged) {
      return { reply, challenged, delivered: false, published: false };
    }

    const before = await deliveriesAt(ctx, confirmed);
    const isNew = (event: ReceiverObservation) =>
      !before.some((old) => isSameEvent(event, old));
    await ctx.trigger();
    const first = await readUntil(
      ctx,
      async () => {
        const [wrongly, events] = await Promise.all([
          deliveriesAt(ctx, refused),
          deliveriesAt(ctx, confirmed),
        ]);
        return { delivered: wrongly.length > 0, published: events.some(isNew) };
      },
      ({ delivered, published }) => delivered || published,
      ctx.eventWaitMs
    );
    if (first.delivered || !first.published) {
      return { reply, challenged, ...first };
    }
    const wrongly = await deliveriesWhen(
      ctx,
      refused,
      (seen) => seen.length > 0,
      LATE_MS
    );
    return {
      reply,
      challenged,
      delivered: wrongly.length > 0,
      published: true,
    };
  },

  grade({ reply, challenged, delivered, published }) {
    if (!challenged) {
      return (
        controlProblem(reply) ?? {
          verdict: "not-applicable",
          message:
            "the server sent no challenge. It may approve the URL in another way, which does not show from outside",
        }
      );
    }
    if (delivered) {
      return {
        verdict: "failed",
        message:
          "the endpoint gave a wrong answer to the challenge, and the server sent it an event",
      };
    }
    return published
      ? {
          verdict: "passed",
          message:
            "the endpoint gave a wrong answer to the challenge and got no event, while a confirmed one did",
        }
      : {
          verdict: "could-not-run",
          message:
            "no event was delivered to the confirmed endpoint either, so nothing shows that the other one was left out",
        };
  },
};
