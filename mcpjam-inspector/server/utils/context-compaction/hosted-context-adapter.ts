import type { ModelMessage, UIMessageChunk } from "ai";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import {
  mergeLiveChatTraceUsage,
  type LiveChatTraceUsage,
} from "@/shared/live-chat-trace";
import {
  contextCompactionSystemPromptLine,
  stripContextCompactionMetadata,
} from "@mcpjam/sdk/internal/context-compaction";
import { attachContextCompactionMetadata } from "./history-metadata.js";
import {
  HostedContextCompactionSummaryError,
  hostedContextCompactionTelemetry,
  type HostedContextCompactionController,
  type HostedContextCompactionResult,
} from "./hosted.js";
import { writeTraceEvent } from "../live-chat-trace-stream.js";

export interface HostedContextCompactionOptions {
  contextWindowTokens?: number;
  isGuest?: boolean;
  hostedMode?: boolean;
}

export interface HostedContextCompactionStepContext {
  contextCompaction?: HostedContextCompactionController;
  messageHistory: ModelMessage[];
  systemPrompt?: string;
  firstStep?: boolean;
  preparedCompaction?: HostedContextCompactionResult;
  abortSignal?: AbortSignal;
  modelId: string;
  stepIndex: number;
  writer?: { write: (chunk: UIMessageChunk) => void };
  traceTurn: {
    turnId: string;
    promptIndex: number;
    turnStartedAt: number;
    turnSpans: EvalTraceSpan[];
    turnUsage?: LiveChatTraceUsage;
  };
}

export function systemPromptWithHostedContextCompaction(
  systemPrompt: string,
  result?: HostedContextCompactionResult,
): string {
  if (!result) return systemPrompt;
  const instruction = contextCompactionSystemPromptLine(result.summaryNonce);
  return systemPrompt.length > 0
    ? `${systemPrompt}\n\n${instruction}`
    : instruction;
}

type HostedContextCompactionOutcome =
  | { outcome: "success"; result: HostedContextCompactionResult }
  | {
      outcome: "failure";
      trigger: "refusal" | "usage";
      startedAt: number;
      error: unknown;
    };

function failedCompactionSummary(error: unknown) {
  if (error instanceof HostedContextCompactionSummaryError) return error;
  return error instanceof Error &&
    error.cause instanceof HostedContextCompactionSummaryError
    ? error.cause
    : undefined;
}

export function recordHostedContextCompactionTelemetry(
  context: HostedContextCompactionStepContext,
  outcome: HostedContextCompactionOutcome,
): void {
  const summary =
    outcome.outcome === "failure"
      ? failedCompactionSummary(outcome.error)
      : undefined;
  const common = {
    modelId: context.modelId,
    turnId: context.traceTurn.turnId,
    promptIndex: context.traceTurn.promptIndex,
    stepIndex: context.stepIndex,
    turnStartedAt: context.traceTurn.turnStartedAt,
  };
  const telemetry =
    outcome.outcome === "success"
      ? hostedContextCompactionTelemetry({
          ...common,
          outcome: "success",
          result: outcome.result,
        })
      : hostedContextCompactionTelemetry({
          ...common,
          outcome: "failure",
          trigger: outcome.trigger,
          startedAt: outcome.startedAt,
          endedAt: Date.now(),
          ...(summary ? { summary } : {}),
        });
  context.traceTurn.turnSpans.push(telemetry.span);
  if (context.writer) writeTraceEvent(context.writer, telemetry.event);
  const usage = outcome.outcome === "success" ? outcome.result.usage : summary?.usage;
  if (usage) {
    context.traceTurn.turnUsage = mergeLiveChatTraceUsage(
      context.traceTurn.turnUsage,
      { ...usage, totalTokens: usage.inputTokens + usage.outputTokens },
    );
  }
}

export async function prepareHostedContextCompactionStep(
  context: HostedContextCompactionStepContext,
): Promise<{
  result?: HostedContextCompactionResult;
  messages: ModelMessage[];
  systemPrompt: string;
  startIndex?: number;
}> {
  const startedAt = Date.now();
  let result: HostedContextCompactionResult | undefined;
  try {
    result =
      context.preparedCompaction ??
      (await context.contextCompaction?.beforeStep(
        context.messageHistory,
        context.firstStep === true,
      ));
  } catch (error) {
    recordHostedContextCompactionTelemetry(context, {
      outcome: "failure",
      trigger: "usage",
      startedAt,
      error,
    });
    throw error;
  }
  if (result?.newlyCompacted) {
    recordHostedContextCompactionTelemetry(context, {
      outcome: "success",
      result,
    });
  }
  const request = hostedRequestMessages(context.messageHistory, result);
  return {
    result,
    messages: request.messages.map(stripContextCompactionMetadata),
    systemPrompt: systemPromptWithHostedContextCompaction(
      context.systemPrompt ?? "",
      result,
    ),
    startIndex: request.startIndex,
  };
}

function hostedRequestMessages(
  messages: ModelMessage[],
  prepared?: HostedContextCompactionResult,
): { messages: ModelMessage[]; startIndex: number | undefined } {
  return {
    messages: prepared?.messages ?? messages,
    startIndex: prepared ? 0 : undefined,
  };
}

function attachHostedCompactionToAssistantParts<T extends object>(args: {
  context: HostedContextCompactionStepContext & {
    writer: { write: (chunk: UIMessageChunk) => void };
  };
  parts: T[];
  result?: HostedContextCompactionResult;
  usage?: LiveChatTraceUsage;
}): T[] {
  if (!args.context.contextCompaction?.enabled) return args.parts;
  const usage =
    typeof args.usage?.inputTokens === "number" &&
    typeof args.usage.outputTokens === "number"
      ? {
          inputTokens: args.usage.inputTokens,
          outputTokens: args.usage.outputTokens,
        }
      : undefined;
  const parts = attachContextCompactionMetadata(
    args.parts,
    args.result?.newlyCompacted ? args.result.record : undefined,
    usage,
  );
  const mcpjam = {
    ...(args.result?.newlyCompacted ? { compaction: args.result.record } : {}),
    ...(usage ? { usage } : {}),
  };
  if (Object.keys(mcpjam).length > 0) {
    args.context.writer.write({
      type: "message-metadata",
      messageMetadata: { mcpjam },
    });
  }
  return parts;
}

export function completeHostedContextCompactionStep<
  TPart extends object,
  TFinishChunk,
>(args: {
  context: HostedContextCompactionStepContext & {
    writer: { write: (chunk: UIMessageChunk) => void };
  };
  parts: TPart[];
  result?: HostedContextCompactionResult;
  finishChunk: TFinishChunk;
  readUsage: (chunk: TFinishChunk) => LiveChatTraceUsage | undefined;
}): TPart[] {
  const usage = args.readUsage(args.finishChunk);
  args.context.traceTurn.turnUsage = mergeLiveChatTraceUsage(
    args.context.traceTurn.turnUsage,
    usage,
  );
  return attachHostedCompactionToAssistantParts({
    context: args.context,
    parts: args.parts,
    result: args.result,
    usage,
  });
}
