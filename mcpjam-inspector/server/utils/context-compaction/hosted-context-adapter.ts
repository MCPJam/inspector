import type { ModelMessage, UIMessageChunk } from "ai";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import {
  mergeLiveChatTraceUsage,
  type LiveChatTraceEvent,
  type LiveChatTraceUsage,
} from "@/shared/live-chat-trace";
import {
  contextCompactionSystemPromptLine,
  stripContextCompactionMetadata,
} from "@mcpjam/sdk/internal/context-compaction";
import { attachContextCompactionMetadata } from "./history-metadata.js";
import {
  hostedContextCompactionFailureTelemetry,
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

export function recordHostedContextCompactionFailure(
  context: Pick<
    HostedContextCompactionStepContext,
    "modelId" | "stepIndex" | "traceTurn" | "writer"
  >,
  trigger: "refusal" | "usage",
  startedAt: number,
): void {
  const telemetry = hostedContextCompactionFailureTelemetry({
    trigger,
    modelId: context.modelId,
    turnId: context.traceTurn.turnId,
    promptIndex: context.traceTurn.promptIndex,
    stepIndex: context.stepIndex,
    turnStartedAt: context.traceTurn.turnStartedAt,
    startedAt,
    endedAt: Date.now(),
  });
  context.traceTurn.turnSpans.push(telemetry.span);
  if (context.writer) writeTraceEvent(context.writer, telemetry.event);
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
    recordHostedContextCompactionFailure(context, "usage", startedAt);
    throw error;
  }
  if (result?.newlyCompacted) {
    recordHostedContextCompaction({
      result,
      modelId: context.modelId,
      stepIndex: context.stepIndex,
      trace: context.traceTurn,
      emit: (event) => {
        if (context.writer) writeTraceEvent(context.writer, event);
      },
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

function recordHostedContextCompaction(args: {
  result: HostedContextCompactionResult;
  modelId: string;
  stepIndex: number;
  trace: HostedContextCompactionStepContext["traceTurn"];
  emit: (event: LiveChatTraceEvent) => void;
}): void {
  const telemetry = hostedContextCompactionTelemetry({
    result: args.result,
    modelId: args.modelId,
    turnId: args.trace.turnId,
    promptIndex: args.trace.promptIndex,
    stepIndex: args.stepIndex,
    turnStartedAt: args.trace.turnStartedAt,
  });
  args.trace.turnSpans.push(telemetry.span);
  args.emit(telemetry.event);
  if (args.result.usage) {
    args.trace.turnUsage = mergeLiveChatTraceUsage(args.trace.turnUsage, {
      ...args.result.usage,
      totalTokens:
        args.result.usage.inputTokens + args.result.usage.outputTokens,
    });
  }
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
