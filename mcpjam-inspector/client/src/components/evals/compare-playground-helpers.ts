import {
  getModelById,
  type ModelDefinition,
  type ModelProvider,
} from "@/shared/types";
import { matchToolCalls } from "@/shared/eval-matching";
import {
  isWidgetAssertion,
  stepsToPromptTurns,
  type TestStep,
} from "@/shared/steps";
import { computeIterationResult } from "./pass-criteria";
import type { QuickRunExecutionSummary } from "@/shared/eval-stream-events";
import {
  comparisonKey,
  selectionConfigKey,
  type ModelSelection,
  type RequestedModelSelection,
} from "@mcpjam/sdk/browser";
import type {
  CompareModelOverride,
  CompareRunRecord,
  EvalCase,
  EvalIteration,
} from "./types";
import type { TraceEnvelope } from "./trace-viewer-adapter";
import { modelTarget, modelTargetKey } from "@/lib/model-target";
import {
  applyQuickRunExecutionSummary,
  resolveQuickRunIterationModelValue,
  type QuickRunExecutionSummaryEntry,
} from "./quick-run-summary";

/**
 * The provider names a trace's snapshot may legitimately carry.
 *
 * A hand-kept list guarding a cast, so an id that is not a provider at all
 * cannot be laundered into `ModelProvider` by `normalizeModelProvider`. The
 * cost is drift: a provider added to the union but not here normalizes to
 * `custom`, and the run reads as an unknown provider forever after — how
 * `cursor` nearly shipped. `KNOWN_MODEL_PROVIDERS_ARE_EXHAUSTIVE` below turns
 * that silent mislabel into a typecheck failure.
 */
const KNOWN_MODEL_PROVIDERS = [
  "anthropic",
  "azure",
  "bedrock",
  "openai",
  "ollama",
  "deepseek",
  "google",
  "meta",
  "xai",
  "mistral",
  "moonshotai",
  "openrouter",
  "z-ai",
  "minimax",
  "qwen",
  "custom",
  // The Cursor CLI harness runs on the customer's own Cursor account; without
  // this it normalizes to "custom" and the run reads as an unknown provider.
  "cursor",
] as const satisfies readonly ModelProvider[];

/**
 * Compile-time proof the list above covers the whole union. If a new
 * `ModelProvider` member is added without being listed, `Exclude<...>` is no
 * longer `never` and this assignment fails to typecheck — naming the missing
 * member in the error.
 */
type UnlistedModelProvider = Exclude<
  ModelProvider,
  (typeof KNOWN_MODEL_PROVIDERS)[number]
>;
const KNOWN_MODEL_PROVIDERS_ARE_EXHAUSTIVE: UnlistedModelProvider extends never
  ? true
  : UnlistedModelProvider = true;
void KNOWN_MODEL_PROVIDERS_ARE_EXHAUSTIVE;

function normalizeModelProvider(provider?: string): ModelProvider {
  return (KNOWN_MODEL_PROVIDERS as readonly ModelProvider[]).includes(
    provider as ModelProvider,
  )
    ? (provider as ModelProvider)
    : "custom";
}

export function createCompareSessionId() {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `cmp_${crypto.randomUUID()}`;
  }

  return `cmp_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

/**
 * A quick-run pick's key. A pick with no selection, or a default one, keys as
 * its model value (`provider/model`), exactly as before efforts; any other
 * pick adds its `comparisonKey` after a NUL. So Sonnet·Low, Sonnet·Medium and
 * Sonnet·High are three picks, three runs and three columns. Model values
 * never contain a NUL, so {@link quickRunModelValue} always recovers one.
 */
export function quickRunKey(
  modelValue: string,
  selection?: ModelSelection,
): string {
  const target = modelTarget(parseModelValue(modelValue).model, selection);
  const key = modelTargetKey(target);
  return key === target.modelId ? modelValue : `${modelValue}\u0000${key}`;
}

/** The model value (`provider/model`) a quick-run key runs. */
export function quickRunModelValue(key: string): string {
  const nul = key.indexOf("\u0000");
  return nul < 0 ? key : key.slice(0, nul);
}

export function parseModelValue(modelValue: string) {
  const [provider, ...modelParts] =
    quickRunModelValue(modelValue).split("/");
  return {
    provider,
    model: modelParts.join("/"),
  };
}

export function resolveModelOptionLabel(
  modelValue: string,
  modelLabelByValue: Record<string, string>,
) {
  return modelLabelByValue[modelValue] ?? modelValue;
}

export function buildComparePreviewTrace(
  steps: TestStep[],
): TraceEnvelope | null {
  const firstPrompt = steps.find(
    (step) => step.kind === "prompt" && step.prompt.trim().length > 0,
  );

  if (!firstPrompt || firstPrompt.kind !== "prompt") {
    return null;
  }

  return {
    messages: [
      {
        role: "user",
        content: firstPrompt.prompt,
      },
    ],
  };
}

/**
 * Synthesize a trace for the editor's pre-run Preview so it renders through the
 * SAME chat surface (`TraceViewer` → `Thread`) as a real run, instead of a
 * bespoke spec component. Each turn becomes a user message (the prompt) plus an
 * assistant message carrying its expected tool calls as `tool-call` parts — and
 * its pinned (render-check) call if any.
 *
 * Deliberately carries NO `tool-result`: a spec has the expected INPUT but no
 * OUTPUT, so the chat shows the user bubble + tool-call chips (state
 * `input-available`) and the widget only renders once a real run produces output
 * (or an on-demand render injects it). Returns null when there's nothing to show.
 */
export function buildSpecPreviewTrace(
  steps: TestStep[],
): TraceEnvelope | null {
  const messages: NonNullable<TraceEnvelope["messages"]> = [];
  let callSeq = 0;
  // Calls accumulate for the current implicit turn and flush as one assistant
  // message when the next `prompt`/`toolCall` step opens a new turn (mirrors the
  // old per-turn grouping: a turn's user bubble followed by its expected calls).
  let pendingCalls: Array<{
    toolName: string;
    arguments: Record<string, unknown>;
  }> = [];
  const flushCalls = () => {
    if (pendingCalls.length > 0) {
      messages.push({
        role: "assistant",
        content: pendingCalls.map((c) => ({
          type: "tool-call",
          toolCallId: `spec-call-${callSeq++}`,
          toolName: c.toolName,
          input: c.arguments,
        })),
      });
      pendingCalls = [];
    }
  };

  for (const step of steps) {
    if (step.kind === "prompt") {
      flushCalls();
      if (step.prompt.trim()) {
        messages.push({ role: "user", content: step.prompt });
      }
    } else if (step.kind === "toolCall") {
      // A model-free (pinned) call opens its own turn.
      flushCalls();
      pendingCalls.push({
        toolName: step.toolName,
        arguments: (step.arguments as Record<string, unknown>) ?? {},
      });
    } else if (step.kind === "assert" && !isWidgetAssertion(step.assertion)) {
      const predicate = step.assertion;
      if (predicate.type === "toolCalledWith") {
        pendingCalls.push({
          toolName: predicate.toolName,
          arguments: predicate.args.args ?? {},
        });
      }
    }
  }
  flushCalls();

  return messages.length > 0 ? { messages } : null;
}

const MISMATCH_METADATA_KEYS = [
  "missingCount",
  "unexpectedCount",
  "argumentMismatchCount",
  "mismatchCount",
] as const;

function readMetadataString(
  metadata: EvalIteration["metadata"],
  key: string,
): string | null {
  if (!metadata) {
    return null;
  }
  const value = metadata[key];
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getIterationSortTime(iteration: EvalIteration): number {
  return iteration.startedAt ?? iteration.updatedAt ?? iteration.createdAt ?? 0;
}

function compareIterationsByNewest(a: EvalIteration, b: EvalIteration): number {
  return getIterationSortTime(b) - getIterationSortTime(a);
}

function isQuickRunIteration(
  iteration: Pick<EvalIteration, "suiteRunId">,
): boolean {
  return !iteration.suiteRunId;
}

function areCompareRecordMetricsEqual(
  left: CompareRunRecord["metrics"],
  right: CompareRunRecord["metrics"],
): boolean {
  return (
    left.durationMs === right.durationMs &&
    left.toolCallCount === right.toolCallCount &&
    left.tokensUsed === right.tokensUsed &&
    left.missingCount === right.missingCount &&
    left.unexpectedCount === right.unexpectedCount &&
    left.argumentMismatchCount === right.argumentMismatchCount &&
    left.mismatchCount === right.mismatchCount
  );
}

function areCompareRunRecordsEquivalent(
  existingRecords: Record<string, CompareRunRecord>,
  nextRecords: Record<string, CompareRunRecord>,
): boolean {
  const existingKeys = Object.keys(existingRecords);
  const nextKeys = Object.keys(nextRecords);

  if (existingKeys.length !== nextKeys.length) {
    return false;
  }

  for (const key of nextKeys) {
    const existing = existingRecords[key];
    const next = nextRecords[key];

    if (!existing || !next) {
      return false;
    }

    if (existing === next) {
      continue;
    }

    if (
      existing.modelValue !== next.modelValue ||
      existing.modelLabel !== next.modelLabel ||
      existing.provider !== next.provider ||
      existing.model !== next.model ||
      existing.status !== next.status ||
      existing.error !== next.error ||
      existing.quickRunExecutionSummary !== next.quickRunExecutionSummary ||
      existing.quickRunCompareRunId !== next.quickRunCompareRunId ||
      existing.quickRunCompareAnchorIterationId !==
        next.quickRunCompareAnchorIterationId ||
      existing.attemptId !== next.attemptId ||
      existing.startedAt !== next.startedAt ||
      existing.completedAt !== next.completedAt ||
      existing.result !== next.result ||
      existing.iteration?._id !== next.iteration?._id ||
      !areCompareRecordMetricsEqual(existing.metrics, next.metrics)
    ) {
      return false;
    }
  }

  return true;
}

export function resolveLatestCompareRunId(
  iterations: EvalIteration[],
): string | null {
  const latestTaggedQuickRun = [...iterations]
    .filter(isQuickRunIteration)
    .sort(compareIterationsByNewest)
    .find((iteration) =>
      readMetadataString(iteration.metadata, "compareRunId"),
    );

  return latestTaggedQuickRun
    ? readMetadataString(latestTaggedQuickRun.metadata, "compareRunId")
    : null;
}

function readFiniteMetadataNumber(
  metadata: EvalIteration["metadata"],
  key: (typeof MISMATCH_METADATA_KEYS)[number],
): number | null {
  if (!metadata) {
    return null;
  }
  const value = metadata[key];
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

/** Full server-side prompt-aware aggregate counts; all four keys required. */
function parsePersistedMismatchCounts(metadata: EvalIteration["metadata"]): {
  missingCount: number;
  unexpectedCount: number;
  argumentMismatchCount: number;
  mismatchCount: number;
} | null {
  const missingCount = readFiniteMetadataNumber(metadata, "missingCount");
  const unexpectedCount = readFiniteMetadataNumber(metadata, "unexpectedCount");
  const argumentMismatchCount = readFiniteMetadataNumber(
    metadata,
    "argumentMismatchCount",
  );
  const mismatchCount = readFiniteMetadataNumber(metadata, "mismatchCount");

  if (
    missingCount === null ||
    unexpectedCount === null ||
    argumentMismatchCount === null ||
    mismatchCount === null
  ) {
    return null;
  }

  return {
    missingCount,
    unexpectedCount,
    argumentMismatchCount,
    mismatchCount,
  };
}

function isMultiTurnTestCaseSnapshot(
  snapshot: EvalIteration["testCaseSnapshot"] | undefined,
): boolean {
  // The snapshot carries `steps`; a turn opens at each `prompt`/`toolCall`
  // step, so derive the turn count via the steps→turns adapter. Fall back to
  // legacy `promptTurns` for pre-migration iterations.
  const turns = Array.isArray(snapshot?.steps)
    ? stepsToPromptTurns(snapshot.steps)
    : snapshot?.promptTurns;
  return Array.isArray(turns) && turns.length > 1;
}

export function resolveInitialCompareModelValues(params: {
  testCase: Pick<EvalCase, "models"> | null | undefined;
  modelOptions: Array<{ value: string }>;
  preferredModelValue?: string | null;
  maxModels?: number;
  /** The picker value a saved entry reads back as (default `provider/model`). */
  entryValue?: (entry: CompareCaseModelEntry) => string;
}) {
  const {
    testCase,
    modelOptions,
    preferredModelValue,
    maxModels = 3,
    entryValue = defaultCaseEntryValue,
  } = params;
  const optionValues = new Set(modelOptions.map((option) => option.value));
  const values: string[] = [];

  const pushValue = (candidate: string | null | undefined) => {
    if (!candidate || values.includes(candidate)) return;
    if (!optionValues.has(candidate)) return;
    values.push(candidate);
  };

  for (const model of testCase?.models ?? []) {
    pushValue(entryValue(model));
  }

  pushValue(preferredModelValue);

  // Only auto-pick extra compare slots when the case does not already list models.
  // Otherwise we would pad to `maxModels` from the catalog and fight the user's
  // single-model (or N-model) configuration — e.g. Results showing prior compare columns.
  if (values.length === 0) {
    for (const option of modelOptions) {
      pushValue(option.value);
    }
  }

  return values.slice(0, maxModels);
}

/** A case `models[]` entry as the compare editor reads and writes it. */
export type CompareCaseModelEntry = {
  provider: string;
  model: string;
  selection?: RequestedModelSelection | null;
};

/**
 * A saved entry's picker value when the caller has no catalog to read it
 * against: `provider/model`. The editor passes `caseModelEntryValue`, which
 * also maps an organization row saved under its canonical id back to that
 * row.
 */
export function defaultCaseEntryValue(entry: CompareCaseModelEntry): string {
  return `${entry.provider}/${entry.model}`;
}

function sameCaseModelEntry(
  a: CompareCaseModelEntry,
  b: CompareCaseModelEntry,
): boolean {
  if (a.provider !== b.provider || a.model !== b.model) return false;
  const aSelection = a.selection ?? undefined;
  const bSelection = b.selection ?? undefined;
  if (aSelection && bSelection) {
    // Settings included, so an effort-only edit is a change.
    return selectionConfigKey(aSelection) === selectionConfigKey(bSelection);
  }
  // An entry with no saved selection runs as its bare id: only a DEFAULT
  // selection (its `comparisonKey` is that id) is the same entry.
  const present = aSelection ?? bSelection;
  return present === undefined || comparisonKey(present) === a.model;
}

/**
 * Whether the compare editor's next `models[]` equals the saved one. Compares
 * the selection too (by its full config, or by `comparisonKey` against an
 * entry that has none), so an effort-only edit — Sonnet Low → High — counts
 * as a change and is saved.
 */
export function caseModelEntriesUnchanged(
  current: readonly CompareCaseModelEntry[],
  next: readonly CompareCaseModelEntry[],
): boolean {
  return (
    current.length === next.length &&
    current.every((entry, index) => {
      const other = next[index];
      return other !== undefined && sameCaseModelEntry(entry, other);
    })
  );
}

/**
 * The `models[]` to save for the compare editor's `provider/model` values.
 * A value the case already lists keeps EVERY saved entry for it, selections
 * included — the editor picks models, not efforts, so re-saving must neither
 * strip a saved effort nor collapse two entries of one model (Low and High)
 * into one. A new value gets `build(value)`.
 */
export function caseModelEntriesForCompareValues<
  Entry extends CompareCaseModelEntry,
>(
  modelValues: readonly string[],
  currentModels: readonly Entry[],
  build: (modelValue: string) => Entry,
  /** The picker value a saved entry reads back as (default `provider/model`). */
  entryValue: (entry: Entry) => string = defaultCaseEntryValue,
): Entry[] {
  const entries: Entry[] = [];
  for (const modelValue of modelValues) {
    // A saved entry is the pick's when it reads back as the pick, or when the
    // pick names it directly (a catalog that has not loaded yet).
    const saved = currentModels.filter(
      (entry) =>
        entryValue(entry) === modelValue ||
        defaultCaseEntryValue(entry) === modelValue,
    );
    if (saved.length > 0) entries.push(...saved);
    else entries.push(build(modelValue));
  }
  return entries;
}

export function resolveIterationModelValue(
  iteration: Pick<EvalIteration, "testCaseSnapshot">,
  testCase?: Pick<EvalCase, "models"> | null,
  /** The picker value a saved entry reads back as (default `provider/model`). */
  entryValue: (entry: CompareCaseModelEntry) => string = defaultCaseEntryValue,
) {
  const snapshot = iteration.testCaseSnapshot;
  const provider = snapshot?.provider ?? testCase?.models?.[0]?.provider;
  const model = snapshot?.model ?? testCase?.models?.[0]?.model;

  if (!provider || !model) {
    return null;
  }

  const selection =
    snapshot?.model !== undefined
      ? snapshot.selection
      : testCase?.models?.[0]?.selection;
  return entryValue({ provider, model, ...(selection ? { selection } : {}) });
}

export function buildHistoricalCompareRunRecords(params: {
  selectedModelValues: string[];
  modelLabelByValue: Record<string, string>;
  iterations: EvalIteration[];
  testCase?: Pick<EvalCase, "models"> | null;
  existingRecords?: Record<string, CompareRunRecord>;
  preferredIteration?: EvalIteration | null;
  quickRunExecutionSummary?: QuickRunExecutionSummary;
  quickRunExecutionMessage?: string;
  quickRunExecutionSummaries?: QuickRunExecutionSummaryEntry[];
  /** The picker value a saved entry reads back as (default `provider/model`). */
  entryValue?: (entry: CompareCaseModelEntry) => string;
}) {
  const {
    selectedModelValues,
    modelLabelByValue,
    iterations,
    testCase,
    existingRecords = {},
    preferredIteration = null,
    quickRunExecutionSummary,
    quickRunExecutionMessage,
    quickRunExecutionSummaries,
    entryValue = defaultCaseEntryValue,
  } = params;

  if (selectedModelValues.length === 0) {
    return existingRecords;
  }

  const selectedSet = new Set(selectedModelValues);
  const hadKeysNotInSelection = Object.keys(existingRecords).some(
    (key) => !selectedSet.has(key),
  );
  const preserveCompletedIterations = preferredIteration == null;

  // Keep only rows for the current compare selection; drop stale model keys.
  const nextRecords: Record<string, CompareRunRecord> = {};
  for (const modelValue of selectedModelValues) {
    const existing = existingRecords[modelValue];
    if (
      existing &&
      (preserveCompletedIterations || !existing.iteration ||
        existing.quickRunExecutionSummary)
    ) {
      nextRecords[modelValue] = existing;
    }
  }

  if (iterations.length === 0 && !preferredIteration) {
    return hadKeysNotInSelection ? nextRecords : existingRecords;
  }

  const latestIterationByModel = new Map<string, EvalIteration>();
  const sortedIterations = [...iterations].sort(compareIterationsByNewest);
  const routeAnchorIterationId = preferredIteration?._id ?? null;
  const belongsToCurrentLiveCompare = (record: CompareRunRecord | undefined) =>
    record?.quickRunCompareRunId != null &&
    record.quickRunCompareAnchorIterationId === routeAnchorIterationId;
  const canRetainPreviousExecution = (record: CompareRunRecord | undefined) =>
    record?.quickRunCompareRunId == null ||
    record.quickRunCompareAnchorIterationId === routeAnchorIterationId;
  const quickRunIterations = sortedIterations.filter(isQuickRunIteration);
  const latestCompareRunId = resolveLatestCompareRunId(sortedIterations);
  const preferredCompareRunId = preferredIteration
    ? readMetadataString(preferredIteration.metadata, "compareRunId")
    : null;
  const preferredSourceIterations = preferredIteration
    ? preferredCompareRunId && isQuickRunIteration(preferredIteration)
      ? quickRunIterations.filter(
          (iteration) =>
            readMetadataString(iteration.metadata, "compareRunId") ===
            preferredCompareRunId,
        )
      : preferredIteration.suiteRunId
        ? sortedIterations.filter(
            (iteration) =>
              iteration.suiteRunId === preferredIteration.suiteRunId,
          )
        : []
    : [];
  const sourceIterations = preferredIteration
    ? preferredSourceIterations.length > 0
      ? preferredSourceIterations
      : [
          preferredIteration,
          ...quickRunIterations.filter(
            (iteration) => iteration._id !== preferredIteration._id,
          ),
        ]
    : latestCompareRunId != null
      ? quickRunIterations.filter(
          (iteration) =>
            readMetadataString(iteration.metadata, "compareRunId") ===
            latestCompareRunId,
        )
      : quickRunIterations.length > 0
        ? quickRunIterations
        : sortedIterations;
  const persistedIterations =
    preferredIteration &&
    !sortedIterations.some((iteration) => iteration._id === preferredIteration._id)
      ? [preferredIteration, ...sortedIterations]
      : sortedIterations;

  const executionSummaries = quickRunExecutionSummaries ??
    (preferredIteration && quickRunExecutionSummary
      ? [
          {
            iterationId: preferredIteration._id,
            summary: quickRunExecutionSummary,
            message: quickRunExecutionMessage,
          },
        ]
      : []);

  for (const iteration of sourceIterations) {
    const modelValue = resolveQuickRunIterationModelValue(
      resolveIterationModelValue(iteration, null, entryValue),
      executionSummaries.find((execution) => execution.iterationId === iteration._id)
        ?.modelValue,
      resolveIterationModelValue(iteration, testCase, entryValue),
    );
    if (!modelValue || latestIterationByModel.has(modelValue)) {
      continue;
    }
    latestIterationByModel.set(modelValue, iteration);
  }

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

    if (preserveCompletedIterations && nextRecords[modelValue]?.iteration) {
      continue;
    }

    // Keep live failures ahead of history instead of showing an older pass.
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

    const record = buildCompareRunRecord({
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
    const modelValue = resolveQuickRunIterationModelValue(
      iteration ? resolveIterationModelValue(iteration, null, entryValue) : undefined,
      execution.modelValue,
      iteration ? resolveIterationModelValue(iteration, testCase, entryValue) : undefined,
    );
    if (!modelValue || !selectedSet.has(modelValue)) continue;

    const modelLabel = resolveModelOptionLabel(modelValue, modelLabelByValue);
    const previous = nextRecords[modelValue] ?? existingRecords[modelValue];
    if (belongsToCurrentLiveCompare(previous)) continue;

    const record = iteration
      ? buildCompareRunRecord({ modelValue, modelLabel, iteration })
      : buildCompareRunRecord({ modelValue, modelLabel, iteration: null });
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
    const isStaleRouteAnchor =
      record.attemptId != null &&
      record.iteration != null &&
      record.quickRunCompareAnchorIterationId === record.iteration._id &&
      !summaryIterations.some(
        ({ iterationId }) => iterationId === record.iteration?._id,
      );
    const iteration =
      representativeIteration ??
      (isStaleRouteAnchor ? null : record.iteration);
    if (iteration === record.iteration) continue;

    nextRecords[modelValue] = {
      ...record,
      iteration,
      metrics: buildCompareRunRecord({
        modelValue: record.modelValue,
        modelLabel: record.modelLabel,
        iteration,
      }).metrics,
    };
    changed = true;
  }

  return changed || hadKeysNotInSelection
    ? areCompareRunRecordsEquivalent(existingRecords, nextRecords)
      ? existingRecords
      : nextRecords
    : existingRecords;
}

export function mergeAdvancedConfigWithOverride(params: {
  baseAdvancedConfig?: Record<string, unknown>;
  override?: CompareModelOverride;
}) {
  const { baseAdvancedConfig, override } = params;
  const next = {
    ...(baseAdvancedConfig ?? {}),
  };

  if (override?.systemPrompt !== undefined) {
    const trimmedSystem = override.systemPrompt.trim();
    if (trimmedSystem) {
      next.system = trimmedSystem;
    } else {
      delete next.system;
    }
  }

  if (override?.temperature !== undefined) {
    const trimmedTemperature = override.temperature.trim();
    if (!trimmedTemperature) {
      delete next.temperature;
    } else {
      const parsedTemperature = Number(trimmedTemperature);
      if (!Number.isFinite(parsedTemperature)) {
        throw new Error("Temperature override must be a valid number");
      }
      next.temperature = parsedTemperature;
    }
  }

  return Object.keys(next).length > 0 ? next : undefined;
}

export function buildCompareRunRecord(params: {
  modelValue: string;
  modelLabel: string;
  iteration: EvalIteration | null;
  error?: string | null;
  startedAt?: number | null;
  completedAt?: number | null;
  /** User or host aborted the in-flight stream before an iteration completed. */
  cancelled?: boolean;
}): CompareRunRecord {
  const {
    modelValue,
    modelLabel,
    iteration,
    error = null,
    startedAt,
    completedAt,
    cancelled = false,
  } = params;
  const { provider, model } = parseModelValue(modelValue);

  if (!iteration) {
    if (cancelled) {
      const end = completedAt ?? Date.now();
      const start = startedAt ?? null;
      const durationMs = start != null ? Math.max(end - start, 0) : null;
      return {
        modelValue,
        modelLabel,
        provider,
        model,
        status: "cancelled",
        iteration: null,
        error: null,
        startedAt: start,
        completedAt: end,
        result: "cancelled",
        metrics: {
          durationMs,
          toolCallCount: 0,
          tokensUsed: 0,
          missingCount: null,
          unexpectedCount: null,
          argumentMismatchCount: null,
          mismatchCount: null,
        },
      };
    }
    return {
      modelValue,
      modelLabel,
      provider,
      model,
      status: error ? "failed" : "idle",
      iteration: null,
      error,
      startedAt: startedAt ?? null,
      completedAt: completedAt ?? null,
      result: error ? "failed" : null,
      metrics: {
        durationMs: null,
        toolCallCount: 0,
        tokensUsed: 0,
        missingCount: null,
        unexpectedCount: null,
        argumentMismatchCount: null,
        mismatchCount: null,
      },
    };
  }

  const expectedToolCalls = iteration.testCaseSnapshot?.expectedToolCalls ?? [];
  const actualToolCalls = iteration.actualToolCalls ?? [];
  const durationMs =
    iteration.startedAt && iteration.updatedAt
      ? Math.max(iteration.updatedAt - iteration.startedAt, 0)
      : null;
  const result = computeIterationResult(iteration);

  const persisted = parsePersistedMismatchCounts(iteration.metadata);
  let missingCount: number | null;
  let unexpectedCount: number | null;
  let argumentMismatchCount: number | null;
  let mismatchCount: number | null;

  if (persisted) {
    ({ missingCount, unexpectedCount, argumentMismatchCount, mismatchCount } =
      persisted);
  } else if (!isMultiTurnTestCaseSnapshot(iteration.testCaseSnapshot)) {
    const match = matchToolCalls(
      expectedToolCalls,
      actualToolCalls,
      iteration.testCaseSnapshot?.isNegativeTest,
    );
    missingCount = match.missing.length;
    unexpectedCount = match.unexpected.length;
    argumentMismatchCount = match.argumentMismatches.length;
    mismatchCount =
      match.missing.length +
      match.unexpected.length +
      match.argumentMismatches.length;
  } else {
    missingCount = null;
    unexpectedCount = null;
    argumentMismatchCount = null;
    mismatchCount = null;
  }

  return {
    modelValue,
    modelLabel,
    provider,
    model,
    status: result === "pending" ? "running" : "completed",
    iteration,
    error,
    startedAt: startedAt ?? iteration.startedAt ?? iteration.createdAt,
    completedAt: completedAt ?? iteration.updatedAt ?? null,
    result,
    metrics: {
      durationMs,
      toolCallCount: actualToolCalls.length,
      tokensUsed: iteration.tokensUsed ?? 0,
      missingCount,
      unexpectedCount,
      argumentMismatchCount,
      mismatchCount,
    },
  };
}

export function resolveTraceModel(
  iteration: EvalIteration,
  testCase: EvalCase | null,
): ModelDefinition {
  const snapshotProvider = iteration.testCaseSnapshot?.provider;
  const snapshotModel = iteration.testCaseSnapshot?.model;
  const fallbackProvider = testCase?.models[0]?.provider;
  const fallbackModel = testCase?.models[0]?.model;

  const provider = snapshotProvider || fallbackProvider || "openai";
  const model = snapshotModel || fallbackModel || "unknown-model";
  const providerModelId =
    model.startsWith(`${provider}/`) || !provider
      ? model
      : `${provider}/${model}`;

  return (
    getModelById(providerModelId) ??
    getModelById(model) ?? {
      id: providerModelId,
      name: model.includes("/") ? model.split("/").slice(1).join("/") : model,
      provider: normalizeModelProvider(provider),
    }
  );
}

export function extractFinalAssistantOutput(
  adaptedMessages: Array<{ role: string; parts?: any[] }>,
) {
  const assistantMessage = [...adaptedMessages]
    .reverse()
    .find((message) => message.role === "assistant");

  if (!assistantMessage?.parts?.length) {
    return { text: null, json: null as unknown };
  }

  const textParts = assistantMessage.parts
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text.trim())
    .filter(Boolean);

  if (textParts.length > 0) {
    return {
      text: textParts.join("\n\n"),
      json: null,
    };
  }

  const jsonPart = assistantMessage.parts.find((part) => part?.type === "data");
  return {
    text: null,
    json: jsonPart ?? assistantMessage.parts,
  };
}
