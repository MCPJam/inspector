import {
  formatQuickRunExecutionFailure,
  QUICK_RUN_INCOMPLETE_MESSAGE,
  type QuickRunExecutionSummary,
} from "@/shared/eval-stream-events";

export function summarizeQuickRunIterations(
  iterations: readonly unknown[],
): QuickRunExecutionSummary {
  let completed = 0;
  let failed = 0;
  let inProgress = 0;
  let skipped = 0;
  let unavailable = 0;
  const summarized: NonNullable<QuickRunExecutionSummary["iterations"]> = [];
  for (const iteration of iterations) {
    const row = iteration && typeof iteration === "object"
      ? iteration as Record<string, unknown>
      : {};
    const status = row.status;
    const iterationStatus = quickRunIterationStatus(status);
    if (iterationStatus === "completed") completed++;
    else if (iterationStatus === "in_progress") inProgress++;
    else if (iterationStatus === "skipped") skipped++;
    else if (iterationStatus === "unavailable" || iterationStatus === "cancelled") {
      unavailable++;
    } else failed++;
    summarized.push({
      ...(typeof row._id === "string" ? { iterationId: row._id } : {}),
      status: iterationStatus,
      ...(typeof row.result === "string" ? { result: row.result } : {}),
    });
  }
  return {
    total: iterations.length,
    completed,
    failed,
    inProgress,
    skipped,
    unavailable,
    iterations: summarized,
  };
}

function quickRunIterationStatus(
  status: unknown,
): NonNullable<QuickRunExecutionSummary["iterations"]>[number]["status"] {
  switch (status) {
    case "completed":
    case "failed":
    case "timed_out":
    case "setup_failed":
    case "left_recording":
    case "cancelled":
    case "skipped":
    case "unavailable":
      return status;
    case "pending":
    case "running":
      return "in_progress";
    default:
      return "unavailable";
  }
}

export function quickRunUnavailableIteration(outcome?: {
  evaluation?: { passed?: boolean };
  infraError?: unknown;
  leftRecording?: boolean;
  timedOut?: boolean;
  skipped?: boolean;
  creditsExhausted?: boolean;
  nativeHarnessTrialRefusal?: string;
}) {
  if (outcome?.timedOut) return { status: "timed_out", result: "timed_out" };
  if (outcome?.leftRecording) {
    return { status: "left_recording", result: "left_recording" };
  }
  if (outcome?.infraError || outcome?.creditsExhausted) {
    return { status: "failed", result: "failed" };
  }
  if (outcome?.nativeHarnessTrialRefusal) {
    return { status: "setup_failed", result: "failed" };
  }
  if (outcome?.skipped) return { status: "skipped", result: "failed" };
  return { status: "unavailable", result: "unavailable" };
}

export function quickRunPrimaryIteration<T>(
  iterations: readonly T[],
): (T & { _id: string }) | null {
  const first = iterations[0];
  if (!first || typeof first !== "object" || !("_id" in first)) return null;
  return typeof first._id === "string" ? first as T & { _id: string } : null;
}

/** A completed case has a verdict even when its assertions failed. A setup
 * failure has a saved iteration too, but the case never ran. */
export function quickRunResponse(
  iteration: unknown,
  replayed = false,
  iterations?: readonly unknown[],
) {
  const status =
    iteration && typeof iteration === "object" && "status" in iteration
      ? iteration.status
      : undefined;
  const result =
    iteration && typeof iteration === "object" && "result" in iteration
      ? iteration.result
      : undefined;
  const executionSummary = iterations
    ? summarizeQuickRunIterations(iterations)
    : undefined;
  const response = (success: boolean, message: string) => ({
    success,
    message,
    iteration,
    ...(replayed ? { replayed: true } : {}),
    ...(executionSummary ? { executionSummary } : {}),
  });
  if (executionSummary?.failed) {
    const setupFailures = iterations?.filter(
      (entry) => entry && typeof entry === "object" && "status" in entry &&
        entry.status === "setup_failed",
    ).length ?? 0;
    const executionFailures = executionSummary.failed - setupFailures;
    const message = executionFailures
      ? formatQuickRunExecutionFailure(executionFailures)
      : "Couldn't set up the quick run. Check the case history.";
    return response(
      false,
      setupFailures && executionFailures
        ? `${message} Couldn't set up ${setupFailures} ${setupFailures === 1 ? "iteration" : "iterations"}.`
        : message,
    );
  }
  if (executionSummary?.inProgress) {
    return response(true, "The quick run is still in progress.");
  }
  if (executionSummary?.skipped || executionSummary?.unavailable) {
    return response(false, QUICK_RUN_INCOMPLETE_MESSAGE);
  }
  if (
    executionSummary?.completed &&
    executionSummary.iterations?.some(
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
      return response(false, "Couldn't set up the quick run. Check the case history.");
    case "cancelled":
      return response(false, "The quick run was cancelled.");
    case "timed_out":
      return response(false, "The quick run timed out.");
    case "skipped":
      return response(false, "The quick run was skipped.");
    case "left_recording":
      return response(false, "Couldn't finish the quick run after it left its recording. Open the iteration for details.");
    case "failed":
      return response(false, formatQuickRunExecutionFailure(1));
    default:
      return response(false, "Couldn't read the quick run result. Check the case history.");
  }
}
