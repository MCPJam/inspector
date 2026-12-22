import { inspectorDiscoveryRunMetadata } from "./discovery-run-metadata";
import { reportToolNameRejection } from "./tool-name-rejection.js";
import type { ToolNotification } from "../../shared/tool-notification.js";
import { buildResolvedModelRequestPayload } from "./model-request-payload";
import { withPageToolAttributionMetadata } from "./page-tool-call-attribution";
import {
  streamText,
  stepCountIs,
  type ToolSet,
  type LanguageModel,
  type ToolChoice,
  type Tool as AiTool,
} from "ai";
import type { ModelMessage, ProviderOptions } from "@ai-sdk/provider-utils";
import {
  appendDedupedModelMessages,
  normalizeFinishReason,
} from "@/shared/eval-trace";
import {
  createAiSdkEvalTraceContext,
  emitAiSdkOnStepFinish,
  finalizeAiSdkTraceOnFailure,
  patchAiSdkRecordedSpansMessageRangesFromSteps,
  registerAiSdkPrepareStep,
  wrapToolSetForEvalTrace,
} from "../services/evals/eval-trace-capture";
import {
  bindToolTraceContext,
  type ToolTraceContextPlan,
} from "../services/trace-context/tool-trace-context.js";
import {
  capRequestPayloadsForPersist,
  cloneTraceValue,
  generateLiveTraceTurnId,
  getPromptIndex,
  getPromptMessageStartIndex,
  readToolServerId,
  setToolSpanMessageRangesFromResults,
  toTraceRecord,
} from "./live-chat-trace-stream";
import { normalizeSystemPromptForProvider } from "./model-request-payload";
import {
  liveChatTraceUsageFromAiSdk,
  mergeLiveChatTraceUsage,
  type LiveChatTraceUsage,
} from "@/shared/live-chat-trace";
import { isAbortError } from "@/shared/abort-errors";
import {
  collectRejectedToolCalls,
  markRejectedCalls,
  commitNewlyLoaded,
  planDiscoveryStep,
  validateDeferredToolInputs,
  type DiscoveryStep,
  type ProgressiveToolPlan,
  type ToolDiscoveryState,
} from "@mcpjam/sdk";
import {
  mergeMcpToolOriginMetadata,
  mergeMcpToolConnectionMetadata,
  toolConnectionAttribution,
  mergePageToolBindingMetadata,
} from "@/shared/mcp-tool-origin-metadata";
import { pageToolBindingOf } from "./built-in-tools/page-tools";
import type { PersistedTurnTrace } from "./chat-ingestion";
import { buildDirectChatTurnTrace } from "./direct-chat-turn-full-stream";
import { turnFailure, type TurnFailure } from "../services/chat-turn/partial-turn-save.js";
import { providerErrorType } from "../services/chat-turn/direct-partial-turn.js";
import { logger } from "./logger";
import { prepareCustomModel } from "./custom-model-tools.js";
import { withoutEmptyTextBlocks } from "./empty-text-blocks";
import { withProviderSafeToolNames, withUniqueToolCallIds, redactUnavailableToolError } from "@mcpjam/sdk";
import {
  applyPrepareAdvertisedTools,
  gateToolsToAdvertisedSubset,
  type PrepareAdvertisedTools,
} from "./advertised-tools";
import type { StepCallPricer } from "./call-cost/direct-call-pricer.js";
import type { TurnModelCall } from "./call-cost/local-usage-cost.js";

/** Model steps one direct turn may take when its caller sets none. */
export const DIRECT_TURN_MAX_STEPS = 20;

/**
 * Stream parts that mean the model has produced something — the subset AI
 * SDK 6 delivered to `onChunk`, which the TTFC measurement was built on.
 */
const TTFC_CONTENT_CHUNK_TYPES: ReadonlySet<string> = new Set([
  "text-delta",
  "reasoning-delta",
  "source",
  "tool-call",
  "tool-input-start",
  "tool-input-delta",
  "tool-result",
]);

/**
 * The chat-v2 user-API-key path (`streamDirectChatWithLiveTrace`) used to
 * own the `streamText` driver inline. PR 4a (engine consolidation,
 * `~/mcpjam-docs/unification.md`) extracts the driver into this helper so
 * eval's local-BYOK suite path (PR 4b) and the stream UI variants (PR 5)
 * can share ONE configured pipeline instead of three drifting copies.
 *
 * Two terminals are first-class from day 1:
 *
 *   1. SSE (chat) — caller passes `traceEvents` callbacks that write to
 *      a `createUIMessageStream` writer, then drives the assembled
 *      `result.toUIMessageStream(...)` into the writer.
 *   2. Headless (eval, PR 4b) — caller omits `traceEvents` and calls
 *      `consumeDirectChatTurnHeadless(handle)` to drive
 *      `result.consumeStream()` + read the terminal promises.
 *
 * Trace span recording, abort signal management, progressive-discovery
 * gating, and `prepareStep`/`onStepFinish`/`onError`/`onFinish` shape
 * stay identical to chat's existing wire — this is a refactor, not a
 * behavior change.
 */


export interface DirectChatTurnTraceTurn {
  turnId: string;
  promptIndex: number;
  promptMessageStartIndex: number;
  turnStartedAt: number;
  turnSpans: Awaited<
    ReturnType<typeof createAiSdkEvalTraceContext>
  >["recordedSpans"];
  turnUsage: LiveChatTraceUsage | undefined;
  /** Each provider request the turn made, in step order. */
  turnCalls: TurnModelCall[];
}

export interface DirectChatTurnRequestPayloadInfo {
  turnId: string;
  promptIndex: number;
  stepIndex: number;
  systemPrompt: string;
  messages: ModelMessage[];
  tools: ToolSet;
}

export interface DirectChatTurnTextDelta {
  turnId: string;
  promptIndex: number;
  stepIndex: number;
  delta: string;
}

export interface DirectChatTurnToolCallChunk {
  turnId: string;
  promptIndex: number;
  stepIndex: number;
  toolCallId: string;
  toolName: string;
  /** Already-normalized via `toTraceRecord` — safe to forward to wire events. */
  input: Record<string, unknown>;
  serverId: string | undefined;
}

export interface DirectChatTurnToolResultChunk {
  turnId: string;
  promptIndex: number;
  stepIndex: number;
  toolCallId: string;
  toolName: string;
  /** The tool-call arguments (already normalized via `toTraceRecord`). Lets an
   *  async consumer (the eval render-check) feed the real toolInput into the
   *  widget shim, matching what post-turn snapshot capture injects. */
  input: Record<string, unknown>;
  output: unknown;
  serverId: string | undefined;
}

export interface DirectChatTurnStepSnapshot {
  turnId: string;
  traceHistory: ModelMessage[];
  tracedTools: ToolSet;
  traceTurn: DirectChatTurnTraceTurn;
}

export interface DirectChatTurnError {
  turnId: string;
  promptIndex: number;
  stepIndex: number;
  errorText: string;
  traceTurn: DirectChatTurnTraceTurn;
  tracedTools: ToolSet;
  traceHistory: ModelMessage[];
}

export interface DirectChatTurnFinish {
  turnId: string;
  promptIndex: number;
  stepIndex: number;
  finishReason?: string;
  usage?: LiveChatTraceUsage;
  traceTurn: DirectChatTurnTraceTurn;
}

export interface DirectChatTurnStart {
  turnId: string;
  promptIndex: number;
  startedAtMs: number;
}

export interface DirectChatTurnPersistEvent {
  responseMessages: ModelMessage[];
  assistantText: string;
  toolCalls: unknown[];
  toolResults: unknown[];
  usage?: LiveChatTraceUsage;
  finishReason?: string;
  turnTrace: PersistedTurnTrace;
  /** Each provider request, for a writeback that records one row per call. */
  calls: TurnModelCall[];
}

export interface DirectChatTurnTraceEvents {
  /** Fired once at the start of the turn. Chat writes a `turn_start` SSE event. */
  onTurnStart?: (event: DirectChatTurnStart) => void;
  /** Fired once with the resolved request payload (system prompt, messages, tools). */
  onRequestPayload?: (event: DirectChatTurnRequestPayloadInfo) => void;
  /** Fired for every text-delta chunk. */
  onTextDelta?: (event: DirectChatTurnTextDelta) => void;
  /** Fired for each progress or log record a server sends while a tool call runs. */
  onToolNotification?: (notification: ToolNotification) => void;
  /** Fired for every tool-call chunk. */
  onToolCallChunk?: (event: DirectChatTurnToolCallChunk) => void;
  /** Fired for every tool-result chunk. */
  onToolResultChunk?: (
    event: DirectChatTurnToolResultChunk,
  ) => void | Promise<void>;
  /**
   * Fired after each step finishes — after spans have been emitted into
   * `traceContext` and `traceHistory` has been updated. Chat uses this to
   * emit a `trace_snapshot` over SSE.
   */
  onStepSnapshot?: (event: DirectChatTurnStepSnapshot) => void;
  /**
   * Fired when the engine emits an error mid-turn (excludes abort). Chat
   * uses this to emit `error` + `turn_finish` SSE events.
   */
  onTurnError?: (event: DirectChatTurnError) => void;
  /**
   * Fired when the turn completes successfully. Chat uses this to emit a
   * final `turn_finish` SSE event.
   */
  onTurnFinish?: (event: DirectChatTurnFinish) => void;
}

/**
 * Engine consolidation parity (route 3 collapse, see
 * `~/mcpjam-docs/unification.md`): chat-v2's `runAssistantTurn` exposes
 * `onLiveTextDelta` for streaming-text consumers that need every model
 * text-delta without going through the SSE writer. Shape mirrors
 * `MCPJamHandlerOptions.onLiveTextDelta` so routes 1+2 and route 3+4
 * agree on the live-text surface.
 *
 * Held as a top-level option on `RunDirectChatTurnOptions` (sibling to
 * `onPersist`, NOT inside `traceEvents`) because it's not a trace
 * concern — it fires alongside the trace `text_delta` callback but is
 * a separate consumer surface.
 */
export type DirectChatTurnLiveTextDelta = (delta: string) => void;

/**
 * Engine consolidation parity (route 3 collapse): structured per-step
 * settle event. Shape mirrors `MCPJamStepFinishEvent` so eval and SSE
 * consumers can map it 1:1 across all four routes. Fires once per
 * `streamText` step AFTER `traceTurn.turnSpans` has been refreshed
 * with the step's accumulated spans. `settledWithError: false` for
 * `runDirectChatTurn` since the AI SDK's `streamText` routes mid-turn
 * errors through `onError` rather than completing the step — callers
 * still receive a separate `onEngineError` event for those.
 */
export interface DirectChatTurnStepFinishEvent {
  stepIndex: number;
  promptIndex: number;
  /**
   * Cumulative usage for the turn as of step completion (the engine
   * tracks per-turn aggregates, not per-step deltas). Undefined when
   * the step had no usage signal.
   */
  turnUsage?: LiveChatTraceUsage;
  settledWithError: boolean;
  /**
   * Defensive copy of `traceTurn.turnSpans` as of step settlement.
   * Callers may retain across step boundaries without racing against
   * engine mutation of `traceTurn.turnSpans` on the next step.
   */
  turnSpans: DirectChatTurnTraceTurn["turnSpans"];
}

/**
 * Engine consolidation parity (route 3 collapse): structured error
 * event mirrored from `MCPJamEngineErrorEvent`. Fires from the
 * `streamText` `onError` branch BEFORE `onTurnError` (which is
 * SSE-shaped) so `streamSink: "none"` consumers (eval) can surface
 * the actual provider/guardrail error without parsing UI chunks. Chat
 * still consumes `onTurnError` for the SSE writer; both fire.
 *
 * `runDirectChatTurn` has only one error site (the SDK's `onError`),
 * unlike `mcpjam-stream-handler` which has three (HTTP non-OK,
 * processStream catch, outer loop catch); `httpStatus` / `code` /
 * `details` are therefore always undefined here.
 */
export interface DirectChatTurnEngineErrorEvent {
  message: string;
  code?: string;
  details?: string;
  httpStatus?: number;
  rawText: string;
  promptIndex: number;
  stepIndex?: number;
}

/**
 * Every direct turn (BYOK chat and evals, org-configured providers) reaches
 * the provider through here, so the request fixes live here: MCP tool names a
 * provider rejects (`cart.add`) are aliased on the wire and restored in its
 * reply. A gateway id string has no model object to wrap.
 */
function providerReadyModel(
  llmModel: LanguageModel,
  history: ModelMessage[],
  provider: string | undefined,
  modelId: string,
  getShown: () => readonly string[] | undefined,
  onRenames: Parameters<typeof withProviderSafeToolNames>[2],
): LanguageModel {
  if (typeof llmModel === "string") return llmModel;
  const custom = prepareCustomModel(llmModel, getShown, onRenames);
  const model = withoutEmptyTextBlocks(custom ?? llmModel);
  if (typeof model === "string") return model;
  const ready = custom
    ? model
    : withProviderSafeToolNames(model, getShown, onRenames, { provider, modelId });
  return withUniqueToolCallIds(ready, history);
}

export interface RunDirectChatTurnOptions {
  llmModel: LanguageModel;
  modelId: string;
  /** Send `traceparent` on this turn's MCP tool calls. Absent: none sent. */
  toolTraceContext?: ToolTraceContextPlan;
  /**
   * Logical provider for span metadata (OTel `gen_ai.provider.name`, e.g.
   * "anthropic"). Threaded from the caller's model config — never derived from
   * `modelId`. Optional: when omitted, llm/step spans simply lack `provider`.
   */
  provider?: string;
  toolNameProvider?: string;
  messageHistory: ModelMessage[];
  systemPrompt: string;
  temperature?: number;
  tools: ToolSet;
  progressivePlan?: ProgressiveToolPlan;
  discoveryState?: ToolDiscoveryState;
  /**
   * Browser-rendered MCP App eval PR 2: per-step advertised-tool narrowing —
   * the AI-SDK-path equivalent of
   * `MCPJamHandlerOptions.prepareAdvertisedTools`. Receives the names that
   * would otherwise be advertised this step (the progressive active subset, or
   * the full tool map in non-progressive mode) and returns the subset to keep,
   * or `undefined` for no narrowing. Names outside the default set are ignored;
   * a throw is logged and falls back to the default set. The eval runner uses
   * it to hide `computer` / `finish_widget` until a widget has rendered.
   */
  prepareAdvertisedTools?: PrepareAdvertisedTools;
  abortSignal?: AbortSignal;
  /**
   * Per-turn retry budget handed to the AI SDK for its own transient-failure
   * retries (`ResolvedExecutionBudgets.turnRetries`). Absent ⇒ the SDK's
   * default, which the eval default deliberately matches, so a caller that
   * does not thread budgets is byte-identical to before.
   *
   * This is the SDK's retry of ONE model call, not the runner's retry of a
   * turn: it never re-runs tools and never outlives the turn deadline, since
   * every attempt shares the same composed `abortSignal`.
   */
  maxRetries?: number;
  /**
   * Provider options for the model call, e.g. the reasoning effort a saved
   * selection asks for (`reasoningEffortProviderOptions`). Absent ⇒ none, so
   * callers that do not set it are byte-identical to before.
   */
  providerOptions?: ProviderOptions;
  /** Optional bag of trace-event callbacks. Chat passes these; eval/headless omits. */
  traceEvents?: DirectChatTurnTraceEvents;
  /**
   * Engine consolidation parity (route 3 collapse): mirror of
   * `MCPJamHandlerOptions.onLiveTextDelta`. Fires synchronously from
   * the `chunk.type === "text-delta"` branch of `onChunk` (alongside
   * the trace `onTextDelta` callback). Wrapped in try/catch so a buggy
   * consumer can't crash the turn — failures are logged via
   * `logger.warn`. Held outside `traceEvents` because it's a separate
   * consumer surface, not a trace concern.
   */
  onLiveTextDelta?: DirectChatTurnLiveTextDelta;
  /**
   * Engine consolidation parity (route 3 collapse): mirror of
   * `MCPJamHandlerOptions.onStepFinish`. Fires from `onStepFinish`
   * after `traceTurn.turnSpans` has been refreshed. Wrapped in
   * try/catch (mirrors the safe-fire pattern in `mcpjam-stream-handler`).
   */
  onStepFinish?: (event: DirectChatTurnStepFinishEvent) => void;
  /**
   * Engine consolidation parity (route 3 collapse): mirror of
   * `MCPJamHandlerOptions.onEngineError`. Fires from the `onError`
   * branch BEFORE the SSE-shaped `traceEvents.onTurnError`. Wrapped in
   * try/catch.
   */
  onEngineError?: (event: DirectChatTurnEngineErrorEvent) => void;
  /**
   * Optional post-turn persistence callback. Fires from `onFinish` after the
   * response messages are assembled. Chat passes this to write a
   * `chatSessions` row; eval has its own writer and omits.
   */
  onPersist?: (event: DirectChatTurnPersistEvent) => Promise<void> | void;
  /**
   * Optional warning sink, called from the catch-block inside `onPersist`
   * dispatch. Defaults to no-op. Chat passes a logger.warn.
   */
  onPersistError?: (error: unknown) => void;
  /**
   * Optional anchor timestamp for trace span offsets. The internal
   * `createAiSdkEvalTraceContext` uses this as the `runStartedAt` ms
   * epoch when computing `createOffsetInterval(ctx.runStartedAt, ...)`
   * offsets. Default is `Date.now()` at helper construction time.
   *
   * Multi-turn eval callers MUST pass the ITERATION start time so all
   * turn spans share the same epoch — otherwise each turn's spans
   * collapse to start-at-zero and the trace UI timeline mis-renders
   * multi-turn runs as overlapping. Cursor PR 5a review fix.
   */
  traceStartedAt?: number;
  /**
   * The turn's trace, built before the turn by {@link createDirectChatTurnTrace}
   * when work ahead of the model belongs in it: the repeat of a call a sign-in
   * paused. Built here when absent.
   */
  trace?: DirectChatTurnTrace;
  /**
   * Optional AI SDK `toolChoice`. Eval forwards `advancedConfig.toolChoice`
   * here; chat currently never sets it. Held outside `traceEvents` because
   * it's a model-call parameter, not a trace concern.
   */
  toolChoice?: ToolChoice<Record<string, AiTool>>;
  /**
   * Per-turn step ceiling. CodeRabbit PR-review fix (Major "Do not
   * silently drop maxSteps"): the route-3 collapse silently lost
   * `OrgLocalModelHandlerOptions.maxSteps` (legacy default 30,
   * caller-configurable) when it switched to this helper's hardcoded
   * `stepCountIs(20)`. Exposing the option here lets the local-org
   * BYOK wrapper restore its legacy default + caller configurability
   * without affecting other callers (route 4 + eval headless still
   * omit and get the 20 default).
   */
  maxSteps?: number;
  /**
   * Becomes true when a tool call was converted into a resumable SEP-2350
   * continuation. The AI SDK otherwise feeds the temporary thrown error back
   * to the model and starts another step; this predicate stops at that exact
   * boundary.
   */
  shouldPauseAfterStep?: () => boolean;
  /**
   * The calls suspended in this turn, whose temporary tool-error results are
   * omitted from trace/history. Several can suspend in one step.
   */
  suspendedToolCallIds?: () => ReadonlySet<string>;
  /**
   * What each step SENDS, derived from the messages the step would send — the
   * history-provenance presentation on browser-facing chat (MJ-009). The
   * conversation `streamText` accumulates, and the transcript, are unchanged.
   */
  transformStepMessages?: (messages: ModelMessage[]) => ModelMessage[];
  /**
   * Optional `experimental_telemetry` block forwarded verbatim to
   * `streamText`. Eval populates with suite/test/iteration metadata for
   * observability; chat currently omits.
   */
  experimentalTelemetry?: Parameters<typeof streamText>[0]["experimental_telemetry"];
  /**
   * Prices each step's one provider call for its llm span. Set for personal
   * keys, which only this machine can price; org calls are priced by the
   * backend, which holds the org's rates.
   */
  priceStepCall?: StepCallPricer;
}

export interface RunDirectChatTurnHandle {
  result: ReturnType<typeof streamText>;
  traceContext: ReturnType<typeof createAiSdkEvalTraceContext>;
  traceTurn: DirectChatTurnTraceTurn;
  /** Model id for this turn — lets headless consumers build the real turnTrace. */
  modelId: string;
  /** Removes the abort listener (idempotent). Call from a finally block. */
  cleanup: () => void;
  /** True once the abort signal has fired (mirrors chat's local flag). */
  isAborted: () => boolean;
  /**
   * The stream's own fatal error, once `onError` has seen one — `undefined` on
   * an abort. Headless consumers throw it instead of the SDK's
   * `NoOutputGeneratedError`, which names neither provider nor status.
   */
  lastStreamError: () => unknown;
  /** When the request signal fired; a stopped turn's spans end there. */
  stoppedAt: () => number | undefined;
  /** When `onError` closed the turn's spans, and the provider's code. */
  failure: () => TurnFailure | undefined;
  rejectedToolCallIds: ReadonlySet<string>;
  discoveryMetadata: ReturnType<typeof inspectorDiscoveryRunMetadata>;
}

export function stampMcpToolOriginProviderOptions(
  messages: ModelMessage[],
  tools: ToolSet
): ModelMessage[] {
  let didChange = false;
  const stamped = messages.map((message) => {
    if (!Array.isArray((message as { content?: unknown }).content)) {
      return message;
    }

    let messageChanged = false;
    const content = ((message as { content: unknown[] }).content).map(
      (part) => {
        if (!part || typeof part !== "object" || Array.isArray(part)) {
          return part;
        }
        const record = part as Record<string, unknown>;
        if (
          record.type !== "tool-call" &&
          record.type !== "tool-result"
        ) {
          return part;
        }
        const toolName = record.toolName;
        if (typeof toolName !== "string") return part;
        const serverId = readToolServerId(tools, toolName);
        // The page tool's binding too, on tool CALLS only. `merge…Binding`
        // leaves a part that already carries one alone — that is the binding
        // an earlier request's approval was granted against, and the very
        // thing the tool's `execute` compares itself to on resume.
        const providerOptions = mergePageToolBindingMetadata(
          withPageToolAttributionMetadata(
            mergeMcpToolConnectionMetadata(
              mergeMcpToolOriginMetadata(record.providerOptions, serverId),
              toolConnectionAttribution(tools[toolName], record.input, record.toolCallId),
            ),
            tools[toolName],
          ),
          record.type === "tool-call"
            ? pageToolBindingOf(tools[toolName])
            : undefined
        );
        if (!providerOptions) return part;
        messageChanged = true;
        return { ...record, providerOptions };
      }
    );

    if (!messageChanged) return message;
    didChange = true;
    return { ...message, content } as ModelMessage;
  });

  return didChange ? stamped : messages;
}

export function withMcpToolOriginChunkMetadata<
  T extends { type?: string; toolName?: unknown; providerMetadata?: unknown },
>(chunk: T, tools: ToolSet): T {
  if (
    chunk.type !== "tool-input-start" &&
    chunk.type !== "tool-input-available" &&
    chunk.type !== "tool-input-error"
  ) {
    return chunk;
  }
  if (typeof chunk.toolName !== "string") return chunk;
  const serverId = readToolServerId(tools, chunk.toolName);
  const providerMetadata = mergePageToolBindingMetadata(
    withPageToolAttributionMetadata(
      mergeMcpToolConnectionMetadata(
        mergeMcpToolOriginMetadata(chunk.providerMetadata, serverId),
        toolConnectionAttribution(tools[chunk.toolName], (chunk as { input?: unknown }).input, (chunk as { toolCallId?: unknown }).toolCallId),
      ),
      tools[chunk.toolName],
    ),
    pageToolBindingOf(tools[chunk.toolName])
  );
  return providerMetadata ? { ...chunk, providerMetadata } : chunk;
}

/**
 * Engine consolidation parity (route 3 collapse): safe-fire helper for the
 * three MCPJam-parity callbacks. Mirrors `safelyEmitLiveTextDelta` /
 * `safelyEmitEngineError` in `mcpjam-stream-handler.ts` — a sync throw or
 * a rejected promise from the consumer is logged via `logger.warn` and
 * doesn't crash the turn.
 */
function safelyFireCallback<T>(
  callback: ((event: T) => void | Promise<void>) | undefined,
  event: T,
  label: string,
): void {
  if (!callback) return;
  try {
    void Promise.resolve(callback(event)).catch((error) => {
      logger.warn(`[direct-chat-turn] ${label} callback failed`, {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  } catch (error) {
    logger.warn(`[direct-chat-turn] ${label} callback failed`, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function collectStepToolCallIds(
  toolCalls: Array<{ toolCallId?: string } | undefined> | null | undefined,
): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(toolCalls)) return ids;
  for (const call of toolCalls) {
    if (typeof call?.toolCallId === "string" && call.toolCallId.length > 0) {
      ids.add(call.toolCallId);
    }
  }
  return ids;
}

/** A direct turn's trace: its accumulator and the wrapper's context. */
export type DirectChatTurnTrace = Pick<
  RunDirectChatTurnHandle,
  "traceTurn" | "traceContext"
>;

export function createDirectChatTurnTrace(
  options: Pick<
    RunDirectChatTurnOptions,
    "messageHistory" | "traceStartedAt" | "traceEvents" | "toolTraceContext"
  >,
): DirectChatTurnTrace {
  const { messageHistory } = options;
  // A caller that runs several turns passes one anchor, so all their spans
  // share one epoch; a single chat turn starts its own.
  const turnStartedAt = Date.now();
  const traceTurn: DirectChatTurnTraceTurn = {
    turnId: generateLiveTraceTurnId(),
    promptIndex: getPromptIndex(messageHistory),
    promptMessageStartIndex: getPromptMessageStartIndex(messageHistory),
    turnStartedAt,
    turnSpans: [],
    turnUsage: undefined,
    turnCalls: [],
  };
  const traceContext = createAiSdkEvalTraceContext(
    options.traceStartedAt ?? turnStartedAt,
  );
  traceContext.onToolNotification = options.traceEvents?.onToolNotification;
  traceContext.traceparentFor = bindToolTraceContext(
    options.toolTraceContext,
    traceTurn,
  );
  return { traceTurn, traceContext };
}

export function runDirectChatTurn(
  options: RunDirectChatTurnOptions,
): RunDirectChatTurnHandle {
  const {
    llmModel,
    modelId,
    provider,
    messageHistory,
    systemPrompt,
    temperature,
    tools,
    progressivePlan,
    discoveryState,
    prepareAdvertisedTools,
    abortSignal,
    maxRetries,
    providerOptions,
    traceEvents,
    onLiveTextDelta,
    onStepFinish,
    onEngineError,
    onPersist,
    onPersistError,
    toolChoice,
    experimentalTelemetry,
    maxSteps,
    shouldPauseAfterStep,
    suspendedToolCallIds,
    transformStepMessages,
    priceStepCall,
  } = options;
  const resolvedMaxSteps =
    typeof maxSteps === "number" && Number.isFinite(maxSteps) && maxSteps > 0
      ? Math.floor(maxSteps)
      : DIRECT_TURN_MAX_STEPS;

  // Separate array for tracing — we must NOT mutate `messageHistory` because
  // `streamText` holds a reference and internally accumulates step responses.
  // Mutating it would cause duplicate items on the next API call (OpenAI
  // Responses API rejects duplicates by id).
  const traceHistory = [...messageHistory];
  const initialMessageHistoryLength = messageHistory.length;
  const { traceTurn, traceContext } =
    options.trace ?? createDirectChatTurnTrace(options);
  const providerSystemPrompt = normalizeSystemPromptForProvider(systemPrompt);
  const rejectedToolCallIds = new Set<string>();
  let currentStepIndex = 0;
  // Time-to-first-chunk capture (OTel gen_ai.response.time_to_first_chunk):
  // absolute Date.now() of the first streamed chunk for each step, set once in
  // `onChunk`. `onStepFinish` turns it into `ttfcMs` relative to step start.
  const stepFirstChunkAt = new Map<number, number>();
  let turnFinished = false;
  let aborted = abortSignal?.aborted === true;
  // The stream's own fatal error. `consumeStream` reports nothing and the
  // awaited accessors reject with the SDK's `NoOutputGeneratedError`, so
  // `onError` is the only place the provider's sentence exists.
  let streamError: unknown;
  let stoppedAt: number | undefined;
  let failure: TurnFailure | undefined;
  let listenerAttached = false;
  const markAborted = () => {
    aborted = true;
    stoppedAt = Date.now();
  };
  if (abortSignal) {
    abortSignal.addEventListener("abort", markAborted, { once: true });
    listenerAttached = true;
  }
  const cleanup = () => {
    if (listenerAttached && abortSignal) {
      abortSignal.removeEventListener("abort", markAborted);
      listenerAttached = false;
    }
  };

  traceEvents?.onTurnStart?.({
    turnId: traceTurn.turnId,
    promptIndex: traceTurn.promptIndex,
    startedAtMs: traceTurn.turnStartedAt,
  });

  const tracedTools = wrapToolSetForEvalTrace(
    tools as Record<string, unknown>,
    traceContext,
    traceTurn.promptIndex,
  ) as ToolSet;

  let discoveryStep: DiscoveryStep | undefined;
  let callableNames: Set<string> | null = null;
  let beforeFirstModelStep = true;
  const startedToolCalls = new Set<string>();
  const prepareDiscoveryStep = async (stepNumber: number) => {
        if (discoveryState) commitNewlyLoaded(discoveryState);
        const eligible = await applyPrepareAdvertisedTools({
          defaultToolNames: Object.keys(tools),
          stepIndex: stepNumber,
          prepareAdvertisedTools,
          onWarn: (message, meta) => logger.warn(`[direct-chat-turn] ${message}`, meta),
        });
        discoveryStep = planDiscoveryStep(eligible, progressivePlan, discoveryState);
        callableNames = new Set(discoveryStep.callable);
  };
  const executableTools = gateToolsToAdvertisedSubset(
    progressivePlan?.enabled || prepareAdvertisedTools ? validateDeferredToolInputs(tracedTools, () => discoveryStep) : tracedTools,
    () => callableNames,
  );

  const scrubSuspendedToolResultMessages = (
    messages: ModelMessage[],
  ): ModelMessage[] => {
    const suspendedIds = suspendedToolCallIds?.();
    if (!suspendedIds?.size) return messages;
    return messages.flatMap((message) => {
      if (message.role !== "tool" || !Array.isArray((message as any).content)) {
        return [message];
      }
      const content = (message as any).content.filter(
        (part: any) =>
          !(
            part?.type === "tool-result" &&
            suspendedIds.has(part.toolCallId)
          ),
      );
      return content.length > 0
        ? [{ ...(message as any), content } as ModelMessage]
        : [];
    });
  };

  // A synchronous stream setup failure must release the abort listener because
  // the SSE caller has no handle to clean it up before this function returns.
  let result: ReturnType<typeof streamText>;
  try {
    result = streamText({
    model: providerReadyModel(
      llmModel,
      messageHistory,
      options.toolNameProvider ?? provider,
      modelId,
      () => discoveryStep?.shown,
      (renames) => {
        const step = traceContext.openSteps.get(currentStepIndex);
        if (step) step.toolRenames = renames;
      },
    ),
    messages: messageHistory,
    // AI SDK 7 rejects system messages in `messages` by default. A saved
    // conversation can still carry them, so accept them as the backend's
    // /stream routes do. Server instructions travel in `system` instead.
    allowSystemInMessages: true,
    ...(temperature !== undefined ? { temperature } : {}),
    system: providerSystemPrompt,
    tools: executableTools,
    stopWhen: [
      stepCountIs(resolvedMaxSteps),
      () => shouldPauseAfterStep?.() === true,
    ],
    ...(abortSignal ? { abortSignal } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(providerOptions ? { providerOptions } : {}),
    ...(toolChoice ? { toolChoice } : {}),
    ...(experimentalTelemetry
      ? { experimental_telemetry: experimentalTelemetry }
      : {}),
    ...(progressivePlan?.enabled || prepareAdvertisedTools
      ? { repairToolCall: redactUnavailableToolError }
      : {}),
    onToolExecutionStart: ({ toolCall }) => {
      startedToolCalls.add(toolCall.toolCallId);
    },
    experimental_transform: () => new TransformStream({
      transform(part, controller) {
        if (part.type === "start-step") beforeFirstModelStep = false;
        if (beforeFirstModelStep && part.type === "tool-error" && !startedToolCalls.has(part.toolCallId)) {
          rejectedToolCallIds.add(part.toolCallId);
          for (const [index, message] of markRejectedCalls(traceHistory, rejectedToolCallIds).entries()) {
            traceHistory[index] = message;
          }
        }
        controller.enqueue(part);
      },
    }),
    onStart: async () => {
      if ((progressivePlan?.enabled || prepareAdvertisedTools) && messageHistory.some(message =>
        message.role === "tool" && message.content.some(part => part.type === "tool-approval-response" && part.approved))) {
        await prepareDiscoveryStep(0);
      }
    },
    prepareStep: async ({ stepNumber, messages: stepMessages }) => {
      currentStepIndex = stepNumber;
      registerAiSdkPrepareStep(traceContext, stepNumber, {
        modelId,
        promptIndex: traceTurn.promptIndex,
      });
      let activeToolNames: string[] | undefined;
      if (progressivePlan?.enabled || prepareAdvertisedTools) {
        await prepareDiscoveryStep(stepNumber);
        activeToolNames = discoveryStep?.shown;
      }
      // What the model is shown this step, when the caller shapes it.
      const presentedMessages =
        transformStepMessages && stepMessages
          ? transformStepMessages(stepMessages)
          : undefined;
      const request = {
        turnId: traceTurn.turnId,
        promptIndex: traceTurn.promptIndex,
        stepIndex: stepNumber,
        systemPrompt,
        messages: presentedMessages ?? stepMessages ?? traceHistory,
        tools: activeToolNames
          ? Object.fromEntries(
              activeToolNames.map((name) => [name, tools[name]]),
            ) as ToolSet
          : tools,
      };
      traceContext.recordedRequestPayloads.push({
        turnId: request.turnId,
        promptIndex: request.promptIndex,
        stepIndex: stepNumber,
        payload: cloneTraceValue(buildResolvedModelRequestPayload(request)),
      });
      traceEvents?.onRequestPayload?.(request);
      const stepOptions: {
        activeTools?: string[];
        toolChoice?: ToolChoice<Record<string, AiTool>>;
        messages?: ModelMessage[];
      } = {};
      if (presentedMessages) {
        stepOptions.messages = presentedMessages;
      }
      if (discoveryStep) stepOptions.activeTools = [...discoveryStep.callable, ...discoveryStep.loadRequired];
      return stepOptions;
    },
    onChunk: async ({ chunk }) => {
      // First streamed CONTENT chunk of this step → TTFC anchor. AI SDK 7
      // also calls `onChunk` with lifecycle parts (`start-step`,
      // `text-start`, …) that arrive before the model has produced anything;
      // anchoring on those would report a near-zero TTFC for every step.
      if (
        TTFC_CONTENT_CHUNK_TYPES.has(chunk.type) &&
        !stepFirstChunkAt.has(currentStepIndex)
      ) {
        stepFirstChunkAt.set(currentStepIndex, Date.now());
      }
      if (chunk.type === "text-delta") {
        // Parity callback fires alongside the trace surface so
        // streaming-text consumers (mirrors `onLiveTextDelta` on the
        // MCPJam handler) receive every delta without parsing trace
        // events. Safe-fired so a buggy consumer can't crash the turn.
        if (chunk.text) {
          safelyFireCallback(onLiveTextDelta, chunk.text, "onLiveTextDelta");
        }
        traceEvents?.onTextDelta?.({
          turnId: traceTurn.turnId,
          promptIndex: traceTurn.promptIndex,
          stepIndex: currentStepIndex,
          delta: chunk.text,
        });
        return;
      }
      if (chunk.type === "tool-call") {
        traceEvents?.onToolCallChunk?.({
          turnId: traceTurn.turnId,
          promptIndex: traceTurn.promptIndex,
          stepIndex: currentStepIndex,
          toolCallId: chunk.toolCallId,
          toolName: chunk.toolName,
          input: toTraceRecord(chunk.input),
          serverId: readToolServerId(tracedTools, chunk.toolName),
        });
        return;
      }
      if (chunk.type === "tool-result") {
        // Awaited (the callback may be async — the eval runner renders the MCP
        // App widget here so a rendered widget is mounted before the next
        // step's `prepareStep` decides whether to advertise Computer Use).
        // Existing void-returning consumers (chat trace) are unaffected.
        await traceEvents?.onToolResultChunk?.({
          turnId: traceTurn.turnId,
          promptIndex: traceTurn.promptIndex,
          stepIndex: currentStepIndex,
          toolCallId: chunk.toolCallId,
          toolName: chunk.toolName,
          input: toTraceRecord(chunk.input),
          output: chunk.output,
          serverId: readToolServerId(tracedTools, chunk.toolName),
        });
      }
    },
    onStepFinish: async (step) => {
      collectRejectedToolCalls(rejectedToolCallIds, step.toolCalls ?? []);
      const responseMessages = scrubSuspendedToolResultMessages(
        stampMcpToolOriginProviderOptions(
          Array.isArray(step?.response?.messages)
            ? markRejectedCalls(step.response.messages, rejectedToolCallIds)
            : [],
          tools,
        ),
      );
      const beforeLength = traceHistory.length;
      appendDedupedModelMessages(traceHistory, responseMessages);
      const afterLength = traceHistory.length;
      const messageStartIndex =
        afterLength > beforeLength ? beforeLength : undefined;
      const messageEndIndex =
        afterLength > beforeLength ? afterLength - 1 : undefined;
      // Includes the reasoning / cached-input breakdown, so the local-usage
      // writeback and the eval runner see the reasoning tokens a turn spent.
      const stepUsage = liveChatTraceUsageFromAiSdk(step.usage);

      traceTurn.turnUsage = mergeLiveChatTraceUsage(
        traceTurn.turnUsage,
        stepUsage,
      );

      const stepStartAt = traceContext.openSteps.get(currentStepIndex)?.startAt;
      const firstChunkAt = stepFirstChunkAt.get(currentStepIndex);
      const ttfcMs =
        typeof stepStartAt === "number" && typeof firstChunkAt === "number"
          ? Math.max(0, firstChunkAt - stepStartAt)
          : undefined;
      const responseTimestamp =
        step?.response?.timestamp instanceof Date
          ? step.response.timestamp.toISOString()
          : undefined;

      // Read before pricing so a slow rate lookup never stretches the span.
      // No pricer, no await: unpriced routes settle the step as before.
      const stepFinishedAt = Date.now();
      traceTurn.turnCalls.push({
        callId: `${traceTurn.turnId}:${currentStepIndex}`,
        stepIndex: currentStepIndex,
        ...(stepUsage ? { usage: stepUsage } : {}),
        ...(step?.finishReason
          ? { finishReason: String(step.finishReason) }
          : {}),
        finishedAt: stepFinishedAt,
      });
      const cost = priceStepCall
        ? await priceStepCall({
            usage: step.usage,
            providerMetadata: step.providerMetadata,
          })
        : undefined;
      emitAiSdkOnStepFinish(traceContext, stepFinishedAt, {
        modelId,
        inputTokens: stepUsage?.inputTokens,
        outputTokens: stepUsage?.outputTokens,
        totalTokens: stepUsage?.totalTokens,
        messageStartIndex,
        messageEndIndex,
        finishReason: normalizeFinishReason(step?.finishReason),
        provider,
        responseId: step?.response?.id,
        responseTimestamp,
        ttfcMs,
        cost,
      });

      setToolSpanMessageRangesFromResults(
        traceContext.recordedSpans,
        traceHistory,
        traceTurn.promptIndex,
        currentStepIndex,
        collectStepToolCallIds(step.toolCalls),
      );

      traceTurn.turnSpans = [...traceContext.recordedSpans];
      traceEvents?.onStepSnapshot?.({
        turnId: traceTurn.turnId,
        traceHistory,
        tracedTools,
        traceTurn,
      });

      // Parity callback fires AFTER `traceTurn.turnSpans` is refreshed so
      // mid-turn consumers (eval `step_finish`) see the active turn's
      // engine spans. Defensive copy of the spans array — see
      // `MCPJamStepFinishEvent.turnSpans` doc for the race rationale.
      // `settledWithError: false` here because `streamText` routes
      // mid-turn errors through `onError`, not through a settled step;
      // those callers also receive `onEngineError`.
      safelyFireCallback(
        onStepFinish,
        {
          stepIndex: currentStepIndex,
          promptIndex: traceTurn.promptIndex,
          turnUsage: traceTurn.turnUsage
            ? {
                ...(traceTurn.turnUsage.inputTokens !== undefined
                  ? { inputTokens: traceTurn.turnUsage.inputTokens }
                  : {}),
                ...(traceTurn.turnUsage.outputTokens !== undefined
                  ? { outputTokens: traceTurn.turnUsage.outputTokens }
                  : {}),
                ...(traceTurn.turnUsage.totalTokens !== undefined
                  ? { totalTokens: traceTurn.turnUsage.totalTokens }
                  : {}),
                ...(traceTurn.turnUsage.reasoningTokens !== undefined
                  ? { reasoningTokens: traceTurn.turnUsage.reasoningTokens }
                  : {}),
                ...(traceTurn.turnUsage.cachedInputTokens !== undefined
                  ? { cachedInputTokens: traceTurn.turnUsage.cachedInputTokens }
                  : {}),
              }
            : undefined,
          settledWithError: false,
          // CodeRabbit PR-review fix (Major "Deep-clone turnSpans"):
          // shallow `[...traceTurn.turnSpans]` only copies the array
          // shell — span OBJECTS are still references to entries in
          // `traceContext.recordedSpans`, and those get patched in
          // place by `patchAiSdkRecordedSpansMessageRangesFromSteps`
          // during `onFinish` (mutates `span.messageStartIndex` /
          // `.messageEndIndex`). Consumers retaining earlier
          // `onStepFinish` events would see historical spans mutate
          // underneath them, breaking the "safe to retain across step
          // boundaries" contract documented at line 217. Clone each
          // span object so retained snapshots are immutable.
          turnSpans: traceTurn.turnSpans.map((s) => ({ ...s })),
        },
        "onStepFinish",
      );
    },
    onError: async ({ error }) => {
      if (turnFinished) return;
      if (aborted || isAbortError(error)) {
        aborted = true;
        turnFinished = true;
        return;
      }
      reportToolNameRejection(error, options.toolNameProvider ?? provider);
      streamError = error;

      const failAt = Date.now();
      failure = turnFailure(failAt - traceContext.runStartedAt, providerErrorType(error));
      finalizeAiSdkTraceOnFailure(traceContext, failAt, {
        completedStepCount: currentStepIndex,
        lastStepEndedAt: traceContext.lastStepClosedEndAt,
        modelId,
        promptIndex: traceTurn.promptIndex,
      });
      traceTurn.turnSpans = [...traceContext.recordedSpans];
      const errorText = error instanceof Error ? error.message : String(error);

      // Parity callback fires BEFORE the SSE-shaped `onTurnError` so
      // `streamSink: "none"` consumers (eval) surface the actual
      // provider/guardrail error without parsing UI chunks. Mirrors
      // `safelyEmitEngineError` in `mcpjam-stream-handler.ts`.
      safelyFireCallback(
        onEngineError,
        {
          message: errorText,
          rawText: errorText,
          promptIndex: traceTurn.promptIndex,
          stepIndex: currentStepIndex,
        },
        "onEngineError",
      );

      traceEvents?.onTurnError?.({
        turnId: traceTurn.turnId,
        promptIndex: traceTurn.promptIndex,
        stepIndex: currentStepIndex,
        errorText,
        traceTurn,
        tracedTools,
        traceHistory,
      });
      turnFinished = true;
    },
    onFinish: async (event) => {
      if (aborted || abortSignal?.aborted) {
        aborted = true;
        turnFinished = true;
        return;
      }

      patchAiSdkRecordedSpansMessageRangesFromSteps(
        traceContext.recordedSpans,
        initialMessageHistoryLength,
        event.steps,
        traceTurn.promptIndex,
      );
      traceTurn.turnSpans = [...traceContext.recordedSpans];
      traceTurn.turnUsage =
        liveChatTraceUsageFromAiSdk(event.totalUsage) ?? traceTurn.turnUsage;

      if (!turnFinished) {
        traceEvents?.onTurnFinish?.({
          turnId: traceTurn.turnId,
          promptIndex: traceTurn.promptIndex,
          stepIndex: currentStepIndex,
          finishReason: event.finishReason,
          usage: traceTurn.turnUsage,
          traceTurn,
        });
        turnFinished = true;
      }

      if (!onPersist) return;
      const responseMessages: ModelMessage[] = [];
      for (const step of event.steps) {
        appendDedupedModelMessages(
          responseMessages,
          scrubSuspendedToolResultMessages(
            stampMcpToolOriginProviderOptions(
              Array.isArray(step?.response?.messages)
                ? markRejectedCalls(step.response.messages, rejectedToolCallIds)
                : [],
              tools,
            ),
          ),
        );
      }
      try {
        await onPersist({
          responseMessages,
          assistantText: event.text,
          toolCalls: event.steps.flatMap((step) => step.toolCalls ?? []),
          toolResults: event.steps
            .flatMap((step) => step.toolResults ?? [])
            .filter(
              (result) =>
                !suspendedToolCallIds?.().has(
                  String((result as { toolCallId?: unknown }).toolCallId),
                ),
            ),
          usage: traceTurn.turnUsage,
          finishReason: event.finishReason,
          calls: [...traceTurn.turnCalls],
          turnTrace: {
            ...inspectorDiscoveryRunMetadata(progressivePlan?.runUnloadedToolCalls),
            turnId: traceTurn.turnId,
            promptIndex: traceTurn.promptIndex,
            startedAt: traceTurn.turnStartedAt,
            endedAt: Date.now(),
            spans: [...traceTurn.turnSpans],
            requestPayloads: capRequestPayloadsForPersist(
              traceContext.recordedRequestPayloads,
            ),
            usage: traceTurn.turnUsage,
            finishReason: event.finishReason,
            modelId,
          },
        });
      } catch (error) {
        onPersistError?.(error);
      }
    },
  });
  } catch (error) {
    if (!aborted && !isAbortError(error)) reportToolNameRejection(error, options.toolNameProvider ?? provider);
    cleanup();
    throw error;
  }

  return {
    result,
    traceContext,
    traceTurn,
    modelId,
    cleanup,
    isAborted: () => aborted || abortSignal?.aborted === true,
    rejectedToolCallIds,
    discoveryMetadata: inspectorDiscoveryRunMetadata(progressivePlan?.runUnloadedToolCalls),
    lastStreamError: () => streamError,
    stoppedAt: () => stoppedAt,
    failure: () => failure,
  };
}

export interface DirectChatTurnHeadlessResult {
  messages: ModelMessage[];
  steps: Awaited<ReturnType<typeof streamText>["steps"]>;
  totalUsage: Awaited<ReturnType<typeof streamText>["totalUsage"]>;
  finishReason: Awaited<ReturnType<typeof streamText>["finishReason"]>;
  spans: Awaited<
    ReturnType<typeof createAiSdkEvalTraceContext>
  >["recordedSpans"];
  /**
   * The turn's real `PersistedTurnTrace`, built from the engine's own
   * `traceTurn` accumulator + `recordedSpans` — the SAME construction the
   * streaming `onPersist` path uses (see runDirectChatTurn). Lets the unified
   * turn facade hand direct + hosted callers an identical trace shape.
   */
  turnTrace: PersistedTurnTrace;
  /** True if the abort signal fired mid-turn. The caller should drop the result on true. */
  aborted: boolean;
  streamError?: unknown;
}

/**
 * Drives a `runDirectChatTurn` handle to completion in headless mode (no SSE).
 * Used by eval's local-BYOK path (PR 4b) and the contract test. Cleans up the
 * abort listener even on error.
 */
export async function consumeDirectChatTurnHeadless(
  handle: RunDirectChatTurnHandle,
): Promise<DirectChatTurnHeadlessResult> {
  try {
    await handle.result.consumeStream();
    // `responseMessages`, not `response.messages`: in AI SDK 7 `response` is
    // the FINAL step's, so its messages would drop every earlier step's tool
    // calls and results from the transcript.
    const responseMessages = await handle.result.responseMessages;
    const steps = await handle.result.steps;
    const totalUsage = await handle.result.totalUsage;
    const finishReason = await handle.result.finishReason;
    const messages = Array.isArray(responseMessages)
      ? markRejectedCalls(responseMessages, handle.rejectedToolCallIds)
      : [];
    return {
      messages,
      steps,
      totalUsage,
      finishReason,
      spans: handle.traceContext.recordedSpans,
      // The same construction as the streaming `onPersist` path, so headless
      // and streaming produce the identical PersistedTurnTrace.
      turnTrace: buildDirectChatTurnTrace(handle, finishReason),
      aborted: handle.isAborted(),
      streamError: handle.lastStreamError(),
    };
  } catch (error) {
    // Every accessor above rejects with `NoOutputGeneratedError` once the
    // stream errored, so prefer the error that actually stopped the turn —
    // it is all a caller's failure classification has to read.
    const streamError = handle.lastStreamError();
    if (streamError !== undefined) throw streamError;
    throw error;
  } finally {
    handle.cleanup();
  }
}
