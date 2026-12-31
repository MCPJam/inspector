/**
 * events-22: `refreshBefore` "SHOULD be less than or equal to the suggestion",
 * the client's `ttlMs`. Lean model: `sdk/verification/Conformance/Events22.lean`.
 */
import type { EventsRuleCheck, RuleReply } from "./types.js";
import {
  controlProblem,
  openCallback,
  probeReply,
  subscribe,
  type ProbeReply,
} from "./webhook-probe.js";

/** `refreshBefore`, as time left when the answer arrived. */
export type GrantedTime =
  | { kind: "lasts"; ms: number }
  | { kind: "forever" }
  /** Missing, or not a date. */
  | { kind: "unreadable" };

export interface Events22Observation {
  /** The answer to `events/subscribe`. */
  reply: ProbeReply;
  grant: GrantedTime;
}

/**
 * The hour that the spec's own example suggests (line 430). A server may raise
 * only "an impractically short suggestion", and an hour is not one: "grants
 * from a few minutes up to about a day cover most deployments" (line 463).
 */
const SUGGESTED_TTL_MS = 60 * 60_000;
/** `refreshBefore` is a time on the server's clock, which may be off a little. */
const CLOCK_SLACK_MS = 5 * 60_000;

const minutes = (ms: number) => `${Math.round(ms / 60_000)} min`;

function readGrant(reply: RuleReply): GrantedTime {
  const refreshBefore = reply.ok ? reply.result.refreshBefore : undefined;
  if (refreshBefore === null) return { kind: "forever" };
  const until =
    typeof refreshBefore === "string" ? Date.parse(refreshBefore) : Number.NaN;
  return Number.isNaN(until)
    ? { kind: "unreadable" }
    : { kind: "lasts", ms: until - Date.now() };
}

export const events22: EventsRuleCheck<Events22Observation> = {
  id: "events-22",
  title: "Requested Subscription TTL Respected",
  description:
    "The subscription should expire within the time the client requested in `ttlMs`.",
  specLines: "460",
  strength: "SHOULD",
  modes: ["webhook"],
  needsReceiver: true,

  async observe(ctx) {
    const reply = await subscribe(ctx, await openCallback(ctx), {
      rest: { cursor: null, ttlMs: SUGGESTED_TTL_MS },
    });
    return { reply: probeReply(reply), grant: readGrant(reply) };
  },

  grade({ reply, grant }) {
    const problem = controlProblem(reply);
    if (problem) return problem;
    const suggested = `the client suggested ${minutes(SUGGESTED_TTL_MS)}`;
    if (grant.kind === "unreadable") {
      return {
        verdict: "could-not-run",
        message: "refreshBefore is not a date or null",
      };
    }
    if (grant.kind === "forever") {
      return {
        verdict: "failed",
        message: `${suggested}, and the server granted no expiry`,
      };
    }
    return {
      verdict:
        grant.ms <= SUGGESTED_TTL_MS + CLOCK_SLACK_MS ? "passed" : "failed",
      message: `${suggested}, and the server granted about ${minutes(grant.ms)}`,
    };
  },
};
