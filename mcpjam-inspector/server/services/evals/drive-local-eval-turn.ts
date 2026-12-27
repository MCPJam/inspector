import { guardEvalViewTools } from "./view-tool-policy.js";
import { bindEvalModelToolApprovals } from "./model-tool-approvals";
import { appendPluginModelContext } from "../../../shared/plugin-model-context.js";
import {
  cloneTraceValue,
  readToolServerId,
} from "../../utils/live-chat-trace-stream";
import { buildResolvedModelRequestPayload } from "../../utils/model-request-payload";
import {
  liveChatTraceUsageFromAiSdk,
  type LiveChatTraceRequestPayloadEntry,
} from "@/shared/live-chat-trace";
import type { TimeoutMetadata } from "../../utils/run-supervisor/deadline.js";
import {
  NoOutputGeneratedError,
  type LanguageModel,
  type ModelMessage,
  type Tool as AiTool,
  type ToolChoice,
  type ToolSet,
} from "ai";
import type { ProviderOptions } from "@ai-sdk/provider-utils";
import type { MCPClientManager } from "@mcpjam/sdk";
import {
  appendToolCallsForPrompt,
  extractFinalAssistantMessage,
  extractToolErrors,
  type ToolCall,
  type ToolErrorRecord,
} from "@/shared/eval-matching";
import { isPinnedTurn, type PromptTurn } from "@/shared/steps";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { EvalToolChoice } from "@/shared/tool-choice";
import { logger } from "../../utils/logger.js";
import { withDeadline } from "../../utils/run-supervisor/deadline.js";
import {
  runUnifiedAssistantTurn,
  type UnifiedTurnResult,
} from "../../utils/turn-execution.js";
import { describeTurnResult } from "../../utils/turn-result.js";
import { createDirectCallPricer } from "../../utils/call-cost/direct-call-pricer.js";
import {
  withCallCosts,
  type TurnModelCall,
} from "../../utils/call-cost/local-usage-cost.js";
import type { ModelCallCostEvidence } from "@mcpjam/sdk";
import type { PrepareChatV2Result } from "../../utils/chat-v2-orchestration.js";
import {
  buildPinnedTurnAccounting,
  pinnedTraceMessages,
  runPinnedTurn,
  type PinnedCallEvidence,
} from "./pinned-turn.js";
import type { PinnedTurnSsePayload } from "./pinned-turn-sse.js";
import { EVAL_WIDGET_MODEL_CONTEXT } from "../../config.js";
import { withWidgetContextSystemPrompt } from "./widget-interaction-context.js";
import {
  createAiSdkEvalTraceContext,
  patchAiSdkRecordedSpansMessageRangesFromSteps,
} from "./eval-trace-capture.js";
import type { ToolPolicyGate } from "./tool-policy-gate.js";
import {
  translateFullStreamPart,
  type FullStreamAdapterContext,
} from "./stream-adapter.js";
import type { BrowserSessionContext } from "../browser-session-context.js";
import { noteStreamedCall, type IterationCalls } from "./cancelled-turn-calls.js";
import { addUsageTotals, type UsageTotals } from "./types.js";
import {
  providerCallEvidenceOf,
  type InfraFailureEvidence,
} from "../../utils/infra-failure-evidence.js";
import type { ToolTraceContextPlan } from "../trace-context/tool-trace-context.js";

export type LocalEvalTurnAcc = {
  pinnedTrace?: Map<ModelMessage, ModelMessage[]>;
  conversationMessages: ModelMessage[];
  capturedSpans: EvalTraceSpan[];
  requestPayloads?: LiveChatTraceRequestPayloadEntry[];
  accumulatedUsage: UsageTotals;
  toolsCalledByPrompt: ToolCall[][];
  assistantMessageByPrompt: (string | undefined)[];
  toolErrorsByPrompt: ToolErrorRecord[][];
  pinnedToolErrors: ToolErrorRecord[];
  activePromptIndex: number;
  activePromptInputMessages: ModelMessage[];
  activePartialResponseMessages: ModelMessage[];
  activeCompletedStepCount: number;
  activeTraceCtx: ReturnType<typeof createAiSdkEvalTraceContext> | null;
  timeout?: TimeoutMetadata;
  iterationError: string | undefined;
  iterationErrorDetails: string | undefined;
  /**
   * WHICH LAYER failed, when this driver can tell.
   *
   * The hosted path carries this from its catch site; the local one had no
   * equivalent, so a local-BYOK trial that died on the model call finalized
   * with blank stage reasons and no failure category — the exact
   * mis-attribution the provider-error work exists to remove, surviving on the
   * path the hosted fix never touched.
   *
   * Left UNSET whenever the layer is not structurally knowable. An absent
   * source changes nothing downstream, which is the right floor: no
   * attribution beats a wrong one.
   */
  stepErrorSource: "model" | undefined;
  /**
   * STRUCTURED evidence for a model-call failure: the AI SDK's own
   * `APICallError` from the stream's error part or the thrown error. Read only
   * by the eval infra-error classifier; unset whenever the failure carried no
   * typed provider error.
   */
  stepErrorEvidence?: InfraFailureEvidence;
  pinnedSetupFailure: boolean;
  /** Every turn's dispatched calls, read for uncertain writes on a stop. */
  iterationCalls?: IterationCalls;
};

/**
 * Whether an error span means the MODEL-CALL layer failed.
 *
 * The branch that finds these spans selects every non-tool error span, and
 * `connection`, `discovery` and `oauth` spans are all reachable there — so
 * treating the whole set as the model would blame the provider for a server we
 * could not reach, which is the mis-attribution this work removes rather than
 * relocates.
 *
 * `undefined` for everything else, deliberately. An absent source attributes
 * nothing, and no attribution is strictly better than a confident wrong one.
 */
export function modelLayerForErrorSpan(
  span: { category?: string } | undefined,
): "model" | undefined {
  return span?.category === "llm" ? "model" : undefined;
}

export type LocalEvalTurnOutcome =
  // `pinnedCall`: a pinned turn's own result, for the assertions that grade it.
  | { kind: "completed"; pinnedCall?: PinnedCallEvidence }
  | { kind: "cancelled" }
  | { kind: "failed"; timeout?: TimeoutMetadata };

export type LocalEvalTurnSinks = {
  emit?: FullStreamAdapterContext["emit"];
  getStepIndex?: () => number;
  // PR2 — streaming SSE hooks. No-op on the batch path (which passes none), so
  // batch persisted output is unchanged. The streaming runner builds the rich
  // SSE events (turn_start / step_finish + failure + turn_finish trace_snapshots
  // / step_status) from these; `usage` in `onStepSnapshot` is this turn's
  // running total (baseline + turnUsage), matching the old streaming runner's
  // mid-run snapshots, and is computed without mutating `acc.accumulatedUsage`.
  /** After the user prompt is appended, before the engine call. */
  onTurnStart?: () => void;
  /** Per completed step (for a `step_finish` trace_snapshot). */
  onStepSnapshot?: (ctx: {
    stepIndex: number;
    messages: ModelMessage[];
    spans: EvalTraceSpan[];
    usage: UsageTotals;
  }) => void;
  /** A turn failed (no content / non-tool step error). */
  onTurnFailure?: (ctx: {
    messages: ModelMessage[];
    spans: EvalTraceSpan[];
    usage: UsageTotals;
    stepIndex?: number;
    iterationError: string;
  }) => void;
  /** A turn fully succeeded. */
  onTurnSuccess?: (ctx: {
    messages: ModelMessage[];
    spans: EvalTraceSpan[];
    usage: UsageTotals;
  }) => void;
  /**
   * PR5 — a model-free pinned (`toolCall`) turn ran. There is no model stream
   * to translate, so the streaming runner synthesizes the SSE sequence from
   * this (via `emitPinnedTurnSse`). `messages` is the persisted shape (user
   * "Pinned tool call …" + assistant summary) so the live trace matches the
   * finalized iteration. `iterationError` set ⇒ the pinned call failed before
   * an MCP call ran (server not connected, etc.). Typed as the shared SSE
   * payload (minus the runner-owned `turnIndex`) so the sink and the emitter
   * cannot drift.
   */
  onPinnedTurn?: (ctx: Omit<PinnedTurnSsePayload, "turnIndex">) => void;
};

/** See {@link DriveLocalEvalTurnParams.onModelCallSettled}. */
export type LocalModelCallSettled = {
  outcome: "ok" | "error" | "aborted";
  /** Machine code of an `error` (`turn_timeout`, `empty_response`, …). */
  code?: string;
  /** This turn's token usage, with the reasoning / cached-input breakdown. */
  usage?: UsageTotals;
  /** Each provider request of the turn, written back one row per call. */
  calls?: TurnModelCall[];
  finishReason?: string;
  /** The model id the provider reported serving, when it reported one. */
  upstreamModel?: string;
  at: number;
};

export type DriveLocalEvalTurnParams = {
  expectedQuestions?: number;
  promptIndex: number;
  promptTurn: PromptTurn;
  acc: LocalEvalTurnAcc;
  browser: BrowserSessionContext;
  mcpClientManager: MCPClientManager;
  selectedServers: string[];
  resolvePinnedServerKey: (
    pinned: NonNullable<PromptTurn["pinnedToolCall"]>
  ) => string | undefined;
  prepared: PrepareChatV2Result | null;
  llmModel: LanguageModel | null;
  test: {
    model: string;
    provider: string;
  };
  runStartedAt: number;
  runIndex: number;
  iterationId: string | undefined;
  /** Send `traceparent` on the iteration's MCP tool calls. */
  toolTraceContext?: ToolTraceContextPlan;
  suiteId: string | undefined;
  runId: string | null;
  testCaseId: string | undefined;
  abortSignal: AbortSignal | undefined;
  /**
   * This turn's slice of the run's frozen budget
   * (`ResolvedExecutionBudgets.turnTimeoutMs`). Bounds ONE model call; the
   * iteration's own clock still bounds the sum of them.
   */
  turnTimeoutMs: number;
  toolCallTimeoutForServer?: import("@/shared/eval-tool-call-timeout").ToolCallTimeoutForServer;
  /**
   * The run's frozen `turnRetries`, handed to the AI SDK as its own
   * transient-failure retry budget for this turn's model call.
   */
  turnRetries: number;
  toolChoice: EvalToolChoice | undefined;
  /**
   * Provider options the case's effective settings resolve to on this direct
   * call (a saved selection's reasoning effort). Absent ⇒ none.
   */
  providerOptions?: ProviderOptions;
  /**
   * How this turn's model call ended, once it has: `ok`, `error` (with a
   * machine code), or `aborted` (cancelled, not by the turn clock). Fired
   * once per model turn, never for a pinned turn. The runner uses it for the
   * local-runtime usage writeback and its execution record, and the per-call
   * prices that writeback returns go on this turn's llm spans.
   */
  onModelCallSettled?: (
    event: LocalModelCallSettled
  ) => Promise<Record<string, ModelCallCostEvidence> | undefined> | void;
  /** Re-admit the effective toolset and transcript before a local org call. */
  beforeModelCall?: (workload: {
    tools: ToolSet;
    messages: ModelMessage[];
  }) => Promise<LanguageModel>;
  toolPolicyGate?: ToolPolicyGate | null;
  extractToolCalls: (params: {
    steps?: ReadonlyArray<any>;
    messages: ModelMessage[];
  }) => ToolCall[];
  sinks?: LocalEvalTurnSinks;
};

export async function driveLocalEvalTurn(
  params: DriveLocalEvalTurnParams
): Promise<LocalEvalTurnOutcome> {
  const {
    promptIndex,
    promptTurn,
    acc,
    browser,
    mcpClientManager,
    prepared,
    llmModel,
    test,
    runStartedAt,
    abortSignal,
    turnTimeoutMs,
    turnRetries,
    toolChoice,
    toolPolicyGate,
    sinks,
    providerOptions,
    onModelCallSettled,
  } = params;

  const localIsAborted = () => abortSignal?.aborted === true;
  if (localIsAborted()) return { kind: "cancelled" };

  acc.activePromptIndex = promptIndex;
  browser.setActivePromptIndex(promptIndex);
  browser.setActiveWidgetChecks(promptTurn.widgetChecks ?? []);

  if (isPinnedTurn(promptTurn) && promptTurn.pinnedToolCall) {
    await browser.dismissCarriedWidget();
    const pinned = promptTurn.pinnedToolCall;
    const serverKey = params.resolvePinnedServerKey(pinned);
    const pinnedResult = await runPinnedTurn({
      pinned,
      resolvedServerKey: serverKey,
      mcpClientManager,
      browser,
      promptIndex,
      toolPolicyGate,
      expectedQuestions: params.expectedQuestions,
      toolCallTimeoutForServer: params.toolCallTimeoutForServer,
      turnCalls: acc.iterationCalls?.turn(),
    });
    const accounting = buildPinnedTurnAccounting(pinned, pinnedResult);
    acc.conversationMessages.push(
      accounting.userMessage,
      accounting.assistantMessage
    );
    if (acc.pinnedTrace && pinnedResult.toolCall && pinnedResult.toolCallId) {
      const { toolCall, toolCallId } = pinnedResult;
      acc.pinnedTrace.set(
        accounting.assistantMessage,
        pinnedTraceMessages(toolCall, toolCallId, pinnedResult)
      );
    }
    appendToolCallsForPrompt(
      acc.toolsCalledByPrompt,
      promptIndex,
      accounting.toolCalls
    );
    acc.assistantMessageByPrompt[promptIndex] = accounting.summary;
    acc.toolErrorsByPrompt[promptIndex] = accounting.toolErrors;
    acc.pinnedToolErrors.push(...accounting.toolErrors);
    if (accounting.iterationError && !acc.iterationError) {
      acc.iterationError = accounting.iterationError;
      acc.pinnedSetupFailure = pinnedResult.setupFailure === true;
    }
    sinks?.onPinnedTurn?.({
      prompt: accounting.prompt,
      messages: acc.conversationMessages,
      spans: acc.capturedSpans,
      usage: acc.accumulatedUsage,
      ...(pinnedResult.toolCall ? { toolCall: pinnedResult.toolCall } : {}),
      ...(pinnedResult.toolCallId
        ? { toolCallId: pinnedResult.toolCallId }
        : {}),
      ...("toolResult" in pinnedResult
        ? { toolResult: pinnedResult.toolResult }
        : {}),
      ...(pinnedResult.toolResultIsError
        ? { toolResultIsError: pinnedResult.toolResultIsError }
        : {}),
      ...(pinnedResult.toolError ? { toolError: pinnedResult.toolError } : {}),
      ...(pinnedResult.iterationError
        ? { iterationError: pinnedResult.iterationError }
        : {}),
    });
    return { kind: "completed", pinnedCall: accounting.evidence };
  }

  if (!llmModel || !prepared) {
    throw new Error(
      "eval: model-driven turn reached without model setup (caseNeedsModel invariant violated)"
    );
  }

  await browser.dismissCarriedWidget();
  const appContext = browser.getModelContext?.();
  acc.conversationMessages.push({ role: "user", content: promptTurn.prompt });
  acc.activePromptInputMessages = [...acc.conversationMessages];
  acc.activePartialResponseMessages = [];
  acc.activeCompletedStepCount = 0;
  // Snapshot the iteration-cumulative usage at turn start so streaming mid-run
  // snapshots can show this turn's running total without mutating
  // `acc.accumulatedUsage` (which the batch path reconciles post-consume).
  const accumulatedUsageBeforeTurn = {
    inputTokens: acc.accumulatedUsage.inputTokens ?? 0,
    outputTokens: acc.accumulatedUsage.outputTokens ?? 0,
    totalTokens: acc.accumulatedUsage.totalTokens ?? 0,
  };
  sinks?.onTurnStart?.();

  const promptInputLength = acc.activePromptInputMessages.length;
  const mergedTools = {
    ...bindEvalModelToolApprovals(prepared.allTools, promptIndex),
    ...browser.computerWidgetTools,
    ...guardEvalViewTools(browser.viewTools ?? {}, toolPolicyGate),
  } as ToolSet;
  const toolsForTurn = toolPolicyGate
    ? toolPolicyGate.wrap(mergedTools)
    : mergedTools;
  // This driver always runs MCPJam's own engine, which reads only the prompt.
  // A case whose host names a harness was prepared for that harness, so its
  // prompt leaves the server instructions out: add them here.
  const enginePrompt = [
    prepared.enhancedSystemPrompt ?? "",
    prepared.serverInstructionsInPrompt ? "" : prepared.serverInstructions,
  ]
    .filter(Boolean)
    .join("\n\n");
  const admittedModel = await params.beforeModelCall?.({
    tools: toolsForTurn,
    messages: acc.activePromptInputMessages,
  });
  // This turn's own clock, nested under the iteration's. `withDeadline`
  // COMPOSES rather than replaces: the engine still sees a single signal, and
  // it fires on whichever bound trips first. Without it, one wedged provider
  // call holds the iteration until the ITERATION's budget expires — the whole
  // remaining allowance spent on a turn that was never coming back.
  const turnDeadline = withDeadline(abortSignal, turnTimeoutMs, "turn");
  // The stream's own `error` part: the typed provider answer, kept even when
  // the result promises then reject with a generic "no output" error.
  let streamError: unknown;
  const streamCtx: FullStreamAdapterContext = {
    emit: sinks?.emit ?? (() => {}),
    getStepIndex: sinks?.getStepIndex ?? (() => 0),
    onError: (error) => {
      streamError = error;
    },
  };
  const turnCalls = acc.iterationCalls?.turn();
  const pendingTurn = runUnifiedAssistantTurn({
    // No `provider`: local eval spans carry none.
    runtime: {
      kind: "direct",
      llmModel: admittedModel ?? llmModel,
      modelId: test.model,
      toolNameProvider: test.provider,
      ...(providerOptions ? { providerOptions } : {}),
      // A personal key is priced here. A local org call is not: the org's
      // rates live in the backend, which prices it on usage writeback.
      ...(params.beforeModelCall
        ? {}
        : {
            priceStepCall: createDirectCallPricer({
              providerKey: test.provider,
              modelId: test.model,
            }),
          }),
    },
    streamSink: "none",
    messages: appendPluginModelContext(
      acc.activePromptInputMessages,
      appContext
    ),
    traceStartedAt: runStartedAt,
    toolTraceContext: params.toolTraceContext,
    // PR2 (flagged): append recorded model-visible widget interactions as a
    // per-turn system-prompt addendum so the model reasons over them — reusing
    // the same server-side mechanism Playground uses for ui/update-model-context
    // (system prompt only: no transcript/matcher/persistence impact).
    systemPrompt: EVAL_WIDGET_MODEL_CONTEXT
      ? withWidgetContextSystemPrompt(
          enginePrompt,
          browser.browserInteractionSteps
        )
      : enginePrompt,
    ...(prepared.resolvedTemperature == null
      ? {}
      : { temperature: prepared.resolvedTemperature }),
    tools: toolsForTurn,
    progressivePlan: prepared.progressivePlan,
    discoveryState: prepared.discoveryState,
    ...(browser.prepareAdvertisedTools
      ? { prepareAdvertisedTools: browser.prepareAdvertisedTools }
      : {}),
    abortSignal: turnDeadline.signal,
    // The SDK retries the model call itself; every attempt shares the signal
    // above, so the turn deadline still bounds the whole sequence rather than
    // each attempt.
    maxRetries: turnRetries,
    ...(toolChoice
      ? { toolChoice: toolChoice as ToolChoice<Record<string, AiTool>> }
      : {}),
    // No `metadata`: AI SDK 7's telemetry options dropped it. It only ever
    // became attributes on the SDK's OpenTelemetry spans, and nothing here
    // exports those (Sentry tracing is off, no AI SDK OTel integration).
    experimentalTelemetry: {
      isEnabled: true,
      functionId: "evals.streamText",
      recordInputs: false,
      recordOutputs: false,
    },
    onRequestPayload: (request) => {
      (acc.requestPayloads ??= []).push({
        turnId: request.turnId,
        promptIndex,
        stepIndex: request.stepIndex,
        payload: cloneTraceValue(buildResolvedModelRequestPayload(request)),
      });
    },
    onStepSnapshot: ({ traceHistory, traceTurn }) => {
      acc.activeCompletedStepCount += 1;
      acc.activePartialResponseMessages = traceHistory.slice(
        promptInputLength
      ) as ModelMessage[];
      sinks?.onStepSnapshot?.({
        stepIndex: acc.activeCompletedStepCount - 1,
        messages: [
          ...acc.activePromptInputMessages,
          ...acc.activePartialResponseMessages,
        ],
        spans: [...acc.capturedSpans, ...traceTurn.turnSpans],
        usage: {
          inputTokens:
            accumulatedUsageBeforeTurn.inputTokens +
            (traceTurn.turnUsage?.inputTokens ?? 0),
          outputTokens:
            accumulatedUsageBeforeTurn.outputTokens +
            (traceTurn.turnUsage?.outputTokens ?? 0),
          totalTokens:
            accumulatedUsageBeforeTurn.totalTokens +
            (traceTurn.turnUsage?.totalTokens ?? 0),
        },
      });
    },
    onToolResultChunk: (chunk) => browser.handleDirectToolResultChunk(chunk),
    // Before the stream is consumed, so the runner's catch path can finalize
    // this turn's spans after a throw.
    onTraceContext: (traceContext) => {
      acc.activeTraceCtx = traceContext;
    },
    onStreamPart: (part) => {
      if (turnCalls)
        noteStreamedCall(turnCalls, part, (name) =>
          readToolServerId(toolsForTurn, name)
        );
      translateFullStreamPart(part, streamCtx);
    },
  });

  // Disposed through the promise rather than after it, so a throw out of the
  // stream does not leave the clock armed. The two readers below still work:
  // `firedClock` and `elapsedMs` close over their own state, and `dispose`
  // only stops the timer.
  let turn: UnifiedTurnResult;
  try {
    turn = await pendingTurn.finally(() => turnDeadline.dispose());
  } catch (error) {
    onModelCallSettled?.({
      outcome: localIsAborted() ? "aborted" : "error",
      ...(localIsAborted() ? {} : { code: "provider_error" }),
      at: Date.now(),
    });
    // Typed evidence only (an AI SDK call error); the runner's catch reads it.
    acc.stepErrorEvidence =
      providerCallEvidenceOf(error) ?? providerCallEvidenceOf(streamError);
    // The SDK's "no output" error carries no cause and names neither provider
    // nor status. The runner records and reports whatever is thrown here, so
    // throw the provider's own error from the stream's `error` part instead.
    if (
      NoOutputGeneratedError.isInstance(error) &&
      streamError instanceof Error
    ) {
      throw streamError;
    }
    throw error;
  }
  // Set by `onTraceContext` before the stream was consumed.
  if (!acc.activeTraceCtx) throw new Error("eval: local turn lost its trace");
  const traceCtx = acc.activeTraceCtx;
  const turnTimedOut = turnDeadline.firedClock() === "turn";
  const turnElapsedMs = turnDeadline.elapsedMs();
  // How the model call ended, reported once (see `onModelCallSettled`).
  const turnUsage = turn.direct?.totalUsage
    ? (liveChatTraceUsageFromAiSdk(turn.direct.totalUsage) ?? {})
    : undefined;
  // A local org call's price comes back from the writeback, and goes on its
  // step's llm span before this turn's spans are captured.
  const settle = async (outcome: "ok" | "error" | "aborted", code?: string) => {
    const costs = onModelCallSettled?.({
      outcome,
      ...(code ? { code } : {}),
      ...(turnUsage ? { usage: turnUsage } : {}),
      ...(turn.modelCalls ? { calls: turn.modelCalls } : {}),
      ...(typeof turn.finishReason === "string"
        ? { finishReason: turn.finishReason }
        : {}),
      ...(turn.direct?.upstreamModel
        ? { upstreamModel: turn.direct.upstreamModel }
        : {}),
      at: Date.now(),
    });
    if (!costs || !turn.modelCalls) return;
    const spans = traceCtx.recordedSpans;
    spans.splice(
      0,
      spans.length,
      ...(await withCallCosts(spans, turn.modelCalls, costs))
    );
  };

  const promptResponseMessages =
    turn.newMessages.length > 0
      ? turn.newMessages
      : acc.activePartialResponseMessages;
  const recordPromptEvidence = (
    toolCalls = params.extractToolCalls({ steps: turn.direct?.steps, messages: promptResponseMessages })
  ) => {
    appendToolCallsForPrompt(acc.toolsCalledByPrompt, promptIndex, toolCalls);
    acc.assistantMessageByPrompt[promptIndex] = extractFinalAssistantMessage(promptResponseMessages);
    acc.toolErrorsByPrompt[promptIndex] = extractToolErrors({
      spans: traceCtx.recordedSpans,
      messages: promptResponseMessages as Array<{ role: string; content: unknown }>,
    });
  };

  // Checked BEFORE the cancellation branch below, and that order is the whole
  // point: the turn clock aborts the same composed signal a user cancel does,
  // so `turn.aborted` cannot tell them apart. `firedClock()` reports only
  // THIS handle's own clock, which is exactly the discriminator.
  //
  // A turn that ran out of clock is a FAILED turn, not a cancelled iteration.
  // The remaining prompt turns still deserve to run and the verdict still
  // deserves to be computed — it just computes to a failure, because
  // `acc.iterationError` is set. Returning `cancelled` here would throw the
  // iteration away and report nothing, which is how a budget cut ends up
  // looking like a run that never happened.
  if (turnTimedOut) {
    acc.timeout = {
      clock: "turn",
      budgetMs: turnTimeoutMs,
      elapsedMs: turnElapsedMs,
    };
    acc.iterationError = `Turn exceeded its ${turnTimeoutMs}ms budget (elapsed ${turnElapsedMs}ms)`;
    await settle("error", "turn_timeout");
    // The provider held the connection open past the bound. No other layer
    // reaches this branch.
    acc.stepErrorSource = "model";
    logger.error(
      `[evals] local-BYOK turn exceeded its ${turnTimeoutMs}ms budget; treating as cycle failure`
    );
    acc.capturedSpans.push(...acc.activeTraceCtx.recordedSpans);
    // Whatever completed before the bound tripped is kept: a timed-out turn
    // still made tool calls worth seeing, and dropping them would leave a
    // trace that says only "nothing happened".
    recordPromptEvidence();
    acc.conversationMessages = [...acc.activePromptInputMessages, ...promptResponseMessages];
    sinks?.onTurnFailure?.({
      messages: acc.conversationMessages,
      spans: acc.capturedSpans,
      usage: acc.accumulatedUsage,
      ...(acc.activeCompletedStepCount > 0
        ? { stepIndex: acc.activeCompletedStepCount - 1 }
        : {}),
      iterationError: acc.iterationError,
    });
    return { kind: "failed", timeout: acc.timeout };
  }

  if (turn.aborted || localIsAborted()) {
    await settle("aborted");
    logger.debug(
      "[evals] local-BYOK iteration aborted mid-turn; skipping record"
    );
    return { kind: "cancelled" };
  }

  if (acc.activeTraceCtx.recordedSpans.length > 0) {
    patchAiSdkRecordedSpansMessageRangesFromSteps(
      acc.activeTraceCtx.recordedSpans,
      acc.activePromptInputMessages.length,
      turn.direct?.steps,
      promptIndex
    );
  }

  addUsageTotals(acc.accumulatedUsage, turnUsage);

  if (turn.turnResult && turn.turnResult.state !== "finished") {
    acc.iterationError = describeTurnResult(turn.turnResult);
    await settle("error", "turn_not_finished");
    recordPromptEvidence();
    acc.capturedSpans.push(...acc.activeTraceCtx.recordedSpans);
    acc.conversationMessages = [
      ...acc.activePromptInputMessages,
      ...promptResponseMessages,
    ];
    sinks?.onTurnFailure?.({
      messages: acc.conversationMessages,
      spans: acc.capturedSpans,
      usage: acc.accumulatedUsage,
      ...(acc.activeCompletedStepCount > 0
        ? { stepIndex: acc.activeCompletedStepCount - 1 }
        : {}),
      iterationError: acc.iterationError,
    });
    return { kind: "failed" };
  }

  if (promptResponseMessages.length === 0) {
    acc.iterationError =
      "Stream returned no content (local-BYOK driver failed)";
    await settle("error", "empty_response");
    // The model stream itself returned nothing. Unambiguously the model-call
    // layer — there is no other layer this branch can be reached from.
    acc.stepErrorSource = "model";
    // A stream that died before its first byte usually left a typed error.
    acc.stepErrorEvidence = providerCallEvidenceOf(streamError);
    logger.error(
      "[evals] streamText returned no new messages this turn; treating as cycle failure"
    );
    acc.capturedSpans.push(...acc.activeTraceCtx.recordedSpans);
    recordPromptEvidence([]);
    sinks?.onTurnFailure?.({
      messages: acc.activePromptInputMessages,
      spans: acc.capturedSpans,
      usage: acc.accumulatedUsage,
      ...(acc.activeCompletedStepCount > 0
        ? { stepIndex: acc.activeCompletedStepCount - 1 }
        : {}),
      iterationError: acc.iterationError ?? "",
    });
    return { kind: "completed" };
  }

  const stepErrorSpan = acc.activeTraceCtx.recordedSpans.find(
    (span) =>
      span.status === "error" &&
      span.category !== "tool" &&
      !(span as { toolCallId?: string }).toolCallId
  );
  if (stepErrorSpan) {
    acc.iterationError = `Local-BYOK step failed mid-turn: ${stepErrorSpan.name}`;
    await settle("error", "provider_error");
    acc.stepErrorSource = modelLayerForErrorSpan(stepErrorSpan);
    // The stream's typed error, when the failed span is the MODEL's: a
    // connection or discovery span says nothing about the provider.
    if (acc.stepErrorSource === "model") {
      acc.stepErrorEvidence = providerCallEvidenceOf(streamError);
    }
    logger.error(
      `[evals] streamText recorded non-tool error span; treating as cycle failure (span=${stepErrorSpan.name} category=${stepErrorSpan.category})`
    );
    acc.capturedSpans.push(...acc.activeTraceCtx.recordedSpans);
    recordPromptEvidence();
    acc.conversationMessages = [
      ...acc.activePromptInputMessages,
      ...promptResponseMessages,
    ];
    sinks?.onTurnFailure?.({
      messages: acc.conversationMessages,
      spans: acc.capturedSpans,
      usage: acc.accumulatedUsage,
      ...(acc.activeCompletedStepCount > 0
        ? { stepIndex: acc.activeCompletedStepCount - 1 }
        : {}),
      iterationError: acc.iterationError ?? "",
    });
    return { kind: "completed" };
  }

  await settle("ok");
  // Settling can wait for the usage writeback; a cancel in that window still
  // cancels the iteration rather than recording the turn.
  if (localIsAborted()) {
    logger.debug(
      "[evals] local-BYOK iteration aborted while settling; skipping record"
    );
    return { kind: "cancelled" };
  }
  recordPromptEvidence();
  acc.capturedSpans.push(...acc.activeTraceCtx.recordedSpans);
  acc.conversationMessages = [
    ...acc.activePromptInputMessages,
    ...promptResponseMessages,
  ];
  sinks?.onTurnSuccess?.({
    messages: acc.conversationMessages,
    spans: acc.capturedSpans,
    usage: acc.accumulatedUsage,
  });

  acc.activeTraceCtx = null;
  acc.activePromptInputMessages = [];
  acc.activePartialResponseMessages = [];
  acc.activeCompletedStepCount = 0;

  return { kind: "completed" };
}

// Expand only for persistence. Grading and subsequent turns keep their original text.
export function localTraceMessages(
  acc: LocalEvalTurnAcc,
  messages = acc.conversationMessages,
): ModelMessage[] {
  const trace = acc.pinnedTrace;
  return trace
    ? messages.flatMap((message) => trace.get(message) ?? [message])
    : messages;
}
