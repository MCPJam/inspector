import type { IterationTranscript, Predicate } from "./types.js";

type DecisionPredicate = Extract<
  Predicate,
  { type: "serverAsked" | "approvalDecided" }
>;

/**
 * Grades the two client-decision checks against the iteration's recorded
 * questions and approvals. A transcript without the channel fails closed: a
 * run that couldn't record decisions has not shown that one happened.
 */
export function judgeClientDecisions(
  predicate: DecisionPredicate,
  transcript: IterationTranscript
): { passed: boolean; reason: string } {
  const decisions = transcript.clientDecisions;
  if (decisions === undefined) {
    return {
      passed: false,
      reason: "this run recorded no client decisions to check",
    };
  }
  const minCount = predicate.minCount ?? 1;
  const fromServer = (server: string | undefined) =>
    predicate.server === undefined || predicate.server === server;
  if (predicate.type === "serverAsked") {
    const asked = decisions.filter(
      (decision) =>
        decision.kind === "question" &&
        fromServer(decision.server) &&
        decision.message.includes(predicate.messageContains)
    );
    const subject = `question containing "${predicate.messageContains}"${
      predicate.server ? ` from ${predicate.server}` : ""
    }`;
    return asked.length >= minCount
      ? { passed: true, reason: `asked ${asked.length} ${subject}` }
      : {
          passed: false,
          reason: `asked ${asked.length} ${subject}; expected at least ${minCount}`,
        };
  }
  const decided = decisions.filter(
    (decision) =>
      decision.kind === "approval" &&
      decision.tool === predicate.toolName &&
      fromServer(decision.server) &&
      decision.outcome === predicate.decision
  );
  const subject = `call to ${predicate.toolName}${
    predicate.server ? ` on ${predicate.server}` : ""
  } ${predicate.decision}`;
  return decided.length >= minCount
    ? { passed: true, reason: `${decided.length} ${subject}` }
    : {
        passed: false,
        reason: `${decided.length} ${subject}; expected at least ${minCount}`,
      };
}
