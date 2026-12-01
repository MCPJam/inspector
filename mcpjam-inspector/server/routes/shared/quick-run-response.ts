/** A completed case has a verdict even when its assertions failed. A setup
 * failure has a saved iteration too, but the case never ran. */
export function quickRunResponse(iteration: unknown, replayed = false) {
  const status =
    iteration && typeof iteration === "object" && "status" in iteration
      ? iteration.status
      : undefined;
  const result =
    iteration && typeof iteration === "object" && "result" in iteration
      ? iteration.result
      : undefined;
  const response = (success: boolean, message: string) => ({
    success,
    message,
    iteration,
    ...(replayed ? { replayed: true } : {}),
  });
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
