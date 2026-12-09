import type { CompareRunRecord, EvalIteration } from "./types";
import {
  applyQuickRunExecutionSummary,
  summarizeQuickRunExecution,
  type QuickRunExecutionSummaryEntry,
} from "./quick-run-summary";

export type QuickRunNavigationCueStatus =
  | "passed"
  | "failed"
  | "cancelled"
  | "in_progress"
  | "neutral";

type QuickRunNavigationRecord =
  | Pick<CompareRunRecord, "quickRunExecutionSummary" | "status" | "result">
  | undefined;

export function resolveQuickRunNavigationCue(
  records: readonly QuickRunNavigationRecord[],
): QuickRunNavigationCueStatus {
  const cues = records.map((record) => {
    if (!record) return "neutral";
    if (record.status === "running") return "in_progress";
    if (record.status === "cancelled") return "cancelled";
    if (
      record.status === "failed" ||
      record.status === "timed_out" ||
      record.status === "setup_failed"
    ) {
      return "failed";
    }

    const result = record.quickRunExecutionSummary
      ? summarizeQuickRunExecution(record.quickRunExecutionSummary).result
      : record.result;
    switch (result) {
      case "passed":
        return "passed";
      case "failed":
      case "timed_out":
      case "setup_failed":
      case "left_recording":
        return "failed";
      case "cancelled":
        return "cancelled";
      case "pending":
        return "in_progress";
      default:
        return "neutral";
    }
  });
  const firstCue = cues[0];
  return firstCue && cues.every((cue) => cue === firstCue)
    ? firstCue
    : "neutral";
}

export function resolveQuickRunNavigationCueForRoute(params: {
  isRoute: boolean;
  hasRouteState: boolean;
  activeRecords: readonly QuickRunNavigationRecord[];
  routeRecords: readonly QuickRunNavigationRecord[];
}): QuickRunNavigationCueStatus | null {
  const { isRoute, hasRouteState, activeRecords, routeRecords } = params;
  if (activeRecords.length > 0) {
    return resolveQuickRunNavigationCue(activeRecords);
  }
  if (!isRoute || !hasRouteState) return null;
  return resolveQuickRunNavigationCue(routeRecords);
}

export function resolveQuickRunNavigationRecords(params: {
  executions: readonly QuickRunExecutionSummaryEntry[] | null | undefined;
  compareRunRecords: Record<string, CompareRunRecord>;
  routeCompareAnchorIterationId: string | null | undefined;
  routeCompareAnchorModelValue: string | null | undefined;
  resolveIterationModelValue: (
    iterationId: string,
  ) => string | null | undefined;
}): (CompareRunRecord | undefined)[] {
  const {
    executions,
    compareRunRecords,
    routeCompareAnchorIterationId,
    routeCompareAnchorModelValue,
    resolveIterationModelValue,
  } = params;
  if (!executions) return [];

  const modelValues = executions.map(
    (execution) =>
      execution.modelValue ??
      (execution.iterationId
        ? resolveIterationModelValue(execution.iterationId)
        : undefined),
  );
  if (modelValues.length === 1 && !modelValues[0] && routeCompareAnchorModelValue) {
    modelValues[0] = routeCompareAnchorModelValue;
  }
  return modelValues.map((modelValue) => {
    if (!modelValue) return undefined;
    const record = compareRunRecords[modelValue];
    return record?.quickRunCompareAnchorIterationId ===
      routeCompareAnchorIterationId
      ? record
      : undefined;
  });
}

function isNewerSavedQuickRun(
  latest: EvalIteration,
  original: EvalIteration,
  execution: QuickRunExecutionSummaryEntry,
  persistedIterations: readonly EvalIteration[],
): boolean {
  const compareRunId = original.metadata?.compareRunId;
  if (
    !compareRunId ||
    latest.metadata?.compareRunId !== compareRunId ||
    latest._id === original._id ||
    latest.createdAt <= original.createdAt
  ) {
    return false;
  }

  const repeats = execution.summary?.iterations;
  if ((execution.summary?.total ?? 1) <= 1) return true;
  // Keep a multi-repeat verdict until every summarized attempt can be
  // distinguished from a newer launch in the same Compare group.
  return (
    repeats != null &&
    repeats.length === execution.summary?.total &&
    repeats.every(({ iterationId }) =>
      persistedIterations.some(
        (row) => row._id === iterationId && row.createdAt < latest.createdAt,
      ),
    )
  );
}

export function reconcileQuickRunSummaryHistoryRecords(params: {
  selectedModelValues: string[];
  modelLabelByValue: Record<string, string>;
  resolveModelOptionLabel: (
    modelValue: string,
    modelLabelByValue: Record<string, string>,
  ) => string;
  nextRecords: Record<string, CompareRunRecord>;
  existingRecords: Record<string, CompareRunRecord>;
  preserveCompletedIterations: boolean;
  preferredIteration: EvalIteration | null;
  quickRunCompareAnchorIterationId?: string | null;
  activeQuickRunCompareRunId?: string | null;
  latestIterationByModel: ReadonlyMap<string, EvalIteration>;
  persistedIterations: readonly EvalIteration[];
  executionSummaries: QuickRunExecutionSummaryEntry[];
  quickRunExecutionMessage?: string;
  resolveModelValue: (
    iteration: EvalIteration,
    executionModelValue?: string,
  ) => string | null;
  buildRecord: (params: {
    modelValue: string;
    modelLabel: string;
    iteration: EvalIteration | null;
  }) => CompareRunRecord;
}): boolean {
  const {
    selectedModelValues,
    modelLabelByValue,
    resolveModelOptionLabel,
    nextRecords,
    existingRecords,
    preserveCompletedIterations,
    preferredIteration,
    quickRunCompareAnchorIterationId,
    activeQuickRunCompareRunId,
    latestIterationByModel,
    persistedIterations,
    executionSummaries,
    quickRunExecutionMessage,
    resolveModelValue,
    buildRecord,
  } = params;
  const routeAnchorIterationId =
    quickRunCompareAnchorIterationId ?? preferredIteration?._id ?? null;
  const belongsToCurrentLiveCompare = (record: CompareRunRecord | undefined) =>
    (activeQuickRunCompareRunId != null &&
      record?.quickRunCompareRunId === activeQuickRunCompareRunId) ||
    (record?.attemptId != null &&
      (routeAnchorIterationId == null ||
        record.quickRunCompareAnchorIterationId === routeAnchorIterationId)) ||
    (routeAnchorIterationId != null &&
      record?.quickRunCompareAnchorIterationId === routeAnchorIterationId &&
      (record.quickRunCompareRunId != null ||
        record.quickRunExecutionSummary != null));
  const canRetainPreviousExecution = (record: CompareRunRecord | undefined) => {
    if (!record) return true;
    if (record.quickRunCompareAnchorIterationId != null) {
      return record.quickRunCompareAnchorIterationId === routeAnchorIterationId;
    }
    return record.quickRunCompareRunId == null || routeAnchorIterationId == null;
  };
  let changed = false;

  for (const modelValue of selectedModelValues) {
    const existing = nextRecords[modelValue] ?? existingRecords[modelValue];
    if (
      existing?.quickRunExecutionSummary &&
      canRetainPreviousExecution(existing)
    ) {
      nextRecords[modelValue] = applyQuickRunExecutionSummary(
        existing,
        undefined,
        existing.error ?? undefined,
        persistedIterations,
      );
      changed = true;
    }

    const current = nextRecords[modelValue] ?? existingRecords[modelValue];
    if (belongsToCurrentLiveCompare(current)) {
      if (nextRecords[modelValue] !== current) {
        nextRecords[modelValue] = current;
        changed = true;
      }
      continue;
    }

    if (preserveCompletedIterations && nextRecords[modelValue]?.iteration) {
      continue;
    }

    if (
      nextRecords[modelValue]?.status === "running" ||
      nextRecords[modelValue]?.status === "cancelled" ||
      (nextRecords[modelValue]?.status === "failed" &&
        !nextRecords[modelValue]?.iteration &&
        belongsToCurrentLiveCompare(nextRecords[modelValue]))
    ) {
      continue;
    }

    const iteration = latestIterationByModel.get(modelValue);
    if (!iteration) {
      continue;
    }

    const record = buildRecord({
      modelValue,
      modelLabel: resolveModelOptionLabel(modelValue, modelLabelByValue),
      iteration,
    });
    const previous = nextRecords[modelValue] ?? existingRecords[modelValue];
    const retainPreviousExecution = canRetainPreviousExecution(previous);
    const recordWithExecution = {
      ...record,
      ...(retainPreviousExecution && previous?.quickRunExecutionSummary
        ? { quickRunExecutionSummary: previous.quickRunExecutionSummary }
        : {}),
      ...(retainPreviousExecution && previous?.quickRunCompareRunId
        ? { quickRunCompareRunId: previous.quickRunCompareRunId }
        : {}),
      ...(retainPreviousExecution && previous?.attemptId
        ? { attemptId: previous.attemptId }
        : {}),
      ...(retainPreviousExecution &&
      previous?.quickRunCompareAnchorIterationId !== undefined
        ? {
            quickRunCompareAnchorIterationId:
              previous.quickRunCompareAnchorIterationId,
          }
          : {}),
    };
    nextRecords[modelValue] =
      retainPreviousExecution && previous?.quickRunExecutionSummary
        ? applyQuickRunExecutionSummary(
            recordWithExecution,
            previous.quickRunExecutionSummary,
            previous.error ?? undefined,
            persistedIterations,
          )
        : recordWithExecution;
    changed = true;
  }

  for (const execution of executionSummaries) {
    const iteration = persistedIterations.find(
      (candidate) => candidate._id === execution.iterationId,
    );
    const modelValue = iteration
      ? resolveModelValue(iteration, execution.modelValue)
      : (execution.modelValue ?? null);
    if (!modelValue || !selectedModelValues.includes(modelValue)) continue;

    const modelLabel = resolveModelOptionLabel(modelValue, modelLabelByValue);
    const previous = nextRecords[modelValue] ?? existingRecords[modelValue];
    const latest = latestIterationByModel.get(modelValue);
    if (
      iteration &&
      latest &&
      routeAnchorIterationId &&
      previous?.attemptId == null &&
      isNewerSavedQuickRun(latest, iteration, execution, persistedIterations)
    ) {
      nextRecords[modelValue] = {
        ...buildRecord({ modelValue, modelLabel, iteration: latest }),
        quickRunCompareAnchorIterationId: routeAnchorIterationId,
      };
      changed = true;
      continue;
    }
    if (belongsToCurrentLiveCompare(previous)) {
      continue;
    }

    const record = buildRecord({
      modelValue,
      modelLabel,
      iteration: iteration ?? null,
    });
    const retainPreviousExecution = canRetainPreviousExecution(previous);
    const recordWithExecution = {
      ...record,
      ...(retainPreviousExecution && previous?.quickRunExecutionSummary
        ? { quickRunExecutionSummary: previous.quickRunExecutionSummary }
        : {}),
      ...(retainPreviousExecution && previous?.quickRunCompareRunId
        ? { quickRunCompareRunId: previous.quickRunCompareRunId }
        : {}),
      ...(retainPreviousExecution && previous?.attemptId
        ? { attemptId: previous.attemptId }
        : {}),
      ...(retainPreviousExecution &&
      previous?.quickRunCompareAnchorIterationId !== undefined
        ? {
            quickRunCompareAnchorIterationId:
              previous.quickRunCompareAnchorIterationId,
          }
          : {}),
      ...(routeAnchorIterationId != null
        ? { quickRunCompareAnchorIterationId: routeAnchorIterationId }
        : {}),
    };
    nextRecords[modelValue] = applyQuickRunExecutionSummary(
      recordWithExecution,
      execution.summary,
      execution.message ?? quickRunExecutionMessage ?? previous?.error ?? undefined,
      persistedIterations,
    );
    changed = true;
  }

  for (const [modelValue, record] of Object.entries(nextRecords)) {
    const summaryIterations = record.quickRunExecutionSummary?.iterations;
    if (!summaryIterations) continue;

    const representativeIteration = summaryIterations
      .map(({ iterationId }) => {
        if (!iterationId) return undefined;
        return persistedIterations.find(
          (iteration) => iteration._id === iterationId,
        ) ?? (record.iteration?._id === iterationId ? record.iteration : undefined);
      })
      .find((iteration): iteration is EvalIteration => iteration !== undefined);
    const iteration =
      representativeIteration ??
      (record.attemptId != null ||
      (summaryIterations.some(({ iterationId }) => iterationId != null) &&
        belongsToCurrentLiveCompare(record))
        ? null
        : record.iteration);
    if (iteration === record.iteration) continue;

    nextRecords[modelValue] = {
      ...record,
      iteration,
      metrics: buildRecord({
        modelValue: record.modelValue,
        modelLabel: record.modelLabel,
        iteration,
      }).metrics,
    };
    changed = true;
  }

  return changed;
}

export function quickRunSummaryHistoryKey(
  records: Readonly<Record<string, CompareRunRecord>>,
): string {
  return JSON.stringify(
    Object.entries(records)
      .flatMap(([modelValue, record]) => {
        const summary = record.quickRunExecutionSummary;
        return summary
          ? [
              {
                modelValue,
                compareRunId: record.quickRunCompareRunId ?? null,
                anchorIterationId:
                  record.quickRunCompareAnchorIterationId ?? null,
                attemptId: record.attemptId ?? null,
                summary,
              },
            ]
          : [];
      })
      .sort((left, right) => left.modelValue.localeCompare(right.modelValue)),
  );
}
