/**
 * The parts of a case's report row that do not depend on how it ran.
 */

import { orgPolicyRefusalMessage } from "./inference.js";
import type { PlannedCase } from "./preflight.js";
import type {
  SuiteFileAuthRequired,
  SuiteFileCaseRun,
  SuiteFileRefusalAttribution,
  SuiteFileRunIssue,
} from "./types.js";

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

/**
 * The run issue each kind of terminal model refusal raises, once per case.
 * `mcpjam test` reads them for its exit codes (credentials 3, policy and
 * billing 4), whichever engine ran the case.
 */
export function refusalIssues(
  refusals: Iterable<SuiteFileRefusalAttribution>,
  model: PlannedCase["model"],
  orgPolicyCode: string | undefined,
  caseId: string
): SuiteFileRunIssue[] {
  const issues: SuiteFileRunIssue[] = [];
  for (const kind of new Set(refusals)) {
    if (kind === "credentials") {
      issues.push({
        code: "CREDENTIALS_REJECTED",
        phase: "execution",
        category: "credentials",
        message: `The ${model.rail === "mcpjam" ? "MCPJam platform" : `${model.provider} provider`} rejected the credentials for ${model.effectiveModel}; the remaining work was not started.`,
        caseId,
      });
    } else if (kind === "orgPolicy") {
      issues.push({
        code: "AI_POLICY_REFUSED",
        phase: "execution",
        category: "unsupported",
        message: `${orgPolicyRefusalMessage(model.effectiveModel, orgPolicyCode)} The remaining work was not started.`,
        caseId,
      });
    } else if (kind === "billing") {
      issues.push({
        code: "BILLING_REFUSED",
        phase: "execution",
        category: "billing",
        message: `${model.rail === "mcpjam" ? "MCPJam" : `The ${model.provider} provider`} refused inference for ${model.effectiveModel} for a billing reason (credits, quota or a spend budget); the remaining work was not started.`,
        caseId,
      });
    }
  }
  return issues;
}
