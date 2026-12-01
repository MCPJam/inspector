/**
 * eval-step-replay.ts — the single, pure "one row per authored step" assembler.
 *
 * Joins the THREE persisted sources for an eval iteration into an ordered
 * `EvalStepReplay[]` (exactly one entry per authored `TestStep`, in author
 * order):
 *
 *   1. `iteration.testCaseSnapshot.steps`     — the authored step list (identity + kind)
 *   2. `iteration.metadata.stepResults`        — the per-step VERDICT (status + reason),
 *      written at finalize from the runner's `StepExecutionState`. The authoritative
 *      source: every kind (prompt/toolCall/interact/assert) gets a row, keyed by `stepId`.
 *   3. the resolved trace envelope             — per-step EVIDENCE (screenshots, video,
 *      widget→host tool calls), bucketed by `authoredStepId` with a
 *      `promptIndex`+`toolCallId` fallback for pre-`authoredStepId` runs.
 *
 * Used by the public `/eval-runs/:runId/iterations/:id/steps` v1 route (and is a
 * natural fit for the client Steps view — `trace-timeline.tsx` /
 * `predicates-list.tsx` / `browser-artifacts-view.tsx` derive the same facts ad
 * hoc today and can adopt this later).
 *
 * Back-compat: when `metadata.stepResults` is absent (a run finalized before the
 * field existed) the assembler degrades to a best-effort verdict derived from
 * `metadata.skippedSteps` + the browser-artifact rows, so old runs still render.
 */

import type { TestStep } from "./steps";
import type { EvalStepStatus } from "./eval-stream-events";
import type { EvalTraceVideoMeta } from "./eval-trace";

export type EvalStepResultStatus = Exclude<EvalStepStatus, "running"> | "pending";

/**
 * One verdict row per authored step. Persisted at `testIteration.metadata.stepResults`
 * (open `v.record`, so no Convex schema change). Mirrors the runner's
 * `StepAssertionResult` / `InteractionFailure` / `SkippedStep` collapsed onto the
 * authored step list — `stepId` is the join key the persisted predicates lost.
 */
export type EvalStepResultRecord = {
  stepId: string;
  stepIndex: number;
  kind: TestStep["kind"];
  status: EvalStepResultStatus;
  reason?: string;
  /**
   * Where this step left its recording: each question the run declined
   * because no saved reply fit, and each call it denied because no approval
   * rule covered it. Persisted only; the public steps route leaves it out.
   */
  offRecording?: OffRecordingMark[];
};

/** One place a run left the script its case recorded. */
export type OffRecordingMark = {
  kind: "question" | "approval";
  server?: string;
  tool?: string;
  /** The question's message; absent for an approval. */
  message?: string;
  reason: string;
};

/** Public-safe evidence for one step, lifted from the resolved trace envelope. */
export type EvalStepEvidence = {
  /** Widget→host tool calls a click/interact triggered (name + sanitized args). */
  toolCalls?: Array<{
    name: string;
    args: unknown;
    ok: boolean;
    error?: string;
    /** Wall-clock ms for this widget→host call, when the harness recorded it. */
    elapsedMs?: number;
  }>;
  /** Resolved screenshot URL (render observation or interaction step). */
  screenshotUrl?: string;
  /** Resolved iteration replay video URL (iteration-level; same on every row). */
  videoUrl?: string;
  /**
   * What that recording says about itself — iteration-level like the URL, and
   * carried on the same rows.
   *
   * `truncated` is the one a reader cannot work out from the file: a hosted
   * take stops itself at its size cap, and what lands is a complete, playable
   * PREFIX of the run. A caller seeking to a `videoOffsetMs` past the cut
   * would otherwise get silence and no reason for it.
   */
  videoMeta?: EvalTraceVideoMeta;
  /** Playback offset for this step within the replay video, when known (M2). */
  videoOffsetMs?: number;
  /** "scripted" (authored interact/assert) vs "computer_use" (model-driven). */
  source?: "computer_use" | "scripted";
  /** Human-readable interaction target (e.g. the button label). */
  locatorLabel?: string;
};

/** One assembled row: authored-step identity + verdict + evidence. */
export type EvalStepReplay = EvalStepResultRecord & {
  evidence?: EvalStepEvidence;
};

/** Structural subset of the resolved trace envelope this assembler reads. */
export type StepReplayEnvelope = {
  widgetRenderObservations?: ReadonlyArray<Record<string, unknown>>;
  browserInteractionSteps?: ReadonlyArray<Record<string, unknown>>;
  videoUrl?: string | null;
  videoMeta?: EvalTraceVideoMeta | null;
};

/** Structural subset of `testIteration.metadata` this assembler reads. */
export type StepReplayMetadata = {
  stepResults?: ReadonlyArray<Record<string, unknown>>;
  skippedSteps?: ReadonlyArray<Record<string, unknown>>;
};

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}
function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

const STEP_STATUSES: ReadonlySet<EvalStepResultStatus> = new Set([
  "ok",
  "fail",
  "skipped",
  "pending",
  "not_applicable",
]);
/** Narrow an open-shaped persisted status to a known enum value, else undefined. */
function safeStatus(v: unknown): EvalStepResultStatus | undefined {
  const s = str(v);
  return s && STEP_STATUSES.has(s as EvalStepResultStatus)
    ? (s as EvalStepResultStatus)
    : undefined;
}

/** Evidence keyed for lookup by authoredStepId. */
type EvidenceIndex = {
  byStepId: Map<string, Record<string, unknown>>;
};

function indexRows(rows: ReadonlyArray<Record<string, unknown>>): EvidenceIndex {
  const byStepId = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const stepId = str(row.authoredStepId);
    // First write wins so the earliest matching artifact represents the step.
    if (stepId && !byStepId.has(stepId)) byStepId.set(stepId, row);
  }
  return { byStepId };
}

function evidenceFor(
  stepId: string,
  index: EvidenceIndex,
): Record<string, unknown> | undefined {
  return index.byStepId.get(stepId);
}

function toEvidence(
  interaction: Record<string, unknown> | undefined,
  render: Record<string, unknown> | undefined,
  videoUrl: string | undefined,
  videoMeta: EvalTraceVideoMeta | undefined,
): EvalStepEvidence | undefined {
  const ev: EvalStepEvidence = {};
  const screenshotUrl =
    str(interaction?.screenshotUrl) ?? str(render?.screenshotUrl);
  if (screenshotUrl) ev.screenshotUrl = screenshotUrl;
  // The replay video is iteration-level, so it's only meaningful PER STEP when
  // the step is seekable (has an offset). Attaching it to every bare step would
  // be noise; fetch the whole-iteration video from the trace endpoint instead.
  const offset = num(interaction?.videoOffsetMs);
  if (offset !== undefined) {
    ev.videoOffsetMs = offset;
    if (videoUrl) ev.videoUrl = videoUrl;
    // WITH the URL, never without: metadata for a video this row does not
    // carry describes a recording the caller cannot reach.
    if (videoUrl && videoMeta) ev.videoMeta = videoMeta;
  }
  const source = str(interaction?.source);
  if (source === "computer_use" || source === "scripted") ev.source = source;
  const locatorLabel = str(interaction?.locatorLabel);
  if (locatorLabel) ev.locatorLabel = locatorLabel;
  const widgetToolCalls = interaction?.widgetToolCalls;
  if (Array.isArray(widgetToolCalls) && widgetToolCalls.length > 0) {
    ev.toolCalls = widgetToolCalls.map((c: Record<string, unknown>) => {
      const elapsedMs = num(c.elapsedMs);
      return {
        name: str(c.name) ?? "",
        args: c.args,
        ok: c.ok === true,
        ...(str(c.error) ? { error: str(c.error) } : {}),
        ...(elapsedMs !== undefined ? { elapsedMs } : {}),
      };
    });
  }
  return Object.keys(ev).length > 0 ? ev : undefined;
}

/** Best-effort status when `metadata.stepResults` is absent (pre-change runs). */
function fallbackStatus(
  step: TestStep,
  skippedIds: Set<string>,
  interaction: Record<string, unknown> | undefined,
): { status: EvalStepResultStatus; reason?: string } {
  if (skippedIds.has(step.id)) return { status: "skipped" };
  const assertion = interaction?.assertion as
    | { passed?: boolean; reason?: string }
    | undefined;
  if (assertion && typeof assertion.passed === "boolean") {
    return {
      status: assertion.passed ? "ok" : "fail",
      ...(assertion.reason ? { reason: assertion.reason } : {}),
    };
  }
  if (interaction && typeof interaction.ok === "boolean") {
    return { status: interaction.ok ? "ok" : "fail" };
  }
  // prompt/toolCall (and predicate asserts whose verdict we can't key by stepId
  // without the persisted rows) degrade to "pending" rather than a false "ok".
  return { status: "pending" };
}

/**
 * Persisted per-step verdicts (`metadata.stepResults`) keyed by `stepId`, in the
 * `EvalStepStatus` shape the Steps view's row renderer consumes. This is the
 * completed-run analogue of the live `step_status` stream: it lets a finished
 * iteration's Steps tab show each assert/interact verdict inline, instead of
 * leaning on a separate predicate-gate footer.
 *
 * `"pending"` rows (a step that never evaluated — e.g. an assert that didn't run)
 * are omitted so their row stays neutral rather than reading as a pass/fail.
 * Returns an empty map when the field is absent (runs finalized before
 * `stepResults` existed) — the Steps view then falls back to artifact-derived
 * verdicts, exactly as before.
 */
export function parseStepStatusById(
  metadata: StepReplayMetadata | undefined,
): Map<string, EvalStepStatus> {
  const map = new Map<string, EvalStepStatus>();
  for (const r of metadata?.stepResults ?? []) {
    const stepId = str(r.stepId);
    const status = str(r.status);
    if (!stepId) continue;
    if (status === "ok" || status === "fail" || status === "skipped" || status === "not_applicable") {
      map.set(stepId, status);
    }
  }
  return map;
}

/**
 * Assemble the ordered per-authored-step replay. Pure; no I/O. `steps` is the
 * authored list (`testCaseSnapshot.steps`); `metadata` is `iteration.metadata`;
 * `envelope` is the resolved trace envelope from `getTestIterationBlob`.
 */
export function assembleStepResults(
  steps: ReadonlyArray<TestStep>,
  metadata: StepReplayMetadata | undefined,
  envelope: StepReplayEnvelope | undefined,
): EvalStepReplay[] {
  const records = new Map<string, EvalStepResultRecord>();
  for (const r of metadata?.stepResults ?? []) {
    const stepId = str(r.stepId);
    if (!stepId) continue;
    records.set(stepId, {
      stepId,
      stepIndex: num(r.stepIndex) ?? 0,
      // `kind` is overwritten with the authored step's kind at assembly time;
      // store a safe placeholder rather than casting an open-shaped value.
      kind: (str(r.kind) as TestStep["kind"] | undefined) ?? "prompt",
      status: safeStatus(r.status) ?? "pending",
      ...(str(r.reason) ? { reason: str(r.reason) } : {}),
    });
  }
  const skippedIds = new Set<string>(
    (metadata?.skippedSteps ?? [])
      .map((s) => str(s.stepId))
      .filter((id): id is string => Boolean(id)),
  );

  const interactions = indexRows(envelope?.browserInteractionSteps ?? []);
  const renders = indexRows(envelope?.widgetRenderObservations ?? []);
  const videoUrl = str(envelope?.videoUrl ?? undefined);
  const videoMeta =
    envelope?.videoMeta && typeof envelope.videoMeta === "object"
      ? envelope.videoMeta
      : undefined;

  return steps.map((step, stepIndex) => {
    const interaction = evidenceFor(step.id, interactions);
    const render = evidenceFor(step.id, renders);
    const persisted = records.get(step.id);
    // The authored step is the source of truth for `kind` AND `stepIndex` —
    // never let an open-shaped persisted row override the ordered position or
    // kind we just computed (`status` is already whitelisted via safeStatus).
    const verdict: EvalStepResultRecord = persisted
      ? { ...persisted, kind: step.kind, stepIndex }
      : {
          stepId: step.id,
          stepIndex,
          kind: step.kind,
          ...fallbackStatus(step, skippedIds, interaction),
        };
    const evidence = toEvidence(interaction, render, videoUrl, videoMeta);
    return { ...verdict, ...(evidence ? { evidence } : {}) };
  });
}
