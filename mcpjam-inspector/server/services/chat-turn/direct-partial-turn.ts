/**
 * The direct engine's part of saving a stopped or failed turn (personal keys
 * and the local organization runtime): what its AI SDK trace context still
 * held open when the turn ended, and the provider's code for a failure. The
 * span rules are `partial-turn-spans.ts`, shared by every engine.
 */

import type { ToolSet } from "ai";
import { formatAiSdkStepSpanId } from "../evals/eval-trace-capture.js";
import { toolSpanFields } from "../evals/tool-span-fields.js";
import type { RunDirectChatTurnHandle } from "../../utils/direct-chat-turn.js";
import {
  partialTurnTrace,
  type PartialTurnTrace,
} from "./partial-turn-save.js";
import type { OpenStep, OpenToolCall } from "./partial-turn-spans.js";

type ProviderError = {
  data?: { error?: { code?: unknown; type?: unknown } };
  statusCode?: unknown;
  name?: unknown;
  lastError?: unknown;
};

/**
 * A provider failure's `error.type`: the provider's own code from its error
 * body, else the HTTP status, else `timeout`. Undefined leaves `_OTHER`. A
 * request the AI SDK retried is read from its last attempt.
 */
export function providerErrorType(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const { data, statusCode, name, lastError } = error as ProviderError;
  if (lastError !== undefined) return providerErrorType(lastError);
  const body = data?.error;
  if (typeof body?.code === "string" && body.code) return body.code;
  if (typeof body?.type === "string" && body.type) return body.type;
  if (typeof statusCode === "number") return String(statusCode);
  return name === "TimeoutError" ? "timeout" : undefined;
}

/** Steps and tool calls whose spans were not recorded when the turn ended. */
function openState(
  handle: RunDirectChatTurnHandle,
  tools: ToolSet,
  provider: string | undefined,
): { steps: OpenStep[]; calls: OpenToolCall[] } {
  const { runStartedAt, openSteps, openTools } = handle.traceContext;
  const steps = [...openSteps].map(([stepIndex, step]): OpenStep => ({
    spanId: step.spanId,
    promptIndex: step.promptIndex,
    stepIndex,
    startMs: step.startAt - runStartedAt,
    // Registered in `prepareStep`, just before its model request goes out.
    llmStartMs: step.startAt - runStartedAt,
    modelId: step.modelId ?? handle.modelId,
    toolRenames: step.toolRenames,
    ...(provider ? { provider } : {}),
    // As the failure path draws it: a step that started a tool had its
    // answer by then.
    ...(step.firstToolStartAt != null
      ? { llm: { endMs: step.firstToolStartAt - runStartedAt } }
      : {}),
  }));
  const calls = [...openTools].map(([toolCallId, call]): OpenToolCall => ({
    spanId: `tool-${toolCallId}`,
    parentId:
      openSteps.get(call.stepNumber)?.spanId ??
      formatAiSdkStepSpanId(call.promptIndex, call.stepNumber),
    promptIndex: call.promptIndex,
    stepIndex: call.stepNumber,
    startMs: call.startAt - runStartedAt,
    toolCallId,
    toolName: call.toolName,
    ...(call.serverId ? { serverId: call.serverId } : {}),
    ...(call.toolOrigin ? { toolOrigin: call.toolOrigin } : {}),
    // What the wrapper would have written, with no outcome yet.
    fields: {
      ...toolSpanFields({
        name: call.toolName,
        tool: tools[call.toolName],
        toolCallId,
        input: undefined,
        startedAt: call.startAt,
        outcome: {},
        traceparent: call.traceparent,
      }),
      ...(call.skill ? { skill: call.skill } : {}),
    },
  }));
  return { steps, calls };
}

/**
 * The trace of a direct turn that stopped or failed. Undefined when nothing
 * is left to export.
 */
export function directPartialTurn(
  handle: RunDirectChatTurnHandle,
  input: { tools: ToolSet; provider?: string; signalFired: boolean },
): PartialTurnTrace | undefined {
  const { steps, calls } = openState(handle, input.tools, input.provider);
  const { traceTurn } = handle;
  return partialTurnTrace({
    trace: {
      turnId: traceTurn.turnId,
      promptIndex: traceTurn.promptIndex,
      startedAt: traceTurn.turnStartedAt,
      modelId: handle.modelId,
      spans: [...handle.traceContext.recordedSpans],
    },
    signalFired: input.signalFired,
    abortShaped: handle.isAborted(),
    stopAt: handle.stoppedAt(),
    failure: handle.failure(),
    openSteps: steps,
    openToolCalls: calls,
  });
}
