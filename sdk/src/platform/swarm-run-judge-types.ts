/**
 * Grading a swarm run's sessions again, as the API takes and answers it, and
 * the documented keys of a session's `goalScore`. Interfaces, so the
 * Inspector's OpenAPI parity test can compare them with the published
 * schemas.
 */
import type { ModelSelection } from "../host-config/model-selection.js";

/**
 * Which sessions to grade and on which judge. With no `sessionIds`, every
 * session of the swarm run without a verdict (no grade, or a failed one).
 */
export interface PlatformSwarmRunJudgeBody {
  /** At most 200 sessions of this swarm run. */
  sessionIds?: string[];
  /** Judge model for these grades only; defaults to each goal run's own. */
  model?: string;
  /** The judge's full selection; names `model` when both are sent. */
  modelSelection?: ModelSelection;
}

/** A named session left as it was, and why. */
export interface PlatformSwarmRunJudgeSkip {
  sessionId: string;
  /** `has_verdict`: it has a completed grade. `grading`: one is running. */
  reason: "has_verdict" | "grading";
}

/** The receipt: the grades are queued; read the sessions for the results. */
export interface PlatformSwarmRunJudgeRequested {
  swarmRunId: string;
  projectId: string;
  status: "pending";
  /** Only for named sessions: the ones left as they were. */
  skipped?: PlatformSwarmRunJudgeSkip[];
}

/**
 * The one retry a grade got after its default judge failed with
 * `judge_context_limit`, `judge_model_limits_unknown` or
 * `judge_output_invalid`. `model` names the retry's model; `skipped` says why
 * no retry call was made.
 */
export interface PlatformSwarmJudgeRetry {
  fromModel: string;
  fromErrorCode: string;
  model?: string;
  skipped?:
    | "judge_picked"
    | "organization_keys"
    | "sponsored"
    | "no_eligible_model"
    | "spend_refused";
}

/**
 * The goal judge's stored record for a session. Read the session's grade from
 * `judges.goalCompletion`. Keys other than these are undocumented.
 */
export interface PlatformSessionGoalScore {
  retry?: PlatformSwarmJudgeRetry;
  /**
   * On a completed grade: whether the session said correctly that the server
   * cannot do what was asked. Beside the verdict, never part of it. Absent on
   * grades made before the mark.
   */
  limitationExplained?: boolean;
  [key: string]: unknown;
}
