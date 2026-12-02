import type { CompareRunRecord, EvalIteration } from "./types";
import {
  applyQuickRunExecutionSummary,
  type QuickRunExecutionSummaryEntry,
} from "./quick-run-summary";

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
