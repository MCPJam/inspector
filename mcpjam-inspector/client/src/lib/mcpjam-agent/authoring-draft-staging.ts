import { generateId } from "ai";
import { mintCaseId, type EvalAuthoringDraft } from "@mcpjam/sdk/contract";
import { deriveQuery, deriveExpectedToolCalls } from "@/shared/steps";
import type { CreateEvalTestCaseInput } from "@/lib/evals/generate-and-persist-tests";
import type { GeneratedDraft } from "./eval-workspace";

/**
 * A server draft as the review list holds it. Shared by the job follower and
 * the recovered-tests review, so a draft staged by either is the same object
 * and the two never stage one twice (both skip a known `authoring.draftId`).
 */
export function stageAuthoringDraft(
  suiteId: string,
  draft: EvalAuthoringDraft,
  jobId: string,
): GeneratedDraft {
  return {
    id: `authoring-${draft.draftId}`,
    revision: generateId(),
    authoring: draft,
    authoringJobId: jobId,
    acceptedAdditionIds: [],
    input: {
      suiteId,
      caseId: mintCaseId(),
      title: draft.case.title,
      steps: draft.case.steps,
      query: deriveQuery(draft.case.steps),
      expectedToolCalls: deriveExpectedToolCalls(draft.case.steps),
      expectedOutput: draft.case.expectedOutput,
      models: draft.case.models,
      runs: draft.case.runs,
      isNegativeTest: draft.case.isNegativeTest,
      scenario: draft.case.scenario,
      predicates: draft.case.checks as CreateEvalTestCaseInput["predicates"],
      matchOptions: draft.case
        .matchOptions as CreateEvalTestCaseInput["matchOptions"],
    },
  };
}
