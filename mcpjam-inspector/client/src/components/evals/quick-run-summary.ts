import {
  formatQuickRunExecutionFailure,
  isQuickRunExecutionSummary,
  QUICK_RUN_INCOMPLETE_MESSAGE,
  type QuickRunExecutionSummary,
} from "@/shared/eval-stream-events";
import type { CompareRunRecord, EvalIteration } from "./types";
import { reconcileQuickRunExecutionSummary } from "./quick-run-execution-reconciliation";

type QuickRunSummaryStatus = Exclude<CompareRunRecord["status"], "idle">;

export type QuickRunExecutionSummaryEntry = {
  iterationId?: string;
  modelValue?: string;
  summary?: QuickRunExecutionSummary;
  message?: string;
};

export function resolveQuickRunIterationModelValue(
  savedModelValue: string | null | undefined,
  executionModelValue: string | null | undefined,
  fallbackModelValue: string | null | undefined,
) {
  return savedModelValue ?? executionModelValue ?? fallbackModelValue ?? undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSavedIterationId(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  return typeof value._id === "string" && value._id.length > 0
    ? value._id
    : undefined;
}

function readSummaryIterationId(value: unknown): string | undefined {
  if (!isQuickRunExecutionSummary(value)) return undefined;
  return value.iterations?.find((iteration) => iteration.iterationId)?.iterationId;
}

export function getQuickRunNavigationAnchor(value: unknown): string | undefined {
  const data = isRecord(value) ? value : {};
  const runs = Array.isArray(data.runs) ? data.runs.filter(isRecord) : [];
  const rootIterationId = readSavedIterationId(data.iteration);
  if (rootIterationId) return rootIterationId;

  const runIterationId = runs
    .map((run) => readSavedIterationId(run.iteration))
    .find((iterationId): iterationId is string => iterationId !== undefined);
  if (runIterationId) return runIterationId;

  const rootSummaryIterationId = readSummaryIterationId(data.executionSummary);
  if (rootSummaryIterationId) return rootSummaryIterationId;

  return runs
    .map((run) => readSummaryIterationId(run.executionSummary))
    .find((iterationId): iterationId is string => iterationId !== undefined);
}

export function buildQuickRunNavigationState(
  value: unknown,
  primaryIterationId: string,
) {
  const data = isRecord(value) ? value : {};
  const runs = Array.isArray(data.runs) ? data.runs.filter(isRecord) : [];
  const executions = runs.flatMap((run): QuickRunExecutionSummaryEntry[] => {
    const iteration = isRecord(run.iteration) ? run.iteration : {};
    const savedIterationId = readSavedIterationId(iteration);
    const modelValue =
      typeof run.modelValue === "string" && run.modelValue.length > 0
        ? run.modelValue
        : undefined;
    const summary = isQuickRunExecutionSummary(run.executionSummary)
      ? run.executionSummary
      : undefined;
    const executionIterationId = summary?.iterations?.some(
      (summaryIteration) => summaryIteration.iterationId === primaryIterationId,
    )
      ? primaryIterationId
      : savedIterationId ?? readSummaryIterationId(summary);
    if (!executionIterationId && !modelValue) return [];

    const message =
      typeof run.message === "string"
        ? run.message
        : savedIterationId === primaryIterationId && typeof data.message === "string"
          ? data.message
          : undefined;
    return [
      {
        ...(executionIterationId ? { iterationId: executionIterationId } : {}),
        ...(modelValue ? { modelValue } : {}),
        ...(summary ? { summary } : {}),
        ...(message ? { message } : {}),
      },
    ];
  });

  if (!executions.some((execution) => execution.iterationId === primaryIterationId)) {
    const rootIterationId = readSavedIterationId(data.iteration);
    if (runs.length === 0 || rootIterationId === primaryIterationId) {
      const summary = isQuickRunExecutionSummary(data.executionSummary)
        ? data.executionSummary
        : undefined;
      executions.push({
        iterationId: primaryIterationId,
        ...(summary ? { summary } : {}),
        ...(typeof data.message === "string" ? { message: data.message } : {}),
      });
    } else {
      executions.push({ iterationId: primaryIterationId });
    }
  }

  return {
    quickRunIterationId: primaryIterationId,
    quickRunExecutionSummaries: executions,
  };
}

export function readQuickRunCompareState(
  value: unknown,
  iterationId: string | null,
) {
  if (!isRecord(value) || !iterationId) return null;
  const state = value;
  if (state.quickRunIterationId !== iterationId) return null;
  const rawExecutions = state.quickRunExecutionSummaries;
  if (rawExecutions === undefined) {
    const summary = isQuickRunExecutionSummary(state.quickRunExecutionSummary)
      ? state.quickRunExecutionSummary
      : undefined;
    const message =
      typeof state.quickRunExecutionMessage === "string"
        ? state.quickRunExecutionMessage
        : summary
          ? undefined
          : QUICK_RUN_INCOMPLETE_MESSAGE;
    return {
      executions: [{ iterationId, summary, message }],
    };
  }

  if (!Array.isArray(rawExecutions)) {
    return {
      executions: [
        {
          iterationId,
          message: QUICK_RUN_INCOMPLETE_MESSAGE,
        },
      ],
    };
  }

  const executions: QuickRunExecutionSummaryEntry[] = [];
  let invalidEntryWithoutKey = false;
  for (const rawExecution of rawExecutions) {
    if (!isRecord(rawExecution)) {
      invalidEntryWithoutKey = true;
      continue;
    }
    const executionId =
      typeof rawExecution.iterationId === "string" &&
      rawExecution.iterationId.length > 0
        ? rawExecution.iterationId
        : undefined;
    const modelValue =
      typeof rawExecution.modelValue === "string" &&
      rawExecution.modelValue.length > 0
        ? rawExecution.modelValue
        : undefined;
    if (!executionId && !modelValue) {
      invalidEntryWithoutKey = true;
      continue;
    }
    const summary = isQuickRunExecutionSummary(rawExecution.summary)
      ? rawExecution.summary
      : undefined;
    const message =
      typeof rawExecution.message === "string"
        ? rawExecution.message
        : summary
          ? undefined
          : QUICK_RUN_INCOMPLETE_MESSAGE;
    executions.push({
      ...(executionId ? { iterationId: executionId } : {}),
      ...(modelValue ? { modelValue } : {}),
      summary,
      message,
    });
  }

  if (
    !executions.some((execution) => execution.iterationId === iterationId) ||
    invalidEntryWithoutKey
  ) {
    executions.push({
      iterationId,
      message: QUICK_RUN_INCOMPLETE_MESSAGE,
    });
  }

  return {
    executions,
  };
}

export function summarizeQuickRunExecution(summary: QuickRunExecutionSummary) {
  const iterations = summary.iterations ?? [];
  const statuses = iterations.map((iteration) => iteration.status);
  const completedCount = Math.max(
    summary.completed,
    statuses.filter((status) => status === "completed").length,
  );
  const failedCount = Math.max(
    summary.failed,
    statuses.filter(
      (status) =>
        status === "failed" ||
        status === "timed_out" ||
        status === "setup_failed" ||
        status === "left_recording",
    ).length,
  );
  const inProgressCount = Math.max(
    summary.inProgress,
    statuses.filter((status) => status === "in_progress").length,
  );
  const skippedCount = Math.max(
    summary.skipped ?? 0,
    statuses.filter((status) => status === "skipped").length,
  );
  const cancelledCount = statuses.filter((status) => status === "cancelled").length;
  const unavailableCount = Math.max(
    summary.unavailable ?? 0,
    statuses.filter(
      (status) => status === "unavailable" || status === "cancelled",
    ).length,
  );
  const unavailableOnlyCount = Math.max(unavailableCount - cancelledCount, 0);
  const settledCount =
    completedCount + failedCount + skippedCount + unavailableCount;
  const hasCompleteVerdicts =
    summary.total > 0 &&
    iterations.length === summary.total &&
    iterations.every(
      (iteration) =>
        iteration.status === "completed" &&
        (iteration.result === "passed" || iteration.result === "failed"),
    );
  const failedVerdict = iterations.some(
    (iteration) =>
      iteration.status === "completed" && iteration.result === "failed",
  );
  const failureStatus: QuickRunSummaryStatus = statuses.includes("timed_out")
    ? "timed_out"
    : statuses.includes("setup_failed")
      ? "setup_failed"
      : "failed";
  const status: QuickRunSummaryStatus =
    inProgressCount > 0
      ? "running"
      : failedCount > 0
        ? failureStatus
        : unavailableOnlyCount > 0 ||
            settledCount < summary.total ||
            (!hasCompleteVerdicts &&
              skippedCount === 0 &&
              cancelledCount === 0)
          ? "unavailable"
          : cancelledCount > 0
            ? "cancelled"
            : skippedCount > 0
              ? "skipped"
              : hasCompleteVerdicts
                ? "completed"
                : "unavailable";

  let result: CompareRunRecord["result"];
  switch (status) {
    case "running":
      result = failedVerdict ? "failed" : "pending";
      break;
    case "completed":
      result = failedVerdict ? "failed" : "passed";
      break;
    case "failed":
      result = statuses.includes("left_recording") ? "left_recording" : "failed";
      break;
    case "timed_out":
    case "setup_failed":
    case "cancelled":
    case "skipped":
      result = status;
      break;
    case "unavailable":
      result = null;
      break;
  }

  const error =
    status === "failed" ||
    status === "timed_out" ||
    status === "setup_failed"
      ? formatQuickRunExecutionFailure(failedCount)
      : status === "skipped" || status === "unavailable"
        ? QUICK_RUN_INCOMPLETE_MESSAGE
        : null;
  const allPassed =
    hasCompleteVerdicts &&
    iterations.every((iteration) => iteration.result === "passed");

  return {
    status,
    result,
    error,
    settled:
      summary.total > 0 &&
      inProgressCount === 0 &&
      unavailableOnlyCount === 0 &&
      settledCount === summary.total,
    analyticsResult:
      failedCount > 0
        ? "execution_failed"
        : failedVerdict
          ? "failed"
          : allPassed
            ? "passed"
            : "unknown",
  };
}

export function applyQuickRunExecutionSummary(
  record: CompareRunRecord,
  summary: QuickRunExecutionSummary | undefined,
  message?: string,
  persistedIterations?: readonly EvalIteration[],
): CompareRunRecord {
  const summaryToApply = summary ?? record.quickRunExecutionSummary;
  if (!summaryToApply) {
    return {
      ...record,
      status: "unavailable",
      result: null,
      error: message ?? QUICK_RUN_INCOMPLETE_MESSAGE,
    };
  }

  const reconciledSummary = reconcileQuickRunExecutionSummary(
    summaryToApply,
    persistedIterations ?? (record.iteration ? [record.iteration] : []),
  );
  const aggregate = summarizeQuickRunExecution(reconciledSummary);
  return {
    ...record,
    quickRunExecutionSummary: reconciledSummary,
    status: aggregate.status,
    result: aggregate.result,
    error: aggregate.error
      ? message ?? aggregate.error
      : null,
  };
}
