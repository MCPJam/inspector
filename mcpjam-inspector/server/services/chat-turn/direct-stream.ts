import { FAILED_TOOL_EMPTY_STEP } from "@/shared/empty-step";
import type { TurnAuthorization } from "../turn-authorization.js";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  type ToolSet,
  type UIMessageChunk,
} from "ai";
import type { ModelMessage, ProviderOptions } from "@ai-sdk/provider-utils";
import {
  CONTEXT_LENGTH_EXCEEDED_MESSAGE,
  describeError,
  describeAsSlug,
} from "@mcpjam/sdk";
import type {
  ProgressiveToolPlan,
  ToolDiscoveryState,
} from "@mcpjam/sdk";
import { isAbortError } from "@/shared/abort-errors";
import type { EventAtTurn } from "@/shared/event-at-turn";
import type { PersistChatOutcome } from "../../utils/chat-ingestion.js";
import { writePersistReceipt } from "../../utils/chat-ingestion.js";
import {
  formatProviderOverloadError,
  isProviderOverloadError,
} from "../../utils/provider-error-normalization.js";
import {
  createDirectChatTurnTrace,
  runDirectChatTurn,
  withMcpToolOriginChunkMetadata,
  type RunDirectChatTurnHandle,
  type RunDirectChatTurnOptions,
  type DirectChatTurnPersistEvent,
} from "../../utils/direct-chat-turn.js";
import { buildDirectChatTraceCallbacks } from "../../utils/direct-chat-sse-callbacks.js";
import {
  createEmptyTurnWatcher,
  promptToolOutcome,
} from "../../utils/empty-step-failure.js";
import { emitError } from "../../utils/chat-stream-chunks.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import { logger } from "../../utils/logger.js";
import {
  resumeScopeStepUpBeforeDirectTurn,
  isSuspendedScopeStepUpOutputChunk,
  type SettleSuspendedToolCall,
} from "../../utils/direct-chat-scope-step-up.js";
import type { MrtrEngineResume } from "../../utils/mrtr-hosted-chat.js";
import { savedTurnLabels, type OnPartialTurn } from "./partial-turn-save.js";
import { directPartialTurn } from "./direct-partial-turn.js";
import {
  directResumedCallSink,
  linkRepeatToResult,
  traceResumedCall,
} from "../../utils/resumed-call-span.js";

export function formatStreamError(error: unknown, provider?: string): string {
  if (!(error instanceof Error)) {
    return String(error);
  }

  // Run the cross-stack describer first so every stream-error branch can
  // attach a `normalized` block — clients pull this out for ErrorCard
  // rendering without re-classifying from the raw message.
  const normalized = describeError(error);

  // Duck-type statusCode/responseBody — APICallError.isInstance() can fail
  // when multiple copies of @ai-sdk/provider are bundled (symbol mismatch).
  const statusCode =
    "statusCode" in error && typeof error.statusCode === "number"
      ? error.statusCode
      : undefined;
  const responseBody =
    "responseBody" in error && typeof error.responseBody === "string"
      ? error.responseBody
      : undefined;

  // A chat too long for the model, answered like the backend answers it.
  // Before the overload check, which matches "overloaded" anywhere in the
  // body: OpenRouter bodies list other providers' failed attempts.
  if (normalized.slug === "provider/context_length_exceeded") {
    return JSON.stringify({
      code: "context_length_exceeded",
      message: CONTEXT_LENGTH_EXCEEDED_MESSAGE,
      statusCode,
      isRetryable: false,
      details: responseBody ?? error.message,
      normalized,
    });
  }
  if (
    isProviderOverloadError({
      message: error.message,
      statusCode,
      responseBody,
    })
  ) {
    return formatProviderOverloadError({ statusCode, responseBody });
  }

  // 401 is the standard "unauthorized" HTTP status — always means bad/missing key.
  const isAuthStatus = statusCode === 401;

  // Some providers (Google, xAI) return 400 instead of 401 for invalid keys.
  // We check the response body for phrases that unambiguously indicate an auth error.
  const lowerBody = responseBody?.toLowerCase() ?? "";
  const isAuthBody =
    lowerBody.includes("incorrect api key") ||
    lowerBody.includes("invalid api key") ||
    lowerBody.includes("api key not valid") ||
    lowerBody.includes("api_key_invalid") ||
    lowerBody.includes("authentication_error") ||
    lowerBody.includes("authentication fails") ||
    lowerBody.includes("invalid x-api-key");

  if (isAuthStatus || isAuthBody) {
    const providerName = provider || "your AI provider";
    // The generic describer would tag this as `auth/http_401` (MCP server
    // re-auth). We have provider context the describer doesn't, so override
    // the slug to point at LLM-provider-key guidance + docs anchor.
    const providerNormalized = describeAsSlug("provider/auth_error", error);

    return JSON.stringify({
      code: "auth_error",
      message: `Invalid API key for ${providerName}. Check your organization's model providers configuration.`,
      statusCode,
      normalized: providerNormalized,
    });
  }

  // For non-auth API errors, include the response body as details
  if (responseBody && typeof responseBody === "string") {
    return JSON.stringify({
      message: error.message,
      details: responseBody,
      normalized,
    });
  }

  // Even bare-message branches surface the normalized block so clients can
  // render an ErrorCard for unclassified provider failures.
  return JSON.stringify({
    message: error.message,
    normalized,
  });
}

/**
 * Chat user-API-key path. The `streamText` driver, trace span management,
 * abort wiring, and progressive-discovery gating live in
 * `runDirectChatTurn` (`server/utils/direct-chat-turn.ts`). This function
 * is the SSE terminal — it wraps the helper's trace-event callbacks in
 * `createUIMessageStream` writer events and drives the result through
 * `result.toUIMessageStream(...)` into the writer.
 * Eval's local-BYOK suite path (PR 4b) uses the same helper with the
 * headless terminal (`consumeDirectChatTurnHeadless`).
 */
export function streamDirectChatWithLiveTrace(options: {
  turnAuthorization?: TurnAuthorization;
  llmModel: RunDirectChatTurnOptions["llmModel"];
  modelId: string;
  provider?: string;
  toolNameProvider?: string;
  messageHistory: ModelMessage[];
  systemPrompt: string;
  temperature?: number;
  providerOptions?: ProviderOptions;
  tools: ToolSet;
  progressivePlan?: ProgressiveToolPlan;
  discoveryState?: ToolDiscoveryState;
  abortSignal?: AbortSignal;
  maxSteps?: number;
  onLiveTextDelta?: RunDirectChatTurnOptions["onLiveTextDelta"];
  onEngineError?: RunDirectChatTurnOptions["onEngineError"];
  transformStepMessages?: RunDirectChatTurnOptions["transformStepMessages"];
  priceStepCall?: RunDirectChatTurnOptions["priceStepCall"];
  toolTraceContext?: RunDirectChatTurnOptions["toolTraceContext"];
  onPersistError?: RunDirectChatTurnOptions["onPersistError"];
  onStreamComplete?: () => void | Promise<void>;
  formatError?: (error: unknown) => string;
  reportError?: (
    error: unknown,
    phase: "stream" | "direct-stream" | "empty-step",
  ) => void;
  mapChunk?: (chunk: UIMessageChunk) => UIMessageChunk[];
  onStreamWriterReady?: (writer: {
    write: (chunk: UIMessageChunk) => void;
  }) => void;
  onPersist?: (
    event: DirectChatTurnPersistEvent,
  ) => Promise<void | PersistChatOutcome> | void | PersistChatOutcome;
  /** Session this stream persists to; required to attribute a persist receipt. */
  chatSessionId?: string;
  /**
   * Chat screen only: saves a stopped or failed turn's trace alone, and
   * labels a turn saved with its conversation.
   */
  onPartialTurn?: OnPartialTurn;
  scopeStepUpResume?: MrtrEngineResume;
  /** History settlement for calls a sign-in suspended. */
  settleSuspendedHistoryToolCall?: SettleSuspendedToolCall;
  shouldPauseAfterStep?: () => boolean;
  suspendedToolCallIds?: () => ReadonlySet<string>;
  /** The MCP event that started this turn, echoed on `turn_start`. */
  eventAtTurn?: EventAtTurn;
}): Response {
  const {
    provider,
    turnAuthorization,
    abortSignal,
    onStreamWriterReady,
    onPersist,
    onStreamComplete,
    formatError,
    reportError,
    mapChunk,
    onPersistError,
    chatSessionId: receiptChatSessionId,
    scopeStepUpResume,
    settleSuspendedHistoryToolCall,
    shouldPauseAfterStep,
    suspendedToolCallIds,
    eventAtTurn,
    onPartialTurn,
    ...turnOptions
  } = options;
  // `runDirectChatTurn` awaits `onPersist` but discards its return value, so
  // the outcome reaches this scope through a closure rather than the callback
  // chain — cheaper than widening the engine's signature for every headless
  // caller that will never emit a receipt.
  let persistReceipt:
    { outcome: PersistChatOutcome; turnId: string } | undefined;
  // Set by the drain loop, which reads `finish` before `streamText` runs
  // `onPersist` (pinned by direct-stream.partial-turn.test.ts).
  let emptyStepFailed = false;
  // Declared before `createUIMessageStream` so the top-level `onError`
  // (which can fire before `execute` runs) can read it; assigned inside
  // `execute` once the helper is configured.
  let handle: RunDirectChatTurnHandle | undefined;

  const report = (
    error: unknown,
    phase: "stream" | "direct-stream" | "empty-step",
  ) => {
    if (reportError) return reportError(error, phase);
    reportRouteFailure(`[mcp/chat-v2] ${phase} error`, error, {
      source: `mcp.chat-v2.${phase}`,
      hop: "user_server_hop",
      context: { provider, modelId: options.modelId },
    });
  };
  const format =
    formatError ?? ((error: unknown) => formatStreamError(error, provider));
  const stream = createUIMessageStream({
    onFinish: async () => {
      await onStreamComplete?.();
    },
    onError: (error) => {
      // Cursor PR 4a review #1: the top-level `onError` can fire BEFORE
      // `execute` runs (e.g., stream creation failure), or for an
      // error that isn't `AbortError`. The pre-refactor code captured
      // `aborted` from an abort-listener attached at function entry so
      // either condition still suppressed formatting. Mirror that by
      // reading `abortSignal?.aborted` directly here — `handle` may be
      // undefined and `isAbortError` only matches the throw shape, not
      // a generic provider error that arrived after the signal flipped.
      if (abortSignal?.aborted || handle?.isAborted() || isAbortError(error)) {
        return "";
      }
      // Deliberately NO `mcpjam_internal` boundary here, unlike the route's
      // outer catch. Everything a turn touches fails through this handler: the
      // user's MCP server timing out mid-tool-call, a BYO provider key hitting
      // a quota wall, a model refusing a schema. That is precisely the traffic
      // that has been paging us for other people's outages, so the catalog's
      // verdict stands on its own and only MCPJam-fault slugs escalate.
      report(error, "stream");
      return format(error);
    },
    execute: async ({ writer }) => {
      // FIRST, before `runDirectChatTurn` configures the tool loop: the
      // task-created sink dispatches synchronously from inside a tool call,
      // so the bridge must already hold the writer or the part is warn-dropped
      // and the task handle never reaches the browser tracker.
      onStreamWriterReady?.({ write: (chunk) => writer.write(chunk) });
      const traceEvents = buildDirectChatTraceCallbacks(writer, eventAtTurn);
      // Built before a resume, so the call it repeats after a sign-in lands
      // in this turn's trace and sends a `traceparent` naming its span.
      const trace = scopeStepUpResume
        ? createDirectChatTurnTrace({ ...turnOptions, traceEvents })
        : undefined;
      const shouldRunModel = await resumeScopeStepUpBeforeDirectTurn({
        writer,
        messageHistory: turnOptions.messageHistory,
        resume:
          scopeStepUpResume && trace
            ? traceResumedCall(
                scopeStepUpResume,
                directResumedCallSink({
                  trace,
                  tools: turnOptions.tools,
                  history: turnOptions.messageHistory,
                  toolCallId: scopeStepUpResume.toolCallId,
                }),
              )
            : scopeStepUpResume,
        settleSuspendedToolCall: settleSuspendedHistoryToolCall,
      });
      if (!shouldRunModel) return;
      if (trace && scopeStepUpResume) {
        linkRepeatToResult(
          trace.traceContext.recordedSpans,
          turnOptions.messageHistory,
          scopeStepUpResume.toolCallId,
        );
      }
      handle = runDirectChatTurn({
        ...turnOptions,
        ...(trace ? { trace } : {}),
        // Logical provider for span metadata (OTel gen_ai.provider.name).
        // Pulled out of `turnOptions` above for error formatting; thread it
        // back in so llm/step spans carry it.
        provider,
        abortSignal,
        onPersist: onPersist
          ? async (event) => {
              // After a later step failed, the AI SDK still finishes the
              // turn, and a personal key saves it with its conversation; so
              // does an empty last step, which the screen shows as an error.
              // Both are `failed`, as on the hosted engine.
              const outcome = await onPersist(
                onPartialTurn && handle
                  ? {
                      ...event,
                      turnTrace: {
                        ...event.turnTrace,
                        ...savedTurnLabels(
                          event.turnTrace.spans,
                          handle.lastStreamError() !== undefined ||
                            emptyStepFailed,
                          handle.failure(),
                        ),
                      },
                    }
                  : event,
              );
              if (outcome) {
                persistReceipt = { outcome, turnId: event.turnTrace.turnId };
              }
            }
          : undefined,
        shouldPauseAfterStep,
        suspendedToolCallIds,
        onPersistError:
          onPersistError ??
          ((error) => {
            logger.warn("[mcp/chat-v2] onFinish ingestion error", {
              error: error instanceof Error ? error.message : String(error),
            });
          }),
        // Trace-event factory shared with route 3 (local-org BYOK) so
        // both routes emit byte-identical SSE wire output. See
        // `server/utils/direct-chat-sse-callbacks.ts`.
        traceEvents: { ...traceEvents, onTurnStart: (event) => {
          turnAuthorization?.start(event.turnId, writer);
          traceEvents.onTurnStart?.(event);
        } },
      });

      // `streamText` finishes an empty last step as if it were a reply, which
      // left a blank bubble and no record. Same verdict as the hosted engine.
      let threw = false;
      const emptyTurn = createEmptyTurnWatcher({
        toolOutcomeBeforeStream: promptToolOutcome(
          turnOptions.messageHistory,
          handle.traceTurn.promptMessageStartIndex,
        ),
      });
      try {
        for await (const chunk of handle.result.toUIMessageStream({
          messageMetadata: ({ part }) => {
            if (part.type === "finish-step") {
              return {
                inputTokens: part.usage.inputTokens,
                outputTokens: part.usage.outputTokens,
                totalTokens: part.usage.totalTokens,
              };
            }
          },
          onError: (error) => {
            if (handle!.isAborted() || isAbortError(error)) return "";
            // `toUIMessageStream` CONSUMES the error here and emits an error
            // chunk; it does not rethrow to the enclosing
            // `createUIMessageStream` handler. Without this call, every model,
            // provider, and tool failure on the direct-stream path produced a
            // client error and no telemetry at all.
            report(error, "direct-stream");
            return format(error);
          },
        })) {
          if (
            isSuspendedScopeStepUpOutputChunk(chunk, suspendedToolCallIds?.())
          ) {
            continue;
          }
          emptyTurn.observe(chunk);
          const emptyTurnMessage =
            chunk.type === "finish" && !handle.isAborted()
              ? emptyTurn.failureFor(chunk)
              : undefined;
          if (emptyTurnMessage) {
            // The error REPLACES the finish chunk, as on the hosted engine,
            // and is written before the report so a reporter throw cannot
            // swallow it.
            emptyStepFailed = true;
            emitError(writer, emptyTurnMessage);
            if (emptyTurnMessage !== FAILED_TOOL_EMPTY_STEP) {
              report(new Error(emptyTurnMessage), "empty-step");
            }
            continue;
          }
          const outgoing = withMcpToolOriginChunkMetadata(
            chunk,
            turnOptions.tools,
          );
          for (const mapped of mapChunk ? mapChunk(outgoing) : [outgoing]) {
            writer.write(mapped);
          }
        }
      } catch (error) {
        if (handle.isAborted() || isAbortError(error)) {
          return;
        }
        threw = true;
        throw error;
      } finally {
        handle.cleanup();
        // Here, not in the stream's `onFinish`, which fires when the browser
        // disconnects, before tool calls settle. A turn whose conversation
        // was saved has a receipt and is not saved again.
        const failed = threw || handle.lastStreamError() !== undefined;
        if (
          onPartialTurn &&
          !persistReceipt &&
          (handle.isAborted() || failed)
        ) {
          await savePartialTurn(onPartialTurn, () =>
            directPartialTurn(handle!, {
              tools: turnOptions.tools,
              provider,
              signalFired: abortSignal?.aborted === true,
            }),
          );
        }
      }

      // The persist has settled by here: it runs inside `streamText`'s
      // `onFinish`, which gates the UI-message stream this loop just drained.
      // The outer stream stays open until `execute` returns.
      if (persistReceipt && receiptChatSessionId) {
        writePersistReceipt(writer, persistReceipt.outcome, {
          chatSessionId: receiptChatSessionId,
          turnId: persistReceipt.turnId,
        });
      }
    },
  });

  return createUIMessageStreamResponse({ stream });
}

/** Never throws: it runs in the turn's `finally`, beside the error it ends with. */
async function savePartialTurn(
  onPartialTurn: OnPartialTurn,
  build: () => ReturnType<typeof directPartialTurn>,
): Promise<void> {
  try {
    const trace = build();
    if (trace) await onPartialTurn(trace);
  } catch (error) {
    logger.warn("[mcp/chat-v2] partial turn not saved", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }
}
