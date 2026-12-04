import type { ModelMessage, ToolSet, UIMessageChunk } from "ai";
import { isAbortError } from "@/shared/abort-errors";
import { hostedMessagesWithoutEmptyText } from "../empty-text-blocks.js";
import {
  presentHistoryForModel,
  type HistoryPresentation,
} from "../history-provenance.js";
import { inspectorAiRequestHeaders } from "../ai-request-headers.js";
import { serviceCredentialHeaders } from "../../services/service-credential.js";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { ModelDefinition } from "@/shared/types";
import {
  mergeLiveChatTraceUsage,
  type LiveChatTraceEvent,
  type LiveChatTraceUsage,
} from "@/shared/live-chat-trace";
import {
  stripContextCompactionMetadata,
  type ContextLengthRefusal,
} from "@mcpjam/sdk/internal/context-compaction";
import {
  createHostedContextCompactionController,
  hostedContextCompactionTelemetry,
  requestHostedContextSummary,
  type HostedContextCompactionController,
  type HostedContextCompactionResult,
} from "./hosted.js";
import { attachContextCompactionMetadata } from "./history-metadata.js";

export type {
  HostedContextCompactionController,
  HostedContextCompactionResult,
} from "./hosted.js";

export interface HostedTurnOptions {
  isGuest?: boolean;
  hostedMode?: boolean;
}

export function assistantTurnModelOptions(args: {
  messages: ModelMessage[];
  modelDefinition: ModelDefinition;
} & HostedTurnOptions) {
  return {
    messages: args.messages,
    modelId: String(args.modelDefinition.id),
    contextWindowTokens: args.modelDefinition.contextLength,
    isGuest: args.isGuest,
    hostedMode: args.hostedMode,
    provider: args.modelDefinition.provider,
  };
}

export function prepareHostedSummaryMessages(args: {
  messages: ModelMessage[];
  scrub: (messages: ModelMessage[]) => ModelMessage[];
  modelId: string;
  provider?: string;
  tools: ToolSet;
  historyPresentation?: HistoryPresentation;
}): ModelMessage[] {
  const safeMessages = hostedMessagesWithoutEmptyText(
    args.scrub(args.messages),
    args.modelId,
    args.provider,
  );
  return args.historyPresentation
    ? presentHistoryForModel(safeMessages, args.tools, args.historyPresentation)
    : safeMessages;
}

export function createHostedTurnContextCompaction(args: {
  options: {
    contextWindowTokens?: number;
    isGuest?: boolean;
    hostedMode?: boolean;
    clientSuppliedHistory?: boolean;
    turnAuthorization?: { getAuthorization: () => Promise<string> };
  };
  authHeader?: string;
  projectId?: string;
  chatSessionId?: string;
  modelId: string;
  endpointPath: string;
  prepareMessages: (messages: ModelMessage[]) => ModelMessage[];
  tools: readonly { name: string }[];
  extraHeaders?: Record<string, string>;
  extraBodyFields: Record<string, unknown>;
  scenarioId?: string;
  accessVersion?: number;
  sourceType?: string;
  trace: { turnId: string; promptIndex: number };
  temperature?: number;
  signal?: AbortSignal;
}): HostedContextCompactionController {
  let summaryStep = 0;
  return createHostedContextCompactionController({
    environment: process.env,
    contextWindowTokens: args.options.contextWindowTokens,
    isGuest: args.options.isGuest,
    sponsored:
      "billingFeature" in args.extraBodyFields &&
      args.extraBodyFields.billingFeature !== undefined,
    hostedMode: args.options.hostedMode,
    hostedHistory: args.options.clientSuppliedHistory,
    projectId: args.projectId,
    chatSessionId: args.chatSessionId,
    summarize: async (messages) => {
      const authorization = args.options.turnAuthorization
        ? await args.options.turnAuthorization.getAuthorization()
        : args.authHeader;
      return requestHostedContextSummary({
        messages: args.prepareMessages(messages),
        tools: args.tools,
        modelId: args.modelId,
        endpointPath: args.endpointPath,
        headers: {
          ...(authorization ? { authorization } : {}),
          ...(args.extraHeaders ?? {}),
          ...inspectorAiRequestHeaders("stream"),
          ...(args.scenarioId ? serviceCredentialHeaders() : {}),
        },
        extraBodyFields: {
          ...args.extraBodyFields,
          ...(args.scenarioId ? { scenarioId: args.scenarioId } : {}),
          ...(args.scenarioId && Number.isFinite(args.accessVersion)
            ? { accessVersion: args.accessVersion }
            : {}),
          ...(args.projectId ? { projectId: args.projectId } : {}),
          ...(args.chatSessionId ? { chatSessionId: args.chatSessionId } : {}),
          ...(args.sourceType ? { sourceType: args.sourceType } : {}),
        },
        turnId: args.trace.turnId,
        promptIndex: args.trace.promptIndex,
        stepIndex: summaryStep++,
        ...(args.temperature !== undefined
          ? { temperature: args.temperature }
          : {}),
        ...(args.signal ? { signal: args.signal } : {}),
      });
    },
  });
}

type HostedContextCompactionStepContext = {
  contextCompaction?: HostedContextCompactionController;
  messageHistory: ModelMessage[];
  firstStep?: boolean;
  preparedCompaction?: HostedContextCompactionResult;
  modelId: string;
  stepIndex: number;
  traceTurn: Parameters<typeof recordHostedContextCompaction>[0]["trace"];
};

type HostedContextCompactionRetryContext = Pick<
  HostedContextCompactionStepContext,
  "contextCompaction" | "messageHistory" | "firstStep"
>;

export async function prepareHostedContextCompactionStep(args: {
  context: HostedContextCompactionStepContext;
  emit: (event: LiveChatTraceEvent) => void;
}): Promise<{
  result?: HostedContextCompactionResult;
  messages: ModelMessage[];
  startIndex?: number;
}> {
  const result =
    args.context.preparedCompaction ??
    (await args.context.contextCompaction?.beforeStep(
      args.context.messageHistory,
      args.context.firstStep === true,
    ));
  if (result?.newlyCompacted) {
    recordHostedContextCompaction({
      result,
      modelId: args.context.modelId,
      stepIndex: args.context.stepIndex,
      trace: args.context.traceTurn,
      emit: args.emit,
    });
  }
  const request = hostedRequestMessages(args.context.messageHistory, result);
  return {
    result,
    messages: request.messages.map(stripContextCompactionMetadata),
    startIndex: request.startIndex,
  };
}

export function hostedRequestMessages(
  messages: ModelMessage[],
  prepared?: HostedContextCompactionResult,
): { messages: ModelMessage[]; startIndex: number | undefined } {
  return {
    messages: prepared?.messages ?? messages,
    startIndex: prepared ? 0 : undefined,
  };
}

export async function retryHostedContextCompaction<T>(args: {
  context: HostedContextCompactionRetryContext;
  refusal: ContextLengthRefusal;
  retry: (prepared: HostedContextCompactionResult) => Promise<T>;
}): Promise<T | undefined> {
  let prepared: HostedContextCompactionResult | undefined;
  try {
    prepared = await args.context.contextCompaction?.onRefusal(
      args.context.messageHistory,
      args.context.firstStep === true,
      args.refusal,
    );
  } catch (error) {
    if (isAbortError(error)) throw error;
    return undefined;
  }
  return prepared ? args.retry(prepared) : undefined;
}

export async function retryHostedStreamFailure<T>(args: {
  context: HostedContextCompactionRetryContext;
  error: unknown;
  retry: (prepared: HostedContextCompactionResult) => Promise<T>;
}): Promise<T | undefined> {
  const failureCode =
    args.error !== null &&
    typeof args.error === "object" &&
    "failureCode" in args.error &&
    typeof args.error.failureCode === "string"
      ? args.error.failureCode
      : undefined;
  const status =
    args.error !== null &&
    typeof args.error === "object" &&
    "status" in args.error &&
    typeof args.error.status === "number"
      ? args.error.status
      : undefined;
  return retryHostedContextCompaction({
    context: args.context,
    refusal: {
      error: { code: failureCode },
      message:
        args.error instanceof Error ? args.error.message : String(args.error),
      ...(status !== undefined ? { status } : {}),
    },
    retry: args.retry,
  });
}

export async function streamHostedRequestWithContextRetry<TStream, TRetry>(args: {
  run: () => Promise<TStream>;
  retry: (error: unknown) => Promise<TRetry | undefined>;
}): Promise<{ kind: "stream"; value: TStream } | { kind: "retry"; value: TRetry }> {
  try {
    return { kind: "stream", value: await args.run() };
  } catch (error) {
    const value = await args.retry(error);
    if (value !== undefined) return { kind: "retry", value };
    throw error;
  }
}

export function recordHostedContextCompaction(args: {
  result: HostedContextCompactionResult;
  modelId: string;
  stepIndex: number;
  trace: {
    turnId: string;
    promptIndex: number;
    turnStartedAt: number;
    turnSpans: EvalTraceSpan[];
    turnUsage?: LiveChatTraceUsage;
  };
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

export function attachHostedCompactionToAssistantParts<T extends object>(args: {
  context: {
    contextCompaction?: HostedContextCompactionController;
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
