/**
 * events-7: "A server MUST NOT return `null` unless the client suggested
 * `ttlMs: null`". Lean model: `sdk/verification/Conformance/Events7.lean`.
 */
import type { EventsRuleCheck, RuleGrade, RuleReply } from "./types.js";
import { gradeAll, openCallback, subscribe } from "./webhook-probe.js";

/** What `refreshBefore` said, or `no-grant` when there was no subscription. */
export type Grant = "date" | "null" | "other" | "no-grant";

export interface Events7Observation {
  /** With `ttlMs` a number. */
  suggested: Grant;
  /** With no `ttlMs`. */
  omitted: Grant;
}

const SUGGESTED_TTL_MS = 60_000;

function grantOf(reply: RuleReply): Grant {
  if (!reply.ok) return "no-grant";
  const { refreshBefore } = reply.result;
  if (refreshBefore === null) return "null";
  return typeof refreshBefore === "string" &&
    !Number.isNaN(Date.parse(refreshBefore))
    ? "date"
    : "other";
}

function gradeGrant(request: string, grant: Grant): RuleGrade {
  switch (grant) {
    case "date":
      return { verdict: "passed", message: `${request}: an expiry date` };
    case "null":
      return {
        verdict: "failed",
        message: `${request}: refreshBefore is null, so the subscription never expires`,
      };
    case "other":
      return {
        verdict: "could-not-run",
        message: `${request}: refreshBefore is not a date or null`,
      };
    case "no-grant":
      return {
        verdict: "could-not-run",
        message: `${request}: events/subscribe was refused`,
      };
  }
}

export const events7: EventsRuleCheck<Events7Observation> = {
  id: "events-7",
  title: "Subscriptions Expire by Default",
  description:
    "The server must give the subscription an expiry date unless the client explicitly asks for no expiry with `ttlMs: null`.",
  specLines: "461",
  modes: ["webhook"],
  needsReceiver: true,

  async observe(ctx) {
    // One callback URL each, so that neither request refreshes the other.
    const grantFor = async (ttl: { ttlMs?: number }) =>
      grantOf(
        await subscribe(ctx, await openCallback(ctx), {
          rest: { cursor: null, ...ttl },
        })
      );
    return {
      suggested: await grantFor({ ttlMs: SUGGESTED_TTL_MS }),
      omitted: await grantFor({}),
    };
  },

  grade: ({ suggested, omitted }) =>
    gradeAll(
      [
        gradeGrant(`ttlMs ${SUGGESTED_TTL_MS}`, suggested),
        gradeGrant("no ttlMs", omitted),
      ],
      "refreshBefore is a date with a ttlMs number and with no ttlMs"
    ),
};
