/**
 * The parts of a case's report row that do not depend on how it ran.
 */

import type { PlannedCase } from "./preflight.js";
import type { SuiteFileCaseRun } from "./types.js";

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
