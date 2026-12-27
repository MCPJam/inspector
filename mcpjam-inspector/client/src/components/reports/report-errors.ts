/**
 * A failed report write as the error card shows it. The title names the
 * action; the route's own sentence follows when it sent one; anything else
 * stays behind the card's details.
 */
import { describeError, type NormalizedError } from "@mcpjam/sdk/browser";
import { ReportRequestError } from "./report-api";

export type ReportWriteFailure = { error: NormalizedError; retryable: boolean };

/** `title` is the action that failed, such as "Couldn't approve the inventory". */
export function reportWriteFailure(
  title: string,
  error: unknown,
): ReportWriteFailure {
  const known = error instanceof ReportRequestError;
  return {
    error: {
      ...describeError(error),
      slug: "reports/write-failed",
      title,
      oneLine: known
        ? error.message
        : "Reload the report to see its latest changes, then try again.",
      likelyCauses: [],
      nextSteps: [],
    },
    // A refusal says what to change; the same request again would be refused again.
    retryable: !known || error.status === 0 || error.status >= 500,
  };
}

/** Reloading would discard the editor's private changes after a failed save. */
export function reportPlanningSaveFailure(error: unknown): ReportWriteFailure {
  const failure = reportWriteFailure(
    "Couldn't save your planning edits. Review them and try again.",
    error,
  );
  const conflict = error instanceof ReportRequestError && error.status === 409;
  if (!conflict && !failure.retryable) return failure;
  return {
    ...failure,
    error: {
      ...failure.error,
      oneLine: conflict
        ? "Your edits are still here. Review the other reviewer’s saved changes before saving again."
        : "Your edits are still on this page.",
    },
  };
}
