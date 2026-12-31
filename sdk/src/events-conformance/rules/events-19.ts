/**
 * events-19: "Every delivery MUST include `webhook-id`, `webhook-timestamp` and
 * `webhook-signature`". A challenge carries "the same headers as event
 * deliveries" (line 531). Lean model:
 * `sdk/verification/Conformance/Events19.lean`.
 */
import { observationsFor, readUntil } from "./reading.js";
import type { EventsRuleCheck, RuleContext } from "./types.js";
import {
  controlProblem,
  openCallback,
  probeReply,
  subscribeForDelivery,
  type Callback,
  type ProbeReply,
} from "./webhook-probe.js";

const HEADERS = [
  "webhook-id",
  "webhook-timestamp",
  "webhook-signature",
] as const;

export type WebhookHeader = (typeof HEADERS)[number];

export interface Events19Observation {
  /** The answer to `events/subscribe`. */
  reply: ProbeReply;
  /** The headers that some POST to the callback left out. */
  missing: WebhookHeader[];
  /** An event arrived. */
  delivered: boolean;
}

/** Every receiver refuses a POST that misses one of the three headers. */
async function readPosts(ctx: RuleContext, callback: Callback) {
  // In this order: a refusal is written down before the POST it is about.
  const seen = await observationsFor(ctx, callback);
  const refused = (await ctx.receiver?.getRejections(callback.slotId)) ?? [];
  return {
    delivered: seen.some(({ bodyKind }) => bodyKind === "event"),
    missing: HEADERS.filter((name) =>
      refused.some(
        ({ reason, headerNames }) =>
          reason === "missing_headers" && headerNames?.includes(name) === false
      )
    ),
  };
}

export const events19: EventsRuleCheck<Events19Observation> = {
  id: "events-19",
  title: "Every webhook request has an ID, a timestamp and a signature",
  description:
    "Every request the server sends to your webhook must have three headers: webhook-id, webhook-timestamp and webhook-signature. This check doesn't test if their values are right.",
  specLines: "626",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  async observe(ctx) {
    const callback = await openCallback(ctx);
    const reply = probeReply(await subscribeForDelivery(ctx, callback));
    if (reply.kind === "accepted") await ctx.trigger();
    const posts = await readUntil(
      ctx,
      () => readPosts(ctx, callback),
      ({ delivered, missing }) => delivered || missing.length > 0,
      reply.kind === "accepted" ? ctx.eventWaitMs : 0
    );
    return { reply, ...posts };
  },

  grade({ reply, missing, delivered }) {
    if (missing.length > 0) {
      return {
        verdict: "failed",
        message: `a request to the webhook URL has no ${missing.join(" and no ")}`,
      };
    }
    const problem = controlProblem(reply);
    if (problem) return problem;
    return delivered
      ? {
          verdict: "passed",
          message: `every request to the webhook URL has ${HEADERS.join(", ")}`,
        }
      : { verdict: "could-not-run", message: "no event was delivered in time" };
  },
};
