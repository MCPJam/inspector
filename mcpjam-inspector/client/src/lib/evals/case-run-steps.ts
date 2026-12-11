import { isModelFree, promptTurnsToSteps } from "@/shared/steps";
import type { EvalCase } from "@/components/evals/types";

type CaseSteps = Pick<EvalCase, "steps" | "promptTurns">;

export function caseStepsForRun(testCase: CaseSteps) {
  return Array.isArray(testCase.steps)
    ? testCase.steps
    : promptTurnsToSteps(
        Array.isArray(testCase.promptTurns) ? testCase.promptTurns : [],
      );
}

export function onlyModelFreeCases(cases: readonly CaseSteps[]) {
  return (
    cases.length > 0 &&
    cases.every((testCase) => isModelFree(caseStepsForRun(testCase)))
  );
}
