/**
 * A suite-file case as the app's eval runner reads it.
 *
 * Mirrors what a hosted run of the same file gets. `mcpjam cloud eval run
 * --file` stores each case (`fileCaseToCreateBody` in the CLI: its steps, its
 * assertions as a `replace` predicate list, its count, replies and approval
 * rules), and the run's recorder maps the stored row back into an
 * `EvalTestCase` (`startSuiteRunWithRecorder` in `../recorder.ts`). This is
 * that mapping applied to the file's case directly, with no backend between.
 */

import { inputAnswersSchema } from "@mcpjam/sdk/contract";
import type { ResolvedEvalSuiteFileCase } from "@mcpjam/sdk";
import {
  resolveCaseSuccessPredicates,
  type CasePredicates,
} from "@/shared/eval-matching";
import {
  deriveLegacyPromptFields,
  resolveCasePromptTurns,
} from "@/shared/steps";
import type { EvalTestCase } from "../../evals-runner.js";

export function evalTestCaseFromSuiteFileCase(
  testCase: ResolvedEvalSuiteFileCase,
  model: { id: string; provider: string },
): EvalTestCase {
  const base = {
    title: testCase.title,
    steps: testCase.steps,
    testCaseId: testCase.id,
  };
  // The legacy prompt fields the backend stores beside `steps`: the runner
  // reads `steps`, and these only label the iteration's snapshot.
  const legacy = deriveLegacyPromptFields(
    resolveCasePromptTurns({ ...base, query: "", expectedToolCalls: [] }),
  );
  const envelope: CasePredicates | undefined =
    testCase.assertions.length > 0
      ? {
          mode: "replace",
          list: testCase.assertions as CasePredicates["list"],
        }
      : undefined;
  const successPredicates = resolveCaseSuccessPredicates({
    // A suite file carries no suite-level checks of its own.
    suiteDefaults: undefined,
    ...(envelope ? { envelope } : {}),
    ...(testCase.suppressedSuiteStandardCheckIds
      ? {
          suppressedSuiteStandardCheckIds:
            testCase.suppressedSuiteStandardCheckIds,
        }
      : {}),
  });
  return {
    ...base,
    query: legacy.query,
    // A steps-authored case keeps its expectations in its steps; the stored
    // row's top-level list is empty (`resolveCasePromptTurns`).
    expectedToolCalls: [],
    model: model.id,
    provider: model.provider,
    runs: testCase.iterations,
    passThreshold: testCase.passThreshold,
    isNegativeTest: testCase.isNegativeTest,
    ...(testCase.expectedOutput !== undefined
      ? { expectedOutput: testCase.expectedOutput }
      : legacy.expectedOutput !== undefined
        ? { expectedOutput: legacy.expectedOutput }
        : {}),
    ...(testCase.intent !== undefined ? { intent: testCase.intent } : {}),
    ...(testCase.inputAnswers !== undefined
      ? { inputAnswers: inputAnswersSchema.parse(testCase.inputAnswers) }
      : {}),
    ...(testCase.toolApprovals !== undefined
      ? { toolApprovals: testCase.toolApprovals }
      : {}),
    ...(successPredicates ? { successPredicates } : {}),
  };
}
