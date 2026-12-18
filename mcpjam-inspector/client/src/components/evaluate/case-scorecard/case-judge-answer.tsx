/** The selected trial’s judge answer and explicit retry control. */

import { useContext, type ReactNode } from "react";
import type { GoalJudgeResult } from "@mcpjam/sdk/contract";
import type { EvalSuiteRun } from "@/components/evals/types";
import { goalJudgeIsRequired } from "@/components/evals/goal-completion-presentation";
import {
  ModelDisplayNamesContext,
  modelDisplayName,
} from "@/lib/model-display-name";
import { useGoalCompletion } from "@/components/evals/use-goal-completion";
import { GOAL_COMPLETION_DEFAULTS } from "@/shared/judge-defaults";
import { goalJudgeDisplay } from "@/components/shared/session-quality/goal-judge-display";
import { JudgeAnswerRow } from "./judge-answer-row";
import { useIterationGoalJudge } from "./use-iteration-goal-judge";

type CaseJudgeAnswerProps = {
  iterationId?: string;
  goalRole?: "required" | "advisory";
  run: EvalSuiteRun | null;
  /** The platform's answer for this trial. Without one, no row shows. */
  goalJudge: GoalJudgeResult | undefined;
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
};

export function CaseJudgeAnswer({
  iterationId,
  goalRole,
  run,
  goalJudge,
  hidden = false,
  onOpenSuiteSettings,
  children,
}: CaseJudgeAnswerProps) {
  const { requestGoalCompletion, canRequest } = useGoalCompletion(run);
  const models = useContext(ModelDisplayNamesContext);
  // The run supplies only what the answer doesn't carry: the judge's role,
  // and a threshold for a verdict that saved none.
  const state = goalJudgeDisplay(goalJudge, {
    hidden,
    gating: goalRole ? goalRole === "required" : goalJudgeIsRequired(run),
    requiredCase: goalRole === "required",
    threshold:
      run?.goalCompletion?.threshold ??
      run?.configSnapshot?.judgeConfig?.goalCompletion?.threshold ??
      GOAL_COMPLETION_DEFAULTS.threshold,
  });
  if (!state) return null;

  const modelUsed =
    (goalJudge?.status === "scored" ? goalJudge.verdict.model : null) ??
    run?.goalCompletion?.modelUsed;
  return (
    <JudgeAnswerRow
      iterationId={iterationId}
      inline
      state={state}
      {...(modelUsed ? { model: modelDisplayName(modelUsed, models) } : {})}
      onRetry={
        canRequest && state.kind !== "needsOrgModel"
          ? () => requestGoalCompletion({ scope: "failed" }, true)
          : undefined
      }
      onOpenSuiteSettings={onOpenSuiteSettings}
    >
      {children}
    </JudgeAnswerRow>
  );
}

/** The answer row for an iteration whose row doesn't carry its answer. */
export function IterationCaseJudgeAnswer({
  iterationId,
  ...props
}: Omit<CaseJudgeAnswerProps, "goalJudge"> & { iterationId: string }) {
  return (
    <CaseJudgeAnswer
      iterationId={iterationId}
      {...props}
      goalJudge={useIterationGoalJudge(iterationId)}
    />
  );
}
