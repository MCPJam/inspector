/**
 * What a local run cannot do for want of a client: apply a case's approval
 * rules, record the questions and approvals two checks read, or record what an
 * App put in the model's context. A hosted run's client does all three.
 */

import { CLIENT_DECISION_PREDICATE_KINDS } from "../predicates/types.js";
import type { ResolvedEvalSuiteFileCase } from "../suite-file-loader.js";
import type { SuiteFileRunProblem } from "./errors.js";

const HOSTED = "run it hosted (`mcpjam cloud eval run --file <file>`)";

function decisionCheck(
  caseId: string,
  assertion: unknown,
  where: Pick<SuiteFileRunProblem, "stepId" | "stepIndex" | "pointer">
): SuiteFileRunProblem | undefined {
  const type =
    typeof assertion === "object" && assertion !== null
      ? (assertion as { type?: unknown }).type
      : undefined;
  if (type === "viewContextSent") {
    return {
      caseId,
      ...where,
      reason: "viewContextAssertion",
      message: `asserts viewContextSent, which reads what an App put in the model's context, and a local run opens no App. Remove it, or ${HOSTED}.`,
    };
  }
  if (
    typeof type !== "string" ||
    !(CLIENT_DECISION_PREDICATE_KINDS as readonly string[]).includes(type)
  ) {
    return undefined;
  }
  return {
    caseId,
    ...where,
    reason: "clientDecisionAssertion",
    message: `asserts ${type}, which reads the questions and approvals a hosted run's client records. Remove it, or ${HOSTED}.`,
  };
}

/** Each problem in one case, in file order. */
export function clientGapProblems(
  testCase: ResolvedEvalSuiteFileCase
): SuiteFileRunProblem[] {
  const problems: SuiteFileRunProblem[] = [];
  if (testCase.toolApprovals !== undefined) {
    // A deny rule the run ignored would let its tool run.
    problems.push({
      caseId: testCase.id,
      reason: "toolApprovals",
      message: `has tool approval rules, which a local run cannot apply: a call the rules deny would still run. Remove toolApprovals, or ${HOSTED}.`,
    });
  }
  testCase.steps.forEach((step: unknown, stepIndex) => {
    if (typeof step !== "object" || step === null) return;
    const { kind, id, assertion } = step as {
      kind?: unknown;
      id?: unknown;
      assertion?: unknown;
    };
    if (kind !== "assert") return;
    const stepId = typeof id === "string" ? id : undefined;
    const problem = decisionCheck(testCase.id, assertion, {
      ...(stepId ? { stepId } : {}),
      stepIndex,
    });
    if (problem) problems.push(problem);
  });
  testCase.assertions.forEach((assertion, index) => {
    const problem = decisionCheck(testCase.id, assertion, {
      pointer: `assertions[${index}]`,
    });
    if (problem) problems.push(problem);
  });
  return problems;
}
