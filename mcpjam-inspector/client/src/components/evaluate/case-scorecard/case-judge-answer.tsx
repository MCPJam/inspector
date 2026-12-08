/** The selected trial’s judge answer and explicit retry control. */

import { useContext, type ReactNode } from "react";
import type { EvalIteration, EvalSuiteRun } from "@/components/evals/types";
import { resolveIterationJudge } from "@/components/evals/goal-completion-presentation";
import {
  ModelDisplayNamesContext,
  modelDisplayName,
} from "@/lib/model-display-name";
import { useGoalCompletion } from "@/components/evals/use-goal-completion";
import { GOAL_COMPLETION_DEFAULTS } from "@/shared/judge-defaults";
import {
  JudgeAnswerRow,
  judgeAnswerState,
  type JudgeAnswerState,
} from "./judge-answer-row";
import { answerStateFromStatus, awaitingFromStatus } from "./goal-judge-status";
import { isRequiredRole } from "@mcpjam/sdk/predicates";
import type { IterationGoalJudgeAnswer } from "@mcpjam/sdk/contract";

type JudgedIteration = {
  _id?: string;
  status?: EvalIteration["status"];
  suiteRunId?: string | null;
  iterationNumber?: number;
  testCaseSnapshot?: { caseKey?: string } | null;
  judges?: EvalIteration["judges"];
};

/** What the judge row says about one trial. Shared with `awaitingJudgeEvidence`. */
export function caseJudgeAnswerState(input: {
  run: EvalSuiteRun | null;
  iteration: JudgedIteration | null | undefined;
  isQuickRun: boolean;
  skippedForCase: boolean;
  hidden?: boolean;
}): JudgeAnswerState {
  const { run } = input;
  const judgeConfig = run?.configSnapshot?.judgeConfig?.goalCompletion;
  const judgeCase = resolveIterationJudge(input.iteration, run ? [run] : []);
  const threshold =
    run?.goalCompletion?.threshold ??
    judgeConfig?.threshold ??
    GOAL_COMPLETION_DEFAULTS.threshold;
  // Either spelling: storage said `"gating"` before the rename and says
  // `"required"` after it, and this row renders both old and new runs.
  const gating = isRequiredRole(judgeConfig?.role);
  const answer = input.iteration?.judges?.goalCompletion;
  if (answer) {
    return answerStateFromStatus({
      answer,
      judgeCase,
      threshold,
      gating,
      hidden: input.hidden,
    });
  }
  // A backend without the per-iteration answer: infer it from the run.
  // The judge grades completed iterations only, so another status never
  // waits on it and a failed grading run does not offer a retry for it.
  const status = input.iteration?.status;
  const graded = status === undefined || status === "completed";
  return judgeAnswerState({
    hidden: input.hidden,
    isQuickRun: input.isQuickRun,
    judgeEnabledOnSuite: judgeConfig?.enabled !== false,
    skippedForCase: input.skippedForCase,
    runJudgeStatus: graded ? run?.goalCompletionStatus : undefined,
    judgeCase,
    threshold,
    gating,
  });
}

/**
 * Whether this trial's User value still waits on the goal judge: the judge
 * has not answered it yet, or answered and its stage evidence has not landed.
 */
export function awaitingJudgeEvidence(input: {
  answer: JudgeAnswerState;
  run: Pick<EvalSuiteRun, "goalCompletionStageFanout"> | null | undefined;
  /** The backend's answer for this iteration, when it sends one. */
  goalJudge?: IterationGoalJudgeAnswer;
}): boolean {
  if (input.goalJudge) return awaitingFromStatus(input.goalJudge);
  if (input.answer.kind === "judging") return true;
  return (
    input.answer.kind === "scored" &&
    input.run?.goalCompletionStageFanout === "pending"
  );
}

export function CaseJudgeAnswer({
  run,
  iteration,
  isQuickRun,
  skippedForCase,
  hidden = false,
  onOpenSuiteSettings,
  children,
}: {
  run: EvalSuiteRun | null;
  iteration: JudgedIteration | null | undefined;
  isQuickRun: boolean;
  skippedForCase: boolean;
  /** True while a reviewer is labelling and has not revealed the verdict. */
  hidden?: boolean;
  onOpenSuiteSettings?: () => void;
  /**
   * The trial's judge panel — the review flow when a label is being taken,
   * the verdict panel otherwise. Passed in rather than chosen here, because
   * the blind-label protocol belongs to the caller that knows whether a
   * reviewer is active.
   */
  children?: ReactNode;
}) {
  const { requestGoalCompletion, canRequest } = useGoalCompletion(run);
  const models = useContext(ModelDisplayNamesContext);
  const state = caseJudgeAnswerState({
    run,
    iteration,
    isQuickRun,
    skippedForCase,
    hidden,
  });

  const modelUsed = run?.goalCompletion?.modelUsed;
  return (
    <JudgeAnswerRow
      inline
      state={state}
      {...(modelUsed ? { model: modelDisplayName(modelUsed, models) } : {})}
      onRetry={
        canRequest ? () => requestGoalCompletion(undefined, true) : undefined
      }
      onOpenSuiteSettings={onOpenSuiteSettings}
    >
      {children}
    </JudgeAnswerRow>
  );
}
