import type { EvalCase, EvalSuite } from "@/components/evals/types";
import { GOAL_COMPLETION_DEFAULTS } from "@/shared/judge-defaults";
import {
  deriveExpectedToolCalls,
  deriveQuery,
  isModelFree,
  normalizeSteps,
  type TestStep,
} from "@/shared/steps";

/** Mirrors goalCompletionAnchor and hasAdditionalJudgeInputs in the backend. */
export function caseJudgeInput(
  { judgeConfig, judgeRubric }: Pick<EvalSuite, "judgeConfig" | "judgeRubric">,
  testCase: Partial<
    Pick<
      EvalCase,
      | "query"
      | "expectedOutput"
      | "isNegativeTest"
      | "expectedToolCalls"
      | "judgeConfigOverride"
    >
  >,
  steps: TestStep[],
  { suiteLaunch = false }: { suiteLaunch?: boolean } = {},
) {
  const override = testCase.judgeConfigOverride;
  const goalEnabled =
    override?.goalCompletion?.enabled ??
    judgeConfig?.goalCompletion?.enabled ??
    GOAL_COMPLETION_DEFAULTS.enabled;
  if (!goalEnabled && !suiteLaunch) return undefined;
  if (!isModelFree(steps)) return "prompt";
  const authoredSteps = normalizeSteps(steps);
  const query = testCase.query?.trim();
  // The label derived from a pinned tool call is not a grading objective.
  if (query && query !== deriveQuery(authoredSteps)) return "request";
  if (testCase.expectedOutput?.trim()) return "outcome";
  if (testCase.isNegativeTest) return "negative";
  if (
    authoredSteps.length
      ? deriveExpectedToolCalls(authoredSteps).length
      : testCase.expectedToolCalls?.length
  ) {
    return "toolCall";
  }
  if (judgeRubric?.criteria?.length) return "criteria";
  // Suite launch checks the goal anchor even when the case skips grading.
  if (!goalEnabled) return undefined;
  const custom = judgeConfig?.customJudges;
  const rubric = judgeConfig?.rubricChecks;
  if (custom?.enabled !== false && custom?.judges?.length) return "customJudges";
  if (
    (override?.rubricChecks?.enabled ?? rubric?.enabled) !== false &&
    rubric?.questions?.length
  ) {
    return "rubricQuestions";
  }
  if (judgeRubric?.instructions?.trim()) return "instructions";
}
