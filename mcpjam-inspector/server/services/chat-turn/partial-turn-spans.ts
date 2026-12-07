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
 * An open span cut at `atMs`: at a stop with no status; at a failure with an
 * error, for `stampFailedSpans` to give the failure's cause.
 */
function cutSpan(startMs: number, atMs: number, failed: boolean) {
  const endMs = failed
    ? normalizeSpanInterval(startMs, atMs).endMs
    : Math.max(startMs, atMs);
  return { startMs, endMs, ...(failed ? { status: "error" as const } : {}) };
}

function stepSpans(
  step: OpenStep,
  atMs: number,
  failed: boolean,
): EvalTraceSpan[] {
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
        ...cutSpan(llmStartMs, atMs, failed),
        ...(failed ? {} : { finishReason: "interrupted" }),
      };
  return [
    {
      id: step.spanId,
      name: `Step ${step.stepIndex + 1}`,
      category: "step",
      ...shared,
      ...cutSpan(step.startMs, atMs, failed),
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

function toolSpan(
  call: OpenToolCall,
  atMs: number,
  failed: boolean,
): EvalTraceSpan {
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
    ...cutSpan(call.startMs, atMs, failed),
  };
}

/**
 * `spans` plus the steps and tool calls still open when the turn ended, cut
 * at `atMs`, no id twice. A failed turn needs them as a stopped one does: no
 * failure path pushes the step in flight (a thrown error adds only a
 * run-level error span), and it is often the turn's only step.
 */
export function withOpenSpans(input: {
  spans: readonly EvalTraceSpan[];
  atMs: number;
  failed: boolean;
  openSteps?: readonly OpenStep[];
  openToolCalls?: readonly OpenToolCall[];
}): EvalTraceSpan[] {
  const { atMs, failed } = input;
  const all = [...input.spans];
  const recorded = new Set(all.map((span) => span.id));
  const opened = [
    ...(input.openToolCalls ?? []).map((call) => toolSpan(call, atMs, failed)),
    ...(input.openSteps ?? []).flatMap((step) => stepSpans(step, atMs, failed)),
  ];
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
  return withOpenSpans({
    ...input,
    spans: settled,
    atMs: stopMs,
    failed: false,
  }).map(withoutMessageRange);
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
