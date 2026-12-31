/**
 * events-10: "the server MUST verify that the principal has permission to
 * subscribe to the requested event type with the given arguments". Lean model:
 * `sdk/verification/Conformance/Events10.lean`.
 */
import { redactWebhookSecretsInText } from "../../mcp-client-manager/rpc-log-redaction.js";
import { stableStringifyJson } from "../../widget-runtime/json-utils.js";
import {
  RuleCouldNotRun,
  type EventsRuleCheck,
  type RuleTarget,
} from "./types.js";
import {
  controlProblem,
  openCallback,
  probeReply,
  subscribe,
  type ProbeReply,
} from "./webhook-probe.js";

export interface Events10Observation {
  /** Null when nobody said what is off limits for this caller. */
  answers: {
    /** To an event and arguments the caller may use. */
    allowed: ProbeReply;
    /** To the ones the run names as off limits. */
    offLimits: ProbeReply;
    /** What the server said when it did not accept those. No verdict reads it. */
    error?: string;
  } | null;
}

/**
 * The server's own words, without the callback's secret, on one line of at most
 * 200 characters.
 */
function shownError(message: string, secret: string): string {
  return redactWebhookSecretsInText(message, [secret])
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim()
    .replace(/^(.{200}).+$/u, "$1…");
}

/** Key order does not matter: the spec compares arguments as canonical JSON. */
function sameTarget(a: RuleTarget, b: RuleTarget): boolean {
  const canonical = ({ name, arguments: args }: RuleTarget) =>
    stableStringifyJson([name, args]);
  return canonical(a) === canonical(b);
}

export const events10: EventsRuleCheck<Events10Observation> = {
  id: "events-10",
  title: "Unauthorized Subscription Rejected",
  description:
    "The server must check that the caller has permission to subscribe to the requested event with the given arguments.",
  specLines: "841",
  modes: ["webhook"],
  needsReceiver: true,
  namesOffLimits: true,

  async observe(ctx) {
    const { offLimits } = ctx;
    if (!offLimits) return { answers: null };
    if (sameTarget(offLimits, ctx.target)) {
      throw new RuleCouldNotRun(
        `the off-limits request is the same as the normal one: ${ctx.target.name} with ${Object.keys(ctx.target.arguments).length === 0 ? "no" : "the same"} arguments`
      );
    }
    const callback = await openCallback(ctx);
    const allowed = probeReply(await subscribe(ctx, callback));
    if (allowed.kind !== "accepted") {
      return { answers: { allowed, offLimits: { kind: "unclear" } } };
    }
    const reply = await subscribe(ctx, callback, { target: offLimits });
    return {
      answers: {
        allowed,
        offLimits: probeReply(reply),
        ...(reply.ok
          ? {}
          : { error: shownError(reply.message, callback.secret) }),
      },
    };
  },

  grade({ answers }) {
    if (!answers) {
      return {
        verdict: "not-applicable",
        message:
          "nobody told the check which event and arguments are off limits for this caller",
      };
    }
    const { allowed, offLimits, error } = answers;
    const problem = controlProblem(allowed);
    if (problem) return problem;
    switch (offLimits.kind) {
      case "accepted":
        return {
          verdict: "failed",
          message:
            "the server accepted the event and arguments that are off limits for this caller",
        };
      case "refused":
        // The rule names no code, so any refusal counts. The server's words let
        // the reader tell a missing permission from a name it does not know.
        return {
          verdict: "passed",
          message: `an allowed request was accepted, and the off-limits one was refused with ${offLimits.code}${error ? `: ${error}` : ""}`,
        };
      case "unclear":
        return {
          verdict: "could-not-run",
          message: "the off-limits request got no clear answer",
        };
    }
  },
};
