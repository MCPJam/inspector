import { randomUUID } from "node:crypto";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { LiveChatTraceEvent } from "@/shared/live-chat-trace";
import {
  CONTEXT_COMPACTION_SPAN_NAME,
} from "@mcpjam/sdk/internal/context-compaction";
import type { HostedContextCompactionResult } from "./hosted.js";

export function hostedContextCompactionTelemetry(args: {
  result: HostedContextCompactionResult;
  modelId: string;
  turnId: string;
  promptIndex: number;
  stepIndex: number;
  turnStartedAt: number;
}): { span: EvalTraceSpan; event: LiveChatTraceEvent } {
  const { result } = args;
  const inputTokens = result.usage?.inputTokens;
  const outputTokens = result.usage?.outputTokens;
  const span: EvalTraceSpan = {
    id: randomUUID(),
    name: CONTEXT_COMPACTION_SPAN_NAME,
    category: "llm",
    startMs: (result.startedAt ?? Date.now()) - args.turnStartedAt,
    endMs: (result.endedAt ?? Date.now()) - args.turnStartedAt,
    promptIndex: args.promptIndex,
    stepIndex: args.stepIndex,
    modelId: args.modelId,
    status: "ok",
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(result.cost ? { cost: result.cost } : {}),
    ...(inputTokens !== undefined && outputTokens !== undefined
      ? { totalTokens: inputTokens + outputTokens }
      : {}),
  };
  const event: LiveChatTraceEvent = {
    type: "context_compaction",
    turnId: args.turnId,
    promptIndex: args.promptIndex,
    stepIndex: args.stepIndex,
    loop: "hosted",
    trigger: result.trigger ?? "usage",
    model: args.modelId,
    messagesCovered: result.record.covers,
    ...(result.inputTokensBefore !== undefined
      ? { inputTokensBefore: result.inputTokensBefore }
      : {}),
    ...(result.summaryTokens !== undefined
      ? { summaryTokens: result.summaryTokens }
      : {}),
    outcome: "success",
  };
  return { span, event };
}

export function hostedContextCompactionFailureTelemetry(args: {
  trigger: "refusal" | "usage";
  modelId: string;
  turnId: string;
  promptIndex: number;
  stepIndex: number;
  turnStartedAt: number;
  startedAt: number;
  endedAt: number;
}): { span: EvalTraceSpan; event: LiveChatTraceEvent } {
  return {
    span: {
      id: randomUUID(),
      name: CONTEXT_COMPACTION_SPAN_NAME,
      category: "llm",
      startMs: args.startedAt - args.turnStartedAt,
      endMs: args.endedAt - args.turnStartedAt,
      promptIndex: args.promptIndex,
      stepIndex: args.stepIndex,
      modelId: args.modelId,
      status: "error",
    },
    event: {
      type: "context_compaction",
      turnId: args.turnId,
      promptIndex: args.promptIndex,
      stepIndex: args.stepIndex,
      loop: "hosted",
      trigger: args.trigger,
      model: args.modelId,
      messagesCovered: 0,
      outcome: "failure",
    },
  };
}
