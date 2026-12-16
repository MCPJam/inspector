/**
 * Which cases of a Run all are running and which have not started yet.
 *
 * Everything here reads what the run page already holds: each iteration's
 * `status` and `startedAt`, and the limit the selected run froze at launch
 * (`configSnapshot.executionBudgets.maxConcurrentCases`). A case can wait for
 * that limit, or for a sandbox or browser client when there is none; the
 * runner does not record which, so the page says Queued either way.
 */
import { runIterationTargetKey } from "@/lib/eval-target-key";
import type { EvalIteration, EvalSuiteRunListItem } from "../evals/types";
import { cellResult, matrixCaseKey } from "./run-results-matrix-model";

export type CaseQueueState = "queued" | "running";

/**
 * One case on one client and model. Queued: every iteration is pending and
 * none has started. Running: one is running, or some finished while others
 * still wait. Null: nothing is pending or running, so the case shows its
 * result.
 */
export function caseQueueState(
  items: readonly Pick<EvalIteration, "status" | "startedAt">[],
): CaseQueueState | null {
  if (items.some((item) => item.status === "running")) return "running";
  const waiting = items.filter((item) => item.status === "pending");
  if (waiting.length === 0) return null;
  const untouched =
    waiting.length === items.length &&
    waiting.every((item) => item.startedAt == null);
  return untouched ? "queued" : "running";
}

export type CellStatus =
  | "passed"
  | "failed"
  | "cancelled"
  | "left_recording"
  | "setup_failed"
  | CaseQueueState;

/**
 * What a results cell says and what the Status filter matches: the cell's
 * result, with an unfinished case split into Running and Queued.
 */
export function cellStatus(
  items: readonly EvalIteration[],
): CellStatus | null {
  const result = cellResult(items);
  if (result !== "pending") return result;
  return caseQueueState(items) === "queued" ? "queued" : "running";
}

export type QueueCounts = { running: number; queued: number };

export const NO_QUEUE: QueueCounts = Object.freeze({ running: 0, queued: 0 });

/**
 * Running and queued CASES of one run, keyed the way the results matrix keys
 * its cells. A case counts once whatever its iteration count, because the
 * limit is counted in cases.
 */
export function runQueueCounts(
  run: EvalSuiteRunListItem,
  iterations: readonly EvalIteration[],
): QueueCounts {
  const cases = new Map<string, EvalIteration[]>();
  for (const iteration of iterations) {
    if (iteration.suiteRunId !== run._id) continue;
    const key = JSON.stringify([
      runIterationTargetKey(run, iteration) ?? null,
      matrixCaseKey(iteration),
    ]);
    const items = cases.get(key);
    if (items) items.push(iteration);
    else cases.set(key, [iteration]);
  }
  const counts = { running: 0, queued: 0 };
  for (const items of cases.values()) {
    const state = caseQueueState(items);
    if (state) counts[state] += 1;
  }
  return counts;
}

export function sumQueueCounts(all: readonly QueueCounts[]): QueueCounts {
  return all.reduce(
    (sum, counts) => ({
      running: sum.running + counts.running,
      queued: sum.queued + counts.queued,
    }),
    NO_QUEUE,
  );
}

/** "1 running, 11 queued" or "12 running"; null when nothing runs or waits. */
export function queueCountsLabel({
  running,
  queued,
}: QueueCounts): string | null {
  if (queued > 0) return `${running} running, ${queued} queued`;
  if (running > 0) return `${running} running`;
  return null;
}

/** The limit this run froze at launch; null when its suite set none. */
export function runConcurrencyLimit(run: {
  configSnapshot?: { executionBudgets?: { maxConcurrentCases?: number } };
}): number | null {
  const limit = run.configSnapshot?.executionBudgets?.maxConcurrentCases;
  return typeof limit === "number" && limit >= 1 ? limit : null;
}

/** The run header's line under the scope line. */
export function concurrencyLimitLine(limit: number, runCount: number): string {
  return runCount > 1
    ? `Max concurrent cases is ${limit}, shared by every client and model in this Run all.`
    : `Max concurrent cases is ${limit} for this Run all.`;
}
