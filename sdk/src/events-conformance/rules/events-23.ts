/**
 * events-23: "Servers SHOULD keep delivery bodies at or under 256 KiB". Lean
 * model: `sdk/verification/Conformance/Events23.lean`.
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

const MAX_BODY_BYTES = 256 * 1024;

export interface Events23Observation {
  /** The answer to `events/subscribe`. */
  reply: ProbeReply;
  /** The size of the largest event that arrived, in bytes. */
  largest: number | null;
  /** The receiver refused a body for its size. Its limit is the spec's. */
  tooLarge: boolean;
}

/** A receiver either lists a body with its size or refuses it as too large. */
async function readSizes(ctx: RuleContext, callback: Callback) {
  const seen = await observationsFor(ctx, callback);
  const refused = (await ctx.receiver?.getRejections(callback.slotId)) ?? [];
  const sizes = seen
    .filter(({ bodyKind }) => bodyKind === "event")
    .map(({ bodyBytes }) => bodyBytes);
  return {
    largest: sizes.length > 0 ? Math.max(...sizes) : null,
    tooLarge: refused.some(({ reason }) => reason === "body_too_large"),
  };
}

export const events23: EventsRuleCheck<Events23Observation> = {
  id: "events-23",
  title: "256 KiB Delivery Limit",
  description:
    "The body of each webhook request should be at most 256 KiB.",
  specLines: "646",
  strength: "SHOULD",
  modes: ["webhook"],
  needsReceiver: true,
  usesTrigger: true,

  async observe(ctx) {
    const callback = await openCallback(ctx);
    const reply = probeReply(await subscribeForDelivery(ctx, callback));
    if (reply.kind === "accepted") await ctx.trigger();
    const sizes = await readUntil(
      ctx,
      () => readSizes(ctx, callback),
      ({ largest, tooLarge }) => largest !== null || tooLarge,
      reply.kind === "accepted" ? ctx.eventWaitMs : 0
    );
    return { reply, ...sizes };
  },

  grade({ reply, largest, tooLarge }) {
    if (tooLarge || (largest ?? 0) > MAX_BODY_BYTES) {
      return {
        verdict: "failed",
        message: `a request to the webhook URL has more than ${MAX_BODY_BYTES} bytes`,
      };
    }
    const problem = controlProblem(reply);
    if (problem) return problem;
    return largest === null
      ? { verdict: "could-not-run", message: "no event was delivered in time" }
      : {
          verdict: "passed",
          message: `the largest event that arrived has ${largest} bytes`,
        };
  },
};
