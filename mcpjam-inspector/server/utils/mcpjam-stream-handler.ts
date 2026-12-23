import { journeyScopeCheck, journeyStepFields } from "../services/evals/journey-dispatch.js";
import { inspectorDiscoveryRunMetadata } from "./discovery-run-metadata";
import { reportToolNameRejection } from "./tool-name-rejection.js";
import type { WebTurnEvidenceEvent } from "../services/evals/web-turn-evidence.js";
import type { HeldWebTurn } from "../services/web-clients/run-web-client-turn.js";
import type { WebTurnVideo } from "../services/evals/web-turn-video.js";
import type { WebClientRunContext } from "../services/web-clients/web-client-run.js";
import type { ClaudeEvidence } from "./harness/claude-evidence.js";
import type { TurnAuthorization } from "../services/turn-authorization.js";
import { finishPendingPersist } from "./completed-turn-finalization.js";
import { WIDGET_TOOL_VERBS } from "../services/widget-tool-verbs.js";
import { assertNativeDiscovery } from "./harness/native-discovery.js";
import { resolveAgentLoop, assertAgentLoopResume } from './harness/agent-loop-dispatch.js';
import { inspectorAiRequestHeaders } from "./ai-request-headers.js";
import { AdmissionWaitBudget } from "../services/sessionSimulation/admission-retry.js";
import { withModelStepAdmissionRetry } from "./model-step-admission.js";
import { streamSelectionFields } from "./selection-rail.js";
import type { LiveChatTraceRequestPayloadEntry } from "@/shared/live-chat-trace";
import type { EventAtTurn } from "@/shared/event-at-turn";
import { unwrapToolOutputEnvelope } from "@/shared/tool-output-envelope";
import * as hostedContextCompaction from "./context-compaction/hosted-runtime.js";
import {
  STEP_LIMIT_NOTE,
  SWARM_STEP_LIMIT_NOTE,
  resolveFinalStepInstruction,
  resolveStepLimitNote,
} from "./step-limit-continuation.js";
/**
 * MCPJam Stream Handler
 *
 * Handles the agentic loop for MCPJam-provided models.
 * The LLM lives in Convex (to protect the OpenRouter key),
 * while MCP tools execute locally in this Express server.
 */
import { withPageToolAttributionMetadata } from "./page-tool-call-attribution";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  parseJsonEventStream,
  pruneMessages,
  uiMessageChunkSchema,
  type ToolSet,
} from "ai";
import type {
  UIMessageChunk,
  ReasoningUIPart,
  TextPart,
  ToolCallPart,
  ToolModelMessage,
  AssistantModelMessage,
  ToolResultPart,
} from "ai";
import type { ModelMessage } from "@ai-sdk/provider-utils";
import type { ModelReasoningEffort, ModelSelection } from "@mcpjam/sdk/browser";
import { zodSchema } from "@ai-sdk/provider-utils";
import type {
  MCPClientManager,
  Harness,
  ToolTaskSeamOptions,
} from "@mcpjam/sdk";
import {
  isAiPolicyRecognizedDenialCode,
  orgPolicyRefusalSlug,
  type BackendStreamFailureContext,
} from "./org-policy-stream-refusal.js";
import {
  createToolNameAliases,
  describeAsSlug,
  describeError,
  isNormalizedError,
  readModelOutputImage,
  renameToolNamePart,
  renameToolNamesInMessages,
  type ErrorOrigin,
  type NormalizedError,
} from "@mcpjam/sdk";
import {
  createSystemStreamFailureReporter,
  oncePerTurn,
  type StreamFailureReporter,
} from "./stream-failure-reporter.js";
import {
  mcpServerNamedIn,
  type FailureCapture,
} from "./agent-failure-capture.js";
import type { ModelVisibleMcpToolResults } from "@mcpjam/sdk/host-config/internal";
import type { HarnessApiInputContext } from "./harness/api-turn-mrtr-suspension.js";
import { runHarnessTurn } from "./harness/run-harness-turn.js";
import type { TrustedHarnessSandboxBinding } from "./harness/resolve-sandbox.js";
import type { HarnessCallerSessionCommitPayload } from "./harness/harness-session-state.js";
import { classifyStreamTurnResult, type TurnDispatchState, type TurnResult } from "./turn-result";
import type { InterruptedTurnLease } from "../services/hosted-interrupted-chat-save.js";
import type { ExecutionScope } from "./execution-scope.js";
import {
  httpStatusOrUndefined,
  type InfraFailureEvidence,
} from "./infra-failure-evidence.js";
import type { EffectiveCapabilitySet } from "../services/environments/effective-capabilities.js";
import type { TurnSkills } from "../services/environments/turn-skills.js";
import type { HarnessMcpProxyStrategy } from "./harness/harness-proxy-strategy.js";
import type { HarnessPolicyBlockRecord } from "./harness/harness-proxy-policy-enforcement.js";
import type { BoxSkillsResult } from "./harness/box-skills-writer.js";
import type { ToolPolicySnapshot } from "@mcpjam/sdk/contract";
import type { InsufficientScopeInfo } from "../routes/web/hosted-elicitation.js";
import type { HarnessElicitationHandler } from "./harness/with-harness-elicitation.js";
import type { ScopeStepUpRequiredEvent } from "@/shared/scope-step-up";
import {
  buildFinishChunk,
  emitError,
  emitToolApprovalRequest,
  emitToolInput,
  emitToolOutput,
  emitToolOutputDenied,
  emitToolOutputError,
  safelyInvoke,
} from "./chat-stream-chunks.js";
import { z } from "zod";
import {
  hasUnresolvedToolCalls,
  hasUnresolvedApprovalResponses,
  executeToolCallsFromMessages,
} from "@/shared/http-tool-calls";
import { isMrtrSuspendSignalShape } from "@/shared/mrtr-continuation";
import { AuthChallengeSuspendSignal, ScopeStepUpSuspendSignal, isScopeStepUpSuspendSignal } from "./scope-step-up-continuation.js";
import {
  annotateApprovedCalls,
  hostedResumedCallSink,
  traceResumedCall,
} from "./resumed-call-span.js";
import { pendingApprovalSpan } from "./pending-approval-span.js";
import { emulatedAutoDeniedToolSpan } from "./emulated-approval-trace.js";
import {
  approvalStartedResumedCall,
  approvalWaitsForItsOwnResume,
  runToolCallsUntilPause,
} from "./approved-call-resume.js";
import {
  settleSuspendedHistoryToolCalls,
  type SettleSuspendedToolCall,
} from "./direct-chat-scope-step-up.js";
import {
  spliceMrtrToolResult,
  hasUnresolvedToolCall,
  type MrtrEngineResume,
} from "./mrtr-hosted-chat.js";
import { isClientFulfilledToolName } from "@/shared/client-fulfilled-tools";
import { SYNTHETIC_SESSION_APPROVAL_DENIAL } from "@/shared/tool-approval";
import { PLATFORM_STREAM_PATH } from "@/shared/mcpjam-agent-model";
import {
  DEFAULT_TURN_MAX_STEPS,
  STEP_LIMIT_REFUSAL_MESSAGE,
} from "@/shared/turn-step-budget";
import {
  scrubUnavailableToolHistoryForBackend,
  scrubMcpAppsToolResultsForBackend,
  scrubChatGPTAppsToolResultsForBackend,
} from "./chat-helpers";
import { normalizeModelMessagesForConvex } from "./normalize-model-messages-for-convex";
import { hostedMessagesWithoutEmptyText } from "./empty-text-blocks";
import {
  serializeToolsForConvex,
  type ToolDefinition,
} from "./mcpjam-tool-helpers";
import {
  commitNewlyLoaded,
  earlyToolInputError,
  planDiscoveryStep,
  type ProgressiveToolPlan,
  type ToolDiscoveryState,
} from "@mcpjam/sdk";
import {
  isRejectedToolCallMetadata,
  markRejectedToolCallMetadata,
  mergeMcpToolOriginMetadata,
  mergeMcpToolConnectionMetadata,
  toolConnectionAttribution,
  mergePageToolBindingMetadata,
} from "@/shared/mcp-tool-origin-metadata";
import { isWebmcpPageToolName } from "@/shared/declared-tools";
import { pageToolBindingOf } from "./built-in-tools/page-tools.js";
import {
  createUiChunkProvenanceSigner,
  historyProvenanceContextFor,
  isMarkedUnverifiedCall,
  presentHistoryForModel,
  toolCallLookupFor,
  type HistoryPresentation,
} from "./history-provenance.js";
import {
  claimToolApproval,
  EXPIRED_APPROVAL_RESULT,
  mintToolApprovalId,
  requiresServerVerifiedApproval,
  toolApprovalBindingFor,
  UNAPPROVED_HISTORY_CALL_RESULT,
  UNCONFIRMED_APPROVAL_RESULT,
  UNVERIFIED_APPROVAL_RESULT,
  USED_APPROVAL_RESULT,
  verifyToolApprovalId,
  type ToolApprovalBinding,
} from "./tool-approval-token.js";

export {
  EXPIRED_APPROVAL_RESULT,
  UNAPPROVED_HISTORY_CALL_RESULT,
  UNCONFIRMED_APPROVAL_RESULT,
  UNVERIFIED_APPROVAL_RESULT,
  USED_APPROVAL_RESULT,
};

let warnedLegacyUnsignedApproval = false;

function isModelVisibleImageOutput(value: unknown): boolean {
  const output = unwrapToolOutputEnvelope(value, 4).value;
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return false;
  }
  const record = output as Record<string, unknown>;
  if (record.type !== "content" || !Array.isArray(record.value)) {
    return false;
  }
  return record.value.some((part) => {
    if (!part || typeof part !== "object" || Array.isArray(part)) {
      return false;
    }
    const partRecord = part as Record<string, unknown>;
    if (partRecord.type === "text" && typeof partRecord.text === "string") {
      return (
        partRecord.text.startsWith("[image omitted:") ||
        partRecord.text.startsWith("[resource link omitted:") ||
        partRecord.text.startsWith("[embedded image resource omitted:")
      );
    }
    return readModelOutputImage(partRecord) !== undefined;
  });
}

/**
 * One decision per tool call, for the life of a turn.
 *
 * Keyed by `toolCallId` rather than by tool name because a FUNCTION-form
 * declaration answers per call, from that call's input and messages. This
 * engine asks the same question about the same call more than once — at the
 * emit gate, then again on the unresolved and auto-deny re-scans, which
 * re-walk the whole history — and every one of those must get the answer the
 * first ask got. The AI SDK evaluates once per call; so does this.
 *
 * Promises, not booleans, so two concurrent askers share one evaluation rather
 * than racing into two.
 */
export type ApprovalDecisionCache = Map<string, Promise<boolean>>;

export function createApprovalDecisionCache(): ApprovalDecisionCache {
  return new Map();
}

/**
 * Whether THIS tool call must pause for the user's approval.
 *
 * READS THE TOOL. Every tool a turn advertises carries a `needsApproval`
 * declaration, computed at build time from its family's floor and the host's
 * switch (`shared/tool-approval.ts`), and this gate is one of its readers —
 * the BYOK `streamText` path is the other. There is no second channel: a name
 * set that said "these gate, those don't" was how bash on the user's own
 * machine ran with no pill while `bash.ts` declared `needsApproval: true` two
 * files away.
 *
 * A MISSING declaration is FREE, not "follow the switch". That is the `never`
 * floor spelled as silence, and it is what the AI SDK already means by an
 * absent `needsApproval` — the two readers must agree or a turn strands.
 * Every family that wants the switch says so by declaring `setting`, which is
 * a value, not an omission.
 *
 * A FUNCTION is invoked the way the AI SDK invokes it, `(input, {toolCallId,
 * messages})`, and awaited — see {@link ApprovalDecisionCache} for why exactly
 * once. The whole resolution deliberately mirrors the SDK's
 * `isApprovalNeeded` case for case: absent is free, a boolean is itself, a
 * function is called. The two readers agreeing is not a nicety — the client
 * decides whether to DEFER a client-fulfilled call from one of them and the
 * server decides whether to SEND a pill from the other, and a disagreement
 * strands the turn.
 *
 * EXPORTED as a test seam. `__tests__/tool-approval-matrix.test.ts` pins its
 * contract directly next to the end-to-end rows that drive it through a whole
 * turn — a divergence between the two is the bug the matrix exists to catch.
 * No production caller outside this module.
 */
export function toolCallNeedsApproval(args: {
  name: string;
  input: unknown;
  toolCallId: string;
  tools: ToolSet;
  messages: ModelMessage[];
  decisions: ApprovalDecisionCache;
}): Promise<boolean> {
  const cached = args.decisions.get(args.toolCallId);
  if (cached) return cached;
  const decision = decideToolCallApproval(args);
  args.decisions.set(args.toolCallId, decision);
  return decision;
}

async function decideToolCallApproval(args: {
  name: string;
  input: unknown;
  toolCallId: string;
  tools: ToolSet;
  messages: ModelMessage[];
}): Promise<boolean> {
  const declared = (
    args.tools as Record<string, { needsApproval?: unknown } | undefined>
  )[args.name]?.needsApproval;
  if (declared == null) return false;
  if (typeof declared === "boolean") return declared;
  if (typeof declared !== "function") {
    // Out of contract: the SDK would try to CALL this and throw. Ask rather
    // than run, and say so — a malformed declaration is a bug to fix, not a
    // tool to wave through.
    logger.warn(
      "[mcpjam-stream-handler] tool declared a non-boolean, non-function needsApproval; asking",
      { toolName: args.name, declared: typeof declared },
    );
    return true;
  }
  try {
    const evaluated = await (
      declared as (
        input: unknown,
        options: { toolCallId: string; messages: ModelMessage[] },
      ) => unknown
    )(args.input, {
      toolCallId: args.toolCallId,
      messages: args.messages,
    });
    // Truthiness, as the SDK's caller reads its return.
    return Boolean(evaluated);
  } catch (error) {
    // FAIL CLOSED. A function-form declaration is the shape used where consent
    // is bound to something that had to be fetched, so "we could not work out
    // whether to ask" is never a reason to run it unasked.
    logger.warn("[mcpjam-stream-handler] approval gate threw; asking anyway", {
      toolName: args.name,
      error: error instanceof Error ? error.message : String(error),
    });
    return true;
  }
}
import { logger } from "./logger";
import { getSystemLogger } from "./request-logger";
import {
  applyPrepareAdvertisedTools,
  gateToolsToAdvertisedSubset,
  type PrepareAdvertisedTools,
} from "./advertised-tools";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { normalizeFinishReason } from "@/shared/eval-trace";
import { FAILED_TOOL_EMPTY_STEP } from "@/shared/empty-step";
import {
  describeEmptyStepFailure,
  promptToolOutcome,
  isMcpjamOwnedEmptyStep,
  type EmptyStepFacts,
} from "./empty-step-failure.js";
import { omitCallCost, readCallCostFromFinishChunk } from "./backend-call-cost.js";
import type { LiveChatTraceUsage } from "@/shared/live-chat-trace";
import {
  writePersistReceipt,
  type PersistChatOutcome,
  type PersistedTurnTrace,
} from "./chat-ingestion";
import { StreamTurnDriver } from "./stream-turn-driver.js";
import {
  formatBackendStepSpanId,
  pushAiSdkTrailingErrorSpan,
  pushBackendStepLlmFailureSpans,
  pushBackendStepSuccessSpans,
  pushBackendStepToolFailureSpans,
  wrapBackendToolsForTrace,
} from "../services/evals/eval-trace-capture";
import {
  bindToolTraceContext,
  type ToolTraceContextPlan,
  type TraceparentFor,
} from "../services/trace-context/tool-trace-context.js";
import {
  capRequestPayloadsForPersist,
  cloneTraceValue,
  emitRequestPayload,
  emitTraceSnapshot,
  generateLiveTraceTurnId,
  getPromptIndex,
  getPromptMessageStartIndex,
  readToolServerId,
  setToolSpanMessageRangesFromResults,
  toTraceRecord,
  writeTraceEvent,
} from "./live-chat-trace-stream";
import {
  buildResolvedModelRequestPayload,
  normalizeSystemPromptForProvider,
} from "./model-request-payload";
import { guestIpForwardHeaders, hashGuestSpendIp } from "./guest-spend-ip.js";
import { isAbortError } from "@/shared/abort-errors";
import * as partialTurn from "../services/chat-turn/partial-turn-save.js";
import { serviceCredentialHeaders } from "../services/service-credential.js";

const DEFAULT_MAX_STEPS = DEFAULT_TURN_MAX_STEPS;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const STEP_LOG_THRESHOLD = 20;
const GUEST_IP_HASH_HEADER = "x-mcpjam-guest-ip-hash";

function readLinkedMcpResourceWithManager(
  mcpClientManager: MCPClientManager,
): (params: {
  serverId: string;
  uri: string;
  options?: { abortSignal?: AbortSignal };
}) => Promise<unknown> {
  return ({ serverId, uri, options }) => {
    const requestOptions = options?.abortSignal
      ? { signal: options.abortSignal }
      : undefined;
    return mcpClientManager.readResource(serverId, { uri }, requestOptions);
  };
}
const streamChunkSchema = zodSchema(z.unknown());

const chunkGuardLogger = getSystemLogger("mcpjam-stream-handler");

/**
 * Whether the browser's AI SDK would accept a backend chunk that
 * `processStream` has no case for and would forward verbatim.
 *
 * `uiMessageChunkSchema` comes from the same `ai` the client bundles, so this
 * is the client's own check run one hop earlier — where a failure can be
 * dropped and reported, instead of failing the whole turn with "Type
 * validation failed". That is what happened on 2026-10-05, when the AI SDK 7
 * backend started streaming `{type:"custom"}` and the `default:` branch
 * forwarded it.
 *
 * Only the `default:` branch asks. The explicit cases feed tool execution and
 * the persisted message, so dropping one would silently lose a tool call;
 * field drift there still fails loudly in the browser, which reports it.
 *
 * Reported once per chunk type per stream: a drifted type appears on every
 * step of every turn.
 */
async function clientAcceptsBackendChunk(
  chunk: unknown,
  reported: Set<string>,
): Promise<boolean> {
  // Call the lazy schema's own validate. `safeValidateTypes` from the
  // inspector's `@ai-sdk/provider-utils` cannot accept this schema: the
  // harness pin brings a newer copy whose Schema brand does not overlap.
  const validate = uiMessageChunkSchema().validate;
  if (!validate) return true;
  const result = await validate(chunk);
  if (result.success) return true;

  const record =
    chunk && typeof chunk === "object" && !Array.isArray(chunk)
      ? (chunk as Record<string, unknown>)
      : {};
  const chunkType =
    typeof record.type === "string" ? record.type.slice(0, 64) : typeof chunk;
  if (!reported.has(chunkType)) {
    reported.add(chunkType);
    chunkGuardLogger.event("chat.stream.chunk_rejected", {
      chunkType,
      fields: Object.keys(record).slice(0, 20),
    });
  }
  return false;
}

let warnedMissingAbortSignal = false;
/**
 * Dev-only warning fired once per process when the inbound chat request has
 * no abort signal. Real production traffic on Hono always populates
 * `c.req.raw.signal`; absence here means a runtime/adapter change has
 * regressed cancellation. Silent in prod and tests.
 */
export function warnIfChatAbortSignalMissing(
  signal: AbortSignal | undefined,
  source: string,
): void {
  if (signal || warnedMissingAbortSignal) return;
  warnedMissingAbortSignal = true;
  if (process.env.NODE_ENV === "production") return;
  if (process.env.NODE_ENV === "test") return;
  logger.warn(
    "[mcpjam-stream-handler] inbound chat request has no AbortSignal; " +
      "client disconnect will not cancel the agentic loop",
    { source },
  );
}

/**
 * Event payloads for the chunk-level + step-level callbacks exposed by
 * the chat engine to its callers. Engine consolidation PR 5b-pre
 * (`~/mcpjam-docs/unification.md`) adds these so eval's backend stream
 * runner can wire SSE events from engine signals when PR 5b collapses
 * `streamIterationViaBackend` onto the shared engine. Chat + synthetic
 * pass nothing today and are unaffected.
 *
 * `promptIndex` mirrors `traceTurn.promptIndex` — eval needs it for
 * trace span correlation; chat / synthetic ignore it.
 */
export interface MCPJamToolCallEvent {
  toolCallId: string;
  toolName: string;
  input: unknown;
  stepIndex: number;
  promptIndex: number;
  serverId: string | undefined;
}

export interface MCPJamToolResultEvent {
  toolCallId: string;
  /** May be undefined when the chunk lacks toolName (older Convex versions). */
  toolName: string | undefined;
  output: unknown;
  /**
   * Browser-rendered MCP App eval PR 14: the raw, unscrubbed implementation
   * result the tool's `execute` returned (the `result:` extra
   * `executeToolCallsFromMessages` stamps on the part for UI hydration).
   * `output` above is the LLM-facing view — for MCP App tools that view is
   * scrubbed of `_meta` / `structuredContent`, which the eval runner's widget
   * render hook needs to feed the OpenAI-compat shim with full fidelity.
   * Undefined for tools that don't carry the raw extra (e.g. `toModelOutput`
   * tools, denial results).
   */
  rawResult?: unknown;
  /** `true` when the tool execution returned an error result (vs. an OK output). */
  isError: boolean;
  refusalSpan?: EvalTraceSpan;
  /** Synthetic denial or rejected input for a call known not to have run. */
  notDispatched?: true;
  stepIndex: number;
  promptIndex: number;
  serverId: string | undefined;
}

export interface MCPJamStepFinishEvent {
  stepIndex: number;
  promptIndex: number;
  /**
   * Cumulative usage for this TURN as of step completion (the engine
   * tracks per-turn aggregates, not per-step deltas). Callers compute
   * per-step deltas across successive `onStepFinish` invocations if
   * they need them. Undefined when the engine has no usage signal for
   * this step.
   */
  turnUsage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
  /**
   * **Step SETTLED, not necessarily successful.** `onStepFinish` fires
   * once per `processOneStep` return, regardless of outcome — including
   * the non-OK HTTP / no-body / decode-error branches that emit an
   * `error` UI chunk + failure trace event and return
   * `didEmitFinish: false`. Callers that map this to a higher-level
   * "step succeeded" SSE event (eval's `step_finish`) MUST gate on
   * `settledWithError === false`, OR consume failure events from the
   * UI/trace stream and treat `onStepFinish` as a settle-once
   * notification.
   *
   * Marcelo's PR 5b-pre review caveat: if PR 5b wires this directly to
   * eval `step_finish` SSE, failed backend steps would emit
   * `step_finish` where the pre-collapse runner only emitted error /
   * failure trace. Surfacing the settle state on the event lets the
   * wire-up decide.
   */
  settledWithError: boolean;
  /**
   * PR 5b-followup-2: snapshot of the engine's per-turn spans as of
   * step settlement. The engine accumulates LLM-step + tool spans on
   * `traceTurn.turnSpans` while the agentic loop runs but only
   * surfaces them post-turn via `PersistedTurnTrace.spans`. Eval's
   * mid-turn `step_finish` `trace_snapshot` (Cursor #5b "Step
   * snapshots omit LLM spans") would otherwise show only prior-turn
   * spans + the runner's local tool-instrumentation spans, dropping
   * the active turn's engine-recorded per-step LLM timing. The shape
   * is a SNAPSHOT (defensive copy) — callers may retain it across
   * step boundaries without race risk against the engine's continued
   * mutation of `traceTurn.turnSpans`. Empty array when the engine
   * has no spans yet for this turn (failed first step, etc).
   */
  turnSpans: EvalTraceSpan[];
}

/**
 * PR 5b-followup-2: structured error event fired when the engine
 * catches an error mid-step and routes it through the writer as an
 * `error` UI chunk. Eval's backend stream runner consumes this to
 * surface guardrail detail (e.g. 429 daily-cap "Daily MCPJam model
 * limit reached. Use BYOK or try again tomorrow.") on its `error`
 * SSE event — without the callback, `streamSink: "none"` consumers
 * only see the engine's generic fallback message because the UI
 * chunk goes to the no-op writer.
 *
 * Three fire sites in the engine:
 *  1. Non-OK Convex `/stream` HTTP response in `processOneStep` —
 *     structured fields populated when the body parsed as
 *     `{ code?, error, details? }` (the standard guardrail shape).
 *  2. `processStream` / tool-execution catch in `processOneStep` —
 *     `message` only (decode / tool-throw error).
 *  3. Outer agentic-loop catch in `runChatEngineLoop` — `message`
 *     only (anything else that escaped the per-step handlers).
 */
export interface MCPJamEngineErrorEvent {
  retryAfterMs?: number;
  isRetryable?: boolean;
  /**
   * Why the backend refused, from the body's `refusalReason` — or `reason`,
   * which is what `agent_billing_rejected` sends (`credential_not_allowed`,
   * `model_not_allowed`, …).
   */
  refusalReason?: string;
  /** `agent_turn_limit`'s counter: `burst`, `user`, `steps`. */
  gatedBy?: string;
  /** Whose lane refused a `platform_capacity`: user, organization, platform. */
  scope?: string;
  outstandingHolds?: number;
  /** Structured LimitRefusal v2 payload when the backend returned one. */
  refusal?: Record<string, unknown>;
  /**
   * Human-readable display message. For site (1) when the body
   * parsed structured, this is `"<error> <details>"`; otherwise the
   * raw response text or the Error.message.
   */
  message: string;
  /** Structured error code when the body parsed as a guardrail response. */
  code?: string;
  /** Structured details string when the body parsed as a guardrail response. */
  details?: string;
  /** HTTP status when the error came from a non-OK response (site 1 only). */
  httpStatus?: number;
  /**
   * Raw response body / `Error.message` text — always present for
   * logging / debugging. Callers should prefer `message` for display.
   */
  rawText: string;
  promptIndex: number;
  /** Step index when fired inside `processOneStep`; omitted for site (3). */
  stepIndex?: number;
  /**
   * WHICH LAYER was running when this fired — not what the message says.
   *
   * `"setup"` means the turn died before the model stream began. Both engines
   * catch their own pre-stream preparation in the same block that catches a
   * stream failure — the harness its missing `projectId` / auth bearer /
   * sandbox, this file its trace-payload clone, message scrubbing and tool
   * narrowing — and report both here. A consumer that assumed every engine
   * error was a provider failure would file our own setup bug as the
   * provider's outage.
   *
   * Derived from a flag the emitter already holds — whether the turn handed
   * over to the model — never from reading the message.
   *
   * BOTH in-repo engines now populate it: `runHarnessTurn` from its own
   * `modelInvoked`, and `runChatEngineLoop` from its (this file's two inner
   * emitters are post-response and say `"stream"` outright). It stays
   * optional for emitters outside those two, and a consumer must treat
   * absence as unknown rather than as either answer.
   */
  phase?: "setup" | "stream";
  /**
   * Producer-typed evidence that one of OUR layers failed
   * (`utils/infra-failure-evidence.ts`); absent ⇒ unclassified. Read only by
   * the eval infra-error classifier.
   */
  infra?: InfraFailureEvidence;
  /**
   * Classified form of this failure, including its `origin` — whose fault the
   * turn dying was.
   *
   * The hosted 502 that started this work fires at site (1), which has NO
   * Error object at all: just a non-OK `Response` from our own `/stream`
   * endpoint. `describeError` has nothing to classify there, so site (1)
   * classifies from the HTTP status and body shape instead (see
   * {@link describeBackendStreamFailure}). Sites (2) and (3) hold a real
   * error and go through the normal describer.
   */
  normalized?: NormalizedError;
  /**
   * The origin the turn's failure reporter based its capture decision on
   * (`RouteFailureReport.origin`, promotion included). Absent ⇒ not reported
   * (an aborted turn, or an emitter that does not report), or classified from
   * the message alone (the harness catch): a consumer must treat that as
   * unrecorded.
   */
  reportedOrigin?: ErrorOrigin;
  /**
   * Whether that reporter sent this failure to Sentry
   * (`RouteFailureReport.captured`). Absent ⇒ not reported.
   */
  reportedCaptured?: boolean;
}

/**
 * Classify a non-OK response from MCPJam's own `/stream` backend.
 *
 * There is no error object at this site — the failure IS an HTTP response —
 * so nothing in the describer can reach it. Without this, a hosted 502 on a
 * chat turn produced a raw string and no attribution, which is exactly the
 * failure a user cannot tell apart from their own server dying.
 *
 * The body's guardrail `code` outranks the status, because it is the only
 * direct evidence of ownership on the wire. The backend answers a failure of
 * MCPJam's OWN managed provider credential with the upstream provider's
 * status — `categorizeError` in `convex/stream/routes.ts` returns
 * `{code:"mcpjam_api_error", statusCode:401}` for a revoked Gateway/OpenRouter
 * key and `{code:"mcpjam_rate_limit", statusCode:429}` for MCPJam's quota —
 * so status alone reads a total hosted outage as the user's expired key. See
 * {@link isMcpjamOwnedFailureCode}.
 *
 * Otherwise status drives the verdict:
 *
 * - 401/403 and 429 are the provider walls. With no MCPJam-owned code on the
 *   body they keep the catalog's default `user_config` origin: `/stream`
 *   answers its own auth gate with 401 `auth_required` (sign in) and the spend
 *   precheck with 429 `user_rate_limit`, both genuinely user-owned.
 * - Any other 5xx is OUR backend answering badly, and the origin is set
 *   explicitly rather than taken from the slug. `internal/unknown` is
 *   `ambiguous` by design — it is where unrecognized failures from arbitrary
 *   user servers land — but this call site knows something the slug cannot:
 *   the hop was to MCPJam's own Convex deployment. That is precisely the
 *   "callers that know the failure happened on an internal boundary escalate
 *   it themselves" case the catalog documents.
 */
/**
 * Backend refusal code for the free-allowance model gate (convex
 * `stream/routes.ts`, `lib/llmCallShell.ts`, harness lease starts): the free
 * daily bucket cannot buy frontier-priced models. Arrives as HTTP 403.
 */
const FREE_TIER_MODEL_RESTRICTED_CODE = "free_tier_model_restricted";

/**
 * Backend code (convex `stream/routes.ts` `categorizeError`) for a 401/403
 * whose upstream detail is the hosted gateway's provider-allowlist refusal:
 * the model's provider is not enabled on MCPJam's gateway. Read by status it
 * would become `provider/auth_error` and tell the user to fix their API key,
 * which was never involved; retrying cannot help either.
 */
export const PROVIDER_NOT_ALLOWLISTED_CODE = "provider_not_allowlisted";

/**
 * Backend refusal code (convex `stream/routes.ts` `categorizeError`): the
 * provider failed and the request's model selection forbids the OpenRouter
 * fallback (`fallback.provider === "none"`, the eval/swarm/judge default). It
 * keeps the provider's status and retryability, so read by status alone a 401
 * would become "the provider rejected your key" and a 502 an MCPJam outage —
 * neither is the fix. Its own slug says what happened and never pages.
 */
const FALLBACK_PROHIBITED_CODE = "fallback_prohibited";

/**
 * Backend refusal code (convex `stream/routes.ts`): MCPJam retired the model
 * the request names. Arrives as HTTP 400.
 */
const MODEL_RETIRED_CODE = "model_retired";

/**
 * Backend refusal code (convex `lib/modelResolution.ts`, `stream/routes.ts`
 * `categorizeError`): the request needs a zero-retention, no-training endpoint
 * and the model has none, or its provider refused those flags. Arrives as
 * HTTP 422.
 */
const NO_ZDR_ENDPOINT_CODE = "policy_no_zdr_endpoint";

/**
 * Backend refusal code (convex `lib/contextLengthError.ts`): the provider
 * refused a chat too long for the model's context window. Arrives as 400.
 */
const CONTEXT_LENGTH_EXCEEDED_CODE = "context_length_exceeded";

/**
 * Backend refusal code (convex `stream/orgRoutes.ts`): the organization's own
 * provider connection does not serve this model (OpenRouter's selected models,
 * Azure's deployments). Arrives as HTTP 400.
 */
const ORG_MODEL_NOT_ALLOWED_CODE = "model_not_allowed";

/**
 * Backend refusal code (convex `stream/routes.ts`, `lib/llmCallShell.ts`): a
 * guest's request is over the guest input-token cap. Arrives as HTTP 413.
 */
const GUEST_INPUT_TOO_LARGE_CODE = "guest_input_too_large";

export function describeBackendStreamFailure(
  status: number | undefined,
  rawText: string,
  code?: string,
  context?: BackendStreamFailureContext,
): NormalizedError {
  const detail = new Error(
    status !== undefined ? `HTTP ${status}: ${rawText}` : rawText,
  );

  // The organization's AI-key policy refused the request. Before every status
  // rule below: see {@link orgPolicyRefusalSlug}.
  const orgPolicySlug = orgPolicyRefusalSlug(code, context);
  if (orgPolicySlug) return describeAsSlug(orgPolicySlug, detail);

  // Before the status branches: a body that names MCPJam settles ownership no
  // matter which upstream status was mirrored onto it. The slug still comes
  // from the status so the user-facing copy stays accurate ("the provider
  // rejected the key" IS what happened — it was just our key).
  if (code === "platform_free_budget_exhausted")
    return describeAsSlug("provider/mcpjam_platform_budget", detail);
  if (code === "account_suspended")
    return describeAsSlug("account/suspended", detail);
  // Ask MCPJam's refusals. Read by status alone these would be badly wrong in
  // both directions: the 429s would become `provider/quota` (somebody else's
  // rate limit) and the 403 `provider/auth_error` ("the provider rejected the
  // key"), when what actually happened is MCPJam's own budget, MCPJam's own
  // turn cap, and MCPJam's own attestation. The platform-budget slug already
  // carries the right copy and a `user_config` origin, so none of them pages.
  if (isAgentRefusalCode(code)) {
    return describeAsSlug("provider/mcpjam_platform_budget", detail);
  }
  // Before the owned-code rule, which would keep the status slug and its
  // "update your API key" advice. The catalog origin is already `mcpjam`.
  if (code === PROVIDER_NOT_ALLOWLISTED_CODE)
    return describeAsSlug("provider/not_allowlisted", detail);
  if (code === FALLBACK_PROHIBITED_CODE)
    return describeAsSlug("provider/fallback_prohibited", detail);
  if (code === CONTEXT_LENGTH_EXCEEDED_CODE)
    return describeAsSlug("provider/context_length_exceeded", detail);
  if (isMcpjamOwnedFailureCode(code)) {
    return { ...backendFailureSlug(status, detail), origin: "mcpjam" };
  }

  // A 403 carrying the free-allowance code is an account-state refusal, not a
  // credential wall: read by status alone it would become `provider/auth_error`
  // ("the provider rejected the key"), which is not what happened. The
  // allowance slug's copy ("top up or upgrade") is the actual fix, and its
  // catalog origin is `user_config`, so nothing here pages.
  if (code === FREE_TIER_MODEL_RESTRICTED_CODE) {
    return describeAsSlug("provider/mcpjam_limit", detail);
  }

  // A 400 that refuses the user's own model choice: the model is retired, or
  // the organization's provider does not allow it. Read by status alone it is
  // `internal/unknown`, which the internal hop promotes to an MCPJam page. Both
  // slugs are `user_config`, so neither pages.
  if (code === MODEL_RETIRED_CODE)
    return describeAsSlug("provider/model_retired", detail);
  if (code === ORG_MODEL_NOT_ALLOWED_CODE)
    return describeAsSlug("org/model_not_allowed", detail);
  // Same trap at 413: `USER_OWNED_DENIAL_CODES` lists this code, but that set
  // only exempts a 200, so the 413 reached `internal/unknown` and paged.
  if (code === GUEST_INPUT_TOO_LARGE_CODE)
    return describeAsSlug("account/guest_input_too_large", detail);
  // And at 422: the model has no provider that meets the privacy rule, so
  // choosing another model is the fix.
  if (code === NO_ZDR_ENDPOINT_CODE)
    return describeAsSlug("provider/no_zdr_endpoint", detail);

  if (status !== undefined && status >= 500) {
    return { ...backendFailureSlug(status, detail), origin: "mcpjam" };
  }

  return backendFailureSlug(status, detail);
}

/**
 * Classify a mid-stream `{type:"error"}` chunk from MCPJam's own `/stream`
 * backend — the failure delivered as a stream PART, after the headers already
 * said 200.
 *
 * Same code rule as {@link describeBackendStreamFailure}, and deliberately
 * NOT the same status rule. There the status is our own backend's response
 * status, so a 5xx is our outage. Here it is the field the backend copied off
 * the UPSTREAM provider's error (`categorizeError`'s `statusCode`), so an
 * Anthropic 503 arrives as `statusCode: 503` — reading that as "our backend
 * answered 5xx" would page us for someone else's overloaded model. Identical
 * number, opposite meaning; only the delivery path distinguishes them.
 *
 * So the code is the ONLY thing that can assert MCPJam ownership here. Without
 * one the catalog's own verdict stands — which for an unrecognized provider
 * failure is `ambiguous`: visible, measured, never paging.
 */
export function describeStreamErrorChunkFailure(
  status: number | undefined,
  rawText: string,
  code?: string,
  context?: BackendStreamFailureContext,
): NormalizedError {
  const detail = new Error(
    status !== undefined ? `HTTP ${status}: ${rawText}` : rawText,
  );

  // A mid-stream policy refusal (the org's provider rejecting its key, or
  // throttling) carries the UPSTREAM status, which read alone would blame the
  // user's key or page us. Its code settles it.
  const orgPolicySlug = orgPolicyRefusalSlug(code, context);
  if (orgPolicySlug) return describeAsSlug(orgPolicySlug, detail);

  if (code === "platform_free_budget_exhausted")
    return describeAsSlug("provider/mcpjam_platform_budget", detail);
  if (code === "account_suspended")
    return describeAsSlug("account/suspended", detail);
  if (isAgentRefusalCode(code)) {
    return describeAsSlug("provider/mcpjam_platform_budget", detail);
  }
  // Before the owned-code rule, which would keep the status slug and its
  // "update your API key" advice. The catalog origin is already `mcpjam`.
  if (code === PROVIDER_NOT_ALLOWLISTED_CODE)
    return describeAsSlug("provider/not_allowlisted", detail);
  if (code === FALLBACK_PROHIBITED_CODE)
    return describeAsSlug("provider/fallback_prohibited", detail);
  // The provider refused the privacy flags after the 200. Read by status alone
  // the 422 is `internal/unknown`; the fix is the same as on the HTTP path.
  if (code === NO_ZDR_ENDPOINT_CODE)
    return describeAsSlug("provider/no_zdr_endpoint", detail);
  if (code === CONTEXT_LENGTH_EXCEEDED_CODE)
    return describeAsSlug("provider/context_length_exceeded", detail);
  if (isMcpjamOwnedFailureCode(code)) {
    return { ...backendFailureSlug(status, detail), origin: "mcpjam" };
  }

  return backendFailureSlug(status, detail);
}

/** Status → slug, carrying the catalog's own origin. Shared by both paths. */
function backendFailureSlug(
  status: number | undefined,
  detail: Error,
): NormalizedError {
  if (status === 401 || status === 403) {
    return describeAsSlug("provider/auth_error", detail);
  }
  if (status === 429) {
    return describeAsSlug("provider/quota", detail);
  }
  return describeAsSlug("internal/unknown", detail);
}

/**
 * A tool-set change, as a mid-turn refresher describes it.
 *
 * ADD and RETIRE rather than "here is the new set", because the two are not
 * symmetric. An added tool must arrive with its approval classification or it
 * would execute ungated; a retired one must NOT simply vanish, because the
 * model may already have decided to call it — an absent tool of any name
 * throws "Tool not found" and the model has nothing to recover from. So a
 * retired tool stays callable and answers with a sentence saying the page
 * moved on, and only its DEFINITION is withdrawn.
 */
export interface ToolRefresh {
  /** Tools to advertise from the next step. */
  add?: ToolSet;
  /**
   * Names whose definitions are withdrawn. Their entries stay in `tools` as
   * tombstones so a call already in flight gets a recoverable answer.
   */
  retire?: readonly string[];
  /**
   * The tombstones themselves, installed into `tools` WITHOUT being advertised.
   *
   * A retired name keeps whatever entry it had if none is supplied here, which
   * is the honest fallback rather than the intended one: the old entry still
   * answers, but with the daemon's `stale_binding` refusal instead of a
   * sentence saying the page moved on.
   */
  tombstones?: ToolSet;
}

/**
 * Apply one refresh to the live tool set and definitions. Every added tool
 * carries its own `needsApproval`, which is the one channel the engine reads.
 *
 * Identity is preserved when nothing changed: an unchanged `toolDefs` array is
 * what lets the per-step request stay byte-identical, which matters because
 * every provider keys its prompt cache on the serialized tools.
 */
function applyToolRefresh(
  refresh: ToolRefresh,
  io: {
    tools: ToolSet;
    setToolDefs: (defs: ToolDefinition[]) => void;
    currentToolDefs: () => ToolDefinition[];
  },
): void {
  const added = Object.entries(refresh.add ?? {});
  const retired = refresh.retire ?? [];
  if (added.length === 0 && retired.length === 0) return;

  for (const [name, definition] of added) io.tools[name] = definition;
  // Tombstones are installed but never advertised, so a call the model had
  // already decided on lands somewhere that can explain itself.
  for (const [name, definition] of Object.entries(refresh.tombstones ?? {})) {
    io.tools[name] = definition;
  }

  const retiredSet = new Set(retired);
  const kept = io.currentToolDefs().filter(
    (def) =>
      !retiredSet.has(def.name) &&
      // `hasOwn`, not `in`: a page tool called `constructor` or `toString`
      // must not be mistaken for one the refresh re-added.
      !Object.hasOwn(refresh.add ?? {}, def.name),
  );
  const addedDefs = serializeToolsForConvex(
    Object.fromEntries(added) as ToolSet,
  );
  io.setToolDefs([...kept, ...addedDefs]);
}

export interface MCPJamHandlerOptions
  extends hostedContextCompaction.HostedContextCompactionOptions {
  turnAuthorization?: TurnAuthorization;
  claudeEvidence?: ClaudeEvidence;
  /**
   * The route's stage timing. A harness turn adds its stages and first text,
   * and sends its closing event to the timing's `harnessTurnEvent` sink.
   */
  turnTiming?: import("./turn-timing.js").TurnTiming;
  harnessStartupRequestId?: string;
  /** Effective saved App declaration, qualified by the caller's installed handlers. */
  harnessHostCapabilities?: import("@/shared/harness-host-capabilities").HarnessHostCapabilityQualification;
  /** Durable callers must finish this write before the next external effect. */
  durableCheckpoint?: (state: {
    phase: "model" | "tools" | "ready" | "complete";
    messages: ModelMessage[];
    step: number;
  }) => Promise<void>;
  yieldAfterStep?: boolean;
  messages: ModelMessage[];
  modelId: string;
  /**
   * Logical provider for span metadata (OTel `gen_ai.provider.name`, e.g.
   * "anthropic"). Threaded from the caller's model config — never derived from
   * `modelId`. Optional: when omitted, llm/step spans simply lack `provider`.
   */
  provider?: string;
  systemPrompt: string;
  /**
   * The selected servers' instructions, as `prepareChatV2` built them. A
   * harness turn adds them to its instructions where MCPJam's MCP client
   * serves its tools; MCPJam's own engine already has them in `systemPrompt`.
   */
  serverInstructions?: string;
  temperature?: number;
  /**
   * The reasoning effort this turn asked for. Read by `runHarnessTurn`, which
   * refuses an effort its adapter has not verified (refuse, never drop). On the
   * hosted rails (`/stream`, `/stream/org`) it is sent as the top-level
   * `reasoningEffort` body field, which the backend prefers over a forwarded
   * selection's saved effort.
   */
  reasoningEffort?: ModelReasoningEffort;
  /**
   * The turn's saved selection, forwarded on every hosted step and read by
   * `runHarnessTurn`: an org selection runs the harness on the organization's own
   * provider key (its canonical id is the turn's model, its connection is
   * what the lease is minted for). Absent ⇒ the hosted path, unchanged.
   */
  modelSelection?: ModelSelection;
  modelSelectionOrigin?: "backfill";
  tools: ToolSet;
  /**
   * MCPJam's own server-executed built-in tools (e.g. web_search) as a subset
   * of `tools`. The emulated engine reads them from `tools`; the harness path
   * needs them SEPARATELY because the harness's MCP-server tools arrive via
   * `.mcp.json` — only these host-executed tools are forwarded to
   * `HarnessAgent({ tools })`, where the runtime calls them and the agent runs
   * their `execute()` back on this server. Excludes appTools (no execute —
   * browser-fulfilled) and skills (the harness has its own).
   */
  builtInTools?: ToolSet;
  /**
   * The host's configured computer working directory (`hostConfig.computer
   * .workdir`), COMP-16. Single source of truth for WHERE commands run on the
   * box: the chat `bash` tool already reads it via `builtInTools`; the harness
   * path needs it separately here to root its Shell under the same directory
   * (the harness framework then nests a per-session `<workdir>/claude-code-<id>`
   * subdir). Absent ⇒ the box default (`/home/user`). Confined server-side.
   */
  computerWorkdir?: string;
  /**
   * A disposable box the CALLER already provisioned for this session, which the
   * harness runs on INSTEAD of reserving the acting user's personal computer
   * (B-isolation phase 6). Set by the swarm runner per attempt; absent for
   * playground/chat/evals, which keep the personal path byte for byte.
   *
   * TRUSTED, and out-of-band on purpose. It travels on the handler options —
   * never on a host config or a run snapshot — exactly like `ctx.sandboxBinding`
   * does for the `bash` tool, so the only thing that can produce one is an
   * in-process caller that just booted the box. A widened host-config union
   * would be forgeable from a member-readable snapshot.
   *
   * HARNESS-ONLY. The emulated engine's built-in tools bind through
   * `resolveHostTools`/`ctx.sandboxBinding`; this is the harness's equivalent,
   * because `runHarnessTurn` does not go through the tool resolver at all.
   */
  harnessApiApproval?: {
    turnId: string; executionOwnerToken: string; hostConfigId: string; resumeRequestJson: string; resuming: boolean;
  };
  harnessApiInput?: HarnessApiInputContext;
  harnessApiInputResume?: {
    turnId: string;
    executionOwnerToken: string;
    serverId: string;
    toolCallId: string;
    toolName: string;
    input: unknown;
    result: unknown;
  };
  harnessSandboxBinding?: TrustedHarnessSandboxBinding;
  /**
   * Run this harness turn on the USER'S OWN MACHINE rather than in a cloud
   * computer.
   *
   * Opaque ids only, and every one of them is RE-DERIVED or re-verified by
   * `resolveLocalHarnessAvailability` before anything runs: the machine id
   * against this installation's own, the runtime id against the digest of what
   * is actually on disk, the workspace against its registered canonical path,
   * and the whole set against the consent grant. The caller states which target
   * it means; it does not state what that target may do.
   *
   * `grantToken` is the plaintext consent capability, read from the
   * `x-mcpjam-local-harness-grant` HEADER and never from the body — a body
   * field would enter persisted transcripts. It is never stored, never logged,
   * and never leaves this process.
   *
   * Absent ⇒ the hosted path, byte for byte as before this existed.
   */
  harnessExecutionTarget?: {
    kind: "local-native";
    workspaceGrantId: string;
    runtimeId: string;
    machineId: string;
    permissionProfile: "read-only" | "workspace-edits" | "unrestricted";
    policyVersion: string;
    grantToken: string;
    /** The acting user, resolved by the ROUTE from the verified bearer — never
     *  from the request body. Consent binds to a user, so a user the caller
     *  names is a user the caller chose. */
    actingUserId: string;
    /** Server scheduler-owned session identity; never parsed from renderer input. */
    localSessionId?: string;
    targetId?: string;
    sessionIdx?: number;
  };
  authHeader?: string;
  /** Web clients: the eval run's owner and frozen accounts (`webClientRunOfEvalRun`). */
  webClientRun?: WebClientRunContext;
  scenarioId?: string;
  accessVersion?: number;
  projectId?: string;
  chatSessionId?: string;
  sourceType?: string;
  hostStyle?: string;
  /**
   * Swarm (journey-execution) continuity identity. When `sourceType === "swarm"`
   * these key the harness `swarm-chat` owner lane (`journeyRunId` + `hostId` +
   * `chatSessionId`) so a multi-turn swarm harness session resumes only its own
   * runtime sidecar and never collides with a Direct/Scenario lane. Set by the
   * swarm runner; absent for every other surface. See
   * `mcpjam-backend/convex/harnessSessions.ts` (`swarm-chat` owner).
   */
  journeyRunId?: string;
  hostId?: string;
  /**
   * The turn's skill plan, which a harness turn carries out: what its box
   * writer plans from, its supporting files, its captured MCP-server skills
   * and whether its servers' own skills may be offered. A turn with no plan
   * leaves the box as it is.
   */
  skillPlan?: TurnSkills;
  /**
   * The turn's resolved `EffectiveCapabilitySet` (INS-3), harness side (INS-7).
   * Set for an environment turn; it carries the plugins' server origins and the
   * pinned plugin VERSIONS, which fold into the harness runtime fingerprint so a
   * plugin change invalidates an incompatible resumed sandbox. The turn's skills
   * and their supporting files come from `skillPlan`.
   *
   * Delivery input only. Nothing derived from it is persisted as a pin: every
   * launch re-resolves the environment, so a recorded version is provenance.
   */
  effectiveCapabilities?: EffectiveCapabilitySet;
  /**
   * The Project Environment this turn resolved — the GRANT BOUNDARY for project
   * secrets, and the ONLY thing the harness turn needs to fetch them.
   *
   * An id, never a resolved spec carrying values: the resolved-environment
   * types are read by previews, logs and telemetry, and a credential on one of
   * them would be a credential in all three. The harness turn calls Convex with
   * the end user's own bearer, so the backend — not this process — decides
   * which of this environment's secrets that user's session receives.
   *
   * Absent ⇒ no grant. Normal, not a failure.
   */
  environmentId?: string;
  /**
   * Why {@link environmentId} is absent on a turn whose run DOES have one.
   *
   * Absent `environmentId` normally means "no environment, therefore no grant",
   * and the harness refusal says exactly that. On EVAL REPLAY it would be a
   * lie: the replay run inherits the source run's `configSnapshot.environmentRef`
   * verbatim, so the box may genuinely carry a brokered transform — but no
   * public backend read projects that ref back out, so this process cannot name
   * the environment or check its selection.
   *
   * Set by such a caller to make the refusal honest. It changes no decision:
   * an environment we cannot name is one whose grant we cannot verify, and the
   * turn is refused either way. Only the copy differs, and only so a reader is
   * not told to fix a selection that may already be correct.
   */
  environmentUnresolvedReason?: string;
  /**
   * This turn's MATERIALIZED project secrets, already resolved by the caller.
   *
   * THE ONLY SOURCE. The harness turn does not fetch secrets for itself, and
   * that is deliberate: delivering a value into the box and scrubbing it out of
   * the transcript are two uses of one list, and only the caller — which builds
   * the persist callback — can wire the second. A turn that fetched its own
   * would put the value in the box and then persist it verbatim.
   *
   * Absent ⇒ this turn delivers no materialized secrets. Fail-closed, and the
   * state every caller that has not wired them is in.
   */
  runtimeSecrets?: { name: string; value: string }[];
  /**
   * The secrets fetch FAILED — distinct from "this turn has none", and handled
   * differently: it forks the harness session rather than resuming one that may
   * still hold values this turn cannot enumerate or scrub.
   */
  secretsUnavailable?: boolean;
  /**
   * Fired when this turn's materialized secrets actually reach an execution
   * surface — a bash command that carries them, or a started harness session
   * holding them. Used to stamp delivery honestly; see `sandbox-bash`.
   */
  onSecretEnvDelivered?: () => void;
  /**
   * Phase 3 execution scope from the server-resolved runtime config (scenario OR
   * host-by-id). Threaded into the harness path (sandbox reserve, runtime skills,
   * broker start, session-state, ingest commit) so the backend re-resolves live
   * access + per-swarm host-funded caps. Absent ⇒ legacy member path.
   */
  executionScope?: ExecutionScope;
  /**
   * The actor is a NON-MEMBER participant of the scenario this `swarm` scope
   * names (the runtime config's advisory `accessKind`). Copy only: a refusal
   * they see never names the study's credits, budget, organization or
   * environment (`participantSafeStudyError`). Members keep the detail.
   */
  scenarioParticipant?: boolean;
  mcpClientManager: MCPClientManager;
  selectedServers?: string[];
  unavailableServerIds?: readonly string[];
  /** Real agent harness for this turn (absent ⇒ MCPJam's emulated engine).
   *  When "claude-code", handleMCPJamFreeChatModel routes to runHarnessTurn. */
  harness?: Harness;
  agentLoop?: Harness;
  harnessTurnContext?: string;
  harnessUnavailableAppTools?: boolean;
  harnessAppTools?: import("@/shared/chat-v2").AppToolSnapshotEntry[];
  /** Which MCP-proxy plane the harness uses to route its MCP through MCPJam —
   *  set by the CALLER ROUTE (local `/api/mcp/*` vs hosted `/api/web/*`), not a
   *  global env. Absent ⇒ harness runs without proxied MCP. See
   *  `harness-proxy-strategy.ts`. */
  harnessMcpProxy?: HarnessMcpProxyStrategy;
  firstPersonaMessage?: () => Promise<string>;
  harnessServerNames?: Record<string, string>;
  harnessDeadlineAt?: number;
  /**
   * Resolved `toolPolicy` decisions per selected server id, computed at launch
   * from the annotation cache. Present ⇒ each policied server's `.mcp.json`
   * entry carries a SEALED proxy token, and the hosted harness-MCP route
   * enforces the snapshot on `tools/call` (the in-sandbox calls never pass
   * through an in-process tool map, so the proxy is the only chokepoint).
   * Absent ⇒ today's unpoliced bare-token path, byte-identical.
   */
  harnessToolPolicy?: Record<string, ToolPolicySnapshot>;
  toolCallTimeoutForServer?: import("@/shared/eval-tool-call-timeout").ToolCallTimeoutForServer;
  /**
   * HOST-EXECUTED harness delivery only (Codex): the same per-call executor an
   * emulated Playground turn wraps its MCP tools with (OpenAI plugin forms on
   * the composer card, owned model Apps). It runs innermost, after the tool
   * policy gate and the harness's own approval, exactly where the emulated
   * engine's wrapper sits. Absent ⇒ the projected tools are unchanged.
   */
  hostToolExecutor?: import("./model-tool-executor.js").ModelToolExecutor;
  /**
   * The eval ITERATION this harness turn is executing, when there is one.
   *
   * Present ⇒ the turn mints proxy tokens carrying an authorized iteration
   * claim and puts its turn id on each `.mcp.json` entry, which is what lets
   * the proxy record firsthand tool-call evidence. Absent ⇒ playground
   * traffic, a quick run, or any turn with no run to attach evidence to — all
   * of which mint and execute exactly as they did before evidence existed.
   *
   * An explicit typed field rather than a metadata bag: what it selects is a
   * durable, purgeable record keyed on this id, and a caller that misspells a
   * bag key should get a compile error, not a run that silently records
   * nothing.
   */
  evalIterationId?: string;
  /** Send `traceparent` on this turn's MCP tool calls. Absent: none sent. */
  toolTraceContext?: ToolTraceContextPlan;
  evalExecutionAttemptId?: string;
  evalRunId?: string;
  evalHostConfigId?: string;
  /** Follow-up Eval prompts must restore their committed native checkpoint. */
  evalRequireResume?: boolean;
  /**
   * Sink for the evidence decision the MINT reported for that iteration.
   *
   * The mint is the first place the run's FROZEN decision is visible to the
   * turn, so this hands it back to the driver — which needs it to decide
   * whether to read evidence at all, and whether to grade from it. It is a
   * report, never a request: the runner cannot turn capture on with it.
   */
  onHarnessEvidenceDecision?: (decision: {
    captureEnabled: boolean;
    gradingSource: "narration" | "evidence";
    turnId: string;
  }) => void;
  /**
   * An eval's web client turn hands back its pictures of the vendor's page.
   * Set only by the eval driver; a turn without it captures nothing.
   */
  onWebTurnEvidence?: (event: WebTurnEvidenceEvent) => void;
  /**
   * A web client eval turn's still-open page, for the case's steps on the
   * vendor's App. Whoever receives it releases it.
   */
  onWebTurnHeld?: (held: HeldWebTurn & { promptIndex: number }) => void;
  /** A web client eval turn's video of the vendor's window, or why there is none. */
  onWebTurnVideo?: (video: WebTurnVideo) => void;
  /**
   * Sink for the calls the proxy refused, reported on THIS replica off the
   * results the harness streams back. The eval driver hands them to
   * `finalize-iteration` as the same policy blocks the in-process gate yields.
   */
  onHarnessPolicyBlocks?: (blocks: HarnessPolicyBlockRecord[]) => void;
  /**
   * What the box writer did with a harness turn's skills, once per turn: after
   * its session is up, or when the turn stops before that.
   */
  onBoxSkillsWritten?: (result: BoxSkillsResult) => void;
  /**
   * The host's approval switch for this turn.
   *
   * NOT read by the emulated loop at all. Every tool in `tools` already
   * carries the declaration this switch produced (`shared/tool-approval.ts`),
   * and the gate reads that. It survives as an option because
   * `handleMCPJamFreeChatModel` also dispatches the HARNESS engine, which
   * builds its own MCP tool set rather than consuming `tools` and so needs the
   * host's intent directly.
   */
  requireToolApproval?: boolean;
  requireNativeToolDiscovery?: boolean;
  /**
   * Host/client policy for eligible MCP tool-result content/resources.
   * Controls only model-facing tool output; raw results remain available to
   * UI/debug history.
   */
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  /**
   * Host-level switch for SEP-1865 `_meta.ui.visibility` filtering — the same
   * field `prepareChatV2` takes. `undefined`/`true` filter (spec default); only
   * an explicit `false` opts out.
   *
   * Read ONLY by the HARNESS engine, which builds its own MCP tool set
   * (`projectSelectedMcpServersAsHostTools`) instead of consuming the one
   * `prepareChatV2` prepared. The emulated engine is handed `tools` already
   * built, so it neither needs nor reads this.
   */
  respectToolVisibility?: boolean;
  /**
   * Resolved task-seam options, or absent for "tasks off". Same field and same
   * rule as `PrepareChatV2Options.tasks`: the MODE is resolved by the CALLER
   * (each surface is its own row in the policy matrix), never here.
   *
   * Read ONLY by the HARNESS engine, and for the same reason as
   * `respectToolVisibility` — the emulated engine's seam already rode in
   * through `prepareChatV2`. Absent keeps a harness turn on the pre-existing
   * no-`_meta` path, byte-for-byte.
   */
  tasks?: ToolTaskSeamOptions;
  /**
   * Approval-pause policy. `"prompt"` (default) is the real-chat path:
   * approval-required tool calls pause the loop until the user answers
   * via the next round-trip. `"auto-deny"` is the synthetic-session
   * path: each approval-required tool call resolves with an
   * `SYNTHETIC_SESSION_APPROVAL_DENIAL` error result and the loop
   * continues so the model can adapt. Real chat call sites pass
   * `"prompt"` (or omit the option); the synthetic-session runner
   * passes `"auto-deny"`.
   */
  approvalMode?: "prompt" | "auto-deny";
  /**
   * `messages` came from the REQUEST BODY rather than from state the server
   * holds (MJ-008).
   *
   * When true, a tool call already in that history with no result is a
   * CLAIM, and it runs only if a verified server-issued approval covers it;
   * any other such call is answered with {@link UNAPPROVED_HISTORY_CALL_RESULT}
   * before the first model step. Browser-facing chat routes set it. Omitted ⇒
   * the history is the server's own (durable agent jobs, eval and swarm
   * runners), whose unresolved calls keep running as before.
   */
  clientSuppliedHistory?: boolean;
  /**
   * Who and where this turn's approvals are bound to. Defaults to the bearer's
   * subject + `projectId` + `chatSessionId`, which is right for every caller
   * today; the override exists for tests.
   */
  approvalBinding?: ToolApprovalBinding;
  /**
   * Present the history to the model as `history-provenance.ts` describes
   * (MJ-009): tool results fenced, content the server could not verify left
   * out. Applied to what each step SENDS; the history itself, and so the
   * persisted transcript, is unchanged. Browser-facing chat sets it.
   */
  historyPresentation?: HistoryPresentation;
  /**
   * Hosted MRTR (§12.5, PR5) resume descriptor. Present only on a fresh request
   * that resumes a suspended tool call: the engine drives one retry leg BEFORE
   * the first model call, splices the driven result into the identified
   * tool-call slot, and resumes the loop — or pauses again on a further round /
   * a terminal (indeterminate / cancelled / expired) outcome. Emulated engine
   * only; the harness path never suspends through this manager.
   */
  mrtrResume?: MrtrEngineResume;
  /** SEP-2350 resume descriptor; driven before the first model step. */
  scopeStepUpResume?: MrtrEngineResume;
  /**
   * History settlement for mid-session sign-in. A call that a sign-in
   * suspended can come back unresolved because the user sent another message
   * instead of signing in; this answers it with the reason-aware text before
   * the first model step, on every engine path and whether or not the history
   * is client-supplied. Skipped on a resume, like the approval settlement.
   */
  settleSuspendedHistoryToolCall?: SettleSuspendedToolCall;
  /**
   * Creates a continuation for an exact harness-proxied tools/call. The
   * harness supplies its model-visible toolCallId after correlating the proxy
   * request with the streamed tool-input part.
   */
  createHarnessScopeStepUpContinuation?: (input: {
    info: InsufficientScopeInfo & { toolCallId: string };
    toolName: string;
    toolInput: unknown;
  }) => ScopeStepUpRequiredEvent | Promise<ScopeStepUpRequiredEvent>;
  managedScopeStepUp?: boolean;
  /**
   * Persist tap. May return the ingest's outcome so the engine can stream a
   * `data-persist-receipt` before the stream closes — the client then KNOWS
   * whether its turn was saved instead of inferring it from a version poll.
   * Callers that persist headlessly (or not at all) keep returning void.
   */
  onConversationComplete?: (
    fullHistory: ModelMessage[],
    turnTrace: PersistedTurnTrace,
    // §3: present only for chat-backed harness turns — the resume-state commit
    // to apply atomically with the transcript via /ingest-chat.
    harnessSessionCommit?: HarnessCallerSessionCommitPayload,
    turnResult?: TurnResult,
    interruptedLease?: InterruptedTurnLease,
  ) => Promise<void | PersistChatOutcome> | void | PersistChatOutcome;
  onInterruptedSaveSkipped?: (requestId: string) => Promise<void> | void;
  /** Chat screen only: saves a stopped or failed turn's trace alone. */
  onPartialTurn?: partialTurn.OnPartialTurn;
  onStreamComplete?: (turnResult?: TurnResult) => Promise<void> | void;
  /** Starts log delivery only after the harness's MCP route and owner scopes are fixed. */
  onHarnessMcpReady?: (scopeIds?: Record<string, string>) => void;
  onHarnessElicitation?: HarnessElicitationHandler;
  harnessOwnedInput?: boolean;
  playgroundProxyForms?: boolean;
  harnessOwnedTasks?: boolean;
  onStreamWriterReady?: (writer: {
    write: (chunk: UIMessageChunk) => void;
  }) => void;
  /** The MCP event that started this turn, echoed on `turn_start` by both engines. */
  eventAtTurn?: EventAtTurn;
  onLiveTextDelta?: (delta: string) => void;
  /**
   * Engine consolidation PR 5b-pre — fires from the chunk-processing
   * switch when Convex emits a `tool-input-available` chunk (the AI
   * SDK v6 equivalent of `tool-call`). Eval's backend stream runner
   * uses this to emit the `tool_call` SSE event. Chat / synthetic
   * omit; the engine writer still writes the `tool-input-available`
   * UI chunk verbatim regardless.
   */
  onToolCall?: (event: MCPJamToolCallEvent) => void;
  /**
   * Engine consolidation PR 5b-pre — fires from the local tool-result
   * persistence path AFTER the engine writes the `tool-output-available`
   * UI chunk and the `tool_result` trace event. Eval's backend stream
   * runner uses this to emit the `tool_result` SSE event. Chat /
   * synthetic omit.
   *
   * Browser-rendered MCP App eval PR 14: a returned promise is AWAITED
   * before the engine proceeds to the next step. The eval runner's widget
   * render hook relies on this ordering — the harness must have the widget
   * mounted before the next step's `prepareAdvertisedTools` gate decides
   * whether to advertise `computer` / `finish_widget`. Sync callbacks
   * (chat / eval SSE emitters) are unaffected.
   */
  onToolResult?: (event: MCPJamToolResultEvent) => void | Promise<void>;
  /**
   * Engine consolidation PR 5b-pre — fires from `runChatEngineLoop`
   * after each `processOneStep` returns and the step counter
   * increments. Eval's backend stream runner uses this to emit the
   * `step_finish` SSE event. Chat / synthetic omit.
   */
  onStepFinish?: (event: MCPJamStepFinishEvent) => void;
  /**
   * PR 5b-followup-2: structured-error callback. Fires when the
   * engine catches a non-OK Convex `/stream` response (e.g. 429 daily
   * spend cap), a `processStream` / tool-execution throw, or any
   * outer agentic-loop error — i.e. every site that emits a writer
   * `error` UI chunk + a trace `error` event. For non-OK responses,
   * the structured `{ code?, error, details? }` body is parsed and
   * populated on the event so `streamSink: "none"` consumers (eval's
   * backend stream runner) can surface guardrail detail on their own
   * error SSE event instead of dropping the actual reason. Chat /
   * synthetic omit; the writer-side error chunk still fires regardless.
   */
  onEngineError?: (event: MCPJamEngineErrorEvent) => void;
  /**
   * Typed-telemetry seam for mid-stream failures (route.operation.failed).
   * Routes with a Hono context pass `createRequestStreamFailureReporter(c)`
   * so the event carries the full request envelope; when absent the engine
   * falls back to the system reporter, so no caller can silently lose
   * events. See stream-failure-reporter.ts.
   */
  failureReporter?: StreamFailureReporter;
  /**
   * A surface's capture rule for this engine's failures (Ask MCPJam passes
   * `MCPJAM_AGENT_FAILURE_CAPTURE`). Each failure site asks it for a policy
   * from what it knows about THAT failure and copies it onto the reporter
   * event. When set, error trace events also carry `captured`, so the client
   * knows the server already reported the failure. Absent everywhere else,
   * which leaves the Playground's capture and its trace events unchanged.
   */
  failureCapture?: FailureCapture;
  /**
   * Browser-rendered MCP App eval PR 2 — optional per-step hook that narrows
   * the *advertised* tool set the model sees this step. Called inside
   * `processOneStep` after the active tool subset is resolved, with
   * `{ stepIndex, defaultToolNames }` (the names that would otherwise be
   * advertised). Returns the subset of names to keep, or `undefined` for "no
   * narrowing". Names not in `defaultToolNames` are ignored (defense-in-depth:
   * a caller can't smuggle in a non-advertised tool). A throw is logged and
   * falls back to the default set. This is *runtime-conditional advertising*
   * (e.g. hide `computer` / `finish_widget` until a widget has rendered) and
   * is distinct from progressive discovery (lazy MCP tool catalogs). Chat /
   * synthetic omit; the eval runner closes over harness state to decide.
   */
  prepareAdvertisedTools?: PrepareAdvertisedTools;
  /**
   * Let the tool set GROW between model steps.
   *
   * This engine is the only one that can. It re-sends the tool definitions on
   * every step (the per-step Convex call is stateless) and re-reads the
   * executable map from the live `tools` object each time — so a tool added
   * after step one is advertised on step two with no further plumbing. BYOK
   * cannot (the AI SDK's `PrepareStepResult` carries no `tools`), and the
   * harness takes its toolset as a constructor argument.
   *
   * WHY IT IS WORTH THE COMPLEXITY. The agent browser's page tools belong to
   * whatever page is open, and the page changes inside a turn: the model
   * navigates on step one and the tools it needs exist only from step two. A
   * turn-start-only set means the model must either spend a turn per page or
   * fall back to clicking — both of which are what this whole program is for.
   *
   * Called after each continuing step. A refresh that returns nothing changes
   * nothing; a throw is swallowed, because a failed tool-list read must never
   * be the reason a conversation stops.
   */
  refreshTools?: (ctx: {
    stepIndex: number;
    signal?: AbortSignal;
  }) => Promise<ToolRefresh | undefined>;
  /**
   * Override the Convex endpoint path for the per-step LLM call.
   * Defaults to "/stream". Org BYOK chat uses "/stream/org".
   */
  endpointPath?: string;
  /**
   * Extra headers added to every per-step Convex request. The standard
   * authHeader is forwarded so Convex can resolve the caller for /stream and
   * /stream/org.
   */
  extraHeaders?: Record<string, string>;
  /**
   * Extra body fields merged into every per-step Convex request. Used by org
   * BYOK chat to send the providerKey alongside the model id.
   */
  extraBodyFields?: Record<string, unknown>;
  /**
   * Originating client IP from the inbound request. Hashed and forwarded as
   * `x-mcpjam-guest-ip-hash` so Convex can apply the per-IP daily spend cap
   * for guests in addition to the per-cookie cap. Null when no IP is
   * available (dev / missing forwarded-for), in which case the header is
   * omitted and Convex falls back to the per-cookie guest cap.
   */
  clientIp?: string | null;
  /**
   * Inbound request signal. Forwarded into the per-step Convex fetch and the
   * local tool executor. When aborted, the agentic loop terminates silently:
   * no error chunk, no synthetic finish, no `turn_finish`, no
   * `onConversationComplete`. `onStreamComplete` still runs so callers can
   * release per-request resources (e.g. MCPClientManager teardown).
   */
  abortSignal?: AbortSignal;
  /** Remaining execution time; admission waits must leave room to report. */
  remainingTurnMs?: () => number;
  /**
   * Idle heartbeat interval. While the stream has been silent for at least
   * this many ms, the handler writes a transient `heartbeat` trace event so
   * LB/proxy idle timers don't sever the SSE connection. Defaults to
   * 15_000ms. `0` disables (used by tests).
   */
  heartbeatIntervalMs?: number;
  /**
   * Total per-turn step budget. The loop terminates when
   * `promptStepBaseIndex + steps >= maxSteps` so resumed approval requests
   * cannot keep extending the budget. Defaults to 30.
   */
  maxSteps?: number;
  /**
   * Optional progressive discovery context. When `plan.enabled === true` the
   * handler computes the per-step active tool definitions instead of sending
   * the full tool list on every Convex request. When omitted or
   * `plan.enabled === false`, behavior is unchanged.
   */
  progressivePlan?: ProgressiveToolPlan;
  /** Mutated by load_mcp_tools execute() — read between steps to rebuild defs. */
  discoveryState?: ToolDiscoveryState;
}

interface StepContext
  extends hostedContextCompaction.HostedContextCompactionStepContext {
  admissionBudget: AdmissionWaitBudget;
  durableCheckpoint?: MCPJamHandlerOptions["durableCheckpoint"];
  writer: {
    write: (chunk: UIMessageChunk) => void;
  };
  /**
   * Full serialized tool list. In non-progressive mode this is what's sent
   * to Convex. In progressive mode the handler filters to active tools per
   * step using `progressivePlan` + `discoveryState`.
   */
  toolDefs: ToolDefinition[];
  /** Map from model-facing tool name → serialized def, for progressive mode. */
  tools: ToolSet;
  progressivePlan?: ProgressiveToolPlan;
  discoveryState?: ToolDiscoveryState;
  authHeader?: string;
  scenarioId?: string;
  accessVersion?: number;
  projectId?: string;
  chatSessionId?: string;
  sourceType?: string;
  hostStyle?: string;
  /** Logical provider for span metadata (OTel gen_ai.provider.name). */
  provider?: string;
  systemPrompt: string;
  temperature?: number;
  mcpClientManager: MCPClientManager;
  selectedServers?: string[];
  /** One approval decision per tool call, shared across the whole turn. */
  approvalDecisions: ApprovalDecisionCache;
  /** What this turn's approval ids are bound to (see `tool-approval-token`). */
  approvalBinding: ToolApprovalBinding;
  /** See `MCPJamHandlerOptions.historyPresentation`. */
  historyPresentation?: HistoryPresentation;
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  approvalMode?: "prompt" | "auto-deny";
  /**
   * This is the turn's last allowed model call (`stepIndex === maxSteps - 1`).
   * Sent with `toolChoice: "none"` so it writes the reply: a tool call here
   * would run with no model call left to read its result.
  */
  isFinalStep?: boolean;
  usedToolCallIds: Set<string>;
  traceTurn: LiveTraceTurnContext;
  endpointPath: string;
  extraHeaders?: Record<string, string>;
  extraBodyFields?: Record<string, unknown>;
  clientIp?: string | null;
  onLiveTextDelta?: (delta: string) => void;
  // PR 5b-pre: chunk-level + step-level callbacks. Threaded to the
  // chunk-processing switch (onToolCall / onToolResult) and to the
  // step loop (onStepFinish). All optional.
  onToolCall?: (event: MCPJamToolCallEvent) => void;
  onToolResult?: (event: MCPJamToolResultEvent) => void | Promise<void>;
  onStepFinish?: (event: MCPJamStepFinishEvent) => void;
  // PR 5b-followup-2: structured-error callback. Fires at every site
  // that emits a writer `error` UI chunk (non-OK Convex response in
  // processOneStep, processStream/tool-execution catch, outer
  // agentic-loop catch). Optional.
  onEngineError?: (event: MCPJamEngineErrorEvent) => void;
  /**
   * Fired at the HANDOVER to the model, immediately before the `/stream`
   * request leaves. Lets `runChatEngineLoop`'s outer catch — a different
   * function, so it cannot see this one's locals — say whether a turn that
   * threw had reached the model yet.
   *
   * A callback rather than a returned flag because the interesting case is
   * the one where this function THROWS and returns nothing at all.
   */
  onModelHandover?: () => void;
  // Typed mid-stream failure telemetry; threaded from runChatEngineLoop
  // (already oncePerTurn-wrapped and fallback-resolved there).
  failureReporter: StreamFailureReporter;
  // See `MCPJamHandlerOptions.failureCapture`.
  failureCapture?: FailureCapture;
  // Browser-rendered MCP App eval PR 2: per-step advertised-tool narrowing.
  prepareAdvertisedTools?: MCPJamHandlerOptions["prepareAdvertisedTools"];
  abortSignal?: AbortSignal;
  remainingTurnMs?: () => number;
}

type PersistedAssistantPart =
  | TextPart
  | ToolCallPart
  // `providerOptions` is where a model message carries what the provider said
  // about the part — on the OpenAI Responses API, the reply's `rs_…` item id,
  // which the next request needs. The UI reasoning part has no such field.
  | (ReasoningUIPart & { providerOptions?: TextPart["providerOptions"] });

/**
 * What a backend chunk said about the part it belongs to, in the shape a model
 * message carries it. The chunk type here is loose (`[key: string]: unknown`),
 * so this is the one place that narrows it.
 */
function chunkProviderOptions(chunk: {
  providerMetadata?: unknown;
}): TextPart["providerOptions"] | undefined {
  const metadata = chunk.providerMetadata;
  return metadata !== null && typeof metadata === "object"
    ? (metadata as TextPart["providerOptions"])
    : undefined;
}

interface LiveTraceTurnContext {
  recordedRequestPayloads: LiveChatTraceRequestPayloadEntry[];
  turnId: string;
  /** This run's `traceparent` per tool call, when the turn sends one. */
  traceparentFor?: TraceparentFor;
  promptIndex: number;
  promptMessageStartIndex: number;
  turnStartedAt: number;
  turnSpans: EvalTraceSpan[];
  turnUsage?: LiveChatTraceUsage;
  /** The step in flight; its spans are pushed only once it ends. */
  openStep?: partialTurn.OpenStep;
  failure?: partialTurn.TurnFailure;
}

interface StreamResult {
  contentParts: PersistedAssistantPart[];
  hasToolCalls: boolean;
  suppressedToolCalls: boolean;
  finishChunk: UIMessageChunk | null;
  /**
   * `errorText` of every `tool-input-error` chunk this step produced.
   *
   * A tool call whose input fails schema validation contributes NO
   * `contentParts` entry, so a step whose only output was one of these is
   * byte-for-byte indistinguishable from a model that said nothing at all.
   * Keeping the reasons lets {@link describeEmptyStepFailure} name the one
   * empty-step cause a caller can act on directly.
   */
  toolInputErrors: string[];
  /**
   * Every tool call this step emitted that was rejected before it ran (the
   * `tool-input-error` chunks). Each one is ALSO a `tool-call` entry in
   * `contentParts`, so the step records it; the caller answers each with an
   * error result so the model reads why and can retry, as the AI SDK's own
   * loop does. `errorText` is the plain sentence, already unwrapped.
   */
  rejectedToolCalls: RejectedToolCall[];
  /**
   * Name of every tool call this step STARTED but never finished: a
   * `tool-input-start` with no `tool-input-available` or `tool-input-error`
   * after it, which is what a stream cut off mid-call leaves behind. Like a
   * rejected input it adds no `contentParts` entry, so without this an empty
   * step would claim "no tool call" about a model that was writing one.
   */
  unfinishedToolNames: string[];
  /**
   * Absolute Date.now() of the first emitted stream chunk, for
   * time-to-first-chunk (OTel gen_ai.response.time_to_first_chunk). Undefined
   * if the stream produced no chunks.
   */
  firstChunkAt?: number;
}

interface RejectedToolCall {
  toolCallId: string;
  toolName: string;
  errorText: string;
}

/**
 * Names of rejected tool calls in `messages`. Their tools are by definition
 * not in the tool set, so the unavailable-tool scrub would drop the call and
 * its error result — and with them the only thing telling the model why its
 * call failed.
 */
function rejectedToolCallNames(messages: ModelMessage[]): Set<string> {
  const names = new Set<string>();
  for (const msg of messages) {
    if (msg?.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (
        part.type === "tool-call" &&
        isRejectedToolCallMetadata(part.providerOptions)
      ) {
        names.add(part.toolName);
      }
    }
  }
  return names;
}

/**
 * Generate a unique tool call ID
 */
function generateToolCallId(): string {
  return `tc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function collectUsedToolCallIds(messages: ModelMessage[]): Set<string> {
  const usedToolCallIds = new Set<string>();

  for (const msg of messages) {
    if (msg?.role === "assistant") {
      const assistantMsg = msg as AssistantModelMessage;
      if (!Array.isArray(assistantMsg.content)) continue;
      for (const part of assistantMsg.content) {
        if (
          (part.type === "tool-call" ||
            part.type === "tool-approval-request") &&
          typeof part.toolCallId === "string"
        ) {
          usedToolCallIds.add(part.toolCallId);
        }
      }
      continue;
    }

    if (msg?.role === "tool") {
      const toolMsg = msg as ToolModelMessage;
      for (const part of toolMsg.content) {
        if (
          part.type === "tool-result" &&
          typeof part.toolCallId === "string"
        ) {
          usedToolCallIds.add(part.toolCallId);
        }
      }
    }
  }

  return usedToolCallIds;
}

function hasUnresolvedClientFulfilledToolCalls(
  messages: ModelMessage[],
  tools: ToolSet,
): boolean {
  const resultIds = new Set<string>();
  for (const msg of messages) {
    if (msg?.role !== "tool") continue;
    const toolMsg = msg as ToolModelMessage;
    if (!Array.isArray(toolMsg.content)) continue;
    for (const part of toolMsg.content) {
      if (part.type === "tool-result") resultIds.add(part.toolCallId);
    }
  }

  for (const msg of messages) {
    if (msg?.role !== "assistant") continue;
    const assistantMsg = msg as AssistantModelMessage;
    if (!Array.isArray(assistantMsg.content)) continue;
    for (const part of assistantMsg.content) {
      if (part.type !== "tool-call" || resultIds.has(part.toolCallId)) {
        continue;
      }
      const toolName = part.toolName;
      const toolEntry = (
        tools as Record<string, { execute?: unknown } | undefined>
      )[toolName];
      if (
        isClientFulfilledToolName(toolName) &&
        toolEntry &&
        typeof toolEntry.execute !== "function"
      ) {
        return true;
      }
    }
  }
  return false;
}

function generateUniqueToolCallId(
  usedToolCallIds: Set<string>,
  prefix = "tc",
): string {
  const MAX_ATTEMPTS = 100;
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const nextId = `${prefix}_${generateToolCallId()}`;
    if (!usedToolCallIds.has(nextId)) {
      usedToolCallIds.add(nextId);
      return nextId;
    }
  }
  // Fallback: use a counter-based ID that is guaranteed unique
  const fallbackId = `${prefix}_fallback_${Date.now()}_${usedToolCallIds.size}`;
  usedToolCallIds.add(fallbackId);
  return fallbackId;
}

function createToolCallIdNormalizer(
  usedToolCallIds: Set<string>,
  stepIndex: number,
): (rawToolCallId?: string) => string {
  const perStepMap = new Map<string, string>();
  let collisionCounter = 0;

  return (rawToolCallId?: string): string => {
    if (!rawToolCallId) {
      return generateUniqueToolCallId(usedToolCallIds, `step${stepIndex + 1}`);
    }

    const existing = perStepMap.get(rawToolCallId);
    if (existing) return existing;

    let normalized = rawToolCallId;
    if (usedToolCallIds.has(normalized)) {
      do {
        collisionCounter += 1;
        normalized = `${rawToolCallId}__s${stepIndex + 1}_${collisionCounter}`;
      } while (usedToolCallIds.has(normalized));
    }

    perStepMap.set(rawToolCallId, normalized);
    usedToolCallIds.add(normalized);
    return normalized;
  };
}

function getPromptAssistantStepBaseIndex(
  messageHistory: ModelMessage[],
  promptMessageStartIndex: number,
): number {
  let assistantCount = 0;
  for (
    let index = promptMessageStartIndex;
    index < messageHistory.length;
    index += 1
  ) {
    if (messageHistory[index]?.role === "assistant") {
      assistantCount += 1;
    }
  }
  return assistantCount;
}

function readUsageFromFinishChunk(
  finishChunk: UIMessageChunk | null,
): LiveChatTraceUsage | undefined {
  if (!finishChunk || finishChunk.type !== "finish") {
    return undefined;
  }

  // The Convex /stream endpoint sends token data via `messageMetadata` on the
  // finish chunk (using toUIMessageStreamResponse's messageMetadata callback).
  // Fall back to `totalUsage` for compatibility with test mocks / future changes.
  const chunk = finishChunk as UIMessageChunk & {
    totalUsage?: {
      inputTokens?: number;
      outputTokens?: number;
      totalTokens?: number;
    };
    messageMetadata?: {
      inputTokens?: number;
      outputTokens?: number;
      totalTokens?: number;
    };
  };
  const usage = chunk.messageMetadata ?? chunk.totalUsage;
  if (!usage) {
    return undefined;
  }

  const next: LiveChatTraceUsage = {};
  if (typeof usage.inputTokens === "number") {
    next.inputTokens = usage.inputTokens;
  }
  if (typeof usage.outputTokens === "number") {
    next.outputTokens = usage.outputTokens;
  }
  if (typeof usage.totalTokens === "number") {
    next.totalTokens = usage.totalTokens;
  }

  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Read the model finish reason off a per-step `finish` chunk and normalize it
 * to the canonical span vocabulary. Returns undefined when absent — span
 * capture never fabricates one.
 */
function readFinishReasonFromChunk(
  finishChunk: UIMessageChunk | null,
): string | undefined {
  type FinishUIMessageChunk = Extract<UIMessageChunk, { type: "finish" }>;
  const source = finishChunk as Partial<FinishUIMessageChunk> | null;
  return normalizeFinishReason(source?.finishReason);
}

export { STEP_LIMIT_NOTE, SWARM_STEP_LIMIT_NOTE };

/**
 * Writes the step-limit note as its own step: `start-step` first, because the
 * browser's resume predicates only weigh parts after the last `step-start`.
 * Also appended to the history so the saved chat shows what the browser saw.
 */
function writeStepLimitNote(
  writer: { write: (chunk: UIMessageChunk) => void },
  messageHistory: ModelMessage[],
  traceTurn: LiveTraceTurnContext,
  onLiveTextDelta?: (delta: string) => void,
  contentParts?: AssistantModelMessage["content"],
  note: string = STEP_LIMIT_NOTE,
): void {
  const id = `step-limit-${traceTurn.turnId}`;
  writer.write({ type: "start-step" });
  writer.write({ type: "text-start", id });
  writer.write({ type: "text-delta", id, delta: note });
  safelyEmitLiveTextDelta(onLiveTextDelta, note);
  writer.write({ type: "text-end", id });
  writer.write({ type: "finish-step" });
  messageHistory.push({
    role: "assistant",
    content: contentParts ?? [{ type: "text", text: note }],
  });
}

function createClientFinishChunk(
  finishChunk: UIMessageChunk | null,
  traceTurn: LiveTraceTurnContext | null,
  fallbackReason: "length" | "stop" | "error",
): UIMessageChunk {
  type FinishUIMessageChunk = Extract<UIMessageChunk, { type: "finish" }>;
  const source = finishChunk as Partial<FinishUIMessageChunk> | null;
  // Prefer the turn-level aggregate so multi-step (tool-call) turns report the
  // sum across all LLM calls, not just the final step.
  const aggregateUsage = traceTurn?.turnUsage;
  const usage =
    aggregateUsage ??
    (finishChunk
      ? readUsageFromFinishChunk(finishChunk)
      : { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  const metadata = omitCallCost(source?.messageMetadata);
  const messageMetadata =
    metadata &&
    typeof metadata === "object" &&
    !Array.isArray(metadata) &&
    usage
      ? { ...metadata, ...usage }
      : (metadata ?? usage);

  return buildFinishChunk({
    finishReason: source?.finishReason ?? fallbackReason,
    messageMetadata,
  });
}

function setStepSpanMessageRanges(
  spans: EvalTraceSpan[],
  promptIndex: number,
  stepIndex: number,
  messageStartIndex: number | undefined,
  messageEndIndex: number | undefined,
): void {
  if (
    typeof messageStartIndex !== "number" ||
    typeof messageEndIndex !== "number" ||
    messageEndIndex < messageStartIndex
  ) {
    return;
  }

  for (const span of spans) {
    if (
      (span.promptIndex ?? 0) !== promptIndex ||
      span.stepIndex !== stepIndex
    ) {
      continue;
    }
    if (typeof span.messageStartIndex !== "number") {
      span.messageStartIndex = messageStartIndex;
    }
    if (typeof span.messageEndIndex !== "number") {
      span.messageEndIndex = messageEndIndex;
    }
  }
}

/**
 * Strip UI-only fields from reasoning parts so the backend payload matches
 * the provider/model-message shape. `state: "done"` is added by
 * `processStream` while buffering reasoning chunks, but the AI SDK provider
 * shape does not include it; passing it through is a runtime no-op but
 * shows up in the wire payload and can trip strict validators.
 */
function normalizePreservedReasoning(messages: ModelMessage[]): ModelMessage[] {
  return messages.map((msg) => {
    if (msg.role !== "assistant") return msg;
    const assistantMsg = msg as AssistantModelMessage;
    if (!Array.isArray(assistantMsg.content)) return msg;
    let changed = false;
    const nextContent = assistantMsg.content.map((part) => {
      if (part?.type !== "reasoning") return part;
      const reasoningPart = part as unknown as Record<string, unknown>;
      if (!("state" in reasoningPart)) {
        return part;
      }
      const { state: _state, ...rest } = reasoningPart;
      changed = true;
      return rest as unknown as typeof part;
    });
    return changed ? ({ ...msg, content: nextContent } as ModelMessage) : msg;
  });
}

/**
 * Org provider keys the backend builds with `provider(modelId)` on
 * `@ai-sdk/openai` / `@ai-sdk/azure` — i.e. the OpenAI RESPONSES API
 * (`convex/stream/buildOrgModel.ts`, `call: "model"`).
 */
const OPENAI_RESPONSES_PROVIDER_KEYS = new Set(["openai", "azure"]);

/**
 * Whether this turn's backend call lands on the OpenAI Responses API, where
 * reasoning must NOT be pruned.
 *
 * With `store` on — the provider's default — that API replays an earlier reply
 * by item id: the reply's text goes back as
 * `{ type: "item_reference", id: "msg_…" }`, and OpenAI refuses a message item
 * whose reasoning item is missing ("Item 'msg_…' of type 'message' was
 * provided without its required 'reasoning' item: 'rs_…'"), which ends the
 * conversation on the next turn. Dropping old reasoning saves real tokens on
 * every other provider, which resends it as full text; here it saves none,
 * because the reasoning rides back as an id too.
 *
 * `/stream` never qualifies: MCPJam's own models go through the gateway or
 * OpenRouter, neither of which carries OpenAI item ids.
 */
function usesOpenAiResponsesApi(
  endpointPath: string,
  extraBodyFields: Record<string, unknown> | undefined,
): boolean {
  if (endpointPath !== "/stream/org") return false;
  const providerKey = extraBodyFields?.providerKey;
  return (
    typeof providerKey === "string" &&
    OPENAI_RESPONSES_PROVIDER_KEYS.has(providerKey)
  );
}

/**
 * Scrub messages for sending to the backend LLM.
 * Removes UI-specific metadata that shouldn't be sent to the model.
 *
 * `preserveReasoningFromIndex` starts the current user turn. Reasoning from
 * that index survives tool steps; reasoning from earlier turns is pruned —
 * unless `keepAllReasoning` says the turn runs on the OpenAI Responses API
 * ({@link usesOpenAiResponsesApi}), which rejects a reply whose reasoning item
 * is gone.
 */
function scrubMessagesForBackend(
  messages: ModelMessage[],
  tools: ToolSet,
  mcpClientManager: MCPClientManager,
  selectedServers?: string[],
  preserveReasoningFromIndex?: number,
  keepAllReasoning?: boolean,
  historyPresentation?: HistoryPresentation,
): ModelMessage[] {
  let pruned: ModelMessage[];
  if (keepAllReasoning) {
    // Same UI-only `state` strip the current-turn slice gets below, applied to
    // the whole history since all of it now reaches the provider.
    pruned = normalizePreservedReasoning(messages);
  } else if (
    typeof preserveReasoningFromIndex === "number" &&
    preserveReasoningFromIndex > 0 &&
    preserveReasoningFromIndex < messages.length
  ) {
    const priorTurn = messages.slice(0, preserveReasoningFromIndex);
    const currentTurn = messages.slice(preserveReasoningFromIndex);
    const prunedPrior = pruneMessages({
      messages: priorTurn,
      reasoning: "all",
    }) as unknown as ModelMessage[];
    // Strip UI-only `state` field from reasoning parts that survive the
    // current-turn slice; the backend/provider doesn't recognize it.
    const normalizedCurrent = normalizePreservedReasoning(currentTurn);
    pruned = [...prunedPrior, ...normalizedCurrent];
  } else {
    pruned = pruneMessages({
      messages,
      reasoning: "all",
    }) as unknown as ModelMessage[];
  }

  // First strip approval-specific parts that Convex/OpenRouter doesn't understand
  const stripped: ModelMessage[] = pruned.map((msg) => {
    if (msg.role === "assistant") {
      const assistantMsg = msg as AssistantModelMessage;
      if (!Array.isArray(assistantMsg.content)) return msg;
      const filtered = assistantMsg.content.filter(
        (part) => part.type !== "tool-approval-request",
      );
      if (filtered.length === assistantMsg.content.length) return msg;
      return { ...msg, content: filtered } as ModelMessage;
    }

    if (msg.role === "tool") {
      const toolMsg = msg as ToolModelMessage;
      const filtered = toolMsg.content.filter(
        (part) => part.type !== "tool-approval-response",
      );
      if (filtered.length === toolMsg.content.length) return msg;
      return { ...msg, content: filtered } as ModelMessage;
    }

    return msg;
  });

  const rejectedNames = rejectedToolCallNames(stripped);
  const withoutUnavailableToolHistory = scrubUnavailableToolHistoryForBackend(
    stripped,
    Object.keys(tools as Record<string, unknown>),
    // A page's tools exist only while that page is open; what the model did
    // with them is still what happened. See the parameter's doc. A rejected
    // call is kept for the same reason: its error is how the model retries.
    name =>
      isWebmcpPageToolName(name) ||
      WIDGET_TOOL_VERBS.includes(name) ||
      rejectedNames.has(name),
  );

  const scrubbed = scrubChatGPTAppsToolResultsForBackend(
    scrubMcpAppsToolResultsForBackend(
      withoutUnavailableToolHistory,
      mcpClientManager,
      selectedServers,
    ),
    mcpClientManager,
    selectedServers,
  );
  const normalized = normalizeModelMessagesForConvex(scrubbed);
  return historyPresentation ? presentHistoryForModel(normalized, tools, historyPresentation) : normalized;
}

function safelyEmitLiveTextDelta(
  onLiveTextDelta: ((delta: string) => void) | undefined,
  delta: string,
) {
  if (!onLiveTextDelta) return;
  safelyInvoke("[mcpjam-stream-handler] onLiveTextDelta", () =>
    onLiveTextDelta(delta),
  );
}

/**
 * Backend denial codes that name the USER as the responsible party.
 *
 * Only relevant at HTTP 200: the spend precheck answers `{ok:false,
 * code:"user_rate_limit"}` with a 200 status, so without this the whole
 * category would either page on every routine spend-limit rejection or, with a
 * looser "any code counts" rule, silently exempt the backend's own
 * `mcpjam_rate_limit` / `mcpjam_api_error` / `mcpjam_config_error` codes —
 * which are the opposite of user-owned.
 *
 * An unrecognized code at 200 from our own backend is therefore treated as a
 * fault, not a refusal. That direction is chosen deliberately: a missing entry
 * here costs one investigated alert, while a permissive rule costs the
 * blindness this work exists to remove. Add codes as the backend adds them.
 */
export const USER_OWNED_DENIAL_CODES: ReadonlySet<string> = new Set<string>([
  // convex `stream/routes.ts` + `lib/llmCallShell.ts` spend precheck
  "platform_free_budget_exhausted",
  "account_suspended",
  "guest_model_not_allowed",
  "guest_input_too_large",
  "user_rate_limit",
  "wallet_locked",
  "org_rate_limit",
  // convex billing guard
  "billing_limit_reached",
  "billing_feature_not_included",
  // convex org spend budget (admin-set cap) — a refusal, not a fault
  "spend_budget_reached",
  // convex free-allowance model gate — the caller's plan, not our fault; see
  // `describeBackendStreamFailure` for the slug it maps to.
  FREE_TIER_MODEL_RESTRICTED_CODE,
  // Ask MCPJam's own refusals (convex `stream/agentBilling.ts` +
  // `generationRateLimit.ts`). "User-owned" here means only "not an outage" —
  // the boundary this set governs is whether an unrecognized 200-with-a-code is
  // captured as a FAULT. A spent platform budget, a per-user turn cap and a
  // claim that did not hold are all a backend working exactly as designed, so
  // none of them should page. `platform_generation_unavailable` is deliberately
  // ABSENT: that one IS the guard failing closed, and it arrives as a 5xx we
  // want counted as ours.
  "platform_capacity",
  "agent_turn_limit",
  "agent_billing_rejected",
]);

/** Exported for the capture-policy tests; see {@link USER_OWNED_DENIAL_CODES}. */
export function isUserOwnedDenialCode(code: string | undefined): boolean {
  return USER_OWNED_DENIAL_CODES.has(code ?? "");
}

/**
 * The mirror of {@link USER_OWNED_DENIAL_CODES}: backend denial codes that name
 * MCPJAM as the responsible party.
 *
 * Relevant at every status, not just 200 — and that is the whole point. The
 * backend's `categorizeError` mirrors the UPSTREAM provider's status onto its
 * own response, so a revoked MCPJam Gateway/OpenRouter key comes back as HTTP
 * 401 and MCPJam's own provider quota as HTTP 429. Read by status alone those
 * are `provider/auth_error` / `provider/quota`, whose catalog origin is
 * `user_config` — and `mcpjam_internal` deliberately promotes only `ambiguous`,
 * never evidence-bearing origins. So a total hosted-chat outage was filed as
 * the user's expired key: no capture, no page, and nothing for M2 to fire on.
 *
 * Kept as an explicit allowlist rather than a `startsWith("mcpjam_")` rule so
 * a new backend code has to be read and classified rather than inheriting a
 * page from its name. Source of truth is the `MCPJamErrorCode` union in the
 * backend's `convex/stream/routes.ts`; its own comments mark these three
 * "(not user's fault)".
 */
const MCPJAM_OWNED_FAILURE_CODES = new Set<string>([
  "mcpjam_rate_limit",
  "mcpjam_api_error",
  "mcpjam_config_error",
  // The provider is not enabled on MCPJam's gateway allowlist — our setting.
  PROVIDER_NOT_ALLOWLISTED_CODE,
]);

/** See {@link MCPJAM_OWNED_FAILURE_CODES}. */
export function isMcpjamOwnedFailureCode(code: string | undefined): boolean {
  return MCPJAM_OWNED_FAILURE_CODES.has(code ?? "");
}

/**
 * Ask MCPJam's three refusals: MCPJam's daily budget for the feature, the
 * per-user turn cap, and a platform-billing claim that did not hold.
 *
 * Kept separate from {@link MCPJAM_OWNED_FAILURE_CODES} because these are not
 * outages — the backend is working correctly and saying no. They share a slug
 * with the platform-budget refusal, whose copy ("MCPJam's budget for this is
 * used up, nothing was charged") is the accurate thing to tell a user on a
 * surface they were told is free.
 */
const AGENT_REFUSAL_CODES = new Set<string>([
  "platform_capacity",
  "agent_turn_limit",
  "agent_billing_rejected",
]);

/** See {@link AGENT_REFUSAL_CODES}. */
export function isAgentRefusalCode(code: string | undefined): boolean {
  return AGENT_REFUSAL_CODES.has(code ?? "");
}

/**
 * Parse the `errorText` of a mid-stream `{type:"error"}` chunk.
 *
 * SEPARATE from {@link parseEngineErrorBody} because the two shapes differ.
 * The backend's non-OK path returns `{ok, code, error, details}` (parsed
 * there); its mid-stream path is `toUIMessageStreamResponse({onError})`, which
 * serializes `{code, message, statusCode, isRetryable, details}` — `message`,
 * not `error`, and it carries the UPSTREAM `statusCode` that never reaches our
 * own HTTP response. Feeding this shape to the other parser yields the raw JSON
 * as the display text and drops the status.
 *
 * Non-JSON text (any other producer's error chunk) falls back to the text
 * itself, which is what the client used to be handed verbatim.
 */
export function parseStreamErrorChunkText(errorText: string): {
  message: string;
  code?: string;
  statusCode?: number;
  isRetryable?: boolean;
  retryAfterMs?: number;
  refusal?: Record<string, unknown>;
  details?: string;
} {
  try {
    const body = JSON.parse(errorText) as {
      code?: unknown;
      message?: unknown;
      statusCode?: unknown;
      isRetryable?: unknown;
      retryAfter?: unknown;
      retryAfterMs?: unknown;
      refusal?: unknown;
      details?: unknown;
    };
    if (body && typeof body === "object") {
      const message =
        typeof body.message === "string" && body.message.trim().length > 0
          ? body.message
          : errorText;
      const structuredRefusal =
        body.refusal &&
        typeof body.refusal === "object" &&
        !Array.isArray(body.refusal)
          ? (body.refusal as Record<string, unknown>)
          : undefined;
      const rawRetryAfter =
        typeof body.retryAfter === "number"
          ? body.retryAfter
          : typeof body.retryAfterMs === "number"
            ? body.retryAfterMs
            : undefined;
      const positiveRetryAfterMs =
        typeof rawRetryAfter === "number" &&
        Number.isFinite(rawRetryAfter) &&
        rawRetryAfter > 0
          ? rawRetryAfter
          : undefined;
      return {
        message,
        ...(typeof body.code === "string" ? { code: body.code } : {}),
        ...(typeof body.statusCode === "number"
          ? { statusCode: body.statusCode }
          : {}),
        ...(typeof body.isRetryable === "boolean"
          ? { isRetryable: body.isRetryable }
          : {}),
        ...(positiveRetryAfterMs !== undefined
          ? { retryAfterMs: positiveRetryAfterMs }
          : {}),
        ...(structuredRefusal ? { refusal: structuredRefusal } : {}),
        ...(typeof body.details === "string" ? { details: body.details } : {}),
      };
    }
  } catch {
    // Not JSON — fall through to the raw text.
  }
  return { message: errorText };
}

/**
 * An error carrying a classification its thrower already made.
 *
 * Generalizes the convention `WebRouteError` already uses, so the engine's
 * outer catch can prefer a verdict reached with the structured body in hand
 * over `describeError`, which would only see the message string.
 */
function attachedNormalized(error: unknown): NormalizedError | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = (error as { normalized?: unknown }).normalized;
  return isNormalizedError(candidate) ? candidate : undefined;
}

/**
 * The client-facing error chunk text for a mid-stream `provider_not_allowlisted`
 * failure. Every other mid-stream chunk reaches the client as its bare
 * sentence, but the client can only choose the allowlist banner (no retry, no
 * API-key advice) from the code, so this one keeps the structured shape the
 * non-OK path already delivers.
 */
function providerNotAllowlistedErrorText(
  parsed: ReturnType<typeof parseStreamErrorChunkText>,
): string {
  return JSON.stringify({
    code: PROVIDER_NOT_ALLOWLISTED_CODE,
    message: parsed.message,
    ...(parsed.statusCode !== undefined
      ? { statusCode: parsed.statusCode }
      : {}),
    isRetryable: false,
    ...(parsed.details ? { details: parsed.details } : {}),
  });
}

/**
 * Error chunk text a thrower prepared for the client, when the bare message
 * would lose what the client needs to render the failure.
 */
function attachedClientErrorText(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const text = (error as { clientErrorText?: unknown }).clientErrorText;
  return typeof text === "string" ? text : undefined;
}

/** Guardrail code a thrower attached alongside {@link attachedNormalized}. */
function attachedFailureCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { failureCode?: unknown }).failureCode;
  return typeof code === "string" ? code : undefined;
}

/**
 * Infra evidence from the backend's categorized `{code, statusCode}` envelope.
 *
 * The status is the body's `statusCode` — the UPSTREAM provider's, which the
 * backend copies from the error it categorized — and never the HTTP status of
 * our own `/stream` response: that one is a bare 500 for every failure the
 * backend could not categorize, and must not stand in for the provider's.
 */
function backendModelEvidence(
  code: string,
  statusCode: unknown,
): InfraFailureEvidence {
  const httpStatus = httpStatusOrUndefined(statusCode);
  return {
    source: "backend_model",
    code,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
  };
}

/** The infra evidence a thrower attached alongside {@link attachedNormalized}. */
function attachedInfraEvidence(
  error: unknown,
): InfraFailureEvidence | undefined {
  if (!error || typeof error !== "object") return undefined;
  const evidence = (error as { infraEvidence?: unknown }).infraEvidence;
  return evidence && typeof evidence === "object"
    ? (evidence as InfraFailureEvidence)
    : undefined;
}

/**
 * PR 5b-followup-2: parse a Convex `/stream` non-OK response body as
 * the standard guardrail JSON shape `{ code?, error, details? }`.
 * Falls back to a generic `<status> <text>` message when the body
 * isn't structured. Mirrors the legacy
 * `describeBackendStreamError` shape that lived in
 * evals-runner before PR 5b's collapse — moved into the engine here
 * so `onEngineError` consumers see the same parsed display message.
 */
function parseEngineErrorBody(
  status: number | undefined,
  bodyText: string,
): Pick<
  MCPJamEngineErrorEvent,
  | "message"
  | "code"
  | "details"
  | "retryAfterMs"
  | "isRetryable"
  | "refusalReason"
  | "gatedBy"
  | "scope"
  | "outstandingHolds"
  | "refusal"
  | "infra"
> {
  try {
    const body = JSON.parse(bodyText) as {
      code?: string;
      error?: string;
      details?: string;
      retryAfter?: number;
      isRetryable?: boolean;
      statusCode?: unknown;
      refusalReason?: string;
      reason?: string;
      gatedBy?: string;
      scope?: string;
      outstandingHolds?: number;
      refusal?: unknown;
    };
    if (body && typeof body === "object") {
      const structuredRefusal =
        body.refusal &&
        typeof body.refusal === "object" &&
        !Array.isArray(body.refusal)
          ? (body.refusal as Record<string, unknown>)
          : undefined;
      const hasV2Refusal = structuredRefusal?.version === 2;
      const isGatewayCapacityCode =
        typeof body.code === "string" &&
        (body.code === "mcpjam_rate_limit" ||
          body.code === "provider_overloaded" ||
          body.code === "provider_rate_limit" ||
          body.code === "spending_reservation_busy" ||
          (body.code === "provider_error" &&
            (status === 502 || status === 503 || status === 504)));
      const refusalFacts =
        structuredRefusal?.facts &&
        typeof structuredRefusal.facts === "object" &&
        !Array.isArray(structuredRefusal.facts)
          ? (structuredRefusal.facts as Record<string, unknown>)
          : undefined;
      const refusalRetryAfterMs =
        typeof refusalFacts?.retryAfterMs === "number" &&
        Number.isFinite(refusalFacts.retryAfterMs) &&
        refusalFacts.retryAfterMs > 0
          ? refusalFacts.retryAfterMs
          : undefined;
      const positiveRetryAfterMs =
        typeof body.retryAfter === "number" &&
        Number.isFinite(body.retryAfter) &&
        body.retryAfter > 0
          ? body.retryAfter
          : refusalRetryAfterMs;
      return {
        message: body.error
          ? hasV2Refusal || isGatewayCapacityCode
            ? body.error
            : body.details
              ? `${body.error} ${body.details}`
              : body.error
          : `Backend stream error: ${status} ${bodyText}`,
        ...(typeof body.code === "string" && body.code ? { code: body.code } : {}),
        ...(body.details ? { details: body.details } : {}),
        ...(positiveRetryAfterMs !== undefined
          ? { retryAfterMs: positiveRetryAfterMs }
          : {}),
        ...(typeof body.isRetryable === "boolean"
          ? { isRetryable: body.isRetryable }
          : {}),
        // The backend's `agent_billing_rejected` names its refusal `reason`;
        // other refusals use `refusalReason`. Read both, so the refusal that
        // says WHY the agent was refused is not the one that is dropped.
        ...(typeof body.refusalReason === "string"
          ? { refusalReason: body.refusalReason }
          : typeof body.reason === "string"
            ? { refusalReason: body.reason }
            : {}),
        ...(typeof body.gatedBy === "string" ? { gatedBy: body.gatedBy } : {}),
        ...(typeof body.scope === "string" ? { scope: body.scope } : {}),
        ...(typeof body.outstandingHolds === "number"
          ? { outstandingHolds: body.outstandingHolds }
          : {}),
        ...(structuredRefusal ? { refusal: structuredRefusal } : {}),
        ...(typeof body.code === "string" && body.code
          ? { infra: backendModelEvidence(body.code, body.statusCode) }
          : {}),
      };
    }
  } catch {
    // body wasn't JSON — fall through to generic shape
  }
  return {
    message:
      status !== undefined
        ? `Backend stream error: ${status} ${bodyText}`
        : bodyText,
  };
}

/**
 * PR 5b-followup-2: safe-fire wrapper for `onEngineError`. Mirrors
 * the chunk-callback shape (try/catch + `logger.warn`) so a buggy
 * eval emitter can't crash the agentic loop.
 */
function safelyEmitEngineError(
  onEngineError: ((event: MCPJamEngineErrorEvent) => void) | undefined,
  event: MCPJamEngineErrorEvent,
) {
  if (!onEngineError) return;
  safelyInvoke("[mcpjam-stream-handler] onEngineError", () =>
    onEngineError(event),
  );
}

/**
 * Process the SSE stream from Convex and extract content parts.
 * Forwards relevant chunks to the client while building up the message content.
 */
export function writeClientStreamChunk(
  writer: { write: (chunk: UIMessageChunk) => void },
  chunk: UIMessageChunk,
  onUserVisibleOutput?: () => void,
): void {
  writer.write(chunk);
  if (
    chunk.type.startsWith("tool-") ||
    ((chunk.type === "text-delta" || chunk.type === "reasoning-delta") &&
      chunk.delta.length > 0)
  ) onUserVisibleOutput?.();
}

async function processStream(
  body: ReadableStream<Uint8Array>,
  writer: StepContext["writer"],
  normalizeToolCallId: (toolCallId?: string) => string,
  traceTurn: LiveTraceTurnContext,
  stepIndex: number,
  tools: ToolSet,
  // The turn's approval decisions, and the history a function-form
  // declaration is handed. Both REQUIRED and both positioned before the
  // optional callbacks: the cache is what makes a SEP-2640 manifest resolve
  // once per tool call rather than once per asker, so a default that quietly
  // minted a fresh one per step would reintroduce the bug it exists to
  // prevent, and it would do so silently.
  approvalDecisions: ApprovalDecisionCache,
  messageHistory: ModelMessage[],
  // Who and where a pill minted here is bound to (MJ-008). Required: an
  // approval id minted without it could not be verified on resume.
  approvalBinding: ToolApprovalBinding,
  approvalMode: StepContext["approvalMode"],
  // Undoes the request's provider-safe aliases, so a call to `cart_add` is
  // handled as the server's `cart.add`.
  toolNameFromWire: (name: string) => string,
  onLiveTextDelta?: (delta: string) => void,
  abortSignal?: AbortSignal,
  // PR 5b-pre: chunk-level callbacks. Optional; only fired when
  // supplied. Chat / synthetic omit (handler still writes the UI
  // chunk + trace event unchanged).
  onToolCall?: (event: MCPJamToolCallEvent) => void,
  // The backend path this stream came from, so an error chunk's code can be
  // read per route (`credential_missing` on `/stream/org`).
  dispatchPath?: string,
  validateCall?: (name: string, input: unknown) => Promise<string | undefined>,
  loadRequired?: readonly string[],
  onUserVisibleOutput?: () => void,
  toolProvider?: string,
  suppressToolCalls?: boolean,
): Promise<StreamResult> {
  const streamWriter = writer;
  writer = new Proxy(streamWriter, {
    get(target, property, receiver) {
      if (property === "write") {
        return (chunk: UIMessageChunk) =>
          writeClientStreamChunk(streamWriter, chunk, onUserVisibleOutput);
      }
      return Reflect.get(target, property, receiver);
    },
  });
  const contentParts: PersistedAssistantPart[] = [];
  const toolInputErrors: string[] = [];
  const rejectedToolCalls: RejectedToolCall[] = [];
  const unfinishedTools = new Map<string, string>();
  let pendingText = "";
  let pendingTextMetadata: TextPart["providerOptions"] | undefined;
  let pendingReasoning = "";
  let pendingReasoningId: string | null = null;
  let pendingReasoningMetadata: TextPart["providerOptions"] | undefined;
  let hasToolCalls = false;
  let suppressedToolCalls = false;
  let finishChunk: UIMessageChunk | null = null;
  let firstChunkAt: number | undefined;
  const rejectedChunkTypes = new Set<string>();

  const flushText = () => {
    if (pendingText) {
      contentParts.push({
        type: "text",
        text: pendingText,
        ...(pendingTextMetadata
          ? { providerOptions: pendingTextMetadata }
          : {}),
      });
      pendingText = "";
    }
    pendingTextMetadata = undefined;
  };

  const flushReasoning = () => {
    // An empty reasoning block is kept when the provider NAMED it. On the
    // OpenAI Responses API a reply is replayed by item id, and a message item
    // whose reasoning item is missing is refused outright, so a `rs_…` with no
    // summary text still has to survive into the next request. Without an id
    // there is nothing to reference and an empty part would only render a
    // "Reasoning" header with nothing under it, so that case is still dropped.
    if (pendingReasoning || pendingReasoningMetadata) {
      contentParts.push({
        type: "reasoning",
        text: pendingReasoning,
        state: "done",
        ...(pendingReasoningMetadata
          ? { providerOptions: pendingReasoningMetadata }
          : {}),
      });
      pendingReasoning = "";
    }
    pendingReasoningId = null;
    pendingReasoningMetadata = undefined;
  };

  const parsedStream = parseJsonEventStream({
    stream: body,
    schema: streamChunkSchema as any,
  });
  const reader = parsedStream.getReader();

  // Wire abort to reader cancellation so `reader.read()` unblocks
  // immediately when the client disconnects. The listener is removed in the
  // finally below to prevent leaks across steps.
  let abortListener: (() => void) | undefined;
  if (abortSignal) {
    if (abortSignal.aborted) {
      reader.cancel().catch(() => undefined);
    } else {
      abortListener = () => {
        reader.cancel().catch(() => undefined);
      };
      abortSignal.addEventListener("abort", abortListener, { once: true });
    }
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      if (!value?.success) {
        // PR 5b-followup-2 review fix (CodeRabbit Major "Parser failures
        // still bypass onEngineError and the real failure path"): the
        // pre-fix shape wrote an error UI chunk and `break`'d out of
        // the loop. processStream then returned NORMALLY with whatever
        // contentParts had accumulated, processOneStep ran its
        // post-stream epilogue, and the outer agentic loop marked the
        // turn successful (runSucceeded = true) — `onEngineError`
        // never fired and the eval runner's failure detection didn't
        // trip. Throw instead so the failure lands in
        // `runChatEngineLoop`'s outer catch, which fires
        // `onEngineError` (site #3), writes the error+turn_finish
        // trace events, and skips the success epilogue. The thrown
        // Error carries the parser's message so the engine-error
        // contract stays consistent.
        const parseErr = (value as { error?: unknown })?.error;
        throw parseErr instanceof Error
          ? parseErr
          : new Error(
              typeof parseErr === "object" &&
                parseErr !== null &&
                "message" in parseErr &&
                typeof (parseErr as { message?: unknown }).message === "string"
                ? (parseErr as { message: string }).message
                : "stream parse failed",
            );
      }

      let chunk = renameToolNamePart(
        value.value as UIMessageChunk & {
          totalUsage?: {
            inputTokens?: number;
            outputTokens?: number;
            totalTokens?: number;
          };
          [key: string]: unknown;
        },
        toolNameFromWire,
      );

      if (chunk.type === "tool-input-error" && loadRequired?.includes(chunk.toolName)) {
        chunk = {...chunk, errorText: "Load the tool with load_mcp_tools before calling it."};
      }
      if (chunk.type === "tool-input-available" && validateCall) {
        const errorText = await validateCall(chunk.toolName, chunk.input);
        if (errorText) chunk = { ...chunk, type: "tool-input-error", errorText };
      }
      if (firstChunkAt === undefined) {
        firstChunkAt = Date.now();
      }

      // Skip backend stub tool outputs - we execute tools locally
      if (
        chunk?.type === "tool-output-available" ||
        chunk?.type === "tool-output-error"
      ) {
        continue;
      }

      // Handle chunk by type
      switch (chunk?.type) {
        case "text-start":
          flushReasoning();
          flushText();
          pendingTextMetadata = chunkProviderOptions(chunk);
          writer.write(chunk);
          break;

        case "text-delta":
          flushReasoning();
          pendingTextMetadata = chunkProviderOptions(chunk) ?? pendingTextMetadata;
          pendingText += chunk.delta ?? "";
          if (chunk.delta) {
            safelyEmitLiveTextDelta(onLiveTextDelta, chunk.delta);
          }
          writer.write(chunk);
          if (chunk.delta) {
            writeTraceEvent(writer, {
              type: "text_delta",
              turnId: traceTurn.turnId,
              promptIndex: traceTurn.promptIndex,
              stepIndex,
              delta: chunk.delta,
            });
          }
          break;

        case "text-end":
          pendingTextMetadata =
            chunkProviderOptions(chunk) ?? pendingTextMetadata;
          flushText();
          writer.write(chunk);
          break;

        case "reasoning-start":
          flushText();
          flushReasoning();
          pendingReasoningId = chunk.id;
          pendingReasoningMetadata = chunkProviderOptions(chunk);
          writer.write(chunk);
          break;

        case "reasoning-delta":
          flushText();
          if (pendingReasoningId !== null && chunk.id !== pendingReasoningId) {
            flushReasoning();
          }
          pendingReasoningId = chunk.id;
          pendingReasoningMetadata =
            chunkProviderOptions(chunk) ?? pendingReasoningMetadata;
          pendingReasoning += chunk.delta ?? "";
          writer.write(chunk);
          break;

        case "reasoning-end":
          if (pendingReasoningId !== null && chunk.id !== pendingReasoningId) {
            flushReasoning();
            pendingReasoningId = chunk.id;
          }
          pendingReasoningMetadata =
            chunkProviderOptions(chunk) ?? pendingReasoningMetadata;
          flushReasoning();
          writer.write(chunk);
          break;

        case "tool-input-start":
        case "tool-input-delta":
        case "tool-input-error": {
          flushText();
          flushReasoning();
          if (suppressToolCalls) {
            suppressedToolCalls = true;
            break;
          }
          // A tool call the model DID emit, rejected before it could run —
          // `NoSuchToolError` / `InvalidToolInputError` on the backend's
          // `streamText`. It is recorded as a `tool-call` part and listed in
          // `rejectedToolCalls`, which the caller answers with an error result
          // so the model can read why and retry — what the AI SDK's own loop
          // does. Before, it pushed nothing, and the turn ended: with a red
          // empty-step error when the step had nothing else, and silently
          // when the model had written text first.
          // A call that starts and never resolves either way was cut off
          // mid-input; remember its name until one of the two arrives.
          if (chunk.type === "tool-input-start") {
            unfinishedTools.set(String(chunk.toolCallId), chunk.toolName);
          } else if (chunk.type === "tool-input-error") {
            unfinishedTools.delete(String(chunk.toolCallId));
          }
          const toolCallId = normalizeToolCallId(chunk.toolCallId);
          if (chunk.type === "tool-input-error") {
            const toolInputErrorText = (chunk as { errorText?: unknown })
              .errorText;
            const errorText =
              typeof toolInputErrorText === "string" && toolInputErrorText
                ? toolInputErrorText
                : "the model's tool input failed schema validation";
            toolInputErrors.push(errorText);
            const rejectedInput = (chunk as { input?: unknown }).input;
            const historyName = chunk.toolName;
            contentParts.push({
              type: "tool-call",
              toolCallId,
              toolName: historyName,
              // The provider replays this input; a rejected one may not even
              // be an object. Same fallback as the AI SDK's own history.
              input:
                rejectedInput !== null &&
                typeof rejectedInput === "object" &&
                !Array.isArray(rejectedInput)
                  ? rejectedInput
                  : {},
              providerOptions: markRejectedToolCallMetadata(undefined),
            });
            rejectedToolCalls.push({
              toolCallId,
              toolName: historyName,
              // The backend serializes its error chunks as JSON; the model
              // should read the sentence, not the envelope.
              errorText: parseStreamErrorChunkText(errorText).message,
            });
          }
          const providerMetadata =
            "toolName" in chunk && typeof chunk.toolName === "string"
              ? withPageToolAttributionMetadata(
                  chunk.providerMetadata,
                  tools[chunk.toolName],
                )
              : undefined;
          writer.write({
            ...chunk,
            toolCallId,
            ...(providerMetadata ? { providerMetadata } : {}),
          });
          break;
        }

        case "tool-input-available": {
          flushText();
          flushReasoning();
          if (suppressToolCalls) {
            suppressedToolCalls = true;
            break;
          }
          unfinishedTools.delete(String(chunk.toolCallId));
          const toolCallId = normalizeToolCallId(chunk.toolCallId);
          const serverIdForToolCall = readToolServerId(tools, chunk.toolName);
          const connection = toolConnectionAttribution(
            tools[chunk.toolName],
            chunk.input,
            toolCallId,
          );
          // AND THE PAGE TOOL'S BINDING, on the same channel. It rides the
          // tool-call part to the client and back, so an approval resumed in a
          // later request can tell whether the page moved under it — see
          // `mergePageToolBindingMetadata`.
          const providerMetadata = mergePageToolBindingMetadata(
            mergeMcpToolOriginMetadata(
              withPageToolAttributionMetadata(
                mergeMcpToolConnectionMetadata(
                  chunk.providerMetadata,
                  connection,
                ),
                tools[chunk.toolName],
              ),
              serverIdForToolCall,
            ),
            pageToolBindingOf(tools[chunk.toolName]),
          );
          contentParts.push({
            type: "tool-call",
            toolCallId,
            toolName: chunk.toolName,
            input: chunk.input ?? {},
            ...(providerMetadata ? { providerOptions: providerMetadata } : {}),
          });
          hasToolCalls = true;
          writer.write({
            ...chunk,
            toolCallId,
            ...(providerMetadata ? { providerMetadata } : {}),
          });
          writeTraceEvent(writer, {
            type: "tool_call",
            turnId: traceTurn.turnId,
            promptIndex: traceTurn.promptIndex,
            stepIndex,
            toolCallId,
            toolName: chunk.toolName,
            input: toTraceRecord(chunk.input),
            serverId: serverIdForToolCall,
          });
          // PR 5b-pre: fire chunk-level callback so eval's backend
          // stream runner (PR 5b) can emit the `tool_call` SSE event.
          // Chat / synthetic don't supply this callback.
          if (onToolCall) {
            try {
              onToolCall({
                toolCallId,
                toolName: chunk.toolName,
                input: chunk.input,
                stepIndex,
                promptIndex: traceTurn.promptIndex,
                serverId: serverIdForToolCall,
              });
            } catch (error) {
              logger.warn(
                "[mcpjam-stream-handler] onToolCall callback failed",
                {
                  error: error instanceof Error ? error.message : String(error),
                },
              );
            }
          }

          if (
            await toolCallNeedsApproval({
              name: chunk.toolName,
              input: chunk.input ?? {},
              toolCallId,
              tools,
              messages: messageHistory,
              decisions: approvalDecisions,
            })
          ) {
            // THE APPROVAL ID IS THE PROOF (MJ-008): an HMAC over this exact
            // call, verified when the answer comes back in the next request.
            // Unsignable only on a hosted deployment with no key, where the
            // tools that must verify were already built to refuse (see
            // `built-in-tools/mcpjam.ts`); everything else keeps the legacy
            // random id and the legacy trust in the answer.
            emitToolApprovalRequest(writer, {
              approvalId:
                mintToolApprovalId({
                  call: {
                    toolCallId,
                    toolName: chunk.toolName,
                    input: chunk.input ?? {},
                  },
                  binding: approvalBinding,
                }) ?? generateToolCallId(),
              toolCallId,
            });
            if (serverIdForToolCall && approvalMode !== "auto-deny") {
              traceTurn.turnSpans.push(
                pendingApprovalSpan({
                  promptIndex: traceTurn.promptIndex,
                  stepIndex,
                  toolCallId,
                  toolName: chunk.toolName,
                  serverId: serverIdForToolCall,
                  connectionId: connection?.connectionId,
                  approvalMs: Date.now() - traceTurn.turnStartedAt,
                }),
              );
            }
          }
          break;
        }

        case "start":
          // Skip Convex's start chunk — its messageId would override the
          // SDK's message identity, causing a new assistant message instead
          // of continuing the existing one.
          break;

        case "finish":
          finishChunk = chunk;
          // Don't write finish yet - wait until we know we're done
          break;

        case "error": {
          // The backend's OTHER failure delivery path, and the one HTTP status
          // can never see. `toUIMessageStreamResponse({onError})` categorizes
          // the failure and serializes it into an error PART on a stream whose
          // headers already said 200 — including `mcpjam_api_error` /
          // `mcpjam_rate_limit`, i.e. OUR outage.
          //
          // This used to fall into `default:` and be forwarded verbatim.
          // processStream then returned NORMALLY, processOneStep ran its
          // success epilogue, and the outer loop set `runSucceeded = true`:
          // the user saw an error while telemetry recorded a completed turn,
          // and the turn was persisted as a good conversation. Exactly the
          // bug already fixed for parser failures a few lines above — same
          // remedy, same reason.
          //
          // Throw so it lands in `runChatEngineLoop`'s outer catch (site 3),
          // which owns the whole failure ritual: error chunk, trace events,
          // `onEngineError`, and the reporter. Deliberately NOT forwarded
          // here — site 3's `emitError` writes the single error chunk, so the
          // wire still carries exactly one.
          const errorText =
            typeof (chunk as { errorText?: unknown }).errorText === "string"
              ? (chunk as { errorText: string }).errorText
              : String((chunk as { errorText?: unknown }).errorText ?? "");
          const parsed = parseStreamErrorChunkText(errorText);
          reportToolNameRejection(parsed, toolProvider);
          // Classified HERE, where the structured body still exists. By the
          // time site 3 sees this it is an Error whose message is a sentence;
          // `describeError` could not recover the guardrail code, and the
          // ownership verdict depends on it. NOT the non-OK classifier: this
          // `statusCode` is the upstream provider's, not our backend's — see
          // {@link describeStreamErrorChunkFailure}.
          const normalized = describeStreamErrorChunkFailure(
            parsed.statusCode,
            errorText,
            parsed.code,
            dispatchPath !== undefined ? { endpointPath: dispatchPath } : undefined,
          );
          throw Object.assign(new Error(parsed.message), {
            normalized,
            ...(parsed.code ? { failureCode: parsed.code } : {}),
            // The backend categorizing its own model call, kept STRUCTURED
            // for site 3's `onEngineError` so an eval can tell a provider 503
            // from a server failure without reading the sentence.
            ...(parsed.code
              ? {
                  infraEvidence: backendModelEvidence(
                    parsed.code,
                    parsed.statusCode,
                  ),
                }
              : {}),
            ...(parsed.code === PROVIDER_NOT_ALLOWLISTED_CODE
              ? { clientErrorText: providerNotAllowlistedErrorText(parsed) }
              : parsed.code
                ? { clientErrorText: JSON.stringify(parsed) }
                : {}),
          });
        }

        default:
          // Forward other chunks (step-start, etc.) — only ones the browser
          // can parse. One it can't would fail the whole turn.
          if (await clientAcceptsBackendChunk(chunk, rejectedChunkTypes)) {
            writer.write(chunk);
          }
      }
    }
  } finally {
    if (abortListener && abortSignal) {
      abortSignal.removeEventListener("abort", abortListener);
    }
    reader.releaseLock();
  }

  flushText();
  flushReasoning();
  // If we exited the read loop because of an abort, surface it so the
  // caller can take the silent-cancellation path (no error, no finish).
  if (abortSignal?.aborted) {
    throw abortSignal.reason instanceof Error
      ? abortSignal.reason
      : Object.assign(new Error("Aborted"), { name: "AbortError" });
  }
  return {
    contentParts,
    hasToolCalls,
    suppressedToolCalls,
    finishChunk,
    firstChunkAt,
    toolInputErrors,
    rejectedToolCalls,
    unfinishedToolNames: [...unfinishedTools.values()],
  };
}

/**
 * Emit tool results to the client stream.
 * Called after tools have been executed locally.
 */
async function emitToolResults(
  writer: StepContext["writer"],
  mcpClientManager: MCPClientManager,
  newMessages: ModelMessage[],
  traceTurn?: LiveTraceTurnContext,
  stepIndex?: number,
  // PR 5b-pre: optional chunk-level callback so eval's backend stream
  // runner (PR 5b) can emit the `tool_result` SSE event. Chat /
  // synthetic don't supply this callback — the UI writer + trace event
  // still fire unchanged. PR 14: a returned promise is awaited so the
  // eval render hook completes before the engine's next step.
  onToolResult?: (event: MCPJamToolResultEvent) => void | Promise<void>,
  notDispatched?: true,
): Promise<void> {
  for (const msg of newMessages) {
    if (msg?.role === "tool") {
      const toolMsg = msg as ToolModelMessage;
      for (const part of toolMsg.content) {
        if (part.type === "tool-result") {
          const toolName =
            typeof (part as any).toolName === "string"
              ? ((part as any).toolName as string)
              : undefined;
          const serverId =
            typeof (part as any).serverId === "string"
              ? ((part as any).serverId as string)
              : undefined;
          // Some tool outputs have a model-facing `output` and a raw MCP
          // `result`. UI must use the raw result when the model-facing copy
          // drops fields widgets need (structuredContent) or turns images into
          // media parts for the model.
          const rawResult = (part as any).result;
          const rawOutput =
            rawResult &&
            typeof rawResult === "object" &&
            ("structuredContent" in rawResult ||
              isModelVisibleImageOutput(part.output))
              ? rawResult
              : (part.output ?? rawResult);

          let outputForUi: unknown = rawOutput;
          if (rawOutput && typeof rawOutput === "object") {
            const rawOutputObj = rawOutput as Record<string, unknown>;
            const existingMeta =
              rawOutputObj._meta &&
              typeof rawOutputObj._meta === "object" &&
              rawOutputObj._meta !== null
                ? (rawOutputObj._meta as Record<string, unknown>)
                : {};
            const toolMeta =
              serverId && toolName
                ? (mcpClientManager.getAllToolsMetadata(serverId)[toolName] ??
                  {})
                : {};

            // Include descriptor metadata in streamed output so shared/minimal chat
            // can render app widgets without a tools/list prefetch.
            outputForUi = {
              ...rawOutputObj,
              _meta: {
                ...toolMeta,
                ...existingMeta,
                ...(serverId ? { _serverId: serverId } : {}),
              },
            };
          }

          // Prefer full result (with _meta/structuredContent) for UI. No
          // providerExecuted: emulated tools are client/Convex-executed.
          emitToolOutput(writer, {
            toolCallId: part.toolCallId,
            output: outputForUi,
            providerMetadata: part.providerOptions,
          });

          if (traceTurn && typeof stepIndex === "number") {
            const errorText =
              part.output?.type === "error-text" &&
              typeof part.output.value === "string"
                ? part.output.value
                : undefined;
            writeTraceEvent(writer, {
              type: "tool_result",
              turnId: traceTurn.turnId,
              promptIndex: traceTurn.promptIndex,
              stepIndex,
              toolCallId: part.toolCallId,
              toolName: toolName ?? part.toolName ?? "unknown",
              output: outputForUi,
              errorText,
              serverId,
            });
            // PR 5b-pre: fire chunk-level callback. `isError` matches
            // the AI SDK's error-text output discriminator (same shape
            // PR 5a's adapter uses for its `tool_result` SSE event).
            if (onToolResult) {
              const refusalSpan = traceTurn.turnSpans.find((span) =>
                span.category === "tool" &&
                span.toolCallId === part.toolCallId &&
                span.stepIndex === stepIndex &&
                (span.clientRefused === true || span.clientDenial === "refused"),
              );
              try {
                await onToolResult({
                  toolCallId: part.toolCallId,
                  toolName: toolName ?? part.toolName,
                  output: outputForUi,
                  // PR 14: raw implementation result (unscrubbed) for the
                  // eval widget render hook; absent on parts without the
                  // `result:` UI-hydration extra.
                  rawResult: (part as { result?: unknown }).result,
                  isError: part.output?.type === "error-text" || part.output?.type === "error-json",
                  ...(refusalSpan && { refusalSpan }),
                  ...(notDispatched && { notDispatched }),
                  stepIndex,
                  promptIndex: traceTurn.promptIndex,
                  serverId,
                });
              } catch (error) {
                logger.warn(
                  "[mcpjam-stream-handler] onToolResult callback failed",
                  {
                    error:
                      error instanceof Error ? error.message : String(error),
                  },
                );
              }
            }
          }
        }
      }
    }
  }
}

/**
 * Emit tool-input-available events for inherited unresolved tool calls.
 * These are tool calls from previous messages that haven't been executed yet.
 */
function emitInheritedToolCalls(
  writer: StepContext["writer"],
  messageHistory: ModelMessage[],
  beforeStepLength: number,
  // PR 5b-pre review fix (Cursor Medium "Resumed approvals skip
  // onToolCall"): symmetric counterpart of the denial-path
  // `onToolResult` fix. This path writes `tool-input-available` UI
  // chunks for inherited unresolved calls — eval's PR 5b wiring needs
  // `onToolCall` to fire here too, otherwise it would see orphan
  // `tool_result` events later without a matching `tool_call`.
  tools?: ToolSet,
  traceTurn?: LiveTraceTurnContext,
  stepIndex?: number,
  onToolCall?: (event: MCPJamToolCallEvent) => void,
) {
  // Collect existing tool result IDs
  const existingResultIds = new Set<string>();
  for (const msg of messageHistory) {
    if (msg?.role === "tool") {
      const toolMsg = msg as ToolModelMessage;
      for (const part of toolMsg.content) {
        if (part.type === "tool-result") {
          existingResultIds.add(part.toolCallId);
        }
      }
    }
  }

  // Emit for inherited tool calls (before this step) that don't have results
  for (let i = 0; i < beforeStepLength; i++) {
    const msg = messageHistory[i];
    if (msg?.role === "assistant") {
      const assistantMsg = msg as AssistantModelMessage;
      if (!Array.isArray(assistantMsg.content)) continue;
      for (const part of assistantMsg.content) {
        if (
          part.type === "tool-call" &&
          !existingResultIds.has(part.toolCallId) &&
          // Not issued by this server (MJ-009): the browser is never asked to
          // run it, whichever path re-introduces calls.
          !isMarkedUnverifiedCall(part.providerOptions)
        ) {
          emitToolInput(writer, {
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            input: part.input ?? {},
            ...(part.providerOptions
              ? { providerMetadata: part.providerOptions }
              : {}),
          });
          // PR 5b-pre review fix (Cursor Medium): fire `onToolCall`
          // for inherited unresolved calls so PR 5b's eval wiring
          // sees a matching `tool_call` before any `tool_result`.
          if (onToolCall && traceTurn && typeof stepIndex === "number") {
            try {
              onToolCall({
                toolCallId: part.toolCallId,
                toolName: part.toolName,
                input: part.input,
                stepIndex,
                promptIndex: traceTurn.promptIndex,
                serverId: tools
                  ? readToolServerId(tools, part.toolName)
                  : undefined,
              });
            } catch (error) {
              logger.warn(
                "[mcpjam-stream-handler] onToolCall callback failed (inherited)",
                {
                  error: error instanceof Error ? error.message : String(error),
                },
              );
            }
          }
        }
      }
    }
  }
}

/**
 * Handle pending tool approvals from the previous request.
 * When the client responds with approval/denial decisions, this function
 * processes them: executes approved tools and emits denied notifications.
 *
 * AN APPROVAL IS HONORED ONLY IF THE SERVER ISSUED IT (MJ-008). Every part of
 * the pause arrives in client-sent history — the call, its arguments, the
 * request and the answer — so "approved" is checked against the approval id
 * the server minted for exactly that call, caller and conversation
 * (`tool-approval-token.ts`). An approval that does not verify is a DENIAL,
 * logged and answered with {@link UNVERIFIED_APPROVAL_RESULT}. And only the
 * calls a verified approval covers are executed here: a sibling sitting
 * unresolved in the same history is not the approval's to authorize.
 *
 * On a client-sent history an approval also runs its call only ONCE: it is
 * claimed immediately before the call runs (`claimToolApproval`), and an
 * approval that was already claimed is answered with
 * {@link USED_APPROVAL_RESULT} instead of running the call again. One whose
 * claim could not be confirmed is answered with
 * {@link UNCONFIRMED_APPROVAL_RESULT}, and one that comes back after its
 * lifetime with {@link EXPIRED_APPROVAL_RESULT}. All three reach the user as
 * an error on the tool card with that reason, not as a bare denial. The one
 * exception is a resume of the call its approval started: the resume finishes
 * that call, so it is neither run nor refused here (see
 * `approved-call-resume.ts` for why that keeps the approval single-use).
 *
 * Returns the approved calls left unanswered because one of them paused.
 */
async function handlePendingApprovals(
  writer: StepContext["writer"],
  messageHistory: ModelMessage[],
  tools: ToolSet,
  mcpClientManager: MCPClientManager,
  approvalBinding: ToolApprovalBinding,
  traceTurn?: LiveTraceTurnContext,
  stepIndex?: number,
  abortSignal?: AbortSignal,
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults,
  // PR 5b-pre: propagate the chunk-level callbacks so denial /
  // resumed-approval / approved-tool-result emissions all fire them.
  onToolResult?: (event: MCPJamToolResultEvent) => void | Promise<void>,
  // PR 5b-pre review fix (Cursor Medium): resumed-approval branch
  // emits `tool-input-available` UI chunks — `onToolCall` must fire
  // here too so PR 5b's wiring doesn't see orphan `tool_result`.
  onToolCall?: (event: MCPJamToolCallEvent) => void,
  // The history came from the request body (MJ-008): each verified approval
  // runs its call once.
  singleUseApprovals?: boolean,
  checkResumedCall?: (name: string, input: unknown) => Promise<string | undefined>,
  // The paused call an MRTR / scope step-up resume on this request finishes.
  resumedToolCallId?: string,
): Promise<ReadonlySet<string>> {
  // Build approvalId → toolCallId map, toolCallId → tool call map,
  // and toolCallId → assistant message index map from assistant messages
  const approvalIdToToolCallId = new Map<string, string>();
  const toolCallById = new Map<string, { toolName: string; input: unknown }>();
  const toolCallIdToAssistantIdx = new Map<string, number>();
  // Calls the history marks as not issued by this server (MJ-009).
  const unissuedToolCallIds = new Set<string>();
  for (let i = 0; i < messageHistory.length; i++) {
    const msg = messageHistory[i];
    if (msg?.role === "assistant") {
      const assistantMsg = msg as AssistantModelMessage;
      if (!Array.isArray(assistantMsg.content)) continue;
      for (const part of assistantMsg.content) {
        if (part.type === "tool-approval-request" && part.approvalId) {
          approvalIdToToolCallId.set(part.approvalId, part.toolCallId);
        }
        if (part.type === "tool-call" && part.toolCallId) {
          toolCallById.set(part.toolCallId, {
            toolName: part.toolName,
            input: part.input,
          });
          toolCallIdToAssistantIdx.set(part.toolCallId, i);
          if (isMarkedUnverifiedCall(part.providerOptions)) {
            unissuedToolCallIds.add(part.toolCallId);
          }
        }
      }
    }
  }

  if (approvalIdToToolCallId.size === 0) return new Set();

  // Collect existing tool-result IDs once to avoid re-processing approvals
  const existingResultIds = new Set<string>();
  for (const msg of messageHistory) {
    if (msg?.role === "tool") {
      const toolMsg = msg as ToolModelMessage;
      for (const part of toolMsg.content) {
        if (part.type === "tool-result") {
          existingResultIds.add(part.toolCallId);
        }
      }
    }
  }

  // Scan tool messages for approval responses
  const approvedToolCallIds = new Set<string>();
  const deniedToolCallIds = new Set<string>();
  // Denials the SERVER made because an approval did not verify, and the
  // model-visible reason for each. A user's own denial keeps its old text.
  const unverifiedToolCallIds = new Set<string>();
  // Approvals the server issued for exactly this call that it still did not
  // run — expired, or already used — with the reason. The user approved these,
  // so the reason is shown to them as well as the model, not a bare denial.
  const refusedApprovalReasons = new Map<string, string>();
  const answeredApprovalIds = new Set<string>();

  for (const msg of messageHistory) {
    if (msg?.role === "tool") {
      const toolMsg = msg as ToolModelMessage;
      for (const part of toolMsg.content) {
        if (part.type === "tool-approval-response" && part.approvalId) {
          const toolCallId = approvalIdToToolCallId.get(part.approvalId);
          if (!toolCallId) continue;
          // A call this server did not issue is neither approved nor denied
          // here: nothing about it goes to the browser, and
          // `settleUnapprovedHistoryToolCalls` answers it silently.
          if (unissuedToolCallIds.has(toolCallId)) continue;
          // One answer per approval: a repeated response is not a second use.
          if (answeredApprovalIds.has(part.approvalId)) continue;
          answeredApprovalIds.add(part.approvalId);

          if (!part.approved) {
            deniedToolCallIds.add(toolCallId);
            continue;
          }
          // Already answered in the history: nothing here runs it again, so
          // there is nothing to check. Checking would re-refuse, and re-log,
          // every past approval once its lifetime ends, on every later turn.
          if (existingResultIds.has(toolCallId)) {
            approvedToolCallIds.add(toolCallId);
            continue;
          }

          const call = toolCallById.get(toolCallId);
          const verdict = call
            ? verifyToolApprovalId({
                approvalId: part.approvalId,
                call: {
                  toolCallId,
                  toolName: call.toolName,
                  input: call.input,
                },
                binding: approvalBinding,
              })
            : ({ ok: false, reason: "malformed" } as const);
          if (approvalStartedResumedCall({ toolCallId, resumedToolCallId, verdict })) {
            continue;
          }
          if (verdict.ok) {
            // ONCE (MJ-008). Claimed only for a call this server is about to
            // run: a browser-fulfilled tool is run by the browser.
            const runsHere =
              typeof (
                tools as Record<string, { execute?: unknown } | undefined>
              )[call?.toolName ?? ""]?.execute === "function";
            const claim =
              singleUseApprovals && runsHere
                ? await claimToolApproval(part.approvalId)
                : "claimed";
            if (claim !== "claimed") {
              if (approvalWaitsForItsOwnResume({ resumedToolCallId, refusal: claim })) {
                continue;
              }
              logger.warn(
                claim === "already_claimed"
                  ? "[mcpjam-stream-handler] approval already used; not running the call again"
                  : "[mcpjam-stream-handler] approval claim not confirmed; not running the call",
                { toolCallId, toolName: call?.toolName },
              );
              deniedToolCallIds.add(toolCallId);
              refusedApprovalReasons.set(
                toolCallId,
                claim === "already_claimed"
                  ? USED_APPROVAL_RESULT
                  : UNCONFIRMED_APPROVAL_RESULT,
              );
              continue;
            }
            approvedToolCallIds.add(toolCallId);
            continue;
          }
          // The server issued it for exactly this call, but the answer came
          // back after its lifetime ended. Nothing runs, and the reason says
          // so rather than reading as a denial.
          if (verdict.reason === "expired") {
            if (approvalWaitsForItsOwnResume({ resumedToolCallId, refusal: "expired" })) {
              continue;
            }
            logger.info(
              "[mcpjam-stream-handler] approval expired before it came back; not running the call",
              { toolCallId, toolName: call?.toolName },
            );
            deniedToolCallIds.add(toolCallId);
            refusedApprovalReasons.set(toolCallId, EXPIRED_APPROVAL_RESULT);
            continue;
          }
          // A deployment that cannot sign keeps the legacy trust for the
          // tools that allow it — nothing that must verify is ever built
          // there with an approval to answer.
          if (
            verdict.reason === "no_key" &&
            call &&
            !requiresServerVerifiedApproval(tools[call.toolName])
          ) {
            if (!warnedLegacyUnsignedApproval) {
              warnedLegacyUnsignedApproval = true;
              logger.warn(
                "[mcpjam-stream-handler] no tool-approval signing key on this deployment; honoring approvals unverified",
              );
            }
            approvedToolCallIds.add(toolCallId);
            continue;
          }
          logger.warn(
            "[mcpjam-stream-handler] approval did not verify; treating it as denied",
            {
              toolCallId,
              toolName: call?.toolName,
              reason: verdict.reason,
            },
          );
          deniedToolCallIds.add(toolCallId);
          unverifiedToolCallIds.add(toolCallId);
        }
      }
    }
  }

  if (checkResumedCall) {
    for (const id of approvedToolCallIds) {
      const call = toolCallById.get(id);
      if (!call || existingResultIds.has(id)) continue;
      const reason = await checkResumedCall(call.toolName, call.input);
      if (!reason) continue;
      approvedToolCallIds.delete(id);
      deniedToolCallIds.add(id);
      refusedApprovalReasons.set(id, reason);
      const index = toolCallIdToAssistantIdx.get(id);
      const assistant = index === undefined ? undefined : messageHistory[index];
      if (assistant?.role === "assistant" && Array.isArray(assistant.content)) {
        assistant.content = assistant.content.map((part) =>
          part.type === "tool-call" && part.toolCallId === id
            ? { ...part, providerOptions: markRejectedToolCallMetadata(part.providerOptions) }
            : part
        );
      }
    }
  }

  if (approvedToolCallIds.size === 0 && deniedToolCallIds.size === 0) {
    return new Set();
  }

  // RE-INTRODUCE EVERY UNRESOLVED CALL BEFORE ANY ANSWER GOES OUT.
  //
  // This response is a NEW one. The client's reducer looks for a tool part on
  // the message it is currently building, so every chunk below that names a
  // tool call from the PREVIOUS response — `tool-output-denied`, and the
  // results `emitToolResults` writes — needs that call re-introduced first or
  // the client throws `No tool invocation found for tool call ID "…"` and ends
  // the turn with a red banner, after the tools have already run.
  //
  // EVERY unresolved call this server issued, not only the approved ones —
  // a call the history marks as not issued is never re-introduced: a DENIED call's
  // `tool-output-denied` is written below, and nothing had introduced it. A
  // SIBLING that never needed approval is re-introduced too — though since
  // MJ-008 it is no longer RUN here. The pause now drains the step's
  // approval-free calls before it stops (see `processOneStep`), so a sibling
  // still unresolved at this point is one this server never scheduled, and an
  // approval for a different call is not its authorization. A client-sent
  // history answers it with `UNAPPROVED_HISTORY_CALL_RESULT` right after this.
  //
  // Idempotent by construction: the helper skips any call that already has a
  // result, so a second pass over the same history emits nothing.
  emitInheritedToolCalls(
    writer,
    messageHistory,
    messageHistory.length,
    tools,
    traceTurn,
    stepIndex,
    onToolCall,
  );

  // Emit denied tool notifications to the client and add tool-result entries
  // to messageHistory so the LLM knows which tools were denied.
  // NOTE: convertToModelMessages does NOT produce tool-results for denied tools
  // because the client-side state is 'approval-responded', not 'output-denied'.
  if (deniedToolCallIds.size > 0) {
    // Group denied results by assistant message index
    const deniedByAssistantIdx = new Map<number, ToolResultPart[]>();

    for (const toolCallId of deniedToolCallIds) {
      if (existingResultIds.has(toolCallId)) continue;
      const toolName = toolCallById.get(toolCallId)?.toolName ?? "unknown";
      const refusal = refusedApprovalReasons.get(toolCallId);
      const denialText =
        refusal ??
        (unverifiedToolCallIds.has(toolCallId)
          ? UNVERIFIED_APPROVAL_RESULT
          : "Tool execution denied by user.");
      if (refusal) {
        // The user approved this call: the card shows why it did not run.
        emitToolOutputError(writer, { toolCallId, errorText: refusal });
      } else {
        emitToolOutputDenied(writer, { toolCallId });
      }

      if (traceTurn && typeof stepIndex === "number") {
        writeTraceEvent(writer, {
          type: "tool_result",
          turnId: traceTurn.turnId,
          promptIndex: traceTurn.promptIndex,
          stepIndex,
          toolCallId,
          toolName,
          output: {
            type: "error-text",
            value: denialText,
          },
          errorText: denialText,
        });
        // PR 5b-pre review fix (Cursor Medium "Denied approval skips
        // onToolResult"): the denial path writes the trace event
        // inline without going through `emitToolResults`, so the
        // `onToolResult` callback wasn't firing. Auto-deny via
        // `processOneStep` does fire it through the
        // `emitToolResults` → callback chain; denial via
        // `handlePendingApprovals` needs the symmetric call here so
        // PR 5b's eval wiring sees `tool_result` SSE events for
        // denied tools on resumed approval turns.
        if (onToolResult) {
          try {
            await onToolResult({
              toolCallId,
              toolName,
              output: {
                type: "error-text",
                value: denialText,
              },
              isError: true,
              notDispatched: true,
              stepIndex,
              promptIndex: traceTurn.promptIndex,
              serverId: undefined,
            });
          } catch (error) {
            logger.warn(
              "[mcpjam-stream-handler] onToolResult callback failed (denial path)",
              {
                error: error instanceof Error ? error.message : String(error),
              },
            );
          }
        }
      }

      const part: ToolResultPart = {
        type: "tool-result",
        toolCallId,
        toolName,
        output: {
          type: "error-text",
          value: denialText,
        },
      };

      const assistantIdx = toolCallIdToAssistantIdx.get(toolCallId);
      if (assistantIdx !== undefined) {
        if (!deniedByAssistantIdx.has(assistantIdx))
          deniedByAssistantIdx.set(assistantIdx, []);
        deniedByAssistantIdx.get(assistantIdx)!.push(part);
      }
    }

    if (deniedByAssistantIdx.size > 0) {
      // Insert right after corresponding assistant messages (reverse order to preserve indices)
      const sortedKeys = [...deniedByAssistantIdx.keys()].sort((a, b) => b - a);
      for (const idx of sortedKeys) {
        messageHistory.splice(idx + 1, 0, {
          role: "tool",
          content: deniedByAssistantIdx.get(idx)!,
        } as ModelMessage);
      }
    }
  }

  // Execute approved tools: collect tool calls that were approved but don't have results yet.
  // NOTE: This must run AFTER denied results are spliced in above.
  // executeToolCallsFromMessages skips tool-call IDs that already have results
  // (via existingToolResultIds), so the denied results prevent double-execution.
  const needsExecution = [...approvedToolCallIds].some(
    (id) => !existingResultIds.has(id),
  );

  if (!needsExecution) return new Set();
  // The `tool-input-available` chunks these results attach to were written
  // above, for every unresolved call rather than only the approved ones — see
  // the comment there for why the difference matters. An approved call that
  // pauses (it asks the user something, or needs a sign-in) pauses the turn.
  const run = await runToolCallsUntilPause({
    messageHistory,
    toolCallIds: approvedToolCallIds,
    run: () =>
      executeToolCallsFromMessages(messageHistory, {
        tools: tools as Record<string, any>,
        modelVisibleMcpToolResults,
        readLinkedResource: readLinkedMcpResourceWithManager(mcpClientManager),
        // ONLY the calls a verified approval covers (MJ-008). Every other
        // unresolved call in this history arrived from the client with nothing
        // the server issued behind it.
        filterToolCall: ({ toolCallId }) => approvedToolCallIds.has(toolCallId),
        // Defense-in-depth for client-fulfilled tools (app_*/ui_*): the client
        // resolves an APPROVED ui_* call by executing it and shipping the
        // tool-result directly, so an approval response without a result
        // should never reach us — but if a stale client sends one anyway,
        // skip the no-execute entry (the loop re-pauses for client
        // fulfillment) instead of throwing and 500ing the whole turn.
        skipNonExecutableTools: true,
        ...(abortSignal ? { abortSignal } : {}),
      }),
  });
  await emitToolResults(
    writer,
    mcpClientManager,
    run.results,
    traceTurn,
    stepIndex,
    onToolResult,
  );
  return run.paused ? run.unanswered : new Set();
}

/**
 * Tool-call ids present in a history, whatever their state. Taken from the
 * turn's INITIAL messages, it names every call this request inherited rather
 * than produced.
 */
function collectToolCallIds(messages: ModelMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const msg of messages) {
    if (msg?.role !== "assistant") continue;
    const content = (msg as AssistantModelMessage).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part.type === "tool-call" && part.toolCallId)
        ids.add(part.toolCallId);
    }
  }
  return ids;
}

/**
 * Answer, without running, every server-executable tool call a CLIENT-SENT
 * history carried in unresolved and no verified approval covered (MJ-008).
 *
 * Runs after `handlePendingApprovals`, so what is left is exactly the set the
 * server never authorized: a call invented in the history, an approved
 * call's unapproved sibling, a call stranded by a stopped turn. Before this
 * the loop ran all of them after its first model step, with whatever
 * arguments the history held.
 *
 * Answered rather than left unresolved: an unanswered call is an invalid
 * history for the next model request and would be re-introduced on every
 * step. Client-fulfilled tools (`ui_*`, `page_*`, app tools) are left alone —
 * the browser, not this server, runs those, and it answers them itself.
 *
 * Except a call the history marks as not issued by this server (MJ-009): the
 * browser has nothing to answer for it, so it is answered here too, whatever
 * its tool, and SILENTLY — re-sending it would ask the browser to run it. The
 * model is never shown it or its answer (`presentHistoryForModel`).
 */
/**
 * Answer inherited calls a mid-session sign-in suspended, before the
 * approval settlement below would answer them as unapproved. The answer is
 * the reason-aware cancel text, never a run: the user moved on without
 * signing in. Each call is re-introduced on this response first, like the
 * unapproved ones, so the client has a part to attach the answer to.
 */
async function settleSuspendedSignInHistoryToolCalls(args: {
  writer: StepContext["writer"];
  messageHistory: ModelMessage[];
  tools: ToolSet;
  mcpClientManager: MCPClientManager;
  traceTurn: LiveTraceTurnContext;
  stepIndex: number;
  settle: SettleSuspendedToolCall;
  onToolResult?: (event: MCPJamToolResultEvent) => void | Promise<void>;
  onToolCall?: (event: MCPJamToolCallEvent) => void;
}): Promise<void> {
  const answers = await settleSuspendedHistoryToolCalls({
    messageHistory: args.messageHistory,
    settle: args.settle,
  });
  if (answers.length === 0) return;
  const calls = new Map<string, ToolCallPart>();
  for (const msg of args.messageHistory) {
    if (msg?.role !== "assistant") continue;
    const content = (msg as AssistantModelMessage).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part.type === "tool-call") calls.set(part.toolCallId, part);
    }
  }
  for (const answer of answers) {
    for (const result of (answer as ToolModelMessage).content) {
      if (result.type !== "tool-result") continue;
      const part = calls.get(result.toolCallId);
      if (!part) continue;
      emitToolInput(args.writer, {
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        input: part.input ?? {},
        ...(part.providerOptions
          ? { providerMetadata: part.providerOptions }
          : {}),
      });
      if (args.onToolCall) {
        try {
          args.onToolCall({
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            input: part.input,
            stepIndex: args.stepIndex,
            promptIndex: args.traceTurn.promptIndex,
            serverId: readToolServerId(args.tools, part.toolName),
          });
        } catch (error) {
          logger.warn(
            "[mcpjam-stream-handler] onToolCall callback failed (suspended sign-in call)",
            { error: error instanceof Error ? error.message : String(error) },
          );
        }
      }
    }
  }
  await emitToolResults(
    args.writer,
    args.mcpClientManager,
    answers,
    args.traceTurn,
    args.stepIndex,
    args.onToolResult,
    true,
  );
}

async function settleUnapprovedHistoryToolCalls(args: {
  writer: StepContext["writer"];
  messageHistory: ModelMessage[];
  inheritedToolCallIds: ReadonlySet<string>;
  tools: ToolSet;
  mcpClientManager: MCPClientManager;
  traceTurn: LiveTraceTurnContext;
  stepIndex: number;
  onToolResult?: (event: MCPJamToolResultEvent) => void | Promise<void>;
  onToolCall?: (event: MCPJamToolCallEvent) => void;
}): Promise<void> {
  const { messageHistory, tools } = args;
  const resultIds = new Set<string>();
  for (const msg of messageHistory) {
    if (msg?.role !== "tool") continue;
    for (const part of (msg as ToolModelMessage).content) {
      if (part.type === "tool-result") resultIds.add(part.toolCallId);
    }
  }

  const byAssistantIdx = new Map<number, ToolCallPart[]>();
  // Answered without a word to the browser; see the doc comment.
  const unissued = new Set<string>();
  for (let i = 0; i < messageHistory.length; i++) {
    const msg = messageHistory[i];
    if (msg?.role !== "assistant") continue;
    const content = (msg as AssistantModelMessage).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (
        part.type !== "tool-call" ||
        !args.inheritedToolCallIds.has(part.toolCallId) ||
        resultIds.has(part.toolCallId) ||
        // The provider ran it and answered it inside the assistant message.
        part.providerExecuted === true
      ) {
        continue;
      }
      if (isMarkedUnverifiedCall(part.providerOptions)) {
        unissued.add(part.toolCallId);
      } else {
        // A registered tool without `execute` is fulfilled by the browser.
        const registered = (tools as Record<string, { execute?: unknown }>)[
          part.toolName
        ];
        if (registered && typeof registered.execute !== "function") continue;
      }
      const bucket = byAssistantIdx.get(i) ?? [];
      bucket.push(part as ToolCallPart);
      byAssistantIdx.set(i, bucket);
    }
  }
  if (byAssistantIdx.size === 0) return;

  const settled = [...byAssistantIdx.values()].flat();
  logger.warn(
    "[mcpjam-stream-handler] client-sent history carried unresolved tool calls with no verified approval; answering without running them",
    {
      count: settled.length,
      notIssued: unissued.size,
      toolNames: [...new Set(settled.map((part) => part.toolName))],
    },
  );

  // Re-introduce each call on THIS response before answering it — the
  // client's reducer needs a part to attach the answer to.
  for (const part of settled) {
    if (unissued.has(part.toolCallId)) continue;
    emitToolInput(args.writer, {
      toolCallId: part.toolCallId,
      toolName: part.toolName,
      input: part.input ?? {},
      ...(part.providerOptions
        ? { providerMetadata: part.providerOptions }
        : {}),
    });
    if (args.onToolCall) {
      try {
        args.onToolCall({
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: part.input,
          stepIndex: args.stepIndex,
          promptIndex: args.traceTurn.promptIndex,
          serverId: readToolServerId(tools, part.toolName),
        });
      } catch (error) {
        logger.warn(
          "[mcpjam-stream-handler] onToolCall callback failed (unapproved history call)",
          { error: error instanceof Error ? error.message : String(error) },
        );
      }
    }
  }

  const answers: ModelMessage[] = [];
  const sortedKeys = [...byAssistantIdx.keys()].sort((a, b) => b - a);
  for (const idx of sortedKeys) {
    const content = byAssistantIdx.get(idx)!.map((part): ToolResultPart => ({
      type: "tool-result",
      toolCallId: part.toolCallId,
      toolName: part.toolName,
      output: { type: "error-text", value: UNAPPROVED_HISTORY_CALL_RESULT },
    }));
    messageHistory.splice(idx + 1, 0, {
      role: "tool",
      content,
    } as ModelMessage);
    const emitted = content.filter((part) => !unissued.has(part.toolCallId));
    if (emitted.length > 0) {
      answers.unshift({ role: "tool", content: emitted } as ModelMessage);
    }
  }
  await emitToolResults(
    args.writer,
    args.mcpClientManager,
    answers,
    args.traceTurn,
    args.stepIndex,
    args.onToolResult,
  );
}

/**
 * Process a single step of the agentic loop.
 * Calls Convex, streams the response, and executes tools if needed.
 */
async function processOneStep(ctx: StepContext): Promise<{
  shouldContinue: boolean;
  didEmitFinish: boolean;
  failed?: true;
  scopePause?: { toolCallId?: string };
  approvalToolCallIds?: string[];
  /** The model's own finish reason, on a step that ended the turn with a reply. */
  modelFinishReason?: string;
}> {
  const {
    writer,
    messageHistory,
    toolDefs,
    tools,
    authHeader,
    scenarioId,
    accessVersion,
    projectId,
    modelId,
    provider,
    temperature,
    mcpClientManager,
    selectedServers,
    approvalDecisions,
    approvalBinding,
    historyPresentation,
    modelVisibleMcpToolResults,
    approvalMode,
    stepIndex,
    isFinalStep,
    usedToolCallIds,
    traceTurn,
    progressivePlan,
    discoveryState,
    // PR 5b-pre chunk-level callbacks (optional, propagated from
    // MCPJamHandlerOptions through runChatEngineLoop).
    onToolCall,
    onToolResult,
    // PR 5b-followup-2 structured-error callback.
    onEngineError,
    onModelHandover,
    failureReporter,
    failureCapture,
    // Browser-rendered MCP App eval PR 2: advertised-tool narrowing hook.
    prepareAdvertisedTools,
  } = ctx;

  const eligible = await applyPrepareAdvertisedTools({
    defaultToolNames: toolDefs.map((def) => def.name),
    stepIndex,
    prepareAdvertisedTools,
    onWarn: (message, meta) => logger.warn(`[mcpjam-stream-handler] ${message}`, meta),
  });
  const stepTools = planDiscoveryStep(eligible, progressivePlan, discoveryState);
  const shown = new Set(stepTools.shown);
  const callable = new Set(stepTools.callable);
  const deferred = new Set(stepTools.hidden);
  const activeToolDefs = toolDefs.filter((def) => shown.has(def.name));
  const hiddenToolDefs = toolDefs.filter((def) => deferred.has(def.name));

  // The last allowed step answers instead of calling tools. A turn that ends on
  // tool results is one the browser's `shouldAutoResumeTurn` resumes, into a
  // turn with no steps left. Tools stay advertised because the history still
  // holds tool calls. A caller's own `toolChoice` in `extraBodyFields` (hosted
  // evals) still wins.
  const toolChoice = isFinalStep ? ("none" as const) : undefined;
  const callerToolChoice = ctx.extraBodyFields?.toolChoice;
  const isCallerToolChoiceNone =
    callerToolChoice === "none" ||
    (typeof callerToolChoice === "object" &&
      callerToolChoice !== null &&
      (callerToolChoice as { type?: unknown }).type === "none");
  const isAutomaticFinalStep =
    Boolean(isFinalStep) && callerToolChoice === undefined;
  const enforceNoToolExecution = isAutomaticFinalStep || isCallerToolChoiceNone;

  const { abortSignal } = ctx;
  if (abortSignal?.aborted) {
    throw abortSignal.reason instanceof Error
      ? abortSignal.reason
      : Object.assign(new Error("Aborted"), { name: "AbortError" });
  }

  const beforeStepLength = messageHistory.length;
  const stepStartAbs = Date.now();
  let llmStartAbs = stepStartAbs;
  const turnMs = (abs: number) => abs - traceTurn.turnStartedAt;
  const openStep: partialTurn.OpenStep = {
    spanId: formatBackendStepSpanId(traceTurn.promptIndex, stepIndex),
    promptIndex: traceTurn.promptIndex,
    stepIndex,
    startMs: turnMs(stepStartAbs),
    modelId,
    provider,
  };
  traceTurn.openStep = openStep;
  const prepared = await hostedContextCompaction.prepareHostedContextCompactionStep(ctx);
  const { result: preparedCompaction, messages: requestMessages, startIndex } = prepared;
  const providerSystemPrompt = normalizeSystemPromptForProvider(prepared.systemPrompt);

  // Keep current-turn reasoning while cleaning only the outgoing provider copy.
  const backendMessages = hostedMessagesWithoutEmptyText(
    scrubMessagesForBackend(
      requestMessages,
      tools,
      mcpClientManager,
      selectedServers,
      startIndex ?? traceTurn.promptMessageStartIndex,
      usesOpenAiResponsesApi(ctx.endpointPath, ctx.extraBodyFields),
    ),
    modelId,
    provider,
  );
  const scrubbedMessages = historyPresentation
    ? presentHistoryForModel(backendMessages, tools, historyPresentation)
    : backendMessages;
  const finalStepInstruction = resolveFinalStepInstruction({
    isAutomaticFinalStep,
    hostStyle: ctx.hostStyle,
    modelId,
    provider,
    endpointPath: ctx.endpointPath,
    sourceType: ctx.sourceType,
  });
  const outgoingMessages = finalStepInstruction
    ? [
        ...scrubbedMessages,
        { role: "user", content: finalStepInstruction } as ModelMessage,
      ]
    : scrubbedMessages;

  const normalizeToolCallId = createToolCallIdNormalizer(
    usedToolCallIds,
    stepIndex,
  );

  // The trace payload must reflect the *advertised* subset — `activeToolDefs`
  // after BOTH progressive-discovery narrowing AND the prepareAdvertisedTools
  // hook — so request_payload snapshots match what Convex actually received in
  // `tools: activeToolDefs` below. Derived unconditionally: in the no-narrowing
  // case `activeToolDefs === toolDefs`, so this reconstructs the full set.
  const toolsForPayload: ToolSet = Object.fromEntries(
    activeToolDefs
      .map((def): [string, unknown] | null => {
        const t = (tools as Record<string, unknown>)[def.name];
        return t === undefined ? null : [def.name, t];
      })
      .filter((pair): pair is [string, unknown] => pair !== null),
  ) as ToolSet;

  const requestPayloadEntry: LiveChatTraceRequestPayloadEntry = {
    turnId: traceTurn.turnId,
    promptIndex: traceTurn.promptIndex,
    stepIndex,
    payload: buildResolvedModelRequestPayload({
      systemPrompt: prepared.systemPrompt,
      tools: toolsForPayload,
      messages: outgoingMessages,
    }),
  };
  traceTurn.recordedRequestPayloads.push(cloneTraceValue(requestPayloadEntry));
  emitRequestPayload(writer, requestPayloadEntry);

  // Call the Convex streaming endpoint. The default endpoint is /stream
  // (MCPJam-provided models); org BYOK chat targets /stream/org and adds
  // provider/project fields via extraBodyFields.
  const {
    endpointPath,
    extraHeaders,
    extraBodyFields,
    chatSessionId,
    sourceType,
    clientIp,
    onLiveTextDelta,
  } = ctx;
  // Hash IPs server-side; absent hashes keep the per-cookie guest fallback.
  const ipHash = clientIp ? await hashGuestSpendIp(clientIp) : null;
  const convexHeaders: Record<string, string> = {
    "content-type": "application/json",
    ...(authHeader ? { authorization: authHeader } : {}),
    ...(extraHeaders ?? {}),
    ...inspectorAiRequestHeaders("stream"),
  };
  for (const header of Object.keys(convexHeaders)) {
    if (header.toLowerCase() === GUEST_IP_HASH_HEADER) {
      delete convexHeaders[header];
    }
  }
  Object.assign(convexHeaders, guestIpForwardHeaders(ipHash));
  // Sponsored study inference must come through the trusted execution path
  // that resolves the study's model and tools. This proof is required even
  // when there is no client IP to forward. The viewer bearer remains intact.
  if (scenarioId) Object.assign(convexHeaders, serviceCredentialHeaders());
  // A platform-billing claim rides the user's own sign-in: Convex authorizes
  // it on the bearer above, so a self-hosted install with no service token
  // sends it as is. When this deployment does have the token (hosted), it is
  // attached alongside the claim, because `guestIpForwardHeaders` only sends
  // it with an IP hash and other backend checks still read it.
  const billingFeature = extraBodyFields?.billingFeature;
  if (billingFeature !== undefined) {
    Object.assign(convexHeaders, serviceCredentialHeaders());
  }
  // A claimed turn goes to the PLATFORM route and NEVER falls back to the
  // ordinary one. Falling back is the whole failure being fixed: the ordinary
  // route bills the customer, and on a backend that ignores `billingFeature`
  // it does so while answering a perfectly normal 200.
  //
  // This also overrides a BYOK `endpointPath` on purpose. `/stream/org` runs on
  // the organization's own provider key, which by definition is not MCPJam
  // paying, so a claim there is incoherent rather than merely misrouted.
  const dispatchPath =
    billingFeature !== undefined ? PLATFORM_STREAM_PATH : endpointPath;
  // The org route's provider key takes precedence over the model catalog.
  const toolProvider =
    dispatchPath === "/stream/org" && typeof extraBodyFields?.providerKey === "string"
      ? extraBodyFields.providerKey
      : provider;
  const wireToolNames = createToolNameAliases(
    [...Object.keys(tools), ...rejectedToolCallNames(scrubbedMessages)],
    { provider: toolProvider, modelId },
  );
  const toolRenames: NonNullable<EvalTraceSpan["toolRenames"]> = [];
  const wireTools = activeToolDefs.map((def) => {
    const rename = wireToolNames.renameFor(def.name);
    if (rename) toolRenames.push(rename);
    return { ...def, name: wireToolNames.toWire(def.name) };
  });
  if (toolRenames.length) openStep.toolRenames = toolRenames;
  let res: Response;
  // Everything above this line is ours; everything at or below it is the
  // model's turn. Marked HERE, at the handover, not once a response comes
  // back: a provider that rejects the request outright still failed as the
  // model, while a throw in the preparation above genuinely is ours.
  const checkScope = journeyScopeCheck(extraBodyFields);
  if (checkScope) await checkScope();
  onModelHandover?.();
  let admissionAttempts = 0;
  res = await withModelStepAdmissionRetry(
    () => {
      // A resend after a busy refusal restarts the model's clock, so time
      // spent waiting for spending admission stays out of its latency.
      if (admissionAttempts++ > 0) llmStartAbs = Date.now();
      openStep.llmStartMs = turnMs(llmStartAbs);
      return fetch(`${process.env.CONVEX_HTTP_URL}${dispatchPath}`, {
        method: "POST",
        headers: convexHeaders,
        body: JSON.stringify({
          mode: "stream",
          // Persist only once at the end of the full agentic loop via
          // onConversationComplete to avoid storing partial per-step traces.
          skipChatIngestion: true,
          messages: JSON.stringify(
            renameToolNamesInMessages(outgoingMessages, wireToolNames.toWire),
          ),
          model: modelId,
          systemPrompt: providerSystemPrompt,
          ...(temperature !== undefined ? { temperature } : {}),
          tools: wireTools,
          ...(hiddenToolDefs.length ? {
            hiddenTools: hiddenToolDefs.map((def) => {
              const name = wireToolNames.toWire(def.name);
              return { ...def, name, ...(name === def.name ? {} : { originalName: def.name }) };
            }),
          } : {}),
          ...(scenarioId ? { scenarioId } : {}),
          ...(scenarioId && Number.isFinite(accessVersion)
            ? { accessVersion }
            : {}),
          ...(projectId ? { projectId } : {}),
          ...(chatSessionId ? { chatSessionId } : {}),
          ...(sourceType ? { sourceType } : {}),
          turnId: traceTurn.turnId,
          promptIndex: traceTurn.promptIndex,
          stepIndex,
          ...(toolChoice
            ? {
                toolChoice: renameToolNamePart(
                  toolChoice,
                  wireToolNames.toWire,
                ),
              }
            : {}),
          ...(isAutomaticFinalStep ? { isFinalStep: true } : {}),
          ...(extraBodyFields ?? {}),
          ...journeyStepFields(extraBodyFields, stepIndex),
          // A hosted eval's own `toolChoice` rides in `extraBodyFields`.
          ...(extraBodyFields?.toolChoice
            ? {
                toolChoice: renameToolNamePart(
                  extraBodyFields.toolChoice,
                  wireToolNames.toWire,
                ),
              }
            : {}),
        }),
        ...(abortSignal ? { signal: abortSignal } : {}),
      });
    },
    {
      sourceType,
      stepIndex,
      budget: ctx.admissionBudget,
      signal: abortSignal,
      remainingTurnMs: ctx.remainingTurnMs,
    },
  );

  // A 200 OK with Content-Type: application/json is a non-stream denial
  // (e.g. spend-precheck: `{ok:false, code:"user_rate_limit", ...}`).
  // Treat it the same as a non-OK response so `onEngineError` fires and the
  // turn does not silently complete with an empty reply (issue #3708).
  // `res.headers?` — not every caller hands us a real `Response`. The eval
  // runner's tests stub `{ok, status, body, text}` with no `headers`, and an
  // unguarded `.get` throws a TypeError that the outer catch converts into a
  // failed turn (7 evals-runner / runner-parity tests).
  if (res.headers?.get("x-mcpjam-platform-paid-fallback") === "1") {
    writer.write({
      type: "data-platform-paid-fallback",
      data: { usingCredits: true },
      transient: true,
    });
  }
  // The backend does not implement the platform route: a deployment older than
  // it, or a rollback mid-session.
  //
  // This is the case the response header could never cover. A 404 or 405 means
  // the request was REFUSED BY THE ROUTER — no admission ran, no provider was
  // called, nothing was billed to anybody — so this is the one place the
  // "stopped rather than charged" promise is actually true. Checked before the
  // confirmation check below because an unimplemented route obviously carries
  // no confirmation header, and the generic message would misdescribe it.
  if (
    billingFeature !== undefined &&
    (res.status === 404 || res.status === 405)
  ) {
    try {
      await res.body?.cancel();
    } catch {
      // Nothing to release.
    }
    res = new Response(
      JSON.stringify({
        ok: false,
        code: "agent_billing_rejected",
        error:
          "This MCPJam deployment does not support MCPJam-paid Ask MCPJam " +
          "turns yet, so the request was refused before it reached a model " +
          "and nothing was charged to your organization. This usually means " +
          "the backend is still rolling out.",
      }),
      { status: 503, headers: { "content-type": "application/json" } },
    );
  }
  // A claimed turn must come back CONFIRMED platform-paid.
  //
  // This is now an ASSERTION, not the mechanism. The platform route is what
  // guarantees no customer was charged, because a backend without it 404s above
  // before any provider work. Reaching this branch means a backend that DOES
  // serve the platform route answered without confirming — a bug or a partial
  // deploy — and by then it has already admitted and billed the step. So the
  // refusal stands, but the copy must NOT claim nothing was charged: unlike the
  // 404 above, that is precisely what cannot be known from here.
  //
  // Swapping in a synthetic denial rather than hand-rolling the failure here
  // keeps one failure path: the branch below already writes the spans, fires
  // `onEngineError` and classifies the code, and `agent_billing_rejected` is
  // already the code for "the claim did not hold" and already renders as "Ask
  // MCPJam is temporarily unavailable." The body is cancelled unread — it is a
  // real model stream, so draining it would only put noise in the log.
  if (
    billingFeature !== undefined &&
    res.ok &&
    res.headers?.get("x-mcpjam-platform-paid") !== billingFeature
  ) {
    try {
      await res.body?.cancel();
    } catch {
      // Already closed or never a real stream; nothing to release.
    }
    res = new Response(
      JSON.stringify({
        ok: false,
        code: "agent_billing_rejected",
        error:
          "This MCPJam deployment did not confirm that the turn was billed " +
          "to MCPJam, so Ask MCPJam stopped. If your organization was " +
          "charged for it, contact support — this should not happen and we " +
          "want to know about it.",
      }),
      { status: 503, headers: { "content-type": "application/json" } },
    );
  }
  const isJsonDenial =
    res.ok &&
    !!res.body &&
    !!res.headers?.get("content-type")?.includes("application/json");
  if (!res.ok || !res.body || isJsonDenial) {
    const errorText = await res.text().catch(() => "stream failed");
    const failAbs = Date.now();
    const stepMessageEndIndex =
      messageHistory.length > traceTurn.promptMessageStartIndex
        ? messageHistory.length - 1
        : undefined;
    pushBackendStepLlmFailureSpans(
      traceTurn.turnSpans,
      traceTurn.turnStartedAt,
      traceTurn.promptIndex,
      stepIndex,
      stepStartAbs,
      llmStartAbs,
      failAbs,
      {
        modelId,
        toolRenames: openStep.toolRenames,
        messageStartIndex:
          stepMessageEndIndex != null
            ? traceTurn.promptMessageStartIndex
            : undefined,
        messageEndIndex: stepMessageEndIndex,
      },
    );
    setStepSpanMessageRanges(
      traceTurn.turnSpans,
      traceTurn.promptIndex,
      stepIndex,
      stepMessageEndIndex != null
        ? traceTurn.promptMessageStartIndex
        : undefined,
      stepMessageEndIndex,
    );
    emitTraceSnapshot(writer, messageHistory, tools, traceTurn);
    // PR 5b-followup-2: surface the structured guardrail body to
    // `streamSink: "none"` consumers (eval backend stream runner). The
    // writer-side `error` chunk above is fire-and-forget here; the
    // callback gives the eval runner the parsed
    // `{ code?, error, details? }` shape so it can show the actual
    // 429 reason on its SSE error event instead of the generic
    // "Backend stream failed during iteration" fallback.
    const parsed = parseEngineErrorBody(res.status, errorText);
    reportToolNameRejection(parsed, toolProvider);
    traceTurn.failure = partialTurn.turnFailure(turnMs(failAbs), parsed.code ?? String(res.status));
    // Site (1): no Error object exists here, so classify from the response
    // itself. A 5xx from our own backend is the hosted-502 class — capture it,
    // because nothing downstream of this point ever will. `parsed.code` is
    // passed because the status can be the UPSTREAM provider's, mirrored onto
    // our response: only the code distinguishes MCPJam's own revoked key
    // (401 `mcpjam_api_error`) from the caller's missing session (401
    // `auth_required`).
    const normalized = describeBackendStreamFailure(
      res.status,
      errorText,
      parsed.code,
      { endpointPath: dispatchPath },
    );
    const retry = await hostedContextCompaction.retryHostedContextCompaction({
      context: ctx,
      refusal: { error: parsed, message: errorText, status: res.status },
      retry: (prepared) =>
        processOneStep({ ...ctx, preparedCompaction: prepared }),
    });
    if (retry) return retry;
    // `isJsonDenial` proves only that the body was JSON — NOT that it was the
    // documented `{ok:false, code:"..."}` refusal, and "has any code at all"
    // is not enough either. The backend's error-code union includes
    // `mcpjam_rate_limit`, `mcpjam_api_error`, and `mcpjam_config_error`,
    // which name US as the responsible party; exempting them because they
    // happen to carry a code would silence exactly the failures worth paging
    // on. Only the codes below are user-owned refusals from a backend that is
    // working correctly, so only they skip the boundary.
    //
    // The organization AI-key policy's refusals are recognized at any status
    // (they arrive as 403/422/503): the org's own configuration, or its own
    // provider, said no (see `org-policy-stream-refusal.ts`).
    const isRecognizedDenial =
      (isJsonDenial && USER_OWNED_DENIAL_CODES.has(parsed.code ?? "")) ||
      isAiPolicyRecognizedDenialCode(parsed.code);
    // Through the reporter, not a bare capture call: reportRouteFailure runs
    // the same maybeCaptureOriginError decision (source becomes the identical
    // `route:mcp.chat-v2.backend-stream` Sentry tag), then a free-form Axiom
    // row, then the typed route.operation.failed event — the only record of
    // this failure that monitors can key on, since the response is a 200
    // stream the HTTP events never see.
    //
    // The hop is `mcpjam_internal` for a genuine TRANSPORT failure only, and
    // NOT for `isRecognizedDenial`. A denial is an HTTP 200 carrying a
    // structured refusal (`{ok:false, code:"user_rate_limit"}`) — the backend
    // working correctly, and a routine, user-owned outcome. Promoting it
    // would page the team on every ordinary spend-limit rejection, which is
    // precisely the noise class this work removes. On a real failure the
    // internal hop earns its place twice: it tags the event with the boundary
    // the rest of the codebase triages on, and it escalates an unrecognized
    // status from our own backend, which `describeBackendStreamFailure`
    // leaves `ambiguous` because it classifies the response alone and cannot
    // know whose backend answered.
    // Silent-cancel invariant: a fired abort can race this site (res.text()
    // rejecting into the generic fallback, or the failure landing while the
    // client is already gone). An aborted turn must not inflate the
    // operation-failure rate.
    //
    // Reported BEFORE the trace error event is written, so the event can say
    // whether the server captured it (see `failureCapture`).
    const backendReport = abortSignal?.aborted
      ? undefined
      : failureReporter({
          message: "[mcpjam-stream-handler] backend stream failed",
          error: new Error(parsed.message),
          source: "mcp.chat-v2.backend-stream",
          hop: isRecognizedDenial ? "user_server_hop" : "mcpjam_internal",
          transport: "http_stream",
          normalized,
          ...(parsed.code ? { errorCode: parsed.code } : {}),
          context: {
            httpStatus: res.status,
            code: parsed.code,
            isJsonDenial,
            isRecognizedDenial,
            // Why the refusal happened: `agent_billing_rejected`'s reason, the
            // turn cap that bit, the lane scope that refused.
            ...(parsed.refusalReason ? { reason: parsed.refusalReason } : {}),
            ...(parsed.gatedBy ? { gatedBy: parsed.gatedBy } : {}),
            ...(parsed.scope ? { scope: parsed.scope } : {}),
          },
          ...(failureCapture
            ? {
                capture: failureCapture.policyFor({
                  source: "mcp.chat-v2.backend-stream",
                  httpStatus: res.status,
                  ...(parsed.code ? { code: parsed.code } : {}),
                  ...(parsed.refusalReason
                    ? { reason: parsed.refusalReason }
                    : {}),
                  ...(parsed.gatedBy ? { gatedBy: parsed.gatedBy } : {}),
                  ...(parsed.scope ? { scope: parsed.scope } : {}),
                }),
              }
            : {}),
        });
    writeTraceEvent(writer, {
      type: "error",
      turnId: traceTurn.turnId,
      promptIndex: traceTurn.promptIndex,
      stepIndex,
      errorText,
      ...(failureCapture ? { captured: backendReport?.captured === true } : {}),
    });
    emitError(writer, errorText);
    safelyEmitEngineError(onEngineError, {
      ...parsed,
      ...(parsed.code ? { code: parsed.code } : {}),
      ...(parsed.details ? { details: parsed.details } : {}),
      httpStatus: res.status,
      rawText: errorText,
      promptIndex: traceTurn.promptIndex,
      stepIndex,
      normalized,
      ...(backendReport
        ? {
            reportedOrigin: backendReport.origin,
            reportedCaptured: backendReport.captured,
          }
        : {}),
      // A response is in hand, so this is unambiguously the model's leg —
      // no flag needed to know it.
      phase: "stream",
    });
    return { shouldContinue: false, didEmitFinish: false, failed: true };
  }

  // Process the stream
  const streamBody = res.body;
  let emittedBrowserOutput = false;
  const streamResult = await hostedContextCompaction.streamHostedRequestWithContextRetry({
    run: () =>
      processStream(
        streamBody,
        writer,
        normalizeToolCallId,
        traceTurn,
        stepIndex,
        tools,
        approvalDecisions,
        messageHistory,
        approvalBinding,
        approvalMode,
        wireToolNames.fromWire,
        onLiveTextDelta,
        abortSignal,
        onToolCall,
        dispatchPath,
        async (name, input) => {
          if (stepTools.loadRequired.includes(name)) {
            return "Load the tool with load_mcp_tools before calling it.";
          }
          if (!callable.has(name)) {
            return "The tool is unavailable in this step.";
          }
          if (deferred.has(name)) {
            return earlyToolInputError(tools[name], input);
          }
        },
        stepTools.loadRequired,
        () => {
          emittedBrowserOutput = true;
        },
        toolProvider,
        enforceNoToolExecution,
      ),
    canRetry: () => !emittedBrowserOutput,
    retry: (error) =>
      hostedContextCompaction.retryHostedStreamFailure({
        context: ctx,
        error,
        retry: (prepared) =>
          processOneStep({ ...ctx, preparedCompaction: prepared }),
      }),
  });
  if (streamResult.kind === "retry") return streamResult.value;
  const {
    contentParts,
    suppressedToolCalls,
    finishChunk,
    firstChunkAt,
    toolInputErrors,
    rejectedToolCalls,
    unfinishedToolNames,
  } = streamResult.value;
  const llmEndAbs = Date.now();
  const needsDeferredStepLimitNoteCompaction =
    Boolean(isFinalStep) &&
    enforceNoToolExecution &&
    suppressedToolCalls &&
    contentParts.length === 0;
  const assistantParts = needsDeferredStepLimitNoteCompaction
    ? []
    : hostedContextCompaction.completeHostedContextCompactionStep({
        context: ctx,
        parts: contentParts,
        result: preparedCompaction,
        finishChunk,
        readUsage: readUsageFromFinishChunk,
      });

  // Update message history with assistant response
  if (assistantParts.length > 0) {
    messageHistory.push({
      role: "assistant",
      content: assistantParts,
    } as ModelMessage);
  }
  // Answer each rejected call with its error, as the AI SDK's own loop does,
  // so the next step shows the model why it failed. Written here rather than
  // by the executor: a call whose INPUT was refused names a real tool, and
  // the executor would run it with that input. Nothing goes to the client —
  // its part already shows the error from the forwarded chunk.
  if (rejectedToolCalls.length > 0) {
    messageHistory.push({
      role: "tool",
      content: rejectedToolCalls.map((rejected) => ({
        type: "tool-result",
        toolCallId: rejected.toolCallId,
        toolName: rejected.toolName,
        output: { type: "error-text", value: rejected.errorText },
      })),
    } as ModelMessage);
  }
  if (contentParts.length > 0)
    await ctx.durableCheckpoint?.({
      phase: "tools",
      messages: messageHistory,
      step: stepIndex,
    });

  const stepMessageEndIndex =
    messageHistory.length > traceTurn.promptMessageStartIndex
      ? messageHistory.length - 1
      : undefined;
  const stepMessageStartIndex =
    stepMessageEndIndex != null ? traceTurn.promptMessageStartIndex : undefined;
  const stepUsage = readUsageFromFinishChunk(finishChunk);

  // GenAI harness metadata for this step's llm/step spans (OTel-aligned).
  // `finishChunk` is per-step, so `finishReason` is correct per step (e.g.
  // "tool-calls" on a tool step, "stop"/"length" on the terminal step). TTFC is
  // first-chunk relative to the LLM request start. Spread into every
  // pushBackendStepSuccessSpans call below.
  const harnessSpanMeta = {
    toolRenames: openStep.toolRenames,
    provider,
    finishReason: readFinishReasonFromChunk(finishChunk),
    cost: readCallCostFromFinishChunk(finishChunk),
    ttfcMs:
      typeof firstChunkAt === "number"
        ? Math.max(0, firstChunkAt - llmStartAbs)
        : undefined,
  };
  const { finishReason, cost } = harnessSpanMeta;
  openStep.llm = { ...stepUsage, endMs: turnMs(llmEndAbs), finishReason, cost };

  // The tool map this step EXECUTES from: trace-wrapped, then gated to what the
  // step actually advertised. Shared by the pre-pause drain and the normal
  // execution path so the two can never run a call the other would refuse.
  const buildStepExecutableTools = () => {
    const tracedTools = wrapBackendToolsForTrace(tools as Record<string, any>, {
      runStartedAt: traceTurn.turnStartedAt,
      promptIndex: traceTurn.promptIndex,
      stepIndex,
      spans: traceTurn.turnSpans,
      traceparentFor: traceTurn.traceparentFor,
    });
    return gateToolsToAdvertisedSubset(tracedTools, () => callable);
  };

  // On any step with no-tool enforcement (automatic final step or explicit
  // caller `toolChoice: "none"`), never execute tools even if the model still
  // emitted one (for example, when /stream omits toolChoice "none" for Claude
  // to preserve thinking-block tool signatures).
  const suppressedToolsForNoToolStep =
    enforceNoToolExecution &&
    (suppressedToolCalls || hasUnresolvedToolCalls(messageHistory));

  // Check for unresolved tool calls and execute them
  if (!suppressedToolsForNoToolStep && hasUnresolvedToolCalls(messageHistory)) {
    // We only pause when at least one unresolved tool call actually needs
    // approval this turn (`toolCallNeedsApproval`): a tool whose declaration
    // says so. Meta-tools declare `never` — gating progressive discovery
    // itself behind N approvals defeats the point — so pure-meta turns fall
    // through to execute and continue the loop.
    //
    // ASYNC because a declaration may be a function. It re-walks the whole
    // history, so the decision cache is what keeps a SEP-2640 manifest from
    // being fetched (and its binding rewritten) once per re-scan.
    const hasUnresolvedApprovalRequiredToolCall = await (async () => {
      const resultIds = new Set<string>();
      for (const msg of messageHistory) {
        if (msg?.role !== "tool") continue;
        for (const part of (msg as ToolModelMessage).content) {
          if (part.type === "tool-result") resultIds.add(part.toolCallId);
        }
      }
      for (const msg of messageHistory) {
        if (msg?.role !== "assistant") continue;
        const content = (msg as AssistantModelMessage).content;
        if (!Array.isArray(content)) continue;
        for (const part of content) {
          if (
            part.type === "tool-call" &&
            !resultIds.has(part.toolCallId) &&
            (await toolCallNeedsApproval({
              name: part.toolName,
              input: part.input ?? {},
              toolCallId: part.toolCallId,
              tools,
              messages: messageHistory,
              decisions: approvalDecisions,
            }))
          ) {
            return true;
          }
        }
      }
      return false;
    })();

    if (hasUnresolvedApprovalRequiredToolCall && approvalMode === "auto-deny") {
      // Synthetic-session path: instead of pausing the loop for a
      // human approval that will never come, synthesize a denial
      // tool-result for every approval-required unresolved tool call
      // so the model can react and continue. Meta-tool calls in the
      // same step still execute normally below.
      const resultIds = new Set<string>();
      for (const msg of messageHistory) {
        if (msg?.role !== "tool") continue;
        for (const part of (msg as ToolModelMessage).content) {
          if (part.type === "tool-result") resultIds.add(part.toolCallId);
        }
      }
      const deniedByAssistantIdx = new Map<number, ToolResultPart[]>();
      for (let i = 0; i < messageHistory.length; i++) {
        const msg = messageHistory[i];
        if (msg?.role !== "assistant") continue;
        const content = (msg as AssistantModelMessage).content;
        if (!Array.isArray(content)) continue;
        for (const part of content) {
          if (
            part.type !== "tool-call" ||
            resultIds.has(part.toolCallId) ||
            !(await toolCallNeedsApproval({
              name: part.toolName,
              input: part.input ?? {},
              toolCallId: part.toolCallId,
              tools,
              messages: messageHistory,
              decisions: approvalDecisions,
            }))
          ) {
            continue;
          }
          const denial: ToolResultPart = {
            type: "tool-result",
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            output: {
              type: "error-text",
              value: SYNTHETIC_SESSION_APPROVAL_DENIAL,
            },
          };
          const bucket = deniedByAssistantIdx.get(i) ?? [];
          bucket.push(denial);
          deniedByAssistantIdx.set(i, bucket);
          traceTurn.turnSpans.push(emulatedAutoDeniedToolSpan({
            parentId: formatBackendStepSpanId(traceTurn.promptIndex, stepIndex),
            promptIndex: traceTurn.promptIndex,
            stepIndex,
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            offsetMs: turnMs(Date.now()),
          }));
        }
      }
      if (deniedByAssistantIdx.size > 0) {
        const denialMessages: ModelMessage[] = [];
        const sortedKeys = [...deniedByAssistantIdx.keys()].sort(
          (a, b) => b - a,
        );
        for (const idx of sortedKeys) {
          const denialContent = deniedByAssistantIdx.get(idx)!;
          const denialMsg = {
            role: "tool",
            content: denialContent,
          } as ModelMessage;
          messageHistory.splice(idx + 1, 0, denialMsg);
          denialMessages.push(denialMsg);
        }
        await emitToolResults(
          writer,
          mcpClientManager,
          denialMessages,
          traceTurn,
          stepIndex,
          onToolResult,
          true,
        );
      }
      // Fall through to the normal tool-execution branch below so
      // meta-tools still run and the loop continues. The synthesized
      // denials count as resolved tool-results for the next step.
    }

    if (hasUnresolvedApprovalRequiredToolCall && approvalMode !== "auto-deny") {
      // DRAIN THIS STEP'S APPROVAL-FREE CALLS BEFORE PAUSING — the AI SDK's
      // own semantics, and since MJ-008 a requirement rather than a courtesy.
      //
      // The pause used to be whole-step: only meta-tools (search/load) ran
      // before it, and every other sibling waited for the resume, which then
      // ran EVERY unresolved call in the resent history. That last part is
      // what let a client-sent history run calls the server never scheduled,
      // so the resume now runs only what a verified approval covers — and a
      // sibling left for it would never run at all. So the siblings run here:
      // calls THIS step's model produced (never an inherited one), that need
      // no approval, and that this server executes (client-fulfilled tools
      // stay for the browser). Meta-tools are among them, which keeps the
      // original reason for this drain: a `load_mcp_tools` beside a real tool
      // must promote its ids before the pause, or the resumed step still sees
      // only meta-tools. Calls in one step are independent by contract.
      const stepCallIds = new Set<string>();
      const stepCallsNeedingApproval = new Set<string>();
      for (const part of contentParts) {
        if (part.type !== "tool-call") continue;
        stepCallIds.add(part.toolCallId);
        if (
          await toolCallNeedsApproval({
            name: part.toolName,
            input: part.input ?? {},
            toolCallId: part.toolCallId,
            tools,
            messages: messageHistory,
            decisions: approvalDecisions,
          })
        ) {
          stepCallsNeedingApproval.add(part.toolCallId);
        }
      }
      // A sibling that SUSPENDED (hosted MRTR / scope step-up) has already
      // emitted its own pause part; the turn is pausing anyway, and the
      // siblings that completed are emitted below like any other result.
      const { results: drainedMessages } = await runToolCallsUntilPause({
        messageHistory,
        toolCallIds: stepCallIds,
        run: () =>
          executeToolCallsFromMessages(messageHistory, {
            tools: buildStepExecutableTools() as Record<string, any>,
            filterToolCall: ({ toolCallId }) =>
              stepCallIds.has(toolCallId) &&
              !stepCallsNeedingApproval.has(toolCallId),
            skipNonExecutableTools: true,
            modelVisibleMcpToolResults,
            readLinkedResource:
              readLinkedMcpResourceWithManager(mcpClientManager),
            ...(abortSignal ? { abortSignal } : {}),
          }),
      });
      if (drainedMessages.length > 0) {
        await emitToolResults(
          writer,
          mcpClientManager,
          drainedMessages,
          traceTurn,
          stepIndex,
          onToolResult,
        );
        // Promote any ids the model just loaded so a subsequent
        // resumed-after-approval step sees them as loaded.
        if (progressivePlan?.enabled && discoveryState) {
          commitNewlyLoaded(discoveryState);
        }
      }

      pushBackendStepSuccessSpans(
        traceTurn.turnSpans,
        traceTurn.turnStartedAt,
        traceTurn.promptIndex,
        stepIndex,
        stepStartAbs,
        { startAbs: llmStartAbs, endAbs: llmEndAbs },
        undefined,
        {
          modelId,
          inputTokens: stepUsage?.inputTokens,
          outputTokens: stepUsage?.outputTokens,
          totalTokens: stepUsage?.totalTokens,
          messageStartIndex: stepMessageStartIndex,
          messageEndIndex: stepMessageEndIndex,
          status: "ok",
          ...harnessSpanMeta,
        },
      );
      setStepSpanMessageRanges(
        traceTurn.turnSpans,
        traceTurn.promptIndex,
        stepIndex,
        stepMessageStartIndex,
        stepMessageEndIndex,
      );
      emitTraceSnapshot(writer, messageHistory, tools, traceTurn);
      if (finishChunk) {
        writer.write(createClientFinishChunk(finishChunk, traceTurn, "stop"));
      }
      return {
        shouldContinue: false,
        didEmitFinish: !!finishChunk,
        approvalToolCallIds: [...stepCallsNeedingApproval],
      };
    }

    // Emit inherited tool calls that need execution
    emitInheritedToolCalls(
      writer,
      messageHistory,
      beforeStepLength,
      tools,
      traceTurn,
      stepIndex,
      onToolCall,
    );

    const toolsStartAbs = Date.now();
    try {
      const executableTools = buildStepExecutableTools();

      // Client-fulfilled tools (SEP-1865 app aliases + WebMCP `ui_*` and
      // `page_*` tools)
      // have no `execute` function because they run in the browser via
      // `useChat.onToolCall`. With `skipNonExecutableTools`, the helper
      // executes server tools in-place and leaves only registered
      // client-fulfilled names unresolved. Unknown other tools still become
      // normal tool-result errors so the agent can recover instead of
      // hanging.
      const newMessages = await executeToolCallsFromMessages(messageHistory, {
        tools: executableTools as Record<string, any>,
        skipNonExecutableTools: true,
        modelVisibleMcpToolResults,
        readLinkedResource: readLinkedMcpResourceWithManager(mcpClientManager),
        ...(abortSignal ? { abortSignal } : {}),
      });
      const toolsEndAbs = Date.now();

      const newToolCallIds = new Set<string>();
      for (const msg of newMessages) {
        if (msg?.role !== "tool") {
          continue;
        }
        const toolMsg = msg as ToolModelMessage;
        for (const part of toolMsg.content) {
          if (
            part.type === "tool-result" &&
            typeof part.toolCallId === "string"
          ) {
            newToolCallIds.add(part.toolCallId);
          }
        }
      }
      setToolSpanMessageRangesFromResults(
        traceTurn.turnSpans,
        messageHistory,
        traceTurn.promptIndex,
        stepIndex,
        newToolCallIds,
      );
      const stepMessageEndIndexAfterTools =
        messageHistory.length > traceTurn.promptMessageStartIndex
          ? messageHistory.length - 1
          : undefined;
      const stepMessageStartIndexAfterTools =
        stepMessageEndIndexAfterTools != null
          ? traceTurn.promptMessageStartIndex
          : undefined;

      pushBackendStepSuccessSpans(
        traceTurn.turnSpans,
        traceTurn.turnStartedAt,
        traceTurn.promptIndex,
        stepIndex,
        stepStartAbs,
        { startAbs: llmStartAbs, endAbs: llmEndAbs },
        {
          startAbs: toolsStartAbs,
          endAbs: toolsEndAbs,
          pushAggregateSpan: newMessages.length === 0,
        },
        {
          modelId,
          inputTokens: stepUsage?.inputTokens,
          outputTokens: stepUsage?.outputTokens,
          totalTokens: stepUsage?.totalTokens,
          messageStartIndex: stepMessageStartIndexAfterTools,
          messageEndIndex: stepMessageEndIndexAfterTools,
          status: "ok",
          ...harnessSpanMeta,
        },
      );
      setStepSpanMessageRanges(
        traceTurn.turnSpans,
        traceTurn.promptIndex,
        stepIndex,
        stepMessageStartIndexAfterTools,
        stepMessageEndIndexAfterTools,
      );

      // Emit results for newly executed tools
      await emitToolResults(
        writer,
        mcpClientManager,
        newMessages,
        traceTurn,
        stepIndex,
        onToolResult,
      );
      emitTraceSnapshot(writer, messageHistory, tools, traceTurn);

      // Progressive discovery bookkeeping: any tool ids the model just
      // loaded via load_mcp_tools are now staged in
      // `discoveryState.newlyLoadedToolIds`. Promote them into the
      // persistent loaded set so the next step's active subset includes
      // them.
      if (progressivePlan?.enabled && discoveryState) {
        commitNewlyLoaded(discoveryState);
      }

      // Client-fulfilled tools (app aliases + `ui_*`/`page_*`): pause only for
      // unresolved registered client-fulfilled calls. Other unresolved calls
      // should keep the legacy loop behavior; in normal execution they have
      // already been converted to error tool-results above.
      if (hasUnresolvedClientFulfilledToolCalls(messageHistory, tools)) {
        if (finishChunk) {
          writer.write(createClientFinishChunk(finishChunk, traceTurn, "stop"));
        }
        return { shouldContinue: false, didEmitFinish: !!finishChunk };
      }
    } catch (error) {
      // Aborts surface here when the signal fires mid-tool. Bubble up so
      // the outer handler can take the silent-cancellation path; don't
      // pollute fail-spans or push an error chunk.
      if (isAbortError(error)) {
        throw error;
      }
      // Hosted MRTR (§12.5): a tool call returned `input_required` and the
      // suspending collector persisted it to a durable continuation, emitted
      // the `data-mrtr-input-required` part, and threw to unwind. This is a
      // PAUSE, not a failure — modeled on the client-fulfilled rail: emit the
      // finish chunk and return control to the browser WITHOUT blocking,
      // erroring, or polling. The unresolved tool-call stays in history (the
      // browser resends it on resume); the epilogue persists it and closes the
      // stream. The whole point of the durable transport vs legacy elicitation
      // is that the worker does not hold open awaiting a human.
      if (
        isMrtrSuspendSignalShape(error) ||
        isScopeStepUpSuspendSignal(error)
      ) {
        // The provider call finished before the tool paused, so it keeps its
        // llm span and cost: the finish chunk below carries no cost, and the
        // span is the only place the call is counted.
        pushBackendStepSuccessSpans(
          traceTurn.turnSpans,
          traceTurn.turnStartedAt,
          traceTurn.promptIndex,
          stepIndex,
          stepStartAbs,
          { startAbs: llmStartAbs, endAbs: llmEndAbs },
          {
            startAbs: toolsStartAbs,
            endAbs: Date.now(),
            pushAggregateSpan: false,
          },
          {
            modelId,
            inputTokens: stepUsage?.inputTokens,
            outputTokens: stepUsage?.outputTokens,
            totalTokens: stepUsage?.totalTokens,
            messageStartIndex: stepMessageStartIndex,
            messageEndIndex: stepMessageEndIndex,
            status: "ok",
            ...harnessSpanMeta,
          },
        );
        emitTraceSnapshot(writer, messageHistory, tools, traceTurn);
        if (finishChunk) {
          writer.write(createClientFinishChunk(finishChunk, traceTurn, "stop"));
        }
        const scopePause = isScopeStepUpSuspendSignal(error);
        const refusal = error instanceof ScopeStepUpSuspendSignal ||
          (error instanceof AuthChallengeSuspendSignal && error.event.source === "http_401")
          ? error.event : undefined;
        const savedCallId = refusal?.continuationId && refusal.expiresAt > Date.now() &&
          hasUnresolvedToolCall(messageHistory, refusal.toolCallId) ? refusal.toolCallId : undefined;
        return {
          shouldContinue: false,
          didEmitFinish: !!finishChunk,
          ...(scopePause ? { scopePause: { toolCallId: savedCallId } } : {}),
        };
      }
      const failAbs = Date.now();
      traceTurn.failure = partialTurn.turnFailure(turnMs(failAbs), attachedFailureCode(error));
      // A failure after this step's spans were recorded replaces them, so the
      // provider call keeps one llm span and is counted once.
      // In place: the traced tools hold this array.
      for (let i = traceTurn.turnSpans.length - 1; i >= 0; i--) {
        const span = traceTurn.turnSpans[i]!;
        if (
          (span.category === "step" || span.category === "llm") &&
          span.promptIndex === traceTurn.promptIndex &&
          span.stepIndex === stepIndex
        ) {
          traceTurn.turnSpans.splice(i, 1);
        }
      }
      pushBackendStepToolFailureSpans(
        traceTurn.turnSpans,
        traceTurn.turnStartedAt,
        traceTurn.promptIndex,
        stepIndex,
        stepStartAbs,
        { startAbs: llmStartAbs, endAbs: llmEndAbs },
        toolsStartAbs,
        failAbs,
        {
          modelId,
          inputTokens: stepUsage?.inputTokens,
          outputTokens: stepUsage?.outputTokens,
          totalTokens: stepUsage?.totalTokens,
          messageStartIndex: stepMessageStartIndex,
          messageEndIndex: stepMessageEndIndex,
          pushAggregateSpan: false,
          toolRenames: harnessSpanMeta.toolRenames,
          cost: harnessSpanMeta.cost,
        },
      );
      setStepSpanMessageRanges(
        traceTurn.turnSpans,
        traceTurn.promptIndex,
        stepIndex,
        stepMessageStartIndex,
        stepMessageEndIndex,
      );
      emitTraceSnapshot(writer, messageHistory, tools, traceTurn);

      const errorText = error instanceof Error ? error.message : String(error);
      // Site (2) holds a real error. An earlier comment deferred capture to
      // "the chat route's stream onError" — but runChatEngineLoop's
      // createUIMessageStream passes only `execute`, so no such onError
      // exists on this path and the failure was never classified or
      // recorded. The reporter closes that hole: capture decision, free-form
      // row, and the typed route.operation.failed event (the response is a
      // 200 stream, so the HTTP failure events never see this). Reported
      // before the trace error event, which then says whether it was captured.
      const stepNormalized = describeError(error);
      // Same silent-cancel guard as the outer loop's catch (which checks
      // `isAbortError(error) || abortSignal?.aborted`): a non-AbortError that
      // lands after the signal fired belongs to a turn the client already
      // cancelled.
      const stepReport = abortSignal?.aborted
        ? undefined
        : failureReporter({
            message: "[mcpjam-stream-handler] engine step failed",
            error,
            source: "mcp.chat-v2.engine-step",
            hop: "user_server_hop",
            transport: "http_stream",
            normalized: stepNormalized,
            context: {
              promptIndex: traceTurn.promptIndex,
              stepIndex,
            },
            ...(failureCapture
              ? {
                  capture: failureCapture.policyFor({
                    source: "mcp.chat-v2.engine-step",
                    serverId: mcpServerNamedIn(error),
                  }),
                }
              : {}),
          });
      writeTraceEvent(writer, {
        type: "error",
        turnId: traceTurn.turnId,
        promptIndex: traceTurn.promptIndex,
        stepIndex,
        errorText,
        ...(failureCapture ? { captured: stepReport?.captured === true } : {}),
      });
      emitError(writer, errorText);
      // PR 5b-followup-2: surface the error to `streamSink: "none"`
      // consumers (eval backend stream runner). The processStream /
      // tool-execution catch path doesn't have a structured body, so
      // `message` is just the error text; `code` / `details` /
      // `httpStatus` are omitted.
      safelyEmitEngineError(onEngineError, {
        message: errorText,
        rawText: errorText,
        promptIndex: traceTurn.promptIndex,
        stepIndex,
        normalized: stepNormalized,
        ...(stepReport
          ? {
              reportedOrigin: stepReport.origin,
              reportedCaptured: stepReport.captured,
            }
          : {}),
        // The enclosing `try` opens on tool wrapping and execution, which is
        // reached only after the stream responded. Nothing pre-request can
        // land here.
        phase: "stream",
      });
      return { shouldContinue: false, didEmitFinish: false, failed: true };
    }

    return { shouldContinue: true, didEmitFinish: false };
  }

  // A REJECTED CALL IS A STEP THE MODEL GETS TO RETRY. Its error result is
  // already in history (above), so another step lets the model read it and
  // call the right tool — whether the step also had text or nothing else.
  // `maxSteps` still bounds a model that keeps getting it wrong.
  if (rejectedToolCalls.length > 0) {
    pushBackendStepSuccessSpans(
      traceTurn.turnSpans,
      traceTurn.turnStartedAt,
      traceTurn.promptIndex,
      stepIndex,
      stepStartAbs,
      { startAbs: llmStartAbs, endAbs: llmEndAbs },
      undefined,
      {
        modelId,
        inputTokens: stepUsage?.inputTokens,
        outputTokens: stepUsage?.outputTokens,
        totalTokens: stepUsage?.totalTokens,
        messageStartIndex: stepMessageStartIndex,
        messageEndIndex: stepMessageEndIndex,
        status: "ok",
        ...harnessSpanMeta,
      },
    );
    setStepSpanMessageRanges(
      traceTurn.turnSpans,
      traceTurn.promptIndex,
      stepIndex,
      stepMessageStartIndex,
      stepMessageEndIndex,
    );
    emitTraceSnapshot(writer, messageHistory, tools, traceTurn);
    return { shouldContinue: true, didEmitFinish: false };
  }

  // AN EMPTY STEP IS A FAILURE — UNLESS THE TURN ALREADY ACTED.
  //
  // This point is reached only when nothing is left to execute — every path
  // through the `hasUnresolvedToolCalls` branch above returns on its own — so
  // zero content parts here means the step contributed NOTHING: no assistant
  // message was pushed above, and none will be.
  //
  // THE CARVE-OUT. A model that already ran a tool THIS TURN and then closes
  // with a clean `stop` has not failed — it has decided the tool's own output
  // is the answer. That is ordinary behaviour for an MCP App host: the model
  // calls `create_view`, the widget renders, and there is nothing left worth
  // narrating. Measured on staging, `gpt-5.6-luna` on the ChatGPT profile did
  // exactly this on 22 of 215 trials (widget rendered, 0 console errors) while
  // haiku, sonnet, grok, glm and terra did it on none of ~600 — so it is a
  // per-model habit, not an outage, and failing the trial hid a scorecard whose
  // tool stages had all passed behind a red box about a "provider hiccup".
  //
  // The distinction that matters is ACTED vs NEVER ACTED, not which model:
  // a turn that emitted nothing at all still has no answer in it from any
  // source, and stays a failure below. Scoped per PROMPT, so a tool call from
  // an earlier turn cannot excuse this one; gated on `stop` alone, because
  // `tool-calls` with zero tool calls is a provider contradicting itself; and
  // gated on no `toolInputErrors`, because a rejected tool input means the
  // model tried to act and could not — the opposite of having acted.
  //
  // Falls through to the ordinary terminal path below, so the quiet finish is
  // recorded as the success it is: `status: "ok"` spans, a trace snapshot and
  // one finish chunk, with no error chunk, no trace error event, no
  // `failureReporter` and no `onEngineError`.
  // Keep reasoning for model replay, but it cannot explain a failed tool
  // to the user. Only scan history when the last step has no visible answer.
  const noAnswer = contentParts.every(
    (part) =>
      part.type === "reasoning" || (part.type === "text" && !part.text.trim()),
  );
  const toolOutcome = noAnswer
    ? promptToolOutcome(messageHistory, traceTurn.promptMessageStartIndex)
    : "none";
  const failedToolWithoutAnswer = toolOutcome === "failed";
  const emptyStep =
    noAnswer && !contentParts.some((part) => part.type === "reasoning");
  const quietFinishAfterToolCall =
    emptyStep &&
    toolInputErrors.length === 0 &&
    harnessSpanMeta.finishReason === "stop" &&
    toolOutcome === "settled";

  // Everything the carve-out does not cover is still a failure, and the finish
  // chunk has been holding the reason all along.
  //
  // Recording one as `status: "ok"` is what let a provider failure read as a
  // clean turn to every consumer at once: the trace, the step-finish
  // telemetry, and the eval runner, which was left to infer the failure from
  // `newMessages.length === 0` and report a sentence naming no cause. Chat
  // users got the same deal in a different costume — a blank assistant bubble.
  //
  // Handled exactly like this function's other two failure sites: llm-failure
  // spans rather than success spans, a structured `onEngineError` (so the eval
  // runner's `failTurn` prefers THIS message over its generic fallback), a
  // trace error event, and one error chunk on the wire. Deliberately no finish
  // chunk: `didEmitFinish: false` with `shouldContinue: false` is the pair the
  // agentic loop reads as `settledWithError`.
  if (
    !suppressedToolsForNoToolStep &&
    (failedToolWithoutAnswer || (emptyStep && !quietFinishAfterToolCall))
  ) {
    const emptyStepFacts: EmptyStepFacts = {
      finishReason: harnessSpanMeta.finishReason,
      toolInputErrors,
      unfinishedToolNames,
      outputTokens: stepUsage?.outputTokens,
    };
    const emptyStepMessage = failedToolWithoutAnswer
      ? FAILED_TOOL_EMPTY_STEP
      : describeEmptyStepFailure(emptyStepFacts);
    const emptyStepNormalized = describeError(emptyStepMessage);
    const emptyStepOwnedByMcpjam =
      !failedToolWithoutAnswer && isMcpjamOwnedEmptyStep(emptyStepFacts);
    traceTurn.failure = partialTurn.turnFailure(turnMs(llmEndAbs), "provider_empty_response");
    pushBackendStepLlmFailureSpans(
      traceTurn.turnSpans,
      traceTurn.turnStartedAt,
      traceTurn.promptIndex,
      stepIndex,
      stepStartAbs,
      llmStartAbs,
      llmEndAbs,
      {
        modelId,
        inputTokens: stepUsage?.inputTokens,
        outputTokens: stepUsage?.outputTokens,
        totalTokens: stepUsage?.totalTokens,
        messageStartIndex: stepMessageStartIndex,
        messageEndIndex: stepMessageEndIndex,
        ...harnessSpanMeta,
      },
    );
    setStepSpanMessageRanges(
      traceTurn.turnSpans,
      traceTurn.promptIndex,
      stepIndex,
      stepMessageStartIndex,
      stepMessageEndIndex,
    );
    emitTraceSnapshot(writer, messageHistory, tools, traceTurn);
    // Same silent-cancel guard as the sites above: an empty step that lands
    // after the signal fired belongs to a turn the client already cancelled,
    // and must not inflate the operation-failure rate.
    // A failed tool explains the missing answer without a platform incident.
    const emptyStepReport = abortSignal?.aborted || failedToolWithoutAnswer
      ? undefined
      : failureReporter({
          message: "[mcpjam-stream-handler] backend step returned no content",
          error: new Error(emptyStepMessage),
          source: "mcp.chat-v2.engine-step",
          // The hop is chosen on the provider's own usage report, like the
          // recognized-denial split at the backend-stream site. The catalog
          // files the slug `ambiguous`; `mcpjam_internal` promotes it to a
          // page. That is right only when the provider generated content our
          // rail failed to deliver (see `isMcpjamOwnedEmptyStep`). A provider
          // that reports 0 output tokens, or a named model-side cause (the
          // token limit, a rejected tool input, a safety filter), stays
          // `ambiguous` on `user_server_hop`, the same hop the agentic loop
          // files provider errors on — unpromoted, not blamed on the server.
          hop: emptyStepOwnedByMcpjam ? "mcpjam_internal" : "user_server_hop",
          transport: "http_stream",
          normalized: emptyStepNormalized,
          context: {
            promptIndex: traceTurn.promptIndex,
            stepIndex,
            finishReason: harnessSpanMeta.finishReason,
            toolInputErrorCount: toolInputErrors.length,
            unfinishedToolCallCount: unfinishedToolNames.length,
            // Without these the row could not tell a small model that spent its
            // budget reasoning from a provider outage, or say which model.
            modelId,
            outputTokens: stepUsage?.outputTokens,
            ownedByMcpjam: emptyStepOwnedByMcpjam,
          },
          ...(failureCapture
            ? {
                // Ask MCPJam captures every failure. Content our rail lost is
                // an incident, grouped apart from throws on the same source;
                // an empty reply the provider owns pings only on a spike.
                capture: failureCapture.policyFor({
                  source: "mcp.chat-v2.engine-step",
                  code: "provider_empty_response",
                  ...(emptyStepOwnedByMcpjam ? {} : { pageClass: "routine" }),
                }),
              }
            : {}),
        });
    writeTraceEvent(writer, {
      type: "error",
      turnId: traceTurn.turnId,
      promptIndex: traceTurn.promptIndex,
      stepIndex,
      errorText: emptyStepMessage,
      ...(failureCapture
        ? { captured: emptyStepReport?.captured === true }
        : {}),
    });
    emitError(writer, emptyStepMessage);
    safelyEmitEngineError(onEngineError, {
      message: emptyStepMessage,
      rawText: emptyStepMessage,
      code: "provider_empty_response",
      promptIndex: traceTurn.promptIndex,
      stepIndex,
      normalized: emptyStepNormalized,
      ...(emptyStepReport
        ? {
            reportedOrigin: emptyStepReport.origin,
            reportedCaptured: emptyStepReport.captured,
          }
        : {}),
      // A response was streamed in full; only its content was missing. Never
      // `setup` — the model leg unambiguously ran.
      phase: "stream",
    });
    return { shouldContinue: false, didEmitFinish: false, failed: true };
  }

  const hasStepText = assistantParts.some(
    (part) => part.type === "text" && part.text.trim().length > 0,
  );
  if (Boolean(isFinalStep) && suppressedToolsForNoToolStep && !hasStepText) {
    const stepLimitNote = resolveStepLimitNote(sourceType);
    const noteParts = needsDeferredStepLimitNoteCompaction
      ? hostedContextCompaction.completeHostedContextCompactionStep({
          context: ctx,
          parts: [{ type: "text" as const, text: stepLimitNote }],
          result: preparedCompaction,
          finishChunk,
          readUsage: readUsageFromFinishChunk,
        })
      : undefined;
    writeStepLimitNote(
      writer,
      messageHistory,
      traceTurn,
      onLiveTextDelta,
      noteParts,
      stepLimitNote,
    );
  }
  const finalStepMessageEndIndex =
    messageHistory.length > traceTurn.promptMessageStartIndex
      ? messageHistory.length - 1
      : undefined;
  const finalStepMessageStartIndex =
    finalStepMessageEndIndex != null
      ? traceTurn.promptMessageStartIndex
      : undefined;

  pushBackendStepSuccessSpans(
    traceTurn.turnSpans,
    traceTurn.turnStartedAt,
    traceTurn.promptIndex,
    stepIndex,
    stepStartAbs,
    { startAbs: llmStartAbs, endAbs: llmEndAbs },
    undefined,
    {
      modelId,
      inputTokens: stepUsage?.inputTokens,
      outputTokens: stepUsage?.outputTokens,
      totalTokens: stepUsage?.totalTokens,
      messageStartIndex: finalStepMessageStartIndex,
      messageEndIndex: finalStepMessageEndIndex,
      status: "ok",
      ...harnessSpanMeta,
    },
  );
  setStepSpanMessageRanges(
    traceTurn.turnSpans,
    traceTurn.promptIndex,
    stepIndex,
    finalStepMessageStartIndex,
    finalStepMessageEndIndex,
  );
  emitTraceSnapshot(writer, messageHistory, tools, traceTurn);

  if (suppressedToolsForNoToolStep) {
    const suppressedFinishReason = isFinalStep ? "length" : "stop";
    writer.write(
      createClientFinishChunk(
        finishChunk
          ? ({
              ...finishChunk,
              finishReason: suppressedFinishReason,
            } as UIMessageChunk)
          : null,
        traceTurn,
        suppressedFinishReason,
      ),
    );
    return {
      shouldContinue: false,
      didEmitFinish: true,
      modelFinishReason: suppressedFinishReason,
    };
  }

  // No more tool calls - emit finish and stop
  const didEmitFinish = !!finishChunk;
  if (finishChunk) {
    writer.write(createClientFinishChunk(finishChunk, traceTurn, "stop"));
  }

  // We're done with this conversation turn
  return {
    shouldContinue: false,
    didEmitFinish,
    modelFinishReason: harnessSpanMeta.finishReason,
  };
}

/**
 * Result returned from {@link runChatEngineLoop}.
 *
 * - `streamSink: "ui"` callers get a Hono-shaped Response built from
 *   {@link createUIMessageStreamResponse}, exactly as the live `/stream`
 *   route expects. The Response's body, when drained, runs the agent
 *   loop and fires `onConversationComplete` via `onFinish`.
 *
 * - `streamSink: "none"` callers (synthetic runner) get the captured
 *   `messageHistory` synchronously — the engine ran inline with a no-op
 *   writer, no `createUIMessageStream`, no Response. `messageHistory`
 *   is the same array reference that was passed to
 *   `onConversationComplete` (if `runSucceeded && !aborted`).
 */
export interface ChatEngineLoopResult {
  response?: Response;
  messageHistory: ModelMessage[];
  turnTrace?: PersistedTurnTrace;
  /** Headless result; streamed sinks deliver it to `onStreamComplete`. */
  turnResult?: TurnResult;
  aborted: boolean;
  harnessRequestId?: string;
  /**
   * Harness only: a Stop or the caller's deadline ended a Claude Code turn's
   * wait for its background agents, after the answer was delivered. The turn
   * finished and was kept; it was not cut short.
   */
  backgroundDrainEnded?: true;
}

/**
 * Core engine for the MCPJam agentic chat loop.
 *
 * This is the body that used to live inside `handleMCPJamFreeChatModel`.
 * It owns the per-step Convex `/stream` fetch + local tool execution
 * cycle, the trace event emission, and the conversation persistence tap.
 *
 * Two delivery modes:
 *
 * - `streamSink: "ui"` wraps the loop in `createUIMessageStream` +
 *   `createUIMessageStreamResponse` and returns a Hono Response. This is
 *   byte-for-byte the same chunk sequence as before the extraction
 *   (covered by `mcpjam-stream-handler-snapshot.test.ts`).
 *
 * - `streamSink: "none"` runs the same `execute` closure with a no-op
 *   writer and then calls `onFinish` directly. No `Response` is built;
 *   the synthetic runner reads the transcript out of the returned
 *   `messageHistory` (also delivered via `onConversationComplete`).
 *
 * `handleMCPJamFreeChatModel` is now a thin wrapper around this in
 * `streamSink: "ui"` mode; `runAssistantTurn` calls it in either mode
 * depending on the caller's `streamSink` choice.
 */
export async function runChatEngineLoop(
  options: MCPJamHandlerOptions,
  streamSink: "ui" | "none",
): Promise<ChatEngineLoopResult> {
  assertNativeDiscovery({ required: options.requireNativeToolDiscovery });
  const {
    messages,
    modelId,
    provider,
    systemPrompt,
    temperature,
    tools,
    authHeader,
    scenarioId,
    accessVersion,
    projectId,
    mcpClientManager,
    selectedServers,
    modelVisibleMcpToolResults,
    approvalMode,
    mrtrResume,
    scopeStepUpResume,
    onConversationComplete,
    onPartialTurn,
    onStreamComplete,
    onStreamWriterReady,
    endpointPath,
    extraHeaders,
    extraBodyFields: callerExtraBodyFields,
    chatSessionId,
    sourceType,
    hostStyle,
    clientIp,
    onLiveTextDelta,
    // PR 5b-pre callbacks.
    onToolCall,
    onToolResult: forwardedOnToolResult,
    onStepFinish,
    // PR 5b-followup-2 callback.
    onEngineError,
    failureReporter: failureReporterOption,
    failureCapture,
    // Browser-rendered MCP App eval PR 2: advertised-tool narrowing hook.
    prepareAdvertisedTools,
    refreshTools,
    abortSignal,
    heartbeatIntervalMs,
    maxSteps,
    progressivePlan,
    discoveryState,
  } = options;
  const operationResume = scopeStepUpResume ?? mrtrResume;
  let currentTurnHasToolResult = false;
  let currentTurnHasUncertainToolResult = false;
  const onToolResult = (event: MCPJamToolResultEvent) => {
    currentTurnHasToolResult ||= !event.isError;
    currentTurnHasUncertainToolResult ||= event.isError && !event.notDispatched;
    return forwardedOnToolResult?.(event);
  };
  const providerKey = callerExtraBodyFields?.providerKey;
  const orgProvider =
    endpointPath === "/stream/org" && typeof providerKey === "string"
      ? { providerKey }
      : undefined;
  // Typed settings and origin are authoritative on every step.
  const extraBodyFields = {
    ...callerExtraBodyFields,
    ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
    ...streamSelectionFields(
      options.modelSelection ?? callerExtraBodyFields?.modelSelection,
      { id: modelId, provider, orgProvider },
      endpointPath ?? "/stream",
      options.modelSelectionOrigin,
    ),
  };
  // One typed route.operation.failed per turn, whatever combination of the
  // three failure sites fires; the system fallback covers eval/swarm runs
  // that have no request context. Later failures in the same turn still get
  // classified (capture-deduped) and keep their free-form rows.
  const failureReporter = oncePerTurn(
    failureReporterOption ?? createSystemStreamFailureReporter("chat-engine"),
  );
  const resolvedEndpointPath = endpointPath ?? "/stream";
  const resolvedMaxSteps =
    typeof maxSteps === "number" && Number.isFinite(maxSteps) && maxSteps > 0
      ? Math.floor(maxSteps)
      : DEFAULT_MAX_STEPS;
  const resolvedHeartbeatMs =
    typeof heartbeatIntervalMs === "number" &&
    Number.isFinite(heartbeatIntervalMs) &&
    heartbeatIntervalMs >= 0
      ? Math.floor(heartbeatIntervalMs)
      : DEFAULT_HEARTBEAT_INTERVAL_MS;

  // MUTABLE, because the tool set can grow between steps (`refreshTools`).
  // `toolDefs` is re-sent on every step and the executable map is re-read from
  // the live `tools` object, so replacing these two is the whole mechanism.
  let toolDefs = serializeToolsForConvex(tools);
  // A tool that appears mid-turn arrives WITH its gate: `needsApproval` is
  // declared on the tool object itself, which is the one channel this engine
  // reads (see `toolCallNeedsApproval`).
  const messageHistory = [...messages];

  const usedToolCallIds = collectUsedToolCallIds(messageHistory);
  // Every call this request INHERITED rather than produced — the set that,
  // from a client-sent history, needs a verified approval before it runs.
  const inheritedToolCallIds = collectToolCallIds(messageHistory);
  // What this turn's approval ids bind to (MJ-008): the caller, the project
  // and the conversation, so a minted id verifies nowhere else.
  const approvalBinding =
    options.approvalBinding ??
    toolApprovalBindingFor({ authHeader, projectId, chatSessionId });
  // Sign what this turn streams as the server's own (MJ-009), for this chat:
  // assistant text and reasoning once each, over their final text, the calls
  // the model issues and the results they get — never for a call the history
  // marks as not issued. A no-op where nothing can be signed (local mode, no
  // signing key, or no chat session).
  const provenanceContext = historyProvenanceContextFor(
    projectId,
    chatSessionId,
  );
  const signChunk = provenanceContext
    ? createUiChunkProvenanceSigner(
        provenanceContext,
        toolCallLookupFor(() => messageHistory),
      )
    : undefined;
  // Per TURN, not per step: the emit gate runs on one step and the unresolved
  // / auto-deny re-scans re-walk the whole history on later ones, and all
  // three must reach the same answer about the same call — once.
  const approvalDecisions = createApprovalDecisionCache();
  const admissionBudget = new AdmissionWaitBudget();
  const traceTurn: LiveTraceTurnContext = {
    recordedRequestPayloads: [],
    turnId: generateLiveTraceTurnId(),
    promptIndex: getPromptIndex(messageHistory),
    promptMessageStartIndex: getPromptMessageStartIndex(messageHistory),
    turnStartedAt: Date.now(),
    turnSpans: [],
  };
  const contextCompaction =
    hostedContextCompaction.createHostedTurnContextCompactionForOptions({
      options,
      endpointPath: resolvedEndpointPath,
      extraBodyFields,
      trace: traceTurn,
      scrubMessages: (messages) =>
        scrubMessagesForBackend(
          messages,
          tools,
          mcpClientManager,
          selectedServers,
          traceTurn.promptMessageStartIndex,
          usesOpenAiResponsesApi(resolvedEndpointPath, extraBodyFields),
          options.historyPresentation && { ...options.historyPresentation, mergeAdjacentUsers: false },
        ),
    });
  traceTurn.traceparentFor = bindToolTraceContext(
    options.toolTraceContext,
    traceTurn,
  );
  // Shared per-turn ritual (turn_start / onStepFinish / turn_finish /
  // PersistedTurnTrace), sharing `traceTurn`'s span array + clock so the live
  // snapshots (still emitted against `traceTurn`) and the driver stay in lockstep.
  const driver = new StreamTurnDriver({
    turnId: traceTurn.turnId,
    promptIndex: traceTurn.promptIndex,
    modelId,
    engine: "emulated",
    traceBaseMs: traceTurn.turnStartedAt,
    spans: traceTurn.turnSpans,
    onStepFinish,
    ...(options.eventAtTurn ? { event: options.eventAtTurn } : {}),
  });
  const promptStepBaseIndex = getPromptAssistantStepBaseIndex(
    messageHistory,
    traceTurn.promptMessageStartIndex,
  );
  let steps = 0;
  let loopSettled = false;
  let aborted = false;
  let stopAt: number | undefined;
  let stepFailed = false;
  let initialScopeToolCallId: string | undefined;
  let approvalToolCallIds: string[] = [];
  let awaitingScopeStepUp = false;
  let scopeStepUpResumable = false;
  let scopeStepUpDispatch: TurnDispatchState = "unknown";
  let capturedTurnResult: TurnResult | undefined;

  // Engine `execute` closure. Factored so it can be invoked either via
  // `createUIMessageStream` (streamSink: "ui") or directly with a no-op
  // writer (streamSink: "none"). Captures the engine's shared state
  // (`messageHistory`, `traceTurn`, `steps`, `loopSettled`, `aborted`)
  // via closure exactly as before.
  const executeEngine = async ({
    writer,
  }: {
    writer: { write: (chunk: UIMessageChunk) => void };
  }) => {
    let finishEmitted = false;
    let streamClosed = false;
    let lastWriteAt = Date.now();
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

    // Wrap the writer to track quiescence (for idle heartbeat) and to
    // swallow write errors after the underlying stream has been torn
    // down. The latter prevents a stray heartbeat or trace event from
    // bringing down the agentic loop after a client disconnect.
    // The narrowed `{ write }` shape matches StepContext.writer and
    // MCPJamHandlerOptions.onStreamWriterReady, both of which only need
    // the writer for chunk forwarding.
    const safeWriter: {
      write: (chunk: UIMessageChunk) => void;
      isClosed: () => boolean;
    } = {
      // Whether the underlying controller is gone. Load-bearing for anything
      // that must know a chunk ACTUALLY reached the browser: `write` below is
      // deliberately no-throw (a client disconnect must not bring down the
      // agentic loop), so a caller with only `write` cannot distinguish
      // "delivered" from "silently dropped". The scenario sandbox notices use
      // this to avoid acking — and therefore permanently consuming — a notice
      // that was written into a closed stream.
      isClosed: () => streamClosed,
      write: (chunk: UIMessageChunk) => {
        lastWriteAt = Date.now();
        if (streamClosed) return;
        try {
          for (const out of signChunk ? signChunk(chunk) : [chunk]) {
            writer.write(out);
          }
        } catch (writeError) {
          // The SDK closes the underlying controller on client
          // disconnect; subsequent writes throw. Treat this as a
          // signal that the stream is gone and stop further writes.
          streamClosed = true;
          if (!aborted) {
            logger.warn(
              "[mcpjam-stream-handler] writer.write failed; marking stream closed",
              {
                error:
                  writeError instanceof Error
                    ? writeError.message
                    : String(writeError),
              },
            );
          }
        }
      },
    };

    const effectiveSteps = () => promptStepBaseIndex + steps;
    const hitStepCap = () => effectiveSteps() >= resolvedMaxSteps;

    // Idle heartbeat: only fires when the stream has been quiet for at
    // least `resolvedHeartbeatMs`. Skipped during teardown and during
    // an active abort. Errors are swallowed — heartbeats must never
    // surface as user-visible failures.
    const startHeartbeat = () => {
      if (resolvedHeartbeatMs <= 0) return;
      heartbeatTimer = setInterval(
        () => {
          if (streamClosed || aborted) return;
          const sinceLastWrite = Date.now() - lastWriteAt;
          if (sinceLastWrite < resolvedHeartbeatMs) return;
          try {
            writeTraceEvent(safeWriter, {
              type: "heartbeat",
              turnId: traceTurn.turnId,
              promptIndex: traceTurn.promptIndex,
            });
          } catch (error) {
            // Should not happen — safeWriter swallows write errors —
            // but a final guard here keeps a misbehaving writeTraceEvent
            // from killing the loop.
            logger.warn("[mcpjam-stream-handler] heartbeat emit failed", {
              error: error instanceof Error ? error.message : String(error),
            });
          }
        },
        Math.max(250, Math.floor(resolvedHeartbeatMs / 2)),
      );
    };

    // External abort listener: marks `aborted` so downstream catch
    // branches take the silent-cancellation path. The actual stream
    // reader cancellation happens inside processStream.
    let abortListener: (() => void) | undefined;
    if (abortSignal) {
      if (abortSignal.aborted) {
        aborted = true;
      } else {
        abortListener = () => {
          aborted = true;
          stopAt = Date.now();
        };
        abortSignal.addEventListener("abort", abortListener, { once: true });
      }
    }

    /**
     * Has this turn handed over to the model yet?
     *
     * The `try` below covers the WHOLE turn, preparation included — the
     * trace-payload clone, message scrubbing, the guest-IP hash, tool
     * narrowing, `emitTurnStart`, pending-approval processing and the MRTR
     * resume pre-phase all sit inside it. Without this flag its catch cannot
     * tell an Inspector bug from a provider outage, and the consumer's
     * no-phase default (`model`) then files ours as theirs — silently
     * WITHDRAWING the eval failures a provider outage is supposed to excuse.
     *
     * Mirrors the harness's `modelInvoked` (`harness/run-harness-turn.ts`),
     * including its timing rule: set at the handover, not on a successful
     * response, so a provider rejecting the request outright still reads as
     * the model's failure.
     */
    let modelInvoked = false;

    try {
      options.turnAuthorization?.start(traceTurn.turnId, safeWriter);
      onStreamWriterReady?.(safeWriter);

      if (aborted) {
        // Already aborted before we even started — bail silently.
        return;
      }

      // A resumed request whose user message has already spent its step
      // budget can run no model call — the loop below would not enter. It
      // used to end in a SUCCESSFUL finish (`length`, from `hitStepCap`) that
      // changed nothing in the browser's last step, which therefore still
      // looked resumable, so the browser posted it again every few seconds
      // for as long as the tab stayed open, each time persisting an empty
      // turn. An error ends that: the browser never auto-resends after one.
      //
      // Only for browser-sent history, where the browser drives the loop. An
      // explicit MRTR / scope step-up continuation is exempt: it answers a
      // suspended call the user acted on, not an automatic resume. So is an
      // answered approval: `handlePendingApprovals` runs the approved call
      // without a model call, even on the step budget's last step. The hosted
      // routes refuse this case before connecting anything
      // (`agent-loop-guard.ts`); this is the engine's backstop for any caller
      // that reaches it anyway.
      if (
        options.clientSuppliedHistory === true &&
        !(scopeStepUpResume ?? mrtrResume) &&
        !hasUnresolvedApprovalResponses(messageHistory) &&
        hitStepCap()
      ) {
        logger.warn(
          "[mcpjam-stream-handler] continuation refused: step budget already spent",
          {
            effectiveSteps: effectiveSteps(),
            maxSteps: resolvedMaxSteps,
            modelId,
            turnId: traceTurn.turnId,
          },
        );
        emitError(safeWriter, STEP_LIMIT_REFUSAL_MESSAGE);
        return;
      }

      driver.emitTurnStart(safeWriter);

      startHeartbeat();

      // Process any pending approval responses from a previous request.
      //
      // UNCONDITIONAL. `handlePendingApprovals` already returns `false` the
      // moment the history carries no `tool-approval-request`, so an outer
      // guess about whether this turn COULD have asked buys nothing — and
      // every version of that guess has been wrong at least once. Gating it on
      // `requireToolApproval` left a denied destructive `ui_*` call unresolved
      // with the switch off (denial sends an approval response back; the
      // approve path ships a tool-result instead), and the turn hung forever.
      // A history that carries an approval request is the only fact that
      // matters, and it is a fact this function can read for itself.
      if (
        options.durableCheckpoint &&
        hasUnresolvedApprovalResponses(messageHistory)
      ) {
        await options.durableCheckpoint({
          phase: "tools",
          messages: messageHistory,
          step: effectiveSteps(),
        });
      }
      let resumedStep: ReturnType<typeof planDiscoveryStep> | undefined;
      // Approved calls that paused here (one asked the user something, or
      // needs a sign-in). The turn pauses with them; their resume finishes
      // them, so nothing below answers them.
      const approvalSpansFrom = traceTurn.turnSpans.length;
      const pausedApprovedCalls = await handlePendingApprovals(
        safeWriter,
        messageHistory,
        // Traced like a step's tools: an approved MCP call sends `traceparent`
        // and records the span it names. The wrapper keeps every other field.
        wrapBackendToolsForTrace(tools, {
          runStartedAt: traceTurn.turnStartedAt,
          promptIndex: traceTurn.promptIndex,
          stepIndex: effectiveSteps(),
          spans: traceTurn.turnSpans,
          traceparentFor: traceTurn.traceparentFor,
        }),
        mcpClientManager,
        approvalBinding,
        traceTurn,
        effectiveSteps(),
        abortSignal,
        modelVisibleMcpToolResults,
        onToolResult,
        onToolCall,
        options.clientSuppliedHistory === true,
        async (name, input) => {
          resumedStep ??= planDiscoveryStep(await applyPrepareAdvertisedTools({
            defaultToolNames: Object.keys(tools), stepIndex: effectiveSteps(),
            prepareAdvertisedTools: options.prepareAdvertisedTools,
            onWarn: (message, meta) => logger.warn(message, meta),
          }), progressivePlan, discoveryState);
          if (resumedStep.loadRequired.includes(name)) return "Load the tool with load_mcp_tools before calling it.";
          if (!resumedStep.callable.includes(name)) return "The tool is unavailable in this step.";
          if (resumedStep.hidden.includes(name)) return earlyToolInputError(tools[name], input);
        },
        operationResume?.toolCallId,
      );
      annotateApprovedCalls(
        traceTurn.turnSpans,
        approvalSpansFrom,
        messageHistory,
        traceTurn.turnStartedAt,
      );
      const settleSuspended = options.settleSuspendedHistoryToolCall;

      // CLIENT-SENT HISTORY RUNS NOTHING THE SERVER DID NOT AUTHORIZE (MJ-008).
      // Anything still unresolved from that history is answered, not run.
      // Skipped on an MRTR / step-up resume: those name a suspended call the
      // server holds a durable continuation for, and a sibling continuation
      // may legitimately still be pending. The resume pre-phase below owns
      // them, and it never runs the model — or any tool after it — while any
      // call in the history is unresolved, so nothing planted beside the
      // resumed call can run on that path either; it only keeps the turn
      // paused.
      if (settleSuspended && !operationResume) {
        await settleSuspendedSignInHistoryToolCalls({
          writer: safeWriter,
          messageHistory,
          tools,
          mcpClientManager,
          traceTurn,
          stepIndex: effectiveSteps(),
          settle: (call) =>
            pausedApprovedCalls.has(call.toolCallId)
              ? undefined
              : settleSuspended(call),
          onToolResult,
          onToolCall,
        });
      }
      if (options.clientSuppliedHistory && !operationResume) {
        await settleUnapprovedHistoryToolCalls({
          writer: safeWriter,
          messageHistory,
          inheritedToolCallIds: new Set(
            [...inheritedToolCallIds].filter(
              (id) => !pausedApprovedCalls.has(id),
            ),
          ),
          tools,
          mcpClientManager,
          traceTurn,
          stepIndex: effectiveSteps(),
          onToolResult,
          onToolCall,
        });
      }

      // ── Hosted MRTR resume pre-phase (§12.5, PR5) ─────────────────────────
      // A fresh request resuming a suspended tool call drives ONE retry leg
      // here — before the first model call — against the durable continuation.
      // On completion the driven result is spliced into the suspended tool-call
      // slot and the loop runs the model with it (resuming the agent loop to a
      // final assistant message). A further round re-suspends; a terminal /
      // indeterminate outcome pauses. This is the SAME engine that produced the
      // suspension, re-entered on any replica.
      let mrtrPaused = pausedApprovedCalls.size > 0;
      if (
        operationResume &&
        !aborted &&
        !hasUnresolvedToolCall(messageHistory, operationResume.toolCallId)
      ) {
        // The resume request's `toolCallId` does not identify an unresolved
        // tool-call in the resent history (stale, tampered, or already
        // resolved). Do NOT drive — driving would claim/consume the durable
        // continuation and then have nowhere to splice the result, losing it.
        // Pause and let the client reconcile.
        logger.warn(
          "[mcpjam-stream-handler] MRTR resume: toolCallId is not an unresolved tool-call; skipping resume",
          { toolCallId: operationResume.toolCallId },
        );
        mrtrPaused = true;
        awaitingScopeStepUp = true;
        scopeStepUpResumable = false;
        scopeStepUpDispatch = "unknown";
      } else if (operationResume && !aborted) {
        // Traced: the run gets a span in this request's trace, and a repeat
        // after sign-in sends its own `traceparent`.
        const resolution = await traceResumedCall(
          operationResume,
          hostedResumedCallSink({
            turn: traceTurn,
            stepIndex: effectiveSteps(),
            tools,
            history: messageHistory,
            toolCallId: operationResume.toolCallId,
          }),
        ).resolve((chunk) => safeWriter.write(chunk));
        if (resolution.kind === "complete" || resolution.kind === "recover") {
          const spliced = spliceMrtrToolResult(
            messageHistory,
            operationResume.toolCallId,
            resolution.toolResultMessage,
          );
          if (spliced) {
            await emitToolResults(
              safeWriter,
              mcpClientManager,
              [resolution.toolResultMessage],
              traceTurn,
              effectiveSteps(),
              onToolResult,
            );
            emitTraceSnapshot(safeWriter, messageHistory, tools, traceTurn);
            // Only run the model once EVERY tool-call in the resent history has
            // a result. If a sibling tool call in the same assistant step also
            // suspended to its own continuation, it is still unresolved here;
            // invoking the model now would send an assistant tool-call with no
            // matching tool-result (an invalid request) and strand that
            // sibling's continuation. Keep the turn paused so the client drives
            // the remaining continuation(s) on subsequent resume requests.
            if (hasUnresolvedToolCalls(messageHistory)) {
              mrtrPaused = true;
              awaitingScopeStepUp = true;
              scopeStepUpResumable = true;
              scopeStepUpDispatch = "confirmed";
            }
            // Otherwise fall through to the loop: the model now sees the
            // resolved tool result and produces the final assistant message.
          } else {
            // The browser's resent history lacked the suspended tool-call. Do
            // not run the model on a mismatched turn; pause and let the client
            // reconcile.
            logger.warn(
              "[mcpjam-stream-handler] MRTR resume: suspended tool-call not found in history; pausing",
              { toolCallId: operationResume.toolCallId },
            );
            mrtrPaused = true;
            awaitingScopeStepUp = true;
            scopeStepUpResumable = false;
            scopeStepUpDispatch = "unknown";
          }
        } else {
          // suspended (another round) or halted (indeterminate / cancelled /
          // expired): the data part / resolved event was already emitted by the
          // leg. Pause without a model call — the epilogue emits finish and
          // persists the (still-unresolved) tool-call.
          mrtrPaused = true;
          awaitingScopeStepUp = true;
          scopeStepUpResumable = resolution.kind === "suspended";
          scopeStepUpDispatch =
            resolution.kind === "suspended" ? "not-started" : "unknown";
        }
      }

      // Whether a step ended the turn itself (a reply, or an error) rather than
      // the loop running out of steps, and the model's own reason when it did:
      // a last step that answered is "stop", one cut off by its output cap
      // stays "length".
      let stepEndedTurn = false;
      let endingModelFinishReason: string | undefined;
      while (!mrtrPaused && effectiveSteps() < resolvedMaxSteps) {
        if (aborted) break;
        await options.durableCheckpoint?.({
          phase: "model",
          messages: messageHistory,
          step: effectiveSteps(),
        });
        const stepResult = await processOneStep({
            admissionBudget,
            durableCheckpoint: options.durableCheckpoint,
            writer: safeWriter,
            messageHistory,
            contextCompaction,
            firstStep: steps === 0,
            toolDefs,
                    tools,
            progressivePlan,
            discoveryState,
            authHeader: options.turnAuthorization ? await options.turnAuthorization.getAuthorization() : authHeader,
            scenarioId,
            accessVersion,
            projectId,
            chatSessionId,
            sourceType,
            hostStyle,
            modelId,
            provider,
            systemPrompt,
            temperature,
            mcpClientManager,
            selectedServers,
            approvalDecisions,
            approvalBinding,
            ...(options.historyPresentation
              ? { historyPresentation: options.historyPresentation }
              : {}),
            modelVisibleMcpToolResults,
            approvalMode,
            stepIndex: effectiveSteps(),
            isFinalStep: effectiveSteps() === resolvedMaxSteps - 1,
            usedToolCallIds,
            traceTurn,
            endpointPath: resolvedEndpointPath,
            extraHeaders,
            extraBodyFields,
            clientIp,
            onLiveTextDelta,
            // PR 5b-pre: chunk-level callbacks. Passed through to the
            // step processor where the chunk-switch (onToolCall) +
            // tool-result emission (onToolResult) sites fire them.
            onToolCall,
            onToolResult,
            // PR 5b-followup-2: structured-error callback. Fires from
            // the two `processOneStep` error sites (non-OK Convex
            // response + processStream/tool catch).
            onEngineError,
            onModelHandover: () => {
              modelInvoked = true;
            },
            failureReporter,
            ...(failureCapture ? { failureCapture } : {}),
            // Browser-rendered MCP App eval PR 2: advertised-tool narrowing.
            prepareAdvertisedTools,
            abortSignal,
            remainingTurnMs: options.remainingTurnMs,
          });
        approvalToolCallIds = stepResult.approvalToolCallIds ?? [];
        stepFailed = stepResult.failed === true;
        if (stepResult.scopePause) {
          awaitingScopeStepUp = true;
          initialScopeToolCallId = stepResult.scopePause.toolCallId;
          scopeStepUpResumable = !!initialScopeToolCallId;
          scopeStepUpDispatch = initialScopeToolCallId ? "not-started" : "unknown";
        }
        const { shouldContinue, didEmitFinish, modelFinishReason } = stepResult;

        steps++;
        await options.durableCheckpoint?.({
          phase: shouldContinue
            ? "ready"
            : didEmitFinish
              ? "complete"
              : "model",
          messages: messageHistory,
          step: effectiveSteps(),
        });
        if (didEmitFinish) {
          finishEmitted = true;
        }

        // PR 5b-pre: step-level callback. Fires after each
        // `processOneStep` returns and the step counter increments,
        // so the runner sees one event per completed step in order.
        // Routed through the shared driver (cumulative `turnUsage` from the
        // shared span/usage state, defensive `turnSpans` copy). The engine's
        // failure branches return `shouldContinue: false` + `didEmitFinish:
        // false` after emitting an error UI chunk; `settledWithError`
        // surfaces that so the runner can map it to eval's `step_finish`.
        driver.usage = traceTurn.turnUsage;
        driver.fireStepFinish(
          effectiveSteps() - 1,
          stepFailed,
        );

        if (!shouldContinue) {
          stepEndedTurn = true;
          endingModelFinishReason = modelFinishReason;
          break;
        }
        if (options.yieldAfterStep) break;

        // BETWEEN STEPS, and only on a step that continues: a turn that is
        // finishing has nothing to advertise to. Placed after
        // `fireStepFinish` so a runner watching the step boundary sees the
        // step that ran, then the tools the next one will have.
        if (refreshTools) {
          try {
            const refresh = await refreshTools({
              stepIndex: effectiveSteps() - 1,
              ...(abortSignal ? { signal: abortSignal } : {}),
            });
            if (refresh) {
              applyToolRefresh(refresh, {
                tools,
                setToolDefs: (defs) => {
                  toolDefs = defs;
                },
                currentToolDefs: () => toolDefs,
              });
            }
          } catch (error) {
            // SWALLOWED. This is a tool-list read; a browser that would not
            // answer it is not a reason to end somebody's conversation, and
            // the step that follows simply advertises what it already had.
            logger.warn(
              "[chat] mid-turn tool refresh failed; keeping the current set",
              {
                error: error instanceof Error ? error.message : String(error),
              },
            );
          }
        }
      }

      // Silent cancellation gate: an abort that fired between steps
      // exits the loop above via `if (aborted) break`, but the rest of
      // the success epilogue (high-step log, synthetic finish,
      // turn_finish, loopSettled=true) would still run. Bail here so
      // the writer sees no terminal chunk and `onFinish` keeps the
      // turn out of persistence. `onStreamComplete` still runs via the
      // `finally` below.
      if (aborted || abortSignal?.aborted) {
        aborted = true;
        return;
      }

      // One structured log per turn that reached the historical "loose"
      // cap so we can validate whether 30 is the right new default
      // before tuning down. Fires only on success paths to avoid
      // double-logging abort/error turns.
      if (effectiveSteps() >= STEP_LOG_THRESHOLD) {
        logger.info("[mcpjam-stream-handler] turn reached high step count", {
          effectiveSteps: effectiveSteps(),
          maxSteps: resolvedMaxSteps,
          modelId,
          turnId: traceTurn.turnId,
        });
      }

      // A request that arrives with the step budget already spent (the browser
      // auto-continuing after the last step's tools ran) gets a written note
      // in a new step, not an empty reply. An empty reply changes nothing in
      // the chat, so `shouldAutoResumeTurn` fires again, forever; a step with
      // no tool calls is one it does not resume. No model call: the backend
      // refuses a step past the budget (`step_out_of_range`).
      if (!mrtrPaused && steps === 0 && hitStepCap()) {
        writeStepLimitNote(
          safeWriter,
          messageHistory,
          traceTurn,
          onLiveTextDelta,
          undefined,
          resolveStepLimitNote(sourceType),
        );
      }

      const turnEndedByLength =
        (hitStepCap() && !stepEndedTurn) ||
        endingModelFinishReason === "length";

      const finishReason = stepFailed ? "error" : turnEndedByLength ? "length" : "stop";
      // Safety: ensure we always emit a finish event
      if (!finishEmitted) {
        safeWriter.write(
          createClientFinishChunk(
            null,
            traceTurn,
            finishReason,
          ),
        );
        finishEmitted = true;
      }

      // Shared ritual: turn_finish + success flag (finish chunk already
      // emitted by the step or the safety block above).
      driver.usage = traceTurn.turnUsage;
      driver.finishReason = finishReason;
      driver.finishTurn(safeWriter, { alreadyEmittedFinish: true });

      loopSettled = true;
    } catch (error) {
      // Abort is the cooperative cancellation signal — silent path:
      // no error chunk, no synthetic finish, no turn_finish, no
      // failure spans, no conversation persistence. The downstream
      // controller is already being torn down by the client.
      if (isAbortError(error) || abortSignal?.aborted) {
        aborted = true;
      } else {
        stepFailed = true;
        const failAbs = Date.now();
        const errorText =
          error instanceof Error ? error.message : String(error);
        // A thrower that classified with the structured body in hand wins:
        // a mid-stream error chunk reaches here as an Error whose message is
        // a sentence, and re-describing it would throw away the guardrail
        // code that settles ownership.
        const loopFailureCode = attachedFailureCode(error);
        traceTurn.failure = partialTurn.turnFailure(failAbs - traceTurn.turnStartedAt, loopFailureCode);
        const loopNormalized =
          attachedNormalized(error) ?? describeError(error);
        // Reporter, not a bare logger.error: the old call captured to Sentry
        // unconditionally — paging on user-fault failures — and left no typed
        // record a monitor could read (the response is a 200 stream). The
        // reporter classifies first, pages only on origin=mcpjam, keeps the
        // free-form row, and emits route.operation.failed.
        const loopReport = failureReporter({
          message: "[mcpjam-stream-handler] Error in agentic loop",
          error,
          source: "mcp.chat-v2.agentic-loop",
          hop: "user_server_hop",
          transport: "http_stream",
          normalized: loopNormalized,
          ...(loopFailureCode ? { errorCode: loopFailureCode } : {}),
          context: { promptIndex: traceTurn.promptIndex },
          ...(failureCapture
            ? {
                capture: failureCapture.policyFor({
                  source: "mcp.chat-v2.agentic-loop",
                  ...(loopFailureCode ? { code: loopFailureCode } : {}),
                  serverId: mcpServerNamedIn(error),
                }),
              }
            : {}),
        });
        pushAiSdkTrailingErrorSpan(
          traceTurn.turnSpans,
          traceTurn.turnStartedAt,
          traceTurn.turnStartedAt,
          failAbs,
          traceTurn.promptIndex,
        );
        emitTraceSnapshot(safeWriter, messageHistory, tools, traceTurn);
        writeTraceEvent(safeWriter, {
          type: "error",
          turnId: traceTurn.turnId,
          promptIndex: traceTurn.promptIndex,
          errorText,
          ...(failureCapture ? { captured: loopReport.captured } : {}),
        });
        writeTraceEvent(safeWriter, {
          type: "turn_finish",
          turnId: traceTurn.turnId,
          promptIndex: traceTurn.promptIndex,
          usage: traceTurn.turnUsage,
        });
        emitError(safeWriter, attachedClientErrorText(error) ?? errorText);
        // PR 5b-followup-2: surface to `streamSink: "none"` consumers.
        // Site (3) — outer agentic-loop catch. Mid-stream provider errors
        // retain their envelope; parser/transport failures may be plain text.
        const loopInfra = attachedInfraEvidence(error);
        const streamFailure = parseStreamErrorChunkText(
          attachedClientErrorText(error) ?? errorText,
        );
        safelyEmitEngineError(onEngineError, {
          message: errorText,
          ...(streamFailure.statusCode !== undefined
            ? { httpStatus: streamFailure.statusCode }
            : {}),
          ...(streamFailure.isRetryable !== undefined
            ? { isRetryable: streamFailure.isRetryable }
            : {}),
          ...(streamFailure.retryAfterMs !== undefined
            ? { retryAfterMs: streamFailure.retryAfterMs }
            : {}),
          ...(streamFailure.refusal ? { refusal: streamFailure.refusal } : {}),
          ...(streamFailure.details ? { details: streamFailure.details } : {}),
          ...(loopFailureCode ? { code: loopFailureCode } : {}),
          ...(loopInfra ? { infra: loopInfra } : {}),
          rawText: errorText,
          promptIndex: traceTurn.promptIndex,
          normalized: loopNormalized,
          reportedOrigin: loopReport.origin,
          reportedCaptured: loopReport.captured,
          // The only one of this file's three emitters that can fire on
          // either side of the handover. See `modelInvoked`.
          phase: modelInvoked ? "stream" : "setup",
        });
      }
    } finally {
      streamClosed = true;
      if (heartbeatTimer !== undefined) {
        clearInterval(heartbeatTimer);
      }
      if (abortListener && abortSignal) {
        abortSignal.removeEventListener("abort", abortListener);
      }
    }
  };

  // Engine `onFinish` closure. Same logic that used to live as the
  // `onFinish` option on `createUIMessageStream`. Captures the latest
  // `turnTrace` (if produced) so the engine result can surface it to
  // synthetic-runner callers via {@link ChatEngineLoopResult.turnTrace}.
  let capturedTurnTrace: PersistedTurnTrace | undefined;
  // `receiptWriter` is the RAW stream writer, never `safeWriter`: the finally
  // block above has already flipped `streamClosed`, so every safeWriter write
  // from here on is silently dropped. The underlying stream is still open —
  // `createUIMessageStream` does not close it until `execute` resolves.
  const onFinishEngine = async (receiptWriter?: {
    write: (chunk: UIMessageChunk) => void;
  }) => {
    try {
      const scopeToolCallId = initialScopeToolCallId ?? operationResume?.toolCallId;
      const unresolvedToolCalls = hasUnresolvedToolCalls(messageHistory,
        new Set([...approvalToolCallIds, ...(scopeStepUpResumable && scopeToolCallId ? [scopeToolCallId] : [])]));
      capturedTurnResult = classifyStreamTurnResult({
        completed: loopSettled && !stepFailed,
        failed: stepFailed,
        cancelled: aborted,
        awaitingApproval: approvalToolCallIds.length > 0,
        awaitingScopeStepUp,
        scopeStepUpResumable,
        scopeStepUpDispatch,
        unresolvedToolCalls,
        hasToolResult: currentTurnHasToolResult,
        hasUncertainToolResult: currentTurnHasUncertainToolResult,
      });
      // The conversation is saved only for a run that ended normally, a failed
      // step included. A stopped or thrown run is saved as a trace only, which
      // writes no transcript, posts no usage and cannot resume or bill a turn,
      // so Stop still ends upstream spending (inspector#2217).
      if (loopSettled && !aborted) {
        const built = driver.buildPersistedTrace();
        const trace: PersistedTurnTrace = {
          ...built,
          ...inspectorDiscoveryRunMetadata(progressivePlan?.runUnloadedToolCalls),
          requestPayloads: capRequestPayloadsForPersist(
            traceTurn.recordedRequestPayloads,
          ),
          ...(onPartialTurn
            ? partialTurn.savedTurnLabels(built.spans, stepFailed, traceTurn.failure)
            : {}),
        };
        capturedTurnTrace = trace;
        try {
          let persistOutcome = await onConversationComplete?.(
            [...messageHistory],
            trace,
            undefined,
            capturedTurnResult,
          );
          if (chatSessionId) persistOutcome = await finishPendingPersist(persistOutcome, receiptWriter, { chatSessionId, turnId: trace.turnId }, abortSignal);
          // Costs no latency: `onConversationComplete` already awaited the
          // ingest, which is what gates this stream's close in the first place.
          if (persistOutcome && chatSessionId) {
            writePersistReceipt(receiptWriter, persistOutcome, {
              chatSessionId,
              turnId: trace.turnId,
            });
          }
        } catch (persistenceError) {
          logger.error(
            "[mcpjam-stream-handler] Error while persisting conversation",
            persistenceError,
          );
          // A thrown persist is still an answer the client deserves. Without
          // this the stream closes silent and the client waits out its whole
          // no-receipt reconciliation window before saying anything.
          if (chatSessionId) {
            writePersistReceipt(
              receiptWriter,
              { outcome: "failed", failureKind: "exception" },
              {
                chatSessionId,
                ...(capturedTurnTrace
                  ? { turnId: capturedTurnTrace.turnId }
                  : {}),
              },
            );
          }
        }
      } else if (onPartialTurn && (aborted || stepFailed)) {
        const partial = partialTurn.partialTurnTrace({
          trace: driver.buildPersistedTrace(),
          signalFired: abortSignal?.aborted === true,
          abortShaped: aborted,
          stopAt,
          failure: traceTurn.failure,
          openSteps: traceTurn.openStep ? [traceTurn.openStep] : [],
        });
        if (partial) await onPartialTurn(partial);
      }
    } finally {
      try {
        await onStreamComplete?.(capturedTurnResult);
      } catch (cleanupError) {
        logger.error(
          "[mcpjam-stream-handler] Error while running stream cleanup",
          cleanupError,
        );
      }
    }
  };

  if (streamSink === "ui") {
    const stream = createUIMessageStream({
      // Do not pass `onFinishEngine` as createUIMessageStream's `onFinish`.
      // AI SDK enables its own message-state reducer whenever that callback is
      // present. A resumed scope step-up begins with `tool-output-available`
      // for a tool call created in the pre-OAuth response, but this stream has
      // no matching `tool-input-available`; the reducer throws after the first
      // trace chunk and strands the browser in "streaming".
      //
      // Our engine already owns the authoritative ModelMessage history, so run
      // persistence/cleanup directly after execution. With no SDK `onFinish`
      // reducer, cross-response tool results pass through to the browser and
      // the exact resumed transcript is still persisted before the stream
      // closes.
      execute: async (context) => {
        try {
          await executeEngine(context);
        } finally {
          await onFinishEngine(context.writer);
        }
      },
      // The engine's own catch writes a described error. Anything that
      // escapes it would reach the chat as the SDK's bare "An error
      // occurred.", which says nothing about what failed.
      onError: (error) => {
        logger.error(
          "[mcpjam-stream-handler] Error escaped the chat stream",
          error,
        );
        const detail =
          error instanceof Error && error.message.trim()
            ? ` (${error.message.trim().slice(0, 200)})`
            : "";
        return `MCPJam hit an unexpected error while writing this reply, so it stopped. Send your message again to retry.${detail}`;
      },
    });
    const response = createUIMessageStreamResponse({ stream });
    return {
      response,
      messageHistory,
      aborted: false,
      // turnTrace will be captured inside `onFinish` once the caller
      // drains the Response body; we don't surface it on the eager
      // result for the UI-sink path because the live route doesn't
      // need it (persistence runs via `onConversationComplete`).
    };
  }

  // streamSink === "none": run the engine inline against a no-op writer.
  // The agent loop, trace events, and `onConversationComplete` tap all
  // still fire — we just discard the SSE chunks. No `Response` is
  // constructed and no body is drained, so `runAssistantTurn` can return
  // the captured transcript synchronously without the previous
  // facade-style drain dance.
  const noopWriter = {
    write: (_chunk: UIMessageChunk) => {
      // Discard. The agent-loop trace/persistence side-effects fire via
      // closures over engine state, not via the writer.
    },
  };
  try {
    await executeEngine({ writer: noopWriter });
  } finally {
    await onFinishEngine();
  }
  return {
    messageHistory,
    aborted,
    ...(capturedTurnResult ? { turnResult: capturedTurnResult } : {}),
    ...(capturedTurnTrace ? { turnTrace: capturedTurnTrace } : {}),
  };
}

/**
 * Main handler for MCPJam-provided models.
 *
 * Thin wrapper around {@link runChatEngineLoop} for the live `/stream`
 * path. The engine produces an SSE Response that the chat-v2 routes
 * hand directly back to Hono.
 *
 * The signature is preserved so `handleHostedOrgChatModel` (org BYOK
 * delegation chain) can continue forwarding `endpointPath: "/stream/org"`
 * and `extraBodyFields: { providerKey }` without modification.
 */
export async function handleMCPJamFreeChatModel(
  options: MCPJamHandlerOptions,
): Promise<Response> {
  // A host with a `harness` selected (claude-code | codex) runs the real runtime
  // via runHarnessTurn; otherwise the emulated engine. `harness` is already a
  // validated HarnessId (readHarness → isHarness) or undefined, so a truthiness
  // check is the right gate — runHarnessTurn re-resolves the adapter defensively.
  // Both satisfy the same ChatEngineLoopResult contract (streamSink "ui" → Response).
  const dispatch = resolveAgentLoop({ agentLoop: options.agentLoop, harness: options.agentLoop ? undefined : options.harness });
  options = { ...options, harness: dispatch.harnessId };
  assertAgentLoopResume(options.agentLoop, Boolean(options.scopeStepUpResume));
  const useHarness = Boolean((options.agentLoop ?? options.harness) && !options.scopeStepUpResume);
  if (!useHarness) assertNativeDiscovery({ required: options.requireNativeToolDiscovery });
  const result = await (useHarness
    ? runHarnessTurn(options, "ui")
    : runChatEngineLoop(options, "ui"));
  if (!result.response) {
    throw new Error(
      `${
        useHarness ? "runHarnessTurn" : "runChatEngineLoop"
      }(streamSink: 'ui') returned no Response — internal invariant violated`,
    );
  }
  return result.response;
}
