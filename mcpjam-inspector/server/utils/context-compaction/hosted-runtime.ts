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
import type {
  HostedContextCompactionOptions,
  HostedContextCompactionStepContext,
} from "./hosted-context-adapter.js";
import { recordHostedContextCompactionFailure } from "./hosted-context-adapter.js";

export type {
  HostedContextCompactionOptions,
  HostedContextCompactionStepContext,
} from "./hosted-context-adapter.js";
export {
  completeHostedContextCompactionStep,
  prepareHostedContextCompactionStep,
  recordHostedContextCompactionFailure,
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
    signal: args.signal,
    contextWindowTokens: args.options.contextWindowTokens,
    isGuest: args.options.isGuest,
    sponsored:
      "billingFeature" in args.extraBodyFields &&
      args.extraBodyFields.billingFeature !== undefined,
    hostedMode: args.options.hostedMode,
    hostedHistory: args.options.clientSuppliedHistory,
    projectId: args.projectId,
    chatSessionId: args.chatSessionId,
    summarize: async (messages, summaryNonce) => {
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
        ...(summaryNonce ? { summaryNonce } : {}),
        ...(args.temperature !== undefined
          ? { temperature: args.temperature }
          : {}),
        ...(args.signal ? { signal: args.signal } : {}),
      });
    },
  });
}

export function createHostedTurnContextCompactionForOptions(args: {
  options: HostedTurnContextCompactionOptions;
  endpointPath: string;
  extraBodyFields: Record<string, unknown>;
  tools: readonly { name: string }[];
  trace: { turnId: string; promptIndex: number };
  scrubMessages: (messages: ModelMessage[]) => ModelMessage[];
}): HostedContextCompactionController {
  return createHostedTurnContextCompaction({
    options: {
      contextWindowTokens: args.options.contextWindowTokens,
      isGuest: args.options.isGuest,
      hostedMode: args.options.hostedMode,
      clientSuppliedHistory: args.options.clientSuppliedHistory,
      turnAuthorization: args.options.turnAuthorization,
    },
    authHeader: args.options.authHeader,
    projectId: args.options.projectId,
    chatSessionId: args.options.chatSessionId,
    modelId: args.options.modelId,
    endpointPath: args.endpointPath,
    prepareMessages: (messages) =>
      prepareHostedSummaryMessages({
        messages,
        scrub: args.scrubMessages,
        modelId: args.options.modelId,
        provider: args.options.provider,
        tools: args.options.tools,
        historyPresentation: args.options.historyPresentation,
      }),
    tools: args.tools,
    extraHeaders: args.options.extraHeaders,
    extraBodyFields: args.extraBodyFields,
    scenarioId: args.options.scenarioId,
    accessVersion: args.options.accessVersion,
    sourceType: args.options.sourceType,
    trace: args.trace,
    temperature: args.options.temperature,
    signal: args.options.abortSignal,
  });
}

type HostedContextCompactionRetryContext = Pick<
  HostedContextCompactionStepContext,
  "contextCompaction" | "messageHistory" | "firstStep" | "abortSignal"
> &
  Partial<
    Pick<
      HostedContextCompactionStepContext,
      "modelId" | "stepIndex" | "writer" | "traceTurn"
    >
  >;

export async function retryHostedContextCompaction<T>(args: {
  context: HostedContextCompactionRetryContext;
  refusal: ContextLengthRefusal;
  retry: (prepared: HostedContextCompactionResult) => Promise<T>;
}): Promise<T | undefined> {
  let prepared: HostedContextCompactionResult | undefined;
  const startedAt = Date.now();
  try {
    prepared = await args.context.contextCompaction?.onRefusal(
      args.context.messageHistory,
      args.context.firstStep === true,
      args.refusal,
    );
  } catch (error) {
    if (
      args.context.modelId !== undefined &&
      args.context.stepIndex !== undefined &&
      args.context.traceTurn
    ) {
      recordHostedContextCompactionFailure(
        {
          modelId: args.context.modelId,
          stepIndex: args.context.stepIndex,
          writer: args.context.writer,
          traceTurn: args.context.traceTurn,
        },
        "refusal",
        startedAt,
      );
    }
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
