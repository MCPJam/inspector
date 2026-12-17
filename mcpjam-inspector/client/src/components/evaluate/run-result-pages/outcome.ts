import { computeIterationResult } from "../../evals/pass-criteria";
import type { EvalIteration } from "../../evals/types";
import { creditRefusalReason } from "@/lib/eval-iteration-error";

/**
 * What a result page calls one iteration. A case refused over credits and a
 * setup failure win over a reported result: the agent never ran, so that
 * result is no verdict.
 */
export const iterationOutcome = (
  iteration: Parameters<typeof computeIterationResult>[0] &
    Partial<Pick<EvalIteration, "error" | "errorDetails" | "infraError">>,
) =>
  creditRefusalReason(iteration)
    ? "not_run"
    : iteration.status === "setup_failed"
      ? "setup_failed"
      : computeIterationResult(iteration);

export const outcomeLabel = (result: string) =>
  ({
    passed: "Passed",
    failed: "Failed",
    pending: "In progress",
    cancelled: "Cancelled",
    timed_out: "Timed out",
    setup_failed: "Setup failed",
    not_run: "Not run",
    skipped: "Skipped",
    left_recording: "Left the recording",
  })[result] ?? "Unknown";
export const outcomeTextTone = (result: string) =>
  result === "passed"
    ? "text-success"
    : result === "failed" || result === "timed_out"
      ? "text-destructive"
      : result === "pending"
        ? "text-pending"
        : result === "left_recording"
          ? "text-warning"
          : "text-muted-foreground";

export const outcomeDotTone = (result: string) =>
  result === "passed"
    ? "bg-success"
    : result === "failed" || result === "timed_out"
      ? "bg-destructive"
      : result === "pending"
        ? "bg-pending"
        : result === "left_recording"
          ? "bg-warning"
          : "bg-muted-foreground";
