/**
 * What a screen shows for the platform's goal-judge result.
 *
 * The platform decides where an iteration stands with the goal judge; this
 * maps that answer onto the answer row's states. Both switches are exhaustive:
 * a new status fails the build until it has a display, and a status newer
 * than this client shows nothing rather than a guess.
 */

import type { GoalJudgeResult } from "@mcpjam/sdk/contract";

const JUDGE_LIMIT = "This run reached its judge spending limit.";

export const JUDGE_JOB_CAP_MESSAGE =
  `${JUDGE_LIMIT} Try again with a smaller judge model.`;

export function requiredJudgeRecoveryMessage(
  capped: boolean,
  canEdit: boolean,
): string {
  if (!capped) {
    return canEdit
      ? "Grading needs an organization judge model. Choose one in suite settings, then start a new run."
      : "Grading needs an organization judge model. Ask a suite editor to choose one before starting a new run.";
  }
  return canEdit
    ? `${JUDGE_LIMIT} Choose a smaller judge model in suite settings, then start a new run.`
    : `${JUDGE_LIMIT} Ask a suite editor to choose a smaller judge model in suite settings before starting a new run.`;
}

/** The answer row's states. */
export type JudgeAnswerState =
  | {
      kind: "scored";
      score: number;
      passed: boolean;
      threshold: number;
      gating: boolean;
    }
  | { kind: "judging" }
  | { kind: "failed"; notGradedReason?: string }
  | { kind: "jobCapReached"; gating: boolean }
  | { kind: "needsOrgModel"; gating: boolean }
  | { kind: "notRun" }
  | { kind: "quickRun" }
  | { kind: "suiteOff" }
  | { kind: "skipped" }
  /** A reviewer is labelling this trial and has not revealed the verdict. */
  | { kind: "withheld" };

/** What the screen knows that the result doesn't carry. */
export type GoalJudgeDisplayOverlay = {
  /** Withhold a score while a reviewer labels the trial blind. */
  hidden?: boolean;
  requiredCase?: boolean;
  /** Whether the run's judge decides its verdict. */
  gating: boolean;
  /** For a verdict that saved no threshold of its own. */
  threshold: number;
};

/** Typed `never`, so a status with no display fails the build. */
function newerStatus(_result: never): null {
  return null;
}

/** The answer row's state, or null for no row: the platform sent no result. */
export function goalJudgeDisplay(
  result: GoalJudgeResult | undefined,
  overlay: GoalJudgeDisplayOverlay,
): JudgeAnswerState | null {
  if (!result) return null;
  switch (result.status) {
    case "not_applicable":
      if (result.reason === "quick_run") return { kind: "quickRun" };
      if (result.reason === "judge_off") return { kind: "suiteOff" };
      return { kind: "notRun" };
    case "skipped":
      return { kind: "skipped" };
    case "not_requested":
    case "queued":
      return { kind: "notRun" };
    case "running":
      return { kind: "judging" };
    case "scored":
      // Only a score is withheld. Every other state has none to leak, and the
      // label control that lifts the mask mounts beside a verdict, so masking
      // one would leave "hidden until you label" on a row nobody can label.
      if (overlay.hidden) return { kind: "withheld" };
      return {
        kind: "scored",
        score: result.verdict.score,
        passed: result.verdict.passed,
        threshold: result.verdict.threshold ?? overlay.threshold,
        gating: overlay.gating,
      };
    case "error":
      if (result.errorCode === "judge_job_cap_reached")
        return { kind: "jobCapReached", gating: overlay.gating };
      return result.errorCode === "org_keys_required"
        ? { kind: "needsOrgModel", gating: overlay.gating }
        : overlay.requiredCase || result.errorCode === "judge_gate_unresolved"
          ? {
              kind: "failed",
              notGradedReason:
                result.errorCode === "judge_context_limit"
                  ? "The evidence exceeded the judge’s context limit."
                  : "The required grade is missing or invalid.",
            }
          : { kind: "failed" };
    default:
      return newerStatus(result);
  }
}

/**
 * Whether the screen still waits on the judge: it is grading, or its answer
 * hasn't reached the iteration's User value stage yet.
 */
export function goalJudgeAwaiting(
  result: GoalJudgeResult | undefined,
): boolean {
  if (!result) return false;
  switch (result.status) {
    case "running":
      return true;
    case "scored":
      return result.stageDelivery === "pending";
    case "error":
      return (
        result.errorCode !== "org_keys_required" &&
        result.stageDelivery === "pending"
      );
    case "not_applicable":
    case "skipped":
    case "not_requested":
    case "queued":
      return false;
    default:
      return newerStatus(result) ?? false;
  }
}
