import type { QuickRunExecutionSummary } from "@/shared/eval-stream-events";
import type { CompareRunRecord } from "./types";

export function reconcileQuickRunExecutionSummary(
  summary: QuickRunExecutionSummary,
  iteration: NonNullable<CompareRunRecord["iteration"]>,
): QuickRunExecutionSummary {
  const iterations = summary.iterations;
  const index = iterations?.findIndex((entry) => entry.iterationId === iteration._id) ?? -1;
  if (!iterations || index < 0 || iterations[index]?.status !== "in_progress") {
    return summary;
  }

  const status = iteration.status === "pending" || iteration.status === "running"
    ? "in_progress"
    : iteration.status === "completed" ||
        iteration.status === "failed" ||
        iteration.status === "timed_out" ||
        iteration.status === "setup_failed" ||
        iteration.status === "left_recording" ||
        iteration.status === "cancelled" ||
        iteration.status === "skipped"
      ? iteration.status
      : null;
  if (!status || status === "in_progress") return summary;

  const nextIterations = iterations.map((entry, current) =>
    current === index
      ? { ...entry, status, ...(iteration.result ? { result: iteration.result } : {}) }
      : entry,
  );
  const counterFor = (entry: NonNullable<QuickRunExecutionSummary["iterations"]>[number]) =>
    entry.status === "completed"
      ? "completed"
      : entry.status === "in_progress"
        ? "inProgress"
        : entry.status === "skipped"
          ? "skipped"
          : entry.status === "unavailable" || entry.status === "cancelled"
            ? "unavailable"
            : "failed";
  const count = (rows: typeof iterations, key: string) =>
    rows.filter((entry) => counterFor(entry) === key).length;
  const withUnknown = (key: string, current: number) =>
    Math.max(current - count(iterations, key), 0) + count(nextIterations, key);

  return {
    ...summary,
    completed: withUnknown("completed", summary.completed),
    failed: withUnknown("failed", summary.failed),
    inProgress: withUnknown("inProgress", summary.inProgress),
    skipped: withUnknown("skipped", summary.skipped ?? 0),
    unavailable: withUnknown("unavailable", summary.unavailable ?? 0),
    iterations: nextIterations,
  };
}
