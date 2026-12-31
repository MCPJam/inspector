/**
 * events-21: "Deliveries MUST also include `X-MCP-Subscription-Id` (the
 * subscription `id`)". A challenge carries it too (line 531). Lean model:
 * `sdk/verification/Conformance/Events21.lean`.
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

/** `X-MCP-Subscription-Id` next to the `id` of the subscribe answer. */
export type SubscriptionIdHeader = "missing" | "same" | "other" | "no-id";

export interface Events21Observation {
  /** The answer to `events/subscribe`. */
  reply: ProbeReply;
  /** Every POST to the callback, in order. */
  posts: Array<{ event: boolean; header: SubscriptionIdHeader }>;
}

function compareHeader(
  header: string | null | undefined,
  id: string | undefined
): SubscriptionIdHeader {
  if (!header) return "missing";
  if (id === undefined) return "no-id";
  return header === id ? "same" : "other";
}

async function readPosts(
  ctx: RuleContext,
  callback: Callback,
  id: string | undefined
): Promise<Events21Observation["posts"]> {
  const seen = await observationsFor(ctx, callback);
  return seen.map(({ bodyKind, subscriptionIdHeader }) => ({
    event: bodyKind === "event",
    header: compareHeader(subscriptionIdHeader, id),
  }));
}

export const events21: EventsRuleCheck<Events21Observation> = {
  id: "events-21",
  title: "Every webhook request has the subscription's id",
  description:
    "Each request the server sends to the webhook must have the `X-MCP-Subscription-Id` header. Its value must be the `id` the server gave when you subscribed.",
  specLines: "631",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  async observe(ctx) {
    const callback = await openCallback(ctx);
    const answer = await subscribeForDelivery(ctx, callback);
    const reply = probeReply(answer);
    const id =
      answer.ok && typeof answer.result.id === "string"
        ? answer.result.id
        : undefined;
    if (answer.ok) await ctx.trigger();
    const posts = await readUntil(
      ctx,
      () => readPosts(ctx, callback, id),
      (seen) => seen.some(({ event }) => event),
      answer.ok ? ctx.eventWaitMs : 0
    );
    return { reply, posts };
  },

  grade({ reply, posts }) {
    const has = (header: SubscriptionIdHeader) =>
      posts.some((post) => post.header === header);
    if (has("missing")) {
      return {
        verdict: "failed",
        message: "a request to the webhook URL has no X-MCP-Subscription-Id",
      };
    }
    if (has("other")) {
      return {
        verdict: "failed",
        message:
          "the X-MCP-Subscription-Id of a request is not the id that events/subscribe gave",
      };
    }
    const problem = controlProblem(reply);
    if (problem) return problem;
    if (has("no-id")) {
      return {
        verdict: "could-not-run",
        message: "the answer to events/subscribe has no id to compare with",
      };
    }
    return posts.some(({ event }) => event)
      ? {
          verdict: "passed",
          message:
            "every request to the webhook URL has the subscription's id in X-MCP-Subscription-Id",
        }
      : { verdict: "could-not-run", message: "no event was delivered in time" };
  },
};
