/**
 * events-10: "the server MUST verify that the principal has permission to
 * subscribe to the requested event type with the given arguments". Lean model:
 * `sdk/verification/Conformance/Events10.lean`.
 */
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
  } | null;
}

/** Key order does not matter: the spec compares arguments as canonical JSON. */
function sameTarget(a: RuleTarget, b: RuleTarget): boolean {
  const canonical = ({ name, arguments: args }: RuleTarget) =>
    JSON.stringify([
      name,
      Object.entries(args).sort(([x], [y]) => x.localeCompare(y)),
    ]);
  return canonical(a) === canonical(b);
}

export const events10: EventsRuleCheck<Events10Observation> = {
  id: "events-10",
  title: "A caller cannot subscribe to what it has no permission for",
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
    return {
      answers: {
        allowed,
        offLimits: probeReply(
          await subscribe(ctx, callback, { target: offLimits })
        ),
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
    const { allowed, offLimits } = answers;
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
        // The rule names no code, so any refusal counts.
        return {
          verdict: "passed",
          message: `the off-limits request was refused with ${offLimits.code}, and an allowed one was accepted`,
        };
      case "unclear":
        return {
          verdict: "could-not-run",
          message: "the off-limits request got no clear answer",
        };
    }
  },
};
