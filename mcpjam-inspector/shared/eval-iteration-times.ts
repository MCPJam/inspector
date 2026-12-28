/**
 * When an eval iteration's execution ended.
 *
 * `updatedAt` also moves when a judge saves evidence after the run, so it is
 * only the end time on rows saved before the backend recorded `finishedAt`.
 */
export type EvalIterationTimes = {
  startedAt?: number;
  finishedAt?: number;
  updatedAt: number;
};

export function iterationFinishedAt(
  iteration: Pick<EvalIterationTimes, "finishedAt" | "updatedAt">,
): number {
  return iteration.finishedAt ?? iteration.updatedAt;
}

/** Execution time, or `null` when it never started or the stamps disagree. */
export function iterationDurationMs(
  iteration: EvalIterationTimes,
): number | null {
  if (typeof iteration.startedAt !== "number") return null;
  const end = iterationFinishedAt(iteration);
  return end >= iteration.startedAt ? end - iteration.startedAt : null;
}
