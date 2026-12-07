import type { EvalIteration } from "@/components/evals/types";

/**
 * When the iteration's execution ended.
 *
 * `updatedAt` also moves when a judge saves evidence after the run, so it is
 * only the end time on rows saved before the backend recorded `finishedAt`.
 */
export function iterationFinishedAt(
  iteration: Pick<EvalIteration, "finishedAt" | "updatedAt">,
): number {
  return iteration.finishedAt ?? iteration.updatedAt;
}

/** Execution time, or `null` when it never started or the stamps disagree. */
export function iterationDurationMs(
  iteration: Pick<EvalIteration, "startedAt" | "finishedAt" | "updatedAt">,
): number | null {
  if (typeof iteration.startedAt !== "number") return null;
  const end = iterationFinishedAt(iteration);
  return end >= iteration.startedAt ? end - iteration.startedAt : null;
}
