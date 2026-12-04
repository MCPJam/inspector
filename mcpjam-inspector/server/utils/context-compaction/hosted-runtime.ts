import type { ModelMessage, ToolSet } from "ai";
import { isAbortError } from "@/shared/abort-errors";
import { hostedMessagesWithoutEmptyText } from "../empty-text-blocks.js";
import {
  presentHistoryForModel,
  type HistoryPresentation,
} from "../history-provenance.js";
import { inspectorAiRequestHeaders } from "../ai-request-headers.js";
import { serviceCredentialHeaders } from "../../services/service-credential.js";
import type { ModelDefinition } from "@/shared/types";
import {
  type ContextLengthRefusal,
} from "@mcpjam/sdk/internal/context-compaction";
import {
  createHostedContextCompactionController,
  requestHostedContextSummary,
  type HostedContextCompactionController,
  type HostedContextCompactionResult,
} from "./hosted.js";
import {
  recordHostedContextCompactionTelemetry,
  type HostedContextCompactionOptions,
  type HostedContextCompactionStepContext,
} from "./hosted-context-adapter.js";

export type {
  HostedContextCompactionOptions,
  HostedContextCompactionStepContext,
} from "./hosted-context-adapter.js";
export {
  completeHostedContextCompactionStep,
  prepareHostedContextCompactionStep,
  recordHostedContextCompactionTelemetry,
  systemPromptWithHostedContextCompaction,
} from "./hosted-context-adapter.js";
export type {
  HostedContextCompactionController,
  HostedContextCompactionResult,
} from "./hosted.js";

export interface HostedTurnOptions {
  isGuest?: boolean;
  hostedMode?: boolean;
}

interface HostedTurnContextCompactionOptions
  extends HostedContextCompactionOptions {
  provider?: string;
  tools: ToolSet;
  historyPresentation?: HistoryPresentation;
  authHeader?: string;
  projectId?: string;
  chatSessionId?: string;
  modelId: string;
  extraHeaders?: Record<string, string>;
  scenarioId?: string;
  accessVersion?: number;
  sourceType?: string;
  temperature?: number;
  abortSignal?: AbortSignal;
  clientSuppliedHistory?: boolean;
  turnAuthorization?: { getAuthorization: () => Promise<string> };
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

function prepareHostedSummaryMessages(args: {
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

function createHostedTurnContextCompaction(args: {
  options: HostedTurnContextCompactionOptions;
  endpointPath: string;
  prepareMessages: (messages: ModelMessage[]) => ModelMessage[];
  extraBodyFields: Record<string, unknown>;
  trace: { turnId: string; promptIndex: number };
}): HostedContextCompactionController {
  let summaryStep = 0;
  const options = args.options;
  return createHostedContextCompactionController({
    environment: process.env,
    signal: options.abortSignal,
    contextWindowTokens: options.contextWindowTokens,
    isGuest: options.isGuest,
    sponsored:
      "billingFeature" in args.extraBodyFields &&
      args.extraBodyFields.billingFeature !== undefined,
    hostedMode: options.hostedMode,
    hostedHistory: options.clientSuppliedHistory,
    projectId: options.projectId,
    chatSessionId: options.chatSessionId,
    summarize: async (messages, summaryNonce) => {
      const authorization = options.turnAuthorization
        ? await options.turnAuthorization.getAuthorization()
        : options.authHeader;
      return requestHostedContextSummary({
        messages: args.prepareMessages(messages),
        modelId: options.modelId,
        endpointPath: args.endpointPath,
        headers: {
          ...(authorization ? { authorization } : {}),
          ...(options.extraHeaders ?? {}),
          ...inspectorAiRequestHeaders("stream"),
          ...(options.scenarioId ? serviceCredentialHeaders() : {}),
        },
        extraBodyFields: {
          ...args.extraBodyFields,
          ...(options.scenarioId ? { scenarioId: options.scenarioId } : {}),
          ...(options.scenarioId && Number.isFinite(options.accessVersion)
            ? { accessVersion: options.accessVersion }
            : {}),
          ...(options.projectId ? { projectId: options.projectId } : {}),
          ...(options.chatSessionId ? { chatSessionId: options.chatSessionId } : {}),
          ...(options.sourceType ? { sourceType: options.sourceType } : {}),
        },
        turnId: args.trace.turnId,
        promptIndex: args.trace.promptIndex,
        stepIndex: summaryStep++,
        ...(summaryNonce ? { summaryNonce } : {}),
        ...(options.temperature !== undefined
          ? { temperature: options.temperature }
          : {}),
        ...(options.abortSignal ? { signal: options.abortSignal } : {}),
      });
    },
  });
}

export function createHostedTurnContextCompactionForOptions(args: {
  options: HostedTurnContextCompactionOptions;
  endpointPath: string;
  extraBodyFields: Record<string, unknown>;
  trace: { turnId: string; promptIndex: number };
  scrubMessages: (messages: ModelMessage[]) => ModelMessage[];
}): HostedContextCompactionController {
  return createHostedTurnContextCompaction({
    options: args.options,
    endpointPath: args.endpointPath,
    prepareMessages: (messages) => prepareHostedSummaryMessages({
      ...args.options,
      messages,
      scrub: args.scrubMessages,
    }),
    extraBodyFields: args.extraBodyFields,
    trace: args.trace,
  });
}

type HostedContextCompactionRetryContext = HostedContextCompactionStepContext;

export async function retryHostedContextCompaction<T>(args: {
  context: HostedContextCompactionRetryContext;
  refusal: ContextLengthRefusal;
  retry: (prepared: HostedContextCompactionResult) => Promise<T>;
}): Promise<T | undefined> {
  const controller = args.context.contextCompaction;
  if (
    !controller?.recognizesRefusal(
      args.refusal,
      args.context.messageHistory.length,
    )
  ) {
    return undefined;
  }
  let prepared: HostedContextCompactionResult | undefined;
  const startedAt = Date.now();
  try {
    prepared = await controller.onRefusal(
      args.context.messageHistory,
      args.context.firstStep === true,
    );
  } catch (error) {
    recordHostedContextCompactionTelemetry(args.context, {
      outcome: "failure",
      trigger: "refusal",
      startedAt,
      error,
    });
    if (args.context.abortSignal?.aborted || isAbortError(error)) throw error;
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
  canRetry?: () => boolean;
  retry: (error: unknown) => Promise<TRetry | undefined>;
}): Promise<{ kind: "stream"; value: TStream } | { kind: "retry"; value: TRetry }> {
  try {
    return { kind: "stream", value: await args.run() };
  } catch (error) {
    if (args.canRetry && !args.canRetry()) throw error;
    const value = await args.retry(error);
    if (value !== undefined) return { kind: "retry", value };
    throw error;
  }
}
