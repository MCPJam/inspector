import { randomUUID } from "node:crypto";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { LiveChatTraceEvent } from "@/shared/live-chat-trace";
import { CONTEXT_COMPACTION_SPAN_NAME } from "@mcpjam/sdk/internal/context-compaction";
import type { HostedContextCompactionResult } from "./hosted.js";

export function hostedContextCompactionTelemetry(args: {
  modelId: string;
  turnId: string;
  promptIndex: number;
  stepIndex: number;
  turnStartedAt: number;
} & (
  | { outcome: "success"; result: HostedContextCompactionResult }
  | {
      outcome: "failure";
      trigger: "refusal" | "usage";
      startedAt: number;
      endedAt: number;
      summary?: Pick<HostedContextCompactionResult, "usage" | "cost">;
    }
)): { span: EvalTraceSpan; event: LiveChatTraceEvent } {
  const result = args.outcome === "success" ? args.result : undefined;
  const summary =
    result ?? (args.outcome === "failure" ? args.summary : undefined);
  const trigger =
    args.outcome === "success" ? args.result.trigger ?? "usage" : args.trigger;
  const startedAt =
    args.outcome === "success"
      ? args.result.startedAt ?? Date.now()
      : args.startedAt;
  const endedAt =
    args.outcome === "success"
      ? args.result.endedAt ?? Date.now()
      : args.endedAt;
  const inputTokens = summary?.usage?.inputTokens;
  const outputTokens = summary?.usage?.outputTokens;
  const summaryTokens = result?.summaryTokens ?? summary?.usage?.outputTokens;
  const span: EvalTraceSpan = {
    id: randomUUID(),
    name: CONTEXT_COMPACTION_SPAN_NAME,
    category: "llm",
    startMs: startedAt - args.turnStartedAt,
    endMs: endedAt - args.turnStartedAt,
    promptIndex: args.promptIndex,
    stepIndex: args.stepIndex,
    modelId: args.modelId,
    status: args.outcome === "success" ? "ok" : "error",
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(summary?.cost ? { cost: summary.cost } : {}),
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
    trigger,
    model: args.modelId,
    messagesCovered: result?.record.covers ?? 0,
    ...(result?.inputTokensBefore !== undefined
      ? { inputTokensBefore: result.inputTokensBefore }
      : {}),
    ...(summaryTokens !== undefined ? { summaryTokens } : {}),
    outcome: args.outcome,
  };
  return { span, event };
}
