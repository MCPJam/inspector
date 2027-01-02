import {
  computeIterationResult,
  computeMeasuredIterationResult,
} from "../evals/pass-criteria";
import { isAccountLimitStoppedIteration } from "@/lib/limit-refusal-adapter";
import {
  iterationLatencyP95,
  sumIterationCost,
  runClientIdentity,
  snapshotTestModels,
} from "../evals/helpers";
import type {
  EvalIteration,
  EvalSuiteRun,
  EvalSuiteRunListItem,
} from "../evals/types";
import {
  iterationTargetKey,
  modelIdFromTargetKey,
  runIterationTargetKey,
  runTargetKey,
  targetKeyLabels,
} from "@/lib/eval-target-key";

export function launchRuns<TRun extends EvalSuiteRunListItem>(
  run: TRun,
  runs: readonly TRun[],
) {
  return [
    run,
    ...runs.filter(
      (candidate) =>
        candidate._id !== run._id &&
        candidate.suiteId === run.suiteId &&
        Boolean(run.runGroupId) &&
        candidate.runGroupId === run.runGroupId,
    ),
  ].sort(
    (a, b) =>
      (a.runNumber ?? 0) - (b.runNumber ?? 0) ||
      (a.createdAt ?? 0) - (b.createdAt ?? 0) ||
      a._id.localeCompare(b._id),
  );
}

export function resultCounts(iterations: readonly EvalIteration[]) {
  const counts = {
    passed: 0,
    failed: 0,
    stopped: 0,
    pending: 0,
    cancelled: 0,
    setupFailed: 0,
    leftRecording: 0,
  };
  for (const iteration of iterations) {
    if (isAccountLimitStoppedIteration(iteration)) {
      counts.stopped++;
      continue;
    }
    const result = computeIterationResult(iteration);
    if (result === "passed") counts.passed++;
    else if (result === "failed" || result === "timed_out") counts.failed++;
    else if (result === "cancelled") counts.cancelled++;
    // Finished, but neither passed nor failed: its script is out of date.
    else if (result === "left_recording") counts.leftRecording++;
    else if (result === "setup_failed") counts.setupFailed++;
    else counts.pending++;
  }
  return counts;
}

/**
 * {@link resultCounts} over the rows a PASS RATE may count: a row OUR
 * infrastructure failed is left out (`computeMeasuredIterationResult`).
 * Labels (`cellResult`) keep reading every row.
 */
export function measuredResultCounts(iterations: readonly EvalIteration[]) {
  return resultCounts(
    iterations.filter(
      (iteration) =>
        computeMeasuredIterationResult(iteration) !== "infra_error",
    ),
  );
}

export function passFraction(counts: ReturnType<typeof resultCounts>, size: number) {
  const total = size - counts.setupFailed;
  return total ? `${counts.passed}/${total}` : "—";
}

/** Match the overall result displayed for a case/client/model cell. */
export function cellResult(iterations: readonly EvalIteration[]) {
  if (!iterations.length) return null;
  const counts = resultCounts(iterations);
  if (counts.pending) return "pending";
  if (counts.failed) return "failed";
  if (counts.stopped) return "stopped";
  if (counts.setupFailed) return "setup_failed";
  if (counts.leftRecording) return "left_recording";
  if (counts.cancelled) return "cancelled";
  return "passed";
}

/** A cell's iterations as its test case page lists them: failures, then running, then the rest. */
export function cellIterationOrder(items: readonly EvalIteration[]) {
  const rank = (item: EvalIteration) =>
    ["failed", "timed_out"].includes(computeIterationResult(item))
      ? 0
      : computeIterationResult(item) === "pending"
        ? 1
        : 2;
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index);
}

export function matrixCaseKey(iteration: EvalIteration): string {
  return (
    iteration.testCaseId ??
    iteration.testCaseSnapshot?.caseKey ??
    `title:${iteration.testCaseSnapshot?.title ?? iteration._id}`
  );
}

export const CLIENT_DEFAULT_TARGET = "Client default";

export function resultsTargetKey(
  run: EvalSuiteRunListItem,
  iteration?: EvalIteration,
) {
  return (
    runIterationTargetKey(run, iteration) ??
    runTargetKey(run) ??
    run.client?.modelId ??
    CLIENT_DEFAULT_TARGET
  );
}

export function describeRunTargets<TRun extends EvalSuiteRunListItem>(
  run: TRun,
  iterations: readonly EvalIteration[],
  snapshotTests: EvalSuiteRun["configSnapshot"]["tests"],
  hostNamesById?: ReadonlyMap<string, string | null>,
) {
  const models = new Map<string, EvalIteration[]>();
  for (const iteration of iterations) {
    const key = resultsTargetKey(run, iteration);
    const bucket = models.get(key);
    if (bucket) bucket.push(iteration);
    else models.set(key, [iteration]);
  }
  // Only seed from the snapshot until the run starts recording iterations.
  if (!models.size && !run.effectiveModelId) {
    for (const test of snapshotTests) {
      const entries = snapshotTestModels(test);
      if (!entries.length) models.set(resultsTargetKey(run), []);
      for (const entry of entries) {
        models.set(iterationTargetKey({ testCaseSnapshot: entry }) ?? entry.model, []);
      }
    }
  }
  if (!models.size) models.set(resultsTargetKey(run), []);

  const client = runClientIdentity(run, hostNamesById).name;
  return [...models].map(([targetKey, rows]) => ({
    key: JSON.stringify([run._id, targetKey]),
    run,
    client,
    targetKey,
    modelId: targetKey === CLIENT_DEFAULT_TARGET ? undefined : modelIdFromTargetKey(targetKey),
    iterations: rows,
  }));
}

export function labelRunTargets<T extends { targetKey: string }>(targets: T[]) {
  const labels = targetKeyLabels(
    targets
      .map(({ targetKey }) => targetKey)
      .filter((key) => key !== CLIENT_DEFAULT_TARGET),
  );
  return targets.map((target) => ({
    ...target,
    model: labels.get(target.targetKey) ?? CLIENT_DEFAULT_TARGET,
  }));
}

export function buildRunResultsMatrix<TRun extends EvalSuiteRunListItem>({
  run,
  runs,
  iterations,
  hostNamesById,
}: {
  run: TRun;
  runs: readonly TRun[];
  iterations: readonly EvalIteration[];
  hostNamesById: ReadonlyMap<string, string | null>;
}) {
  const scopedRuns = launchRuns(run, runs);
  const cases = new Map<
    string,
    { key: string; title: string; testCaseId?: string }
  >();
  const targets = scopedRuns.flatMap((targetRun) => {
    const targetIterations = iterations.filter(
      (iteration) => iteration.suiteRunId === targetRun._id,
    );
    for (const iteration of targetIterations) {
      const key = matrixCaseKey(iteration);
      cases.set(key, {
        key,
        title: iteration.testCaseSnapshot?.title ?? "Untitled case",
        testCaseId: iteration.testCaseId,
      });
    }
    // The launch snapshot knows every case the run intends to execute, so it
    // is the case list for a QUEUED run and still the case list for one in
    // flight — a case the recorder has not reached yet belongs on screen as an
    // empty cell, not missing until its first iteration lands.
    const snapshotTests =
      "tests" in (targetRun.configSnapshot ?? {})
        ? (targetRun as unknown as EvalSuiteRun).configSnapshot.tests
        : [];
    for (const test of snapshotTests) {
      // Key onto the recorded iteration when this case HAS started, so it does
      // not also render as a second, title-keyed row.
      const recorded = targetIterations.find(
        (item) => item.testCaseSnapshot?.title === test.title,
      );
      const key =
        test.testCaseId ??
        (recorded ? matrixCaseKey(recorded) : `title:${test.title}`);
      if (!cases.has(key))
        cases.set(key, { key, title: test.title, testCaseId: test.testCaseId });
    }
    const descriptors = describeRunTargets(targetRun, targetIterations, snapshotTests, hostNamesById);
    return descriptors.map((target) => ({
      ...target,
      counts: resultCounts(target.iterations),
      p95Ms: iterationLatencyP95(target.iterations),
      cost: sumIterationCost(target.iterations),
      cells: new Map(
        [...cases.keys()].map((key) => [
          key,
          target.iterations.filter((item) => matrixCaseKey(item) === key),
        ]),
      ),
    }));
  });
  const rows = [...cases.values()].sort((a, b) => {
    const failures = (key: string) =>
      targets.reduce(
        (sum, target) => sum + resultCounts(target.cells.get(key) ?? []).failed,
        0,
      );
    return failures(b.key) - failures(a.key) || a.title.localeCompare(b.title);
  });
  return { targets: labelRunTargets(targets), rows };
}
export type RunResultsMatrixData = ReturnType<typeof buildRunResultsMatrix>;
