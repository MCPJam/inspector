import type { QuickRunExecutionSummary } from "@/shared/eval-stream-events";
import type { EvalIteration } from "./types";

export function reconcileQuickRunExecutionSummary(
  summary: QuickRunExecutionSummary,
  persistedIterations: readonly EvalIteration[],
): QuickRunExecutionSummary {
  const iterations = summary.iterations;
  if (!iterations?.some((entry) => entry.status === "in_progress")) {
    return summary;
  }

  const persistedById = new Map(
    persistedIterations.map((iteration) => [iteration._id, iteration]),
  );
  let changed = false;
  const nextIterations = iterations.map((entry) => {
    if (entry.status !== "in_progress" || !entry.iterationId) return entry;
    const iteration = persistedById.get(entry.iterationId);
    if (!iteration) return entry;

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
    if (!status || status === "in_progress") return entry;

    changed = true;
    return {
      ...entry,
      status,
      ...(iteration.result !== undefined && iteration.result !== null
        ? { result: iteration.result }
        : {}),
    };
  });
  if (!changed) return summary;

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
