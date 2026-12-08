/**
 * The judge row's state from the backend's answer for one iteration.
 *
 * The backend decides where an iteration stands with the goal judge, from the
 * same rule the judge's job uses; this only maps that answer onto the row's
 * existing states, so it needs no new copy.
 */

import type { IterationGoalJudgeAnswer } from "@mcpjam/sdk/contract";
import type { JudgeCase } from "@/components/evals/goal-completion-presentation";
import type { JudgeAnswerState } from "./judge-answer-row";

export function answerStateFromStatus(input: {
  answer: IterationGoalJudgeAnswer;
  judgeCase: JudgeCase | null | undefined;
  threshold: number;
  gating: boolean;
  /** Withhold the answer while a blind label is being taken. */
  hidden?: boolean;
}): JudgeAnswerState {
  const { answer, judgeCase, threshold, gating } = input;
  // As in `judgeAnswerState`: only a verdict is withheld.
  if (input.hidden && judgeCase) return { kind: "withheld" };
  switch (answer.status) {
    case "not_applicable":
      if (answer.reason === "quick_run") return { kind: "quickRun" };
      if (answer.reason === "judge_off") return { kind: "suiteOff" };
      if (answer.reason === "case_opted_out") return { kind: "skipped" };
      return { kind: "notRun" };
    case "pending":
      return { kind: "judging" };
    case "scored":
    case "error":
      if (judgeCase) return { kind: "scored", judgeCase, threshold, gating };
      // The run's verdicts arrive on their own subscription, so a scored
      // answer can land a moment before its score does.
      return answer.status === "scored"
        ? { kind: "judging" }
        : { kind: "failed" };
    default:
      // `not_requested`, `queued`, and any status newer than this client.
      return { kind: "notRun" };
  }
}

/** Whether this iteration's User value still waits on the goal judge. */
export function awaitingFromStatus(answer: IterationGoalJudgeAnswer): boolean {
  if (answer.status === "pending") return true;
  return (
    (answer.status === "scored" || answer.status === "error") &&
    answer.stageDelivery === "pending"
  );
}
