import {
  formatQuickRunExecutionFailure,
  type QuickRunExecutionSummary,
} from "@/shared/eval-stream-events";

export function summarizeQuickRunIterations(
  iterations: readonly unknown[],
): QuickRunExecutionSummary {
  let completed = 0;
  let failed = 0;
  let inProgress = 0;
  const summarized: NonNullable<QuickRunExecutionSummary["repetitions"]> = [];
  for (const iteration of iterations) {
    const row = iteration && typeof iteration === "object"
      ? iteration as Record<string, unknown>
      : {};
    const status = row.status;
    const repetitionStatus = status === "completed"
      ? "completed"
      : status === "pending" || status === "running"
        ? "in_progress"
        : "failed";
    if (repetitionStatus === "completed") completed++;
    else if (repetitionStatus === "in_progress") inProgress++;
    else failed++;
    summarized.push({
      ...(typeof row._id === "string" ? { iterationId: row._id } : {}),
      status: repetitionStatus,
      ...(typeof row.result === "string" ? { result: row.result } : {}),
    });
  }
  return { total: iterations.length, completed, failed, inProgress, repetitions: summarized };
}

export function quickRunUnavailableIteration(outcome?: {
  evaluation?: { passed?: boolean };
  infraError?: unknown;
  leftRecording?: boolean;
}) {
  return outcome?.evaluation?.passed === false &&
    !outcome.infraError &&
    !outcome.leftRecording
    ? { status: "completed", result: "failed" }
    : { status: "running" };
}

/** A completed case has a verdict even when its assertions failed. A setup
 * failure has a saved iteration too, but the case never ran. */
export function quickRunResponse(
  iteration: unknown,
  replayed = false,
  repetitions?: readonly unknown[],
) {
  const status =
    iteration && typeof iteration === "object" && "status" in iteration
      ? iteration.status
      : undefined;
  const result =
    iteration && typeof iteration === "object" && "result" in iteration
      ? iteration.result
      : undefined;
  const executionSummary = repetitions
    ? summarizeQuickRunIterations(repetitions)
    : undefined;
  const response = (success: boolean, message: string) => ({
    success,
    message,
    iteration,
    ...(replayed ? { replayed: true } : {}),
    ...(executionSummary ? { executionSummary } : {}),
  });
  if (executionSummary?.failed) {
    const setupFailures = repetitions?.filter(
      (entry) => entry && typeof entry === "object" && "status" in entry &&
        entry.status === "setup_failed",
    ).length ?? 0;
    const executionFailures = executionSummary.failed - setupFailures;
    const message = executionFailures
      ? formatQuickRunExecutionFailure(executionFailures)
      : "Couldn't set up the quick run. Open the iteration for details.";
    return response(
      false,
      setupFailures && executionFailures
        ? `${message} Couldn't set up ${setupFailures} ${setupFailures === 1 ? "repetition" : "repetitions"}.`
        : message,
    );
  }
  if (executionSummary?.inProgress) {
    return response(true, "The quick run is still in progress.");
  }
  if (
    executionSummary?.completed &&
    executionSummary.repetitions?.some(
      (entry) => entry.status === "completed" && entry.result === "failed",
    )
  ) {
    return response(true, "The quick run completed with a failed verdict.");
  }
  switch (status) {
    case "completed":
      return response(
        true,
        result === "failed"
          ? "The quick run completed with a failed verdict."
          : "The quick run completed.",
      );
    case "pending":
    case "running":
      return response(true, "The quick run is still in progress.");
    case "setup_failed":
      return response(false, "Couldn't set up the quick run. Open the iteration for details.");
    case "cancelled":
      return response(false, "The quick run was cancelled.");
    case "timed_out":
      return response(false, "The quick run timed out.");
    case "skipped":
      return response(false, "The quick run was skipped.");
    case "left_recording":
      return response(false, "Couldn't finish the quick run after it left its recording. Open the iteration for details.");
    case "failed":
      return response(false, "Couldn't finish the quick run. Open the iteration for details.");
    default:
      return response(false, "Couldn't read the quick run result. Check the case history.");
  }
}
