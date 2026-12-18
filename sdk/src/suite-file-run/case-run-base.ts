/**
 * The parts of a case's report row that do not depend on how it ran.
 */

import type { PlannedCase } from "./preflight.js";
import type { SuiteFileAuthRequired, SuiteFileCaseRun } from "./types.js";

function importEvidence(
  planned: PlannedCase,
  startedAt: number
): SuiteFileCaseRun["import"] {
  const claim = planned.testCase.import;
  if (!claim || (claim.status !== "exact" && claim.status !== "approximated"))
    return undefined;
  const decision = planned.importDecision;
  return {
    status: claim.status,
    ...(claim.sourceCaseKey !== undefined
      ? { sourceCaseKey: claim.sourceCaseKey }
      : {}),
    ...(decision?.status === "approved_approximation"
      ? {
          approval: {
            reason: decision.reason,
            approvedAt: new Date(startedAt).toISOString(),
            actor: "local-invocation" as const,
          },
        }
      : {}),
  };
}

export function baseCaseRun(
  planned: PlannedCase,
  startedAt: number
): Omit<
  SuiteFileCaseRun,
  "state" | "iterations" | "evaluationConfigHash" | "scorerIds"
> {
  const { testCase, model } = planned;
  const imported = importEvidence(planned, startedAt);
  return {
    caseId: testCase.id,
    title: testCase.title,
    ...(testCase.intent !== undefined ? { intent: testCase.intent } : {}),
    ...(testCase.kind !== undefined ? { kind: testCase.kind } : {}),
    isNegativeTest: testCase.isNegativeTest,
    declaredModel: model.declaredModel,
    ...(model.declaredProvider !== undefined
      ? { declaredProvider: model.declaredProvider }
      : {}),
    effectiveModel: model.effectiveModel,
    rail: model.rail,
    provider: model.provider,
    configuredIterations: testCase.iterations,
    passThreshold: testCase.passThreshold,
    judge: planned.judge,
    ...(imported ? { import: imported } : {}),
  };
}

/**
 * One line per challenged server and case. Only the challenge's short tokens
 * (`error`, `scope`) are quoted; its free-text description stays on the
 * iteration evidence.
 */
export function authRequiredIssueMessage(
  first: SuiteFileAuthRequired,
  challengedIterations: number,
  totalIterations: number
): string {
  const server =
    first.server !== undefined ? `Server "${first.server}"` : "A target server";
  const detail = [
    `${challengedIterations} of ${totalIterations} iteration${totalIterations === 1 ? "" : "s"}`,
    first.challenge.error,
    first.challenge.requiredScope !== undefined
      ? `scope "${first.challenge.requiredScope}"`
      : undefined,
  ].filter((part): part is string => part !== undefined);
  return `${server} asked for sign-in when "${first.toolName}" was called (${detail.join("; ")}). A local run never signs in: bind a credential for ${first.server !== undefined ? `"${first.server}"` : "that server"} and run again.`;
}
