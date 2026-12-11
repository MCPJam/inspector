/**
 * Evaluation report vocabulary: a report's steps, checkpoints and actions, the
 * enums its document uses and the review values. It imports nothing. The
 * document is `evaluation-report.ts`, built from the sections in
 * `evaluation-report-template.ts` and `evaluation-report-extensions.ts`; the
 * rules across its sections are in `evaluation-report-rules.ts`.
 */

export const EVALUATION_REPORT_CONTRACT_VERSION = 1;
/** The template schema version this contract ports. */
export const EVALUATION_REPORT_TEMPLATE_SCHEMA_VERSION = 6;

/** A report's steps in order, then its two end states. */
export const EVALUATION_REPORT_STEPS = [
  "coverage",
  "inventory_review",
  "generation",
  "goals_review",
  "launching",
  "running",
  "drafting",
  "report_review",
  "published",
  "failed",
  "cancelled",
] as const;
/** Checkpoints 1 to 3: the steps that wait for a person. */
export const EVALUATION_REPORT_CHECKPOINTS = [
  "inventory_review",
  "goals_review",
  "report_review",
] as const;
/**
 * What `continue_report` does at the step it names: approve a checkpoint,
 * retry a failed launch, re-draft from the same sessions (the next version
 * number and a fresh sample), or cancel. `evaluationReportActionAllowed`
 * says which steps each answers.
 */
export const EVALUATION_REPORT_ACTIONS = [
  "approve",
  "retry",
  "redraft",
  "cancel",
  "save",
] as const;
/** What a running report waits for before drafting. */
export const EVALUATION_REPORT_WAITING_FOR = [
  "runs",
  "judge",
  "findings",
  "analysis",
] as const;
export const EVALUATION_REPORT_SURFACES = ["ui", "api", "mcp"] as const;
/**
 * How the coverage search ended: `complete`; `partial` when it stopped at its
 * time limit or a page couldn't be read; `by_hand` when it couldn't run and a
 * person wrote the inventory.
 */
export const EVALUATION_REPORT_COVERAGE_OUTCOMES = [
  "complete",
  "partial",
  "by_hand",
] as const;
export const EVALUATION_REPORT_SOURCE_STATUSES = [
  "read",
  "unreadable",
  "not_read",
] as const;
export const EVALUATION_REPORT_SOURCE_ORIGINS = [
  "search",
  "website",
  "previous_report",
  "hand",
] as const;
export const EVALUATION_REPORT_FEATURE_ORIGINS = ["search", "hand"] as const;
/** Checkpoint 2's answer to "is the connected account a test account?". */
export const EVALUATION_REPORT_TEST_ACCOUNT_ANSWERS = ["yes", "no"] as const;
/**
 * The template's `pass`, `fail` and `error`, plus two the goal judge needs:
 * `not_graded` and `judge_error` are shown as themselves, never as failures.
 */
export const EVALUATION_REPORT_RUN_STATUSES = [
  "pass",
  "fail",
  "error",
  "not_graded",
  "judge_error",
] as const;
/** The goal judge's statuses, named as `goal-judge-result.ts` names them. */
export const EVALUATION_REPORT_JUDGE_STATUSES = [
  "scored",
  "error",
  "running",
  "queued",
  "not_requested",
  "skipped",
  "not_applicable",
] as const;
export const EVALUATION_REPORT_SEVERITIES = [
  "Critical",
  "High",
  "Medium",
  "Low",
  "Info",
] as const;
/** User Value Chain stages, as the template names them. */
export const EVALUATION_REPORT_STAGES = [
  "connection",
  "discovery",
  "selection",
  "call",
  "response",
  "value",
] as const;
export const EVALUATION_REPORT_EXCLUSION_CATEGORIES = [
  "execution_infrastructure",
  "test_setup",
  "unattributed",
] as const;
export const EVALUATION_REPORT_CHECK_STATUSES = [
  "pass",
  "fail",
  "not_applicable",
  "unassessed",
] as const;
export const EVALUATION_REPORT_CLIENT_ICONS = [
  "claude",
  "chatgpt",
  "copilot",
  "cursor",
  "generic",
] as const;
export const EVALUATION_REPORT_INSTRUMENTS = [
  "CLI",
  "SDK",
  "Inspector",
] as const;
export const EVALUATION_REPORT_WRITE_PREPARATIONS = [
  "reset",
  "isolate",
  "read_only",
] as const;
/**
 * What a product link points at. Readers build URLs from these; the document
 * stores no paths. A trace is read through its session.
 */
export const EVALUATION_REPORT_LINK_KINDS = [
  "server",
  "swarm",
  "swarm_run",
  "goal_run",
  "session",
  "persona",
  "goal",
  "client",
  "environment",
  "finding",
  "conformance_run",
] as const;
/** Tool error vocabulary, as `tool-errors-types.ts` names it. */
export const EVALUATION_REPORT_TOOL_ERROR_STOPPED_AT = [
  "client",
  "transport",
  "server",
  "tool",
  "unknown",
] as const;
export const EVALUATION_REPORT_TOOL_ERROR_CAUSES = [
  "agent_arguments",
  "rate_limit",
  "validation",
  "auth",
  "state",
  "runtime",
  "unknown",
] as const;
export const EVALUATION_REPORT_TOOL_ERROR_BASES = [
  "recorded_check",
  "stored_schema",
  "error_code",
  "error_text",
  "none",
] as const;
export const EVALUATION_REPORT_SEEDED_RECORD_ORIGINS = [
  "setup",
  "tool_result",
] as const;

/** Judged sessions a reviewer checks at checkpoint 3, or all if fewer. */
export const EVALUATION_REPORT_VERDICT_SAMPLE_SIZE = 10;
/** Disagreements in the sample that block publishing. */
export const EVALUATION_REPORT_BLOCKING_DISAGREEMENTS = 2;
/** What readers show for an analysis label that is null. */
export const EVALUATION_REPORT_UNCLASSIFIED_LABEL = "Other / unclassified";

export type EvaluationReportStep = (typeof EVALUATION_REPORT_STEPS)[number];
export type EvaluationReportCheckpoint =
  (typeof EVALUATION_REPORT_CHECKPOINTS)[number];
export type EvaluationReportAction = (typeof EVALUATION_REPORT_ACTIONS)[number];
export type EvaluationReportWaitingFor =
  (typeof EVALUATION_REPORT_WAITING_FOR)[number];
export type EvaluationReportSurface =
  (typeof EVALUATION_REPORT_SURFACES)[number];
export type EvaluationReportCoverageOutcome =
  (typeof EVALUATION_REPORT_COVERAGE_OUTCOMES)[number];
export type EvaluationReportSourceStatus =
  (typeof EVALUATION_REPORT_SOURCE_STATUSES)[number];
export type EvaluationReportTestAccountAnswer =
  (typeof EVALUATION_REPORT_TEST_ACCOUNT_ANSWERS)[number];
export type EvaluationReportRunStatus =
  (typeof EVALUATION_REPORT_RUN_STATUSES)[number];
export type EvaluationReportJudgeStatus =
  (typeof EVALUATION_REPORT_JUDGE_STATUSES)[number];
export type EvaluationReportSeverity =
  (typeof EVALUATION_REPORT_SEVERITIES)[number];
export type EvaluationReportStage = (typeof EVALUATION_REPORT_STAGES)[number];
export type EvaluationReportExclusionCategory =
  (typeof EVALUATION_REPORT_EXCLUSION_CATEGORIES)[number];
export type EvaluationReportLinkKind =
  (typeof EVALUATION_REPORT_LINK_KINDS)[number];

export function isEvaluationReportCheckpoint(
  step: string
): step is EvaluationReportCheckpoint {
  return (EVALUATION_REPORT_CHECKPOINTS as readonly string[]).includes(step);
}

/**
 * Whether `action` answers a report at `step`. Cancelling works at every step
 * but `published`, and cancelling a cancelled report changes nothing.
 */
export function evaluationReportActionAllowed(
  action: EvaluationReportAction,
  step: EvaluationReportStep
): boolean {
  switch (action) {
    case "approve":
      return isEvaluationReportCheckpoint(step);
    case "retry":
      return step === "launching";
    case "redraft":
      return step === "report_review" || step === "published";
    case "cancel":
      return step !== "published";
    case "save":
      return step === "inventory_review" || step === "goals_review";
  }
}

/**
 * A session's status in the report. `error` when the session itself failed;
 * otherwise the judge decides: a score is pass or fail, a judge error is
 * `judge_error`, and every other judge status is `not_graded`.
 */
export function evaluationReportRunStatus(
  sessionErrored: boolean,
  judge:
    | { status: "scored"; passed: boolean }
    | { status: Exclude<EvaluationReportJudgeStatus, "scored"> }
): EvaluationReportRunStatus {
  if (sessionErrored) return "error";
  if (judge.status === "scored") return judge.passed ? "pass" : "fail";
  return judge.status === "error" ? "judge_error" : "not_graded";
}
