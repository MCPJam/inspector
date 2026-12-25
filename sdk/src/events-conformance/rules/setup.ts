/**
 * The gate every rule check passes before it probes. The Lean model is
 * `sdk/verification/Conformance/EventsSetup.lean`.
 */
import type { RuleGrade, RuleSetup } from "./types.js";

/** The first MCP revision the Events extension is defined for. */
export const EVENTS_FIRST_REVISION = "2026-07-28";

/** A verdict the setup alone decides, or undefined when the check may probe. */
export function gateRuleSetup(setup: RuleSetup): RuleGrade | undefined {
  // Revisions are ISO dates, so string order is date order.
  if (
    setup.protocolVersion === null ||
    setup.protocolVersion < EVENTS_FIRST_REVISION
  ) {
    return {
      verdict: "not-applicable",
      message: `Events needs MCP ${EVENTS_FIRST_REVISION}; this connection uses ${setup.protocolVersion ?? "no negotiated revision"}`,
    };
  }
  if (!setup.declared) {
    return {
      verdict: "not-applicable",
      message: "the server does not declare the Events extension",
    };
  }
  if (setup.list.kind === "error") {
    return {
      verdict: "could-not-run",
      message: `events/list failed${setup.list.code === null ? "" : ` with ${setup.list.code}`}, so no event type could be chosen`,
    };
  }
  if (!setup.modeOffered) {
    return {
      verdict: "not-applicable",
      message: "no event type offers the delivery mode this rule is about",
    };
  }
  return undefined;
}

/** The verdict of one check: the setup's, or the check's own grade. */
export function gradeRule<Observation>(
  setup: RuleSetup,
  grade: (observation: Observation) => RuleGrade,
  observation: Observation
): RuleGrade {
  return gateRuleSetup(setup) ?? grade(observation);
}
