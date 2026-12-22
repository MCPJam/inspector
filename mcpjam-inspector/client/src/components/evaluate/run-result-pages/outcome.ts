import { computeIterationResult } from "../../evals/pass-criteria";

/**
 * What a result page calls one iteration. Setup failed wins over a reported
 * result: the agent never ran, so that result is no verdict.
 */
export const iterationOutcome = (
  iteration: Parameters<typeof computeIterationResult>[0],
) =>
  iteration.status === "setup_failed"
    ? "setup_failed"
    : computeIterationResult(iteration);

export const outcomeLabel = (result: string) =>
  ({
    passed: "Passed",
    failed: "Failed",
    stopped: "Stopped",
    pending: "In progress",
    running: "Running",
    queued: "Queued",
    cancelled: "Cancelled",
    timed_out: "Timed out",
    setup_failed: "Setup failed",
    skipped: "Skipped",
    left_recording: "Left the recording",
  })[result] ?? "Unknown";
