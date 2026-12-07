/**
 * Span rules for a chat turn that was stopped, or failed without its
 * conversation being saved. Pure: each engine passes in what it knows and
 * holds no rule of its own. Times are offsets from the turn's start, like
 * every persisted span.
 *
 * A stop is the caller's cancellation, which OpenTelemetry's HTTP conventions
 * say is not an error: spans the stop cut end at the stop with no status, and
 * a model call cut mid-answer finishes `interrupted`.
 */

import type { ModelCallCostEvidence } from "@mcpjam/sdk/browser";
import { normalizeSpanInterval, type EvalTraceSpan } from "@/shared/eval-trace";
import { formatRecordedLlmSpanName } from "../evals/eval-trace-capture.js";

export type TurnOutcome = "completed" | "stopped" | "failed";

/** A step whose spans were not pushed when the turn ended. */
export interface OpenStep {
  spanId: string;
  promptIndex: number;
  stepIndex: number;
  startMs: number;
  /** When its model call started; the step's start when absent. */
  llmStartMs?: number;
  modelId?: string;
  provider?: string;
  /** Present when the model call finished before the turn ended. */
  llm?: {
    endMs: number;
    finishReason?: string;
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    cost?: ModelCallCostEvidence;
  };
}

/** A tool call whose trace wrapper had not settled when the turn ended. */
export interface OpenToolCall {
  spanId: string;
  parentId?: string;
  promptIndex: number;
  stepIndex: number;
  startMs: number;
  toolCallId: string;
  toolName: string;
  serverId?: string;
  toolOrigin?: EvalTraceSpan["toolOrigin"];
  connectionId?: string;
  /** What the wrapper would have written: `toolSpanFields`, `traceparent`, `skill`. */
  fields?: Partial<EvalTraceSpan>;
}

/**
 * How a turn that did not complete ended. Only a fired request signal is a
 * stop; an abort-shaped error without one is a failure the engine mistook for
 * a cancellation.
 */
export function endedTurnOutcome(
  signalFired: boolean,
  abortShaped: boolean,
): { outcome: "stopped" } | { outcome: "failed"; errorType?: string } {
  if (signalFired) return { outcome: "stopped" };
  return abortShaped
    ? { outcome: "failed", errorType: "cancelled" }
    : { outcome: "failed" };
}

function withoutFailure(span: Partial<EvalTraceSpan>): Partial<EvalTraceSpan> {
  const {
    status: _status,
    errorType: _errorType,
    errorSource: _errorSource,
    mcpErrorCode: _mcpErrorCode,
    ...rest
  } = span;
  return rest;
}

function withoutMessageRange(span: EvalTraceSpan): EvalTraceSpan {
  const { messageStartIndex: _start, messageEndIndex: _end, ...rest } = span;
  return rest;
}

/** Closed with an error by the stop, not by a cause of its own. */
function cutByStop(span: EvalTraceSpan, stopMs: number): boolean {
  return (
    span.status === "error" &&
    span.endMs >= stopMs &&
    (span.errorType === undefined || span.errorType === "cancelled")
  );
}

/**
 * How an open span is closed: at a stop it ends there with no status; at a
 * failure no failure path closed it, so it ends at the failure with an error,
 * which `stampFailedSpans` then gives its cause.
 */
interface Cut {
  atMs: number;
  failed: boolean;
}

function cutSpan(startMs: number, cut: Cut) {
  return cut.failed
    ? {
        status: "error" as const,
        startMs,
        endMs: normalizeSpanInterval(startMs, cut.atMs).endMs,
      }
    : { startMs, endMs: Math.max(startMs, cut.atMs) };
}

function stepSpans(step: OpenStep, cut: Cut): EvalTraceSpan[] {
  const shared = {
    promptIndex: step.promptIndex,
    stepIndex: step.stepIndex,
    ...(step.modelId ? { modelId: step.modelId } : {}),
    ...(step.provider ? { provider: step.provider } : {}),
  };
  const llmStartMs = step.llmStartMs ?? step.startMs;
  const llm = step.llm
    ? {
        status: "ok" as const,
        startMs: llmStartMs,
        endMs: step.llm.endMs,
        ...(step.llm.finishReason
          ? { finishReason: step.llm.finishReason }
          : {}),
        ...(step.llm.inputTokens !== undefined
          ? { inputTokens: step.llm.inputTokens }
          : {}),
        ...(step.llm.outputTokens !== undefined
          ? { outputTokens: step.llm.outputTokens }
          : {}),
        ...(step.llm.totalTokens !== undefined
          ? { totalTokens: step.llm.totalTokens }
          : {}),
        ...(step.llm.cost ? { cost: step.llm.cost } : {}),
      }
    : {
        ...cutSpan(llmStartMs, cut),
        ...(cut.failed ? {} : { finishReason: "interrupted" }),
      };
  return [
    {
      id: step.spanId,
      name: `Step ${step.stepIndex + 1}`,
      category: "step",
      ...shared,
      ...cutSpan(step.startMs, cut),
    },
    {
      id: `${step.spanId}-llm`,
      parentId: step.spanId,
      name: formatRecordedLlmSpanName(step.modelId),
      category: "llm",
      ...shared,
      ...llm,
    },
  ];
}

function toolSpan(call: OpenToolCall, cut: Cut): EvalTraceSpan {
  return {
    ...withoutFailure(call.fields ?? {}),
    id: call.spanId,
    ...(call.parentId ? { parentId: call.parentId } : {}),
    name: call.toolName,
    category: "tool",
    promptIndex: call.promptIndex,
    stepIndex: call.stepIndex,
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    ...(call.serverId ? { serverId: call.serverId } : {}),
    ...(call.toolOrigin ? { toolOrigin: call.toolOrigin } : {}),
    ...(call.connectionId ? { connectionId: call.connectionId } : {}),
    ...cutSpan(call.startMs, cut),
  };
}

/** `spans` plus the open steps and calls closed by `cut`, no id twice. */
function withOpenSpans(
  spans: EvalTraceSpan[],
  cut: Cut,
  openSteps: readonly OpenStep[] = [],
  openToolCalls: readonly OpenToolCall[] = [],
): EvalTraceSpan[] {
  const recorded = new Set(spans.map((span) => span.id));
  const opened = [
    ...openToolCalls.map((call) => toolSpan(call, cut)),
    ...openSteps.flatMap((step) => stepSpans(step, cut)),
  ];
  const all = [...spans];
  for (const span of opened) {
    if (recorded.has(span.id)) continue;
    recorded.add(span.id);
    all.push(span);
  }
  return all;
}

/**
 * The spans of a stopped turn, `stopMs` being when its request signal fired.
 * Empty when nothing is left to export, and then nothing is posted.
 */
export function settleSpansForStop(input: {
  spans: readonly EvalTraceSpan[];
  stopMs: number;
  openSteps?: readonly OpenStep[];
  openToolCalls?: readonly OpenToolCall[];
}): EvalTraceSpan[] {
  const { stopMs } = input;
  const keptToolCalls = new Set(
    input.spans
      .filter(
        (span) =>
          span.category === "tool" &&
          span.toolCallId !== undefined &&
          !cutByStop(span, stopMs),
      )
      .map((span) => span.toolCallId),
  );
  const settled: EvalTraceSpan[] = [];
  for (const span of input.spans) {
    if (!cutByStop(span, stopMs)) {
      settled.push(span);
    } else if (span.category === "error") {
      // An error span the stop caused says nothing; one that belongs to a call
      // that failed on its own stays.
      if (span.toolCallId && keptToolCalls.has(span.toolCallId)) {
        settled.push(span);
      }
    } else {
      settled.push({
        ...(withoutFailure(span) as EvalTraceSpan),
        ...(span.startMs < stopMs ? { endMs: stopMs } : {}),
        ...(span.category === "llm" && !span.finishReason
          ? { finishReason: "interrupted" }
          : {}),
      });
    }
  }
  return withOpenSpans(
    settled,
    { atMs: stopMs, failed: false },
    input.openSteps,
    input.openToolCalls,
  ).map(withoutMessageRange);
}

/**
 * A failed turn's spans with what was still open: the step in flight and its
 * tool calls end at `failMs` with an error, for `stampFailedSpans` to give
 * the failure's cause. No failure path pushes them: a thrown error adds only a
 * run-level error span, and an abort-shaped one adds none. Without this the
 * step in flight, often the turn's only one, would be missing from the save.
 * A span a failure path did record keeps its id and is not added twice.
 */
export function closeOpenSpansAtFailure(input: {
  spans: readonly EvalTraceSpan[];
  failMs: number;
  openSteps?: readonly OpenStep[];
  openToolCalls?: readonly OpenToolCall[];
}): EvalTraceSpan[] {
  return withOpenSpans(
    [...input.spans],
    { atMs: input.failMs, failed: true },
    input.openSteps,
    input.openToolCalls,
  );
}

/**
 * Give a failed turn's failing spans their cause. The failure paths close
 * every span they make at one instant, `failMs`, so equality finds them, with
 * the 1 ms a span that would be empty is stretched by. A span that already
 * has a cause keeps it.
 */
export function stampFailedSpans(input: {
  spans: readonly EvalTraceSpan[];
  failMs: number;
  errorType: string;
  stripMessageRanges: boolean;
}): EvalTraceSpan[] {
  return input.spans.map((span) => {
    const failing =
      span.status === "error" &&
      span.endMs === normalizeSpanInterval(span.startMs, input.failMs).endMs &&
      span.errorType === undefined;
    const stamped: EvalTraceSpan = failing
      ? {
          ...span,
          errorType: input.errorType,
          ...(span.category === "llm" && !span.finishReason
            ? { finishReason: "error" }
            : {}),
        }
      : span;
    return input.stripMessageRanges ? withoutMessageRange(stamped) : stamped;
  });
}
