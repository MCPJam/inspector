import { isWebClientRuntimeId } from "../../shared/web-clients.js";
import type { ClaudeEvidence } from "./harness/claude-evidence.js";
import type { TurnAuthorization } from "../services/turn-authorization.js";
import type { TurnTiming } from "./turn-timing.js";
import { takeEarly, type EarlyStart } from "./early-start.js";
import { HOSTED_MODE, traceContextEnabled } from "../config.js";
import { completedTurnPersistence } from "../services/completed-turn-persistence.js";
import type { InterruptedTurnLease } from "../services/hosted-interrupted-chat-save.js";
import type { TurnResult } from "./turn-result.js";
import { assertNativeDiscovery } from "./harness/native-discovery.js";
import { buildLocalScopeStepUpResume, buildLocalScopeStepUpCancellation, readProtectedResourceUrl } from "../services/chat-turn/local-interactions.js";
import { createLocalScopeStepUpContinuation } from "./scope-step-up-continuation.js";
import { prepareDirectProvider, type DirectProviderInput } from "../services/chat-turn/direct-provider.js";
import { streamDirectChatWithLiveTrace } from "../services/chat-turn/direct-stream.js";
import { createDirectCallPricer } from "./call-cost/direct-call-pricer.js";
import { DEFAULT_TURN_MAX_STEPS } from "../../shared/turn-step-budget.js";
import { capturePreparedWebSetup } from "../services/chat-turn/setup-manifest.js";
import { buildOnPartialTurn } from "../services/chat-turn/partial-turn-save.js";
import type { ResolvedEnvironmentRuntime } from "../services/environments/runtime.js";
import { assertConversationExecution, conversationExecutionArgs } from './harness/conversation-execution.js';
import { assertAgentLoopResume } from './harness/agent-loop-dispatch.js';
import { preservePluginMessageTitles } from "../../shared/plugin-message-history.js";
import {
  appendPluginModelContext,
  stripPluginModelContext,
} from "../../shared/plugin-model-context.js";
import { modelWorkloadFor } from "./model-workload.js";
import { toolConnectionAttribution } from "@/shared/mcp-tool-origin-metadata";
import type { ResumeExecutionTarget } from "@/shared/execution-target";
import type { EventAtTurn } from "@/shared/event-at-turn";
import type { AppMessageAtTurn } from "@/shared/app-message-at-turn";
import type { MintedPageToolRecord } from "@/shared/declared-tools";
import { withoutLegacyWebmcpVerbs } from "./built-in-tools/browser.js";
import { withoutServerVerifiedApprovalTools } from "./built-in-tools/mcpjam.js";
import { mcpResourceToolsEnabledFor } from "./built-in-tools/mcp-resource-tools.js";
import type { ModelResourcesPolicy } from "@/shared/mcp-resource-tools";
import {
  createUiChunkProvenanceSigner,
  historyVerificationFor,
  presentHistoryForModel,
  resolveToolOutputFenceKey,
  signHistoryForPersistence,
  toolCallLookupFor,
  TOOL_OUTPUT_TRUST_NOTE,
  verifyClientHistory,
  type HistoryPresentation,
} from "./history-provenance.js";
import { toolApprovalBindingFor } from "./tool-approval-token.js";
import type { Context } from "hono";
import { type ToolSet, type UIMessageChunk } from "ai";
import { logger } from "./logger.js";
import { findMalformedHistory } from "./client-history-shape.js";
import { createRequestStreamFailureReporter } from "./stream-failure-reporter.js";
import type { FailureCapture } from "./agent-failure-capture.js";
import { type SandboxNoticeReason } from "@/shared/sandbox-notice";
import {
  emitHistoryNotice,
  emitReasoningEffortNotice,
  emitSandboxNotices,
} from "./turn-notices.js";
import { emitPluginServersUnavailable } from "./plugin-server-isolation.js";
import { WEB_CHAT_TOOL_LISTING_TIMEOUT_MS } from "@/shared/hosted-web-timeouts";
import type { ModelMessage } from "@ai-sdk/provider-utils";
import type { UIMessage } from "@ai-sdk/react";
import type { ModelReasoningEffort } from "@mcpjam/sdk/browser";
import {
  directChatEffort,
  withoutCustomProviderEffort,
} from "./chat-reasoning-effort.js";
import type {
  AuthChallengePolicy,
  Harness,
  MCPClientManager,
  RequestedModelSelection,
  ToolTaskSeamOptions,
} from "@mcpjam/sdk";
import type {
  McpToolResultImageRenderingPolicy,
  ModelVisibleMcpToolResults,
} from "@mcpjam/sdk/host-config/internal";
import {
  handleMCPJamFreeChatModel,
  type MCPJamHandlerOptions,
  warnIfChatAbortSignalMissing,
} from "./mcpjam-stream-handler.js";
import type { ExecutionScope } from "./execution-scope.js";
import {
  resolveLocalOrgMaxSteps,
  handleHostedOrgChatModel,
  handleLocalOrgChatModel,
} from "./org-model-stream-handler.js";
import {
  deriveOrgProviderKey as deriveOrgProviderKeyResult,
  isLocalRuntimeEligible,
  resolveOrgProviderRuntime,
  type OrgProviderRuntime,
} from "./org-model-config.js";
import { type ModelDefinition } from "@/shared/types";
import type { EventToolsSnapshot } from "@/shared/event-agent-tools";
import { decideTurnRail, harnessTurnRail, forwardableSelection } from "./selection-rail.js";
import { backendModelSelection } from "./model-resolution-local.js";
import {
  buildWidgetModelContextSystemPrompt,
  guardPageToolRefresh,
  prepareChatV2,
  type AppToolEntry,
  type PageToolEntry,
  type UiToolEntry,
  type WidgetModelContextEntry,
} from "./chat-v2-orchestration.js";
import {
  chatSaveTarget,
  persistChatSessionToConvex,
  pickEnrichmentHeaders,
  stampSenderUserIdsOnSessionMessages,
  type ChatOrigin,
  type DirectHostConfig,
  type PersistedTurnTrace,
} from "./chat-ingestion.js";
import { planToolTraceContext } from "../services/trace-context/tool-trace-context.js";
import {
  fetchRuntimeSecrets,
  resolveTurnRuntimeSecrets,
} from "./harness/runtime-secrets.js";
import { createSecretScrubber } from "./secrets/secret-scrubber.js";
import {
  assertChatHarnessSessionCommit,
  type HarnessCallerSessionCommitPayload,
} from "./harness/harness-session-state.js";
import type { BoxSkillsResult } from "./harness/box-skills-writer.js";
import { getHarnessAdapter } from "./harness/registry.js";
import {
  harnessModelPurposeForSourceType,
  harnessModelRefusal,
} from "./harness/harness-availability.js";
import type { EffectiveCapabilitySet } from "../services/environments/effective-capabilities.js";
import {
  resolveTurnSkills,
  type TurnSkills,
} from "../services/environments/turn-skills.js";
import {
  reportBoxSkillsDelivered,
  reportSkillsDelivered,
  type SkillsDeliveredSurface,
} from "../services/environments/skills-delivered-event.js";
import type { TurnSkillProvenance } from "../services/environments/runtime.js";
import { exportConnectedServerToolSnapshotForEvalAuthoring } from "./export-helpers.js";
import { ErrorCode, WebRouteError } from "./../routes/web/errors.js";
import { HarnessToolNameCollisionError } from "./harness/harness-tool-names.js";
import { asAiRefusalRouteError } from "./ai-refusal-route-error.js";
import { readUrlElicitations } from "@/shared/http-tool-calls";
import { wrapToolsWithScopeStepUp } from "./insufficient-scope-step-up.js";
import { isRenderedUiContextText } from "@/shared/ui-context";
import type { createHostedRpcLogCollector } from "./../routes/web/hosted-rpc-logs.js";
import {
  bridgeHarnessRpcLogsToCollector,
  startCrossInstanceRpcLogPoll,
} from "./../routes/web/hosted-rpc-logs.js";
import {
  emitInsufficientScopeChunk,
  type ElicitationChunkWriter,
  type HostedElicitationBridge,
} from "./../routes/web/hosted-elicitation.js";
import type { HostedMrtrBridge } from "./mrtr-hosted-bridge.js";
import type { HostedTaskCreatedBridge } from "./hosted-task-created-bridge.js";
import type { MrtrEngineResume } from "./mrtr-hosted-chat.js";
import {
  buildHostedScopeStepUpCancellation,
  buildHostedScopeStepUpResume,
  createHostedScopeStepUpContinuation,
  hostedSignInResumeTool,
} from "./hosted-scope-step-up-continuation.js";
import { endsWithNewUserMessage } from "./direct-chat-scope-step-up.js";
import {
  type ScopeStepUpCancelRequest,
  type ScopeStepUpResumeRequest,
} from "@/shared/scope-step-up";
import type { ChatMultiModelColumn, ChatRewind } from "@/shared/chat-v2";
import { buildServerNamesById } from "./../routes/web/auth.js";
import { withoutLegacyServerInstructions } from "../services/environments/turn-instructions.js";
import type { CustomProviderConfig } from "./chat-helpers.js";
import { getSpendClientIp } from "./client-ip.js";
import { convertToMcpjamModelMessages } from "./mcp-tool-result-model-output.js";
import {
  appendCurrentMcpToolResults,
  preserveNativeUiPresentations,
} from "./harness/forwarding/native-transcript.js";
import { ranTurnSelection } from "./session-model-selection";
import type { HarnessBox } from "./harness/harness-box.js";
import {
  resolveWebAuthorizedHarnessStrategy,
  type HarnessMcpProxyStrategy,
} from "./harness/harness-proxy-strategy.js";
import { buildWebChatAuthChallenge } from "./web-chat-auth-challenge.js";


/**
 * Shared web-chat streaming turn.
 *
 * Encapsulates the streaming/persistence/provider-branching body that both
 * `web/chat-v2` and `web/mcpjam-agent` share. Extracted verbatim from
 * `web/chat-v2.ts` (commit history) so behavior is identical for the original
 * caller — see `feedback_mechanical_commit_framing` for why this lives in its
 * own commit.
 *
 * The caller is responsible for:
 *   - Parsing the inbound body.
 *   - Constructing the MCPClientManager (`createAuthorizedManager` for
 *     project-server chats, ad-hoc for self-hosted agent surfaces).
 *   - Pre-building the `hostConfig` payload (only direct-chat callers do;
 *     other callers omit it).
 *
 * This helper owns:
 *   - `prepareChatV2` (with the Anthropic-tool-name 400 catch).
 *   - The `isMCPJam` / org-BYOK / local-runtime branch.
 *   - Constructing `onConversationComplete` → `persistChatSessionToConvex`
 *     with optional tool-snapshot capture, gated on `manager.hasServer`.
 *   - `cleanupStream` → `manager.disconnectAllServers()`.
 *   - Throwing/propagating errors; the caller is expected to catch and run
 *     its own OAuth-error enrichment if applicable.
 */


type RpcCollector = ReturnType<typeof createHostedRpcLogCollector>;

/** Once per process: a hosted deployment without a history signing key. */
let warnedUnverifiableHistory = false;

/**
 * The direct-chat `resumeConfig.selectedServers` list.
 *
 * Names when the browser supplied an index-aligned set, ids otherwise — and
 * `nonResumableServerIds` filtered out BY INDEX, never by value: two servers
 * can share a display name, and filtering names by value would drop the wrong
 * entry (the same rule `services/journeys/plugin-servers.ts` follows).
 */
export function resumableServers(persist: {
  selectedServerIds: string[];
  selectedServerNames?: string[];
  nonResumableServerIds?: string[];
}): string[] {
  const aligned =
    Array.isArray(persist.selectedServerNames) &&
    persist.selectedServerNames.length === persist.selectedServerIds.length
      ? persist.selectedServerNames
      : persist.selectedServerIds;
  const excluded = persist.nonResumableServerIds;
  if (!excluded || excluded.length === 0) return aligned;
  const nonResumable = new Set(excluded);
  return aligned.filter(
    (_, index) => !nonResumable.has(persist.selectedServerIds[index]!),
  );
}

/**
 * Persistence context for a web-chat turn — everything `persistChatSessionToConvex`
 * needs that isn't already in scope from the stream handlers.
 */
export interface WebChatTurnPersistContext {
  /** Saved host selector, revalidated by native forwarding admission. */
  hostId?: string;
  executionBindingVersion?: 1;
  /** Required to enable persistence; without it, no ingest. */
  chatSessionId: string | undefined;
  retryOwner?: { subject: string; projectId: string };
  getAuthorization?: () => Promise<string>;
  projectId: string;
  /** Closed union per `chatIngestion/common.ts`. */
  sourceType: "scenario" | "direct";
  /**
   * Closed union per backend `chatOriginValidator`. Required at this boundary
   * so a new caller can't skip choosing one — `sourceType` answers the
   * persistence/billing bucket; `origin` answers the product surface
   * (training-data discriminator).
   */
  origin: ChatOrigin;
  /** Only set when sourceType === "scenario". */
  surface?: "preview" | "share_link";
  scenarioId?: string;
  accessVersion?: number;
  /** Phase 3 execution scope (scenario/host runtime-config). Threaded into the
   *  harness path so the backend re-resolves live access + per-swarm caps. */
  executionScope?: ExecutionScope;
  /**
   * The scenario conversation's disposable box, held for this turn. A harness
   * turn runs on it (`harnessSandboxBinding`), never on the member's personal
   * computer; and its heartbeat is stopped when the turn's stream completes.
   * Releasing it leaves the box for the conversation's next turn.
   */
  scenarioBox?: Pick<HarnessBox, "binding" | "release">;
  /** A non-member participant's scenario turn. See `MCPJamHandlerOptions`. */
  scenarioParticipant?: boolean;
  /** Server-authenticated user id (Convex), forwarded to message-sender stamping. */
  authenticatedUserId?: string | null;
  /** UI messages from the inbound request — used to stamp `senderUserId`. */
  originalMessages: UIMessage[] | unknown[];
  /** Direct-chat only. */
  directVisibility?: "private" | "project";
  /** Direct-chat lineage when this session was created by message edit. */
  rewind?: ChatRewind;
  /** Direct-chat only: this chat is a column of a multi-model session. */
  multiModel?: ChatMultiModelColumn;
  /**
   * Optimistic-concurrency baseline for a resumed thread: the session version
   * the client believes it is continuing from. The client has always sent it;
   * this path used to discard it, leaving hosted sessions with no protection
   * against a second tab or device overwriting a turn.
   */
  expectedVersion?: number;
  /**
   * Direct-chat only. May be a pre-built payload, `null` to opt out (e.g.
   * agent surfaces), or a builder closure that receives the post-prepare
   * `resolvedTemperature` (matches legacy chat-v2 which fed
   * `resolvedTemperature` into `buildDirectHostConfig`). `undefined` is
   * equivalent to `null`.
   */
  hostConfig?:
    | DirectHostConfig
    | null
    | ((args: {
        resolvedTemperature: number | undefined;
      }) => DirectHostConfig | null);
  /** Direct-chat only — selectedServers as names when available. */
  selectedServerNames?: string[];
  /** Required for `resumeConfig.selectedServers` fallback on direct chat. */
  selectedServerIds: string[];
  /**
   * Server ids that ran this turn but must NOT be written into
   * `resumeConfig.selectedServers` — today, plugin-contributed servers.
   *
   * `resumeConfig` is a DURABLE reconnect instruction the Sessions viewer
   * replays with no plugin lifecycle check, so a plugin server id stored here
   * outlives the plugin's disable/uninstall and re-attaches it — the same
   * bypass that keeps `plugin_component` ids out of `hostConfigs.serverIds`
   * (and that `services/journeys/plugin-servers.ts` already filters for journeys).
   * It is also how a Playground's EPHEMERAL plugin narrowing would leak into a
   * durable record: whatever the user toggled off this turn would be written
   * down as the session's server set. Which plugin versions ran stays
   * recorded as trace provenance; it is never a restorable pin.
   */
  nonResumableServerIds?: string[];
  /** Resolved per-turn config — forwarded into `resumeConfig`. */
  systemPrompt?: string;
  temperature?: number;
  requireToolApproval?: boolean;
  requireNativeToolDiscovery?: boolean;
  mcpToolResultImageRendering?: McpToolResultImageRenderingPolicy;
  /** Resolved host harness (absent ⇒ emulated). Routes a claude-code host
   *  through the real Claude Code runtime via handleMCPJamFreeChatModel. */
  harness?: Harness;
  agentLoop?: Harness;
  hostStyle?: string;
  /**
   * The server-resolved LOCAL target when this turn runs on the user's own
   * machine. Forwarded verbatim to the harness turn: dropping it would run a
   * turn the route resolved as local on the hosted path instead, which a
   * local launch must never silently do.
   */
  harnessExecutionTarget?: MCPJamHandlerOptions["harnessExecutionTarget"];
  respectToolVisibility?: boolean;
  /**
   * When `false`, skip the `exportConnectedServerToolSnapshotForEvalAuthoring`
   * fanout on conversation complete. Used by surfaces whose
   * `selectedServerIds` are synthetic (e.g. the mcpjam-docs agent) — the
   * backend would discard the snapshot and the inspector would have done
   * the work for no reason. Defaults to `true` to preserve chat-v2
   * behavior.
   */
  captureToolSnapshot?: boolean;
  /**
   * The same turn's `EffectiveCapabilitySet`, HARNESS side (INS-7). It carries
   * the pinned plugin versions that make a resumed sandbox with stale plugin
   * material ineligible, and the plugins' server origins. The turn's skills
   * reach the harness through the plan (`prepare.skills`), not through this.
   */
  effectiveCapabilities?: EffectiveCapabilitySet;
  /**
   * The Project Environment this turn resolved, if any — the GRANT BOUNDARY for
   * project secrets.
   *
   * An id rather than the resolved spec, deliberately. `resolveEnvironmentForRuntime`
   * and `ResolvedEnvironmentRuntime` never carry secrets: `toEnvironmentPreview`
   * spreads nothing and must never see a value, and a resolved spec that could
   * carry one would put a credential on the same object every preview, log line
   * and telemetry field already reads. The harness turn fetches its own secrets
   * from Convex with the user's own bearer instead, and this is the only thing
   * it needs to do that.
   *
   * Absent ⇒ this turn has no grant, which is a normal state, not a failure.
   *
   * ALSO the direct-chat resume pin: written into
   * `resumeConfig.environmentId` so a reopened Playground conversation can be
   * restored onto the target it actually ran on rather than the viewer's
   * current selection. See the persist site below for why sending it on every
   * turn is safe.
   */
  environmentId?: string;
  persistEnvironmentPin?: boolean;
  executionTarget?: ResumeExecutionTarget;
  /**
   * This turn's MATERIALIZED secrets, when the ROUTE already resolved them.
   *
   * Presence is semantic (even empty): supplied ⇒ do not fetch again. `chat-v2`
   * resolves them before it builds the emulated `bash` tool, so by the time
   * this helper runs the list already exists — and re-fetching would both cost
   * a second KMS decrypt and risk the scrubber registering a different set than
   * the box received. A caller that has not resolved them omits this and the
   * helper fetches from {@link environmentId}.
   */
  runtimeSecrets?: { name: string; value: string }[];
  /**
   * The secrets fetch FAILED — distinct from "this turn has none".
   *
   * Forces the harness runtime fingerprint to change, so the session forks onto
   * a fresh bridge instead of resuming one that may still hold previously
   * delivered values this process can no longer enumerate (and therefore could
   * not scrub out of the transcript). See `runtime-secrets.ts`.
   */
  secretsUnavailable?: boolean;
  /**
   * Fired when this turn's materialized secrets actually reach an execution
   * surface — a bash command that carries them, or a started harness session
   * holding them. Used to stamp delivery honestly; see `sandbox-bash`.
   */
  onSecretEnvDelivered?: () => void;
  /**
   * What this turn should RECORD about the configuration it ran with —
   * `{environmentAtTurn, skillsAtTurn}` from `turnSkillProvenance`, computed
   * from the turn's skill plan so it reflects what actually ran.
   *
   * Separate from the skill plan on purpose: the plan decides what reaches the
   * model, this only decides what gets written down. Delivery is byte-identical
   * whether this is present or not.
   */
  turnProvenance?: TurnSkillProvenance;
  setupEnvironment?: ResolvedEnvironmentRuntime;
  setupSkillProvenanceIncomplete?: boolean;
  /** Connection overrides not represented by the saved client config hash. */
  setupConnectionPolicyIncomplete?: boolean;
  /**
   * The page tools this turn advertised, for the turn trace.
   *
   * Like `turnProvenance`: it decides only what gets WRITTEN DOWN, never what
   * reaches the model. Delivery is byte-identical whether it is present or not.
   *
   * A THUNK, read when the turn is persisted rather than when these options are
   * built. A page tool set is the one thing here that changes DURING the turn —
   * the model navigates and the refresher mints a new set — and an array
   * captured at options-build time would always record the tools the turn
   * opened with, which on any turn that navigated is precisely not the set its
   * last steps used.
   */
  pageToolsAtTurn?: () => MintedPageToolRecord[] | undefined;
  /**
   * The MCP event that started this turn, already checked at the route
   * boundary (`eventAtTurnFromBody`). Written on the turn trace and echoed on
   * the live `turn_start`; like `turnProvenance`, it never reaches the model.
   */
  eventAtTurn?: EventAtTurn;
  /** The App whose `ui/message` started this turn: turn trace only, for export. */
  appMessageAtTurn?: AppMessageAtTurn;
}

/**
 * `prepareChatV2` inputs. Mirrors the orchestration option shape but typed
 * here so the helper signature is self-contained.
 */
export interface WebChatTurnPrepareInputs {
  harnessStartupRequestId?: string;
  harnessHostCapabilities?: MCPJamHandlerOptions["harnessHostCapabilities"];
  requireNativeToolDiscovery?: boolean;
  /** A local ingress has selected its direct-provider path. */
  directProvider?: DirectProviderInput;
  modelToolExecutor?: import("./model-tool-executor.js").ModelToolExecutor;
  selectedServerIds: string[];
  modelDefinition: ModelDefinition;
  /**
   * The saved selection for `modelDefinition` that DECIDES THE RAIL
   * (`decideTurnRail`): `hosted` → MCPJam `/stream`; `org` → the org
   * connection (forwarded to `/stream/org/resolve` for a re-check); `local`
   * and a stored legacy one → the org-BYOK path, never MCPJam credits (this
   * surface holds no key of the caller's machine). Absent → today's
   * hosted-list check, unchanged.
   */
  routingSelection?: RequestedModelSelection;
  routingSelectionOrigin?: "backfill";
  systemPrompt?: string;
  temperature?: number;
  /**
   * The reasoning effort this turn runs at (the request's top-level field, else
   * the host's saved one for this same model). Under an effort the resolved
   * temperature is omitted. Applied per rail: a top-level body field on the
   * hosted `/stream` and `/stream/org` rails, provider options on the direct
   * (local-runtime org) rail, the typed field on a harness turn.
   */
  reasoningEffort?: ModelReasoningEffort;
  /**
   * A temperature the CALLER sent (not a host default). The direct rail
   * refuses it together with an effort; the hosted rails drop it.
   */
  explicitTemperature?: number;
  requireToolApproval?: boolean;
  respectToolVisibility?: boolean;
  runUnloadedToolCalls?: boolean;
  /**
   * MCP tool names this surface declines to advertise, whichever selected
   * server offers them. See `PrepareChatV2Options.excludeMcpToolNames`.
   */
  excludeMcpToolNames?: readonly string[];
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  /**
   * The host's tool-cancellation setting, resolved for this turn from the
   * server-side host config. Forwarded per turn because the connection's copy
   * is captured at connect time; an empty record means "cancels normally" and
   * must still be sent so it overrides the connection's stale value.
   */
  toolCallCancellation?: { legacy?: boolean; modern?: boolean };
  /**
   * Which resource tools this client's model gets, resolved for this turn from
   * the server-side host config, so a saved change applies on the next turn.
   */
  modelResources?: ModelResourcesPolicy;
  /**
   * Whether the client sends trace context on tool calls, resolved from the
   * server-side host config. Only `true` sends; the MCPJam agent route sets
   * nothing, so its turns send nothing.
   */
  traceContextHostSends?: boolean;
  customProviders?: CustomProviderConfig[];
  /** UI messages from the inbound request, converted to ModelMessages by helper. */
  uiMessages: UIMessage[] | unknown[];
  /** Fresh server-owned App context, never browser-supplied bytes. */
  pluginContext?: ModelMessage;
  /** Optional progressive-discovery override. */
  progressiveToolDiscovery?: { enabled: boolean };
  /** Resolved host harness. Harness runtimes own native tool discovery. */
  harness?: Harness;
  agentLoop?: Harness;
  /**
   * Resolved task-seam options. The CALLER resolves the mode, because hosted
   * chat and the MCPJam agent both come through here and are different rows in
   * the policy matrix. Absent ⇒ tasks off for this turn.
   */
  tasks?: ToolTaskSeamOptions;
  appTools?: AppToolEntry[];
  /** WebMCP-shaped MCPJam UI tools (client-fulfilled, like `appTools`). */
  uiTools?: UiToolEntry[];
  /**
   * The tools of the web page an open WebMCP Inspector session is driving,
   * client-fulfilled like `appTools` — the client invokes them through the
   * session it already owns, hosted or local, and posts the result back.
   *
   * The CALLER validates and gates them (`WEBMCP_INSPECTOR_ENABLED`), because
   * a turn must never advertise a page tool on a deployment where no session
   * can exist: the model would call it and the turn would strand.
   */
  pageTools?: PageToolEntry[];
  /** MCP Events agent tools; the caller validates `body.eventTools`. */
  eventTools?: EventToolsSnapshot;
  /** Server-side built-in tools (e.g. web_search) to merge into the tool set. */
  builtInTools?: ToolSet;
  /**
   * Re-read the page's tools between model steps, when this turn built page
   * tools on an engine that can grow its set.
   *
   * Threaded rather than derived: only the browser capability knows how to ask,
   * and only the hosted loop can use the answer.
   */
  refreshTools?: MCPJamHandlerOptions["refreshTools"];
  /**
   * Handed the names a mid-turn page tool may not take, once `prepareChatV2`
   * has decided them.
   *
   * The caller cannot compute this — the decision needs the assembled MCP, app,
   * UI and skill sets — and needs it only to keep its PERSISTED record honest;
   * the model's own set is filtered in here, at the refresh.
   */
  onPageToolNamesReserved?: (reserved: ReadonlySet<string>) => void;
  /** Host-configured computer working directory (COMP-16); roots the harness
   *  Shell under the same dir the bash tool runs in. */
  computerWorkdir?: string;
  widgetModelContext?: WidgetModelContextEntry[];
  /**
   * The turn's skill plan (`resolveTurnSkills`), made for the engine that runs
   * it. MCPJam's agent gets the tools it describes; a harness plan gives the
   * agent none, since the box gets the skills (a harness turn carries the same
   * plan out, `MCPJamHandlerOptions.skillPlan`). Absent: a live plan
   * with none of its own, so MCPJam's agent gets only the connected servers'
   * own skills, as MCPJam's docs agent does.
   */
  skills?: TurnSkills;
  /** Where the turn ran, for the skills-delivered event. Without it the turn
   *  reports nothing. */
  skillsSurface?: SkillsDeliveredSurface;
  /** Plugin servers whose failure leaves the turn running without them. */
  isolatedServers?: import("./plugin-server-isolation.js").IsolatedServers;
}

/** Runtime knobs (auth, abort, rpc collector, Hono context for cleanup). */
export interface WebChatTurnRuntime {
  claudeEvidence?: ClaudeEvidence;
  isGuest?: boolean;
  hostedMode?: boolean;
  turnAuthorization?: TurnAuthorization;
  /** This turn's stage timing; the harness adds its stages and first text. */
  turnTiming?: TurnTiming;
  /** The execution-binding check, when the route already started it. */
  executionBinding?: EarlyStart<void>;
  localScopeStepUp?: {
    bindingKey: string;
    resumeRequest?: ScopeStepUpResumeRequest;
    cancelRequest?: ScopeStepUpCancelRequest;
  };
  onStreamWriterReady?: (writer: ElicitationChunkWriter) => void;
  /** Authorization header (Bearer …) — forwarded to ingest + stream calls. */
  authHeader: string | undefined;
  clientIp: string | null;
  abortSignal: AbortSignal | undefined;
  /** Hosted RPC log collector — attached to the stream writer. Optional. */
  rpcCollector?: RpcCollector;
  /**
   * Hosted elicitation bridge — attached to the stream writer alongside the
   * RPC collector, and disposed on stream completion. Present only for
   * interactive turns whose host declares the elicitation capability AND whose
   * client speaks the hosted-elicitation handshake; see `chat-v2.ts`.
   */
  elicitationBridge?: HostedElicitationBridge;
  harnessOwnedInput?: boolean;
  playgroundProxyForms?: boolean;
  /**
   * Hosted MRTR (§12.5, PR5) bridge — attached to the stream writer so the
   * suspending collector can emit `data-mrtr-input-required` parts. Present only
   * for emulated-engine turns whose host declares elicitation AND whose client
   * speaks the MRTR handshake. Continuations are durable, so unlike the
   * elicitation bridge it is NOT disposed at end of turn.
   */
  mrtrBridge?: HostedMrtrBridge;
  modelFormBridge?: {
    attachStreamWriter(writer: { write(chunk: UIMessageChunk): void }): void;
  };
  /**
   * Delivers `data-task-created` parts. Present only when the host policy
   * enables tasks for this surface AND the client sent a compatible
   * `hostedTasksVersion`. A mismatch leaves this undefined — the turn proceeds
   * without the part rather than failing, because the task already exists.
   */
  taskCreatedBridge?: HostedTaskCreatedBridge;
  /**
   * Hosted MRTR resume descriptor — forwarded to the emulated engine only. On a
   * fresh resume request the engine drives one retry leg before the first model
   * call and splices the driven result. Emulated MCPJam engine only.
   */
  mrtrResume?: MrtrEngineResume;
  /**
   * Durable SEP-2350 chat suspension context. The bearer never reaches the
   * browser; it is used only for the opaque Convex continuation store.
   */
  scopeStepUp?: {
    bearer: string;
    authPrincipal: string;
    resumeRequest?: ScopeStepUpResumeRequest;
    cancelRequest?: ScopeStepUpCancelRequest;
  };
  /**
   * Mid-session sign-in (lazy authentication). Present only on the
   * interactive chat route, which reads `policy` per turn from the
   * server-resolved host config (absent = spec defaults). Every other caller
   * leaves it out, so its tool errors and results pass through exactly as
   * before and nothing it runs can offer a sign-in. Suspending a call also
   * needs `scopeStepUp` and a chat session; without them a Connect card is
   * display-only.
   */
  authChallenge?: { policy?: AuthChallengePolicy };
  /**
   * One-time notices about this conversation's ephemeral sandbox, PEEKED from
   * the control plane by the caller (chat-v2 provisions before the stream
   * exists, so it cannot emit them itself).
   *
   * Flushed once, at `onStreamWriterReady`, on whichever engine this turn takes
   * — they describe the machine, not the model — and ACKED immediately after
   * the write, which is what marks them delivered. Until that ack lands they
   * remain pending server-side, so a turn that dies before streaming re-delivers
   * them next time instead of losing them.
   */
  sandboxNotices?: SandboxNoticeReason[];
  /**
   * Acks the notices above once they are on the wire. Supplied by the caller
   * (it holds the bearer and the sandbox row id); absent when the backend
   * already consumed them at provision time (legacy fused path).
   *
   * Best-effort: a failed ack re-delivers, which is the correct direction to
   * fail for "your sandbox was reset, earlier files are gone".
   */
  ackSandboxNotices?: (notices: SandboxNoticeReason[]) => void;
  /**
   * Ask MCPJam only: asks the backend to bill this turn's model calls to
   * MCPJam rather than to the customer.
   *
   * It is a REQUEST, not a decision. Convex honours it only for a signed-in
   * user, on their own login, and only for the pinned agent model
   * (`shared/mcpjam-agent-model.ts`), and refuses the turn outright if either
   * fails rather than falling back to a customer debit. Set by the agent route
   * for signed-in callers; absent everywhere else, which leaves every other
   * surface on exactly the path it has always taken.
   */
  billingFeature?: string;
  /**
   * A surface's capture rule for the engine's failures. Ask MCPJam passes
   * `MCPJAM_AGENT_FAILURE_CAPTURE` so every one of its failures reaches Sentry
   * classified; absent everywhere else. See `MCPJamHandlerOptions`.
   */
  failureCapture?: FailureCapture;
  /**
   * Per-turn step budget for the MCPJam-free engine. Set alongside
   * `billingFeature` because the backend enforces the same ceiling on every
   * attested step: a loop that runs past it does not get a longer answer, it
   * gets `agent_billing_rejected` in the middle of one.
   */
  maxSteps?: number;
  /** Request owner supplied by ingress; excludes durable continuations. */
  dispose?: () => Promise<void>;
  /** Hono context (needed for getSpendClientIp fallback / future hooks). */
  c: Context;
}

export interface StreamWebChatTurnArgs {
  manager: InstanceType<typeof MCPClientManager>;
  prepare: WebChatTurnPrepareInputs;
  persist: WebChatTurnPersistContext;
  runtime: WebChatTurnRuntime;
}

/**
 * Drop rendered UI-context blocks from history on its way to storage.
 *
 * Persistence stores CONVERTED ModelMessages, not UI messages — by then the
 * data part is already the text block the model read. Left in, it would come
 * back on reload as visible text the user appears to have typed, and the
 * client re-attaches fresh context to the next turn anyway.
 *
 * Only exact, whole text parts produced by `renderUiContextText` are
 * removed, and only from USER messages. Never a substring replace: a user who
 * types the marker into chat keeps their message intact.
 */
export function stripUiContextModelParts(
  messages: ModelMessage[],
): ModelMessage[] {
  let changed = false;
  const out = messages.map((message) => {
    if (message?.role !== "user" || !Array.isArray(message.content)) {
      return message;
    }
    const content = message.content.filter(
      (part) =>
        !(
          part &&
          typeof part === "object" &&
          (part as { type?: unknown }).type === "text" &&
          isRenderedUiContextText((part as { text?: unknown }).text)
        ),
    );
    if (content.length === message.content.length) return message;
    changed = true;
    return { ...message, content } as ModelMessage;
  });
  return changed ? out : messages;
}

/**
 * Run a single web-chat streaming turn.
 *
 * Returns the streaming Response. Throws WebRouteError / runtime errors;
 * the caller is responsible for disconnecting the manager on the throw
 * path and mapping the error to a `webError(...)` response.
 */
export async function streamWebChatTurn(args: StreamWebChatTurnArgs): Promise<Response> {
  if (!process.env.CONVEX_HTTP_URL) {
    throw new WebRouteError(500, ErrorCode.INTERNAL_ERROR, "Server missing CONVEX_HTTP_URL configuration");
  }
  return streamChatTurn(args, "managed");
}

/** Shared execution; only server-owned setup adapters choose the source. */
export async function streamChatTurn(
  args: StreamWebChatTurnArgs,
  source: "managed" | "standalone",
): Promise<Response> {
  const { manager, persist, runtime } = args;
  const { prepare, omitted: omittedEffort } = withoutCustomProviderEffort(
    args.prepare,
  );
  if (omittedEffort) {
    logger.warn(
      "[web-chat-turn] a custom provider connection takes no reasoning effort; running the turn without it",
      {
        modelId: String(prepare.modelDefinition.id),
        effort: omittedEffort,
        chatSessionId: persist.chatSessionId,
      },
    );
  }
  if (!persist.harness) assertNativeDiscovery({ required: persist.requireNativeToolDiscovery });
  const { c } = runtime;
  if (source === "standalone" && (HOSTED_MODE || persist.projectId ||
      persist.environmentId || persist.scenarioId || persist.harness)) {
    throw new WebRouteError(403, ErrorCode.FORBIDDEN, "Managed turns cannot use standalone execution.");
  }
  const failureReporter = createRequestStreamFailureReporter(c, "chat");

  const sessionStartedAt = Date.now();

  // HISTORY PROVENANCE (MJ-009). The browser sent this whole conversation.
  // What the server itself produced carries its signatures; anything that
  // does not verify is marked here, before conversion, so the engine leaves
  // it out of what the model is shown and persistence does not re-sign it.
  // Signatures verify for this chat only. Always checked in hosted mode —
  // with no signing key nothing verifies — and used as sent in local mode
  // (null).
  const verification = historyVerificationFor(
    persist.projectId,
    persist.chatSessionId,
  );
  const provenance = verification?.ctx ?? null;
  if (
    verification &&
    !provenance &&
    persist.chatSessionId &&
    !warnedUnverifiableHistory
  ) {
    warnedUnverifiableHistory = true;
    logger.warn(
      "[web-chat-turn] no history signing key on this hosted deployment; history the server cannot verify is left out of model context",
    );
  }
  const provenanceReport = verification
    ? verifyClientHistory(prepare.uiMessages as unknown[], provenance, {
        // The engine's own approval binding, so an approval it issued for a
        // call is proof the call was issued.
        approvalBinding: toolApprovalBindingFor({
          authHeader: runtime.authHeader,
          projectId: persist.projectId,
          chatSessionId: persist.chatSessionId,
        }),
      })
    : null;
  if (
    provenanceReport &&
    (provenanceReport.unverifiedTextParts > 0 ||
      provenanceReport.unverifiedToolCalls > 0 ||
      provenanceReport.unverifiedToolResults > 0 ||
      provenanceReport.demotedSystemMessages > 0 ||
      provenanceReport.removedAssistantContextParts > 0)
  ) {
    logger.info(
      "[web-chat-turn] client-sent history carried content the server could not verify",
      {
        unverifiedTextParts: provenanceReport.unverifiedTextParts,
        unverifiedToolCalls: provenanceReport.unverifiedToolCalls,
        unverifiedToolResults: provenanceReport.unverifiedToolResults,
        demotedSystemMessages: provenanceReport.demotedSystemMessages,
        removedAssistantContextParts:
          provenanceReport.removedAssistantContextParts,
      },
    );
  }
  const uiMessagesForTurn = provenanceReport?.messages ?? prepare.uiMessages;
  // What each step shows the model: tool output fenced, content that did not
  // verify left out. The harness engine builds its own context from the last
  // user message, so it gets neither this nor the prompt note below.
  const historyPresentation: HistoryPresentation | undefined = persist.harness
    ? undefined
    : {
        fenceKey: resolveToolOutputFenceKey(),
        excludeUnverified: provenanceReport !== null,
      };
  // Earlier replies this turn's model will not see: the browser says so in
  // the chat. Not on a harness turn, whose context is its own session.
  const historyNoticeDue =
    historyPresentation !== undefined &&
    (provenanceReport?.omittedReplyParts ?? 0) > 0;

  const malformedHistory = findMalformedHistory(uiMessagesForTurn as unknown[]);
  if (malformedHistory) {
    // Ids only, never content, so the next occurrence joins to its 400
    // request and to the chat that keeps sending this history.
    logger.warn("[web-chat-turn] client-sent history has a shape conversion cannot read", {
      ...malformedHistory,
      requestId: c.var.requestLogContext?.requestId,
      route: c.var.requestLogContext?.route,
      projectId: persist.projectId,
      chatSessionId: persist.chatSessionId,
    });
    throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, "This chat's history has a message the server can't read. Start a new chat to continue.", { ...malformedHistory });
  }

  // Convert UI messages to ModelMessage[] up front so prepareChatV2 can
  // replay prior `load_mcp_tools` calls into discovery state.
  const convertHistory = () =>
    convertToMcpjamModelMessages(
      withoutLegacyServerInstructions(uiMessagesForTurn) as never,
      {
        modelVisibleMcpToolResults: prepare.modelVisibleMcpToolResults,
        resolveToolMetadata: ({ serverId, toolName }) =>
          prepare.selectedServerIds.includes(serverId)
            ? manager.getToolMetadata(serverId, toolName)
            : undefined,
        // Browser-sent history can replay already-resolved media, but must not
        // trigger new linked resource reads. Fresh server-side tool execution
        // resolves resource_link results through trusted tool-origin metadata.
        abortSignal: c.req.raw.signal as AbortSignal | undefined,
      },
    );
  let modelMessages = await convertHistory();

  modelMessages = appendPluginModelContext(
    modelMessages,
    prepare.pluginContext,
  );

  // Hosted servers are keyed by document ids; the model reads the names.
  const serverNames = buildServerNamesById(
    persist.selectedServerIds,
    persist.selectedServerNames,
  );
  let prepared;
  try {
    prepared = await prepareChatV2({
      mcpClientManager: manager,
      modelToolExecutor: prepare.modelToolExecutor,
      resumeTool: hostedSignInResumeTool(
        runtime.scopeStepUp?.resumeRequest,
        modelMessages,
      ),
      selectedServers: prepare.selectedServerIds,
      ...(serverNames ? { serverNames } : {}),
      isolatedServers: prepare.isolatedServers?.serverIds,
      modelDefinition: prepare.modelDefinition,
      systemPrompt: prepare.systemPrompt,
      temperature: prepare.temperature,
      ...(prepare.reasoningEffort !== undefined
        ? { reasoningEffort: prepare.reasoningEffort }
        : {}),
      requireToolApproval: prepare.requireToolApproval,
      respectToolVisibility: prepare.respectToolVisibility,
      runUnloadedToolCalls: prepare.runUnloadedToolCalls,
      ...(prepare.excludeMcpToolNames
        ? { excludeMcpToolNames: prepare.excludeMcpToolNames }
        : {}),
      modelVisibleMcpToolResults: prepare.modelVisibleMcpToolResults,
      ...(prepare.toolCallCancellation !== undefined
        ? { toolCallCancellation: prepare.toolCallCancellation }
        : {}),
      // Nothing has been streamed yet, so a hung MCP server would otherwise
      // hold the request past the edge's first-byte limit (a Cloudflare 524).
      toolListingTimeoutMs: WEB_CHAT_TOOL_LISTING_TIMEOUT_MS,
      priorMessages: modelMessages,
      ...(prepare.harness ? { harness: prepare.harness } : {}),
      ...(prepare.tasks ? { tasks: prepare.tasks } : {}),
      ...(prepare.progressiveToolDiscovery !== undefined
        ? { progressiveToolDiscovery: prepare.progressiveToolDiscovery }
        : {}),
      appTools: prepare.appTools,
      uiTools: prepare.uiTools,
      pageTools: prepare.pageTools,
      eventTools: prepare.eventTools,
      builtInTools: prepare.builtInTools,
      mcpResourceTools: mcpResourceToolsEnabledFor(persist.origin),
      ...(prepare.modelResources
        ? { modelResources: prepare.modelResources }
        : {}),
      // The prompt section that explains `webmcp_*` tools has to be there
      // BEFORE a navigation adds them; the refresher's presence is the fact.
      pageToolsMayGrow: Boolean(prepare.refreshTools),

      // Skills for the EMULATED engine only. On a harness turn the box gets
      // them, so advertising emulated `loadSkill` (+ file tools) on top would
      // describe a second, different delivery of the same set to the same
      // model. A turn with no plan is still live: it gets the connected
      // servers' own skills.
      ...(prepare.harness
        ? {}
        : {
            skills:
              prepare.skills ??
              resolveTurnSkills({
                source: { kind: "live", projectSkills: [] },
                runtime: { kind: "agent" },
              }),
            // So a supporting-file read stops when the client disconnects
            // instead of holding a worker for its full fetch timeout.
            ...(runtime.abortSignal
              ? { abortSignal: runtime.abortSignal }
              : {}),
          }),
    });
  } catch (error) {
    if (error instanceof HarnessToolNameCollisionError) {
      throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, error.message);
    }
    throw error;
  }
  // prepareChatV2 warms selected-server tool metadata; re-project the history
  // from the verified UI messages so legacy visibility uses that declaration.
  modelMessages = appendPluginModelContext(
    await convertHistory(),
    prepare.pluginContext,
  );
  // MCPJam's agent holds its skill tools once the turn is prepared, the
  // connected servers' own skills among them. A harness turn reports from its
  // box writer instead (`onBoxSkillsWritten` below).
  const { skills: plannedSkills, skillsSurface } = prepare;
  if (!prepare.harness && prepared.effectiveSkills && skillsSurface) {
    reportSkillsDelivered(skillsSurface, prepared.effectiveSkills);
  }

  const {
    allTools: preparedTools,
    enhancedSystemPrompt,
    serverInstructions,
    resolvedTemperature,
    scrubMessages,
    progressivePlan,
    discoveryState,
    reservedAgainstPageTools,
    unavailableServers,
  } = prepared;
  // What the browser is told about this turn, once, on whichever engine runs.
  const emitTurnNotices = (writer: ElicitationChunkWriter): void => {
    runtime.onStreamWriterReady?.(writer);
    emitHistoryNotice(writer, historyNoticeDue, persist.chatSessionId);
    emitReasoningEffortNotice(writer, omittedEffort !== undefined);
    emitPluginServersUnavailable(writer, persist.chatSessionId, {
      ...prepare.isolatedServers,
      failed: unavailableServers,
    });
  };

  // THE SAME COLLISION POLICY, APPLIED TO THE SET THE TURN GROWS INTO.
  //
  // `prepareChatV2` decides "a page tool loses every collision" for the tools a
  // turn starts with; a turn that navigates gets a second set, minted by the
  // browser capability from a page this function has not seen. Wrapping here is
  // what makes the two the same rule rather than two rules that happen to
  // agree — the refresher itself only reserves the browser's own verbs, and
  // knows nothing of the MCP, app, UI and skill names beside them.
  prepare.onPageToolNamesReserved?.(reservedAgainstPageTools);

  /**
   * The tool set an engine that RE-ADVERTISES gets: without the generic
   * `browser_webmcp_invoke`.
   *
   * Decided here rather than in the route, because only here is the engine
   * known. Which engine runs depends on `resolveOrgRuntime`, a Convex-backed
   * lookup that happens below — so a caller assembling browser tools cannot
   * say whether this turn's loop will consume `refreshTools`, and a flag it
   * guessed retired the verb for local BYOK too, which does not refresh. The
   * model then had no way to reach a page it navigated to.
   *
   * Applied ONLY on the two paths that pass `refreshTools` below. Everywhere
   * else the verb stays, which is the safe direction: an extra tool costs a
   * line in the list, and a missing one costs the page.
   */
  const refreshingEngineTools = (): ToolSet =>
    refreshTools
      ? withoutLegacyWebmcpVerbs(allTools as ToolSet)
      : (allTools as ToolSet);
  const refreshTools: MCPJamHandlerOptions["refreshTools"] | undefined =
    prepare.refreshTools
      ? async (ctx) => {
          const refresh = await prepare.refreshTools!(ctx);
          return refresh
            ? guardPageToolRefresh(refresh, reservedAgainstPageTools)
            : refresh;
        }
      : undefined;

  // The raw per-turn stream writer, captured at `onStreamWriterReady` below.
  // Present for EVERY turn that produces a stream, independent of the
  // elicitation gate — so the display-only `insufficient_scope` notice can fire
  // even for a host that never advertised elicitation (hence has no bridge).
  let scopeChallengeWriter: ElicitationChunkWriter | null = null;

  // SEP-2350 id→display-name map for the writer-only step-up fallback (no
  // elicitation bridge). Built from the SAME `selectedServerIds`/
  // `selectedServerNames` pair the bridge uses (`chat-v2.ts`), so a hosted
  // dashboard turn — whose `serverId` is a Convex document id — resolves to the
  // display name the client keys `appState.servers` by. Without this the
  // fallback would emit an id-only event that never matches the name-keyed
  // client store and step-up would silently no-op.
  const scopeStepUpServerNamesById =
    buildServerNamesById(
      persist.selectedServerIds,
      persist.selectedServerNames,
    ) ?? {};
  // Every call suspended this turn: a lazy-auth server refuses each protected
  // tool, so parallel calls in one step can all suspend.
  const suspendedScopeStepUpToolCallIds = new Set<string>();
  // The client splices its cancel into the user's next message when the user
  // moves on without clicking Connect. That cancel is settled with the
  // history (see `settleSuspendedHistoryToolCall`) instead of driven as a
  // resume leg, so the new message runs; a bare cancel keeps the step-up
  // re-drive path unchanged.
  const splicedScopeStepUpCancel =
    runtime.authChallenge &&
    !persist.harness &&
    endsWithNewUserMessage(modelMessages)
      ? (runtime.localScopeStepUp?.cancelRequest ??
        (persist.chatSessionId ? runtime.scopeStepUp?.cancelRequest : undefined))
      : undefined;
  const scopeStepUpResume = runtime.localScopeStepUp?.resumeRequest
    ? buildLocalScopeStepUpResume({ request: runtime.localScopeStepUp.resumeRequest,
        bindingKey: runtime.localScopeStepUp.bindingKey, tools: preparedTools,
        modelVisibleMcpToolResults: prepare.modelVisibleMcpToolResults })
    : runtime.localScopeStepUp?.cancelRequest && !splicedScopeStepUpCancel
    ? buildLocalScopeStepUpCancellation({ request: runtime.localScopeStepUp.cancelRequest,
        bindingKey: runtime.localScopeStepUp.bindingKey })
    : runtime.scopeStepUp?.resumeRequest && persist.chatSessionId
      ? buildHostedScopeStepUpResume({
          request: runtime.scopeStepUp.resumeRequest,
          bearer: runtime.scopeStepUp.bearer,
          authPrincipal: runtime.scopeStepUp.authPrincipal,
          projectId: persist.projectId,
          chatSessionId: persist.chatSessionId,
          manager,
          messages: modelMessages,
          tools: preparedTools,
          replayTools: prepared.replayTools,
          modelVisibleMcpToolResults: prepare.modelVisibleMcpToolResults,
          abortSignal: runtime.abortSignal,
        })
      : runtime.scopeStepUp?.cancelRequest && !splicedScopeStepUpCancel
      ? buildHostedScopeStepUpCancellation({
          request: runtime.scopeStepUp.cancelRequest,
          bearer: runtime.scopeStepUp.bearer,
          messages: modelMessages,
          tools: preparedTools,
          serverNameFor: (serverId) => scopeStepUpServerNamesById[serverId],
        })
      : undefined;
  const createScopeStepUpContinuation = runtime.localScopeStepUp
    ? async ({ info, toolName, toolInput }: {
        info: Parameters<typeof createHostedScopeStepUpContinuation>[0]["info"];
        toolName: string; toolInput: unknown;
      }) => {
        const event = createLocalScopeStepUpContinuation({
          bindingKey: runtime.localScopeStepUp!.bindingKey,
          connectionId: toolConnectionAttribution(preparedTools[toolName], toolInput, info.toolCallId)?.connectionId,
          serverId: info.serverId,
          resourceUrl: readProtectedResourceUrl(manager, info.serverId),
          toolCallId: info.toolCallId,
          toolName, toolInput, challenge: info, serverName: info.serverId,
        });
        suspendedScopeStepUpToolCallIds.add(event.toolCallId);
        return event;
      }
    : runtime.scopeStepUp && persist.chatSessionId
      ? async ({
          info,
          toolName,
          toolInput,
        }: {
          info: Parameters<
            typeof createHostedScopeStepUpContinuation
          >[0]["info"];
          toolName: string;
          toolInput: unknown;
        }) => {
          const connection = toolConnectionAttribution(
            preparedTools[toolName],
            toolInput,
            info.toolCallId,
          );
          const event = await createHostedScopeStepUpContinuation({
            bearer: runtime.scopeStepUp!.bearer,
            authPrincipal: runtime.scopeStepUp!.authPrincipal,
            projectId: persist.projectId,
            chatSessionId: persist.chatSessionId!,
            manager,
            connectionId: connection?.connectionId,
            ...(connection?.implicit ? { connectionImplicit: true } : {}),
            serverName: scopeStepUpServerNamesById[info.serverId],
            info,
            toolName,
            toolInput,
            abortSignal: runtime.abortSignal,
          });
          suspendedScopeStepUpToolCallIds.add(event.toolCallId);
          return event;
        }
      : undefined;

  const { authChallengeObserver, settleSuspendedHistoryToolCall } = buildWebChatAuthChallenge({
    manager, persist, runtime, preparedTools, scopeStepUpServerNamesById,
    splicedScopeStepUpCancel,
    getWriter: () => scopeChallengeWriter,
    onSuspend: (toolCallId) => { suspendedScopeStepUpToolCallIds.add(toolCallId); },
  });

  /**
   * Observe in-process tool-call failures from every ToolSet-driven engine to
   * surface out-of-band notices.
   *
   * Wrapped here, on the tool set, rather than in the engines: `prepareChatV2`
   * builds this set once and all three consumers share it (MCPJam-free,
   * org-BYOK local, org-BYOK hosted). The org branches run `runDirectChatTurn`,
   * where the AI SDK owns the tool loop and never touches the shared
   * `executeToolCallsFromMessages` catch — so an engine-level hook compiled
   * fine and silently never fired for BYOK users, who advertise and handle
   * elicitation like everyone else.
   *
   * Wrapped UNCONDITIONALLY (not gated on the elicitation bridge): each emit
   * guards on its own channel. `url_required` still rides the bridge only, so it
   * stays a no-op without one — identical to before. `insufficient_scope` is a
   * display-only step-up notice that must fire whether or not elicitation was
   * advertised, so it falls back to the raw stream writer when there is no
   * bridge (SEP-2350).
   *
   * Harness MCP-server tools execute out of process through `.mcp.json` and
   * therefore use the correlated harness-proxy side channel instead. Host-
   * executed harness tools still pass through this set.
   *
   * The shared wrapper rethrows always: this only observes. The engines' own
   * error handling still produces the tool result the model sees.
   */
  const allTools = wrapToolsWithScopeStepUp(
    preparedTools,
    () => scopeChallengeWriter,
    {
      onToolError: ({ error, serverId, toolCallId }) => {
        const elicitations = readUrlElicitations(error);
        if (elicitations) {
          runtime.elicitationBridge?.emitUrlRequired({
            serverId,
            toolCallId,
            elicitations,
          });
        }
      },
      emitInsufficientScope: (challenge) => {
        if (runtime.elicitationBridge) {
          // Bridge enriches with the server name from its id→name map.
          runtime.elicitationBridge.emitInsufficientScope(challenge);
        } else {
          // No bridge (elicitation unadvertised): still surface the step-up
          // display-only on the raw writer. Resolve the display name from the
          // same id→name map the bridge uses so a hosted Convex `serverId`
          // matches the name-keyed client store.
          emitInsufficientScopeChunk(
            scopeChallengeWriter,
            scopeStepUpServerNamesById[challenge.serverId],
            challenge,
          );
        }
      },
      ...(createScopeStepUpContinuation
        ? {
            createContinuation: ({ info, toolName, toolInput }) =>
              createScopeStepUpContinuation({
                info: { ...info, toolCallId: info.toolCallId! },
                toolName,
                toolInput,
              }),
          }
        : {}),
      ...(authChallengeObserver
        ? { authChallenge: authChallengeObserver }
        : {}),
    },
  );

  const widgetModelContextSystemPrompt = buildWidgetModelContextSystemPrompt(
    prepare.widgetModelContext ?? [],
  );
  const effectiveEnhancedSystemPrompt = [
    enhancedSystemPrompt,
    persist.harness ? "" : widgetModelContextSystemPrompt,
    historyPresentation ? TOOL_OUTPUT_TRUST_NOTE : "",
  ]
    .filter((section) => section.trim().length > 0)
    .join("\n\n");
  // The prompt the turn runs on, and so the one it records. A web client's
  // vendor receives only the user message; its settings check needs the
  // project prompt, before MCPJam adds instructions for its own model.
  const executionSystemPrompt = isWebClientRuntimeId(persist.harness)
    ? (persist.systemPrompt ?? "")
    : effectiveEnhancedSystemPrompt;

  const hostedChatSessionId = persist.chatSessionId;
  // Trace context on MCP tool calls, only on a turn MCPJam means to save. The
  // save's header is resolved after the turn, so a save can still fail. Every
  // save here, a scenario's included, goes to `/ingest-chat` under the run's
  // fresh `turnId`, and the backend marks that new row `turn`.
  const toolTraceContext = planToolTraceContext({
    enabled: traceContextEnabled(),
    hostSends: prepare.traceContextHostSends,
    savedAs:
      hostedChatSessionId &&
      "convexUrl" in
        chatSaveTarget({
          chatSessionId: hostedChatSessionId,
          authorized: Boolean(persist.getAuthorization ?? runtime.authHeader),
        })
        ? { chatSessionId: hostedChatSessionId, scheme: "turn" }
        : undefined,
  });
  const traceContextOption = toolTraceContext ? { toolTraceContext } : {};
  if (runtime.executionBinding) await takeEarly(runtime.executionBinding);
  else await assertConversationExecution(conversationExecutionArgs({
    manager, scope: persist, authHeader: runtime.authHeader, signal: runtime.abortSignal,
  }));

  // MATERIALIZED PROJECT SECRETS for this turn, fetched ONCE here because two
  // very different things need the same list and must not disagree about it:
  //
  //   1. the SANDBOX, which receives the values as environment variables (the
  //      harness turn takes them via `runtimeSecrets` below);
  //   2. the SCRUBBER, which replaces those same values with `[secret:NAME]`
  //      in everything this turn persists.
  //
  // Two fetches would mean two KMS decrypts per turn AND a window where the
  // registry is missing something the box already has — which is the one way
  // this feature leaks by accident. Values that reach the box but not the
  // registry are values that get written to the transcript verbatim.
  //
  // ONE RESOLUTION PER TURN, and a caller's FAILURE is a resolution.
  //
  // The tri-state has three answers, and all three have to survive the trip:
  // secrets, none, or "could not find out". An earlier version keyed only on
  // `runtimeSecrets !== undefined`, which conflated the third with "the caller
  // did not resolve" — so a caller that fetched and FAILED fell through to the
  // fetch below and got a second attempt.
  //
  // That second attempt is what made it dangerous rather than merely wasteful.
  // If it SUCCEEDED, this turn delivered real secrets into the box while the
  // caller's established failure still forced `secretsUnavailable`, so the
  // session persisted the `"unavailable"` fingerprint. A later turn whose
  // fetches both fail computes that same fingerprint, RESUMES that
  // secret-bearing bridge, and has no list to build a scrubber from — the exact
  // unscrubbed resume the fork was introduced to prevent, reached by way of a
  // recovery.
  //
  // So an established failure short-circuits: no retry, no delivery, and the
  // fingerprint that says "unavailable" is only ever persisted by a turn that
  // genuinely delivered nothing.
  const secretsFetch = await resolveTurnRuntimeSecrets({
    ...(source === "standalone" ? { callerSecrets: [] } : {}),
    ...(persist.runtimeSecrets !== undefined
      ? { callerSecrets: persist.runtimeSecrets }
      : {}),
    ...(persist.secretsUnavailable === true ? { callerUnavailable: true } : {}),
    fetch: () =>
      fetchRuntimeSecrets(runtime.authHeader, {
        ...(persist.projectId ? { projectId: persist.projectId } : {}),
        ...(persist.environmentId
          ? { environmentId: persist.environmentId }
          : {}),
        ...(hostedChatSessionId ? { chatSessionId: hostedChatSessionId } : {}),
      }),
  });
  const runtimeSecrets = secretsFetch.ok ? secretsFetch.secrets : null;
  // A failed fetch here forks the session for the same reason it does in
  // `chat-v2`: we cannot enumerate what the box may already hold. Now exactly
  // equivalent to `!secretsFetch.ok` — the caller's failure is already folded
  // in above — and kept as one expression so the invariant is stated once.
  const secretsUnavailable = !secretsFetch.ok;
  const secretScrubber = runtimeSecrets
    ? createSecretScrubber(runtimeSecrets)
    : null;

  const cleanupStream = async () => {
    if (runtime.dispose) return runtime.dispose();
    // The turn is over: its box stops heartbeating (and is left for the
    // conversation's next turn). Idempotent, and never throws.
    await persist.scenarioBox?.release();
    // Withdraw pending elicitation rows BEFORE dropping the connections: once
    // the stream is gone nobody can answer, and an abandoned row would stay
    // answerable until its TTL. Disposal is best-effort and must never block
    // the disconnect, so failures are swallowed inside the bridge.
    await runtime.elicitationBridge?.dispose();
    await manager.disconnectAllServers();
  };

  const isScenarioSession = persist.sourceType === "scenario";
  // The WHOLE definition, not `(id, provider)`: bare hosted ids (`gpt-5-nano`
  // + `openai`) only canonicalize to their prefixed form (`openai/gpt-5-nano`)
  // when the provider is supplied — without it a bare id failed this check and
  // the turn silently branched into org-BYOK, skipping runHarnessTurn even when
  // the route's harness preflight (which does pass the provider) approved the
  // turn. And the same pair, sent from the picker's "Your providers" row, means
  // the OPPOSITE: the user chose their own key. Only the picker's explicit
  // `hosted: false` tells the two apart; see `isHostedModelDefinition`.
  //
  // With a saved selection its `source` decides instead (`decideTurnRail`).
  const isMCPJam =
    Boolean(prepare.modelDefinition.id) &&
    decideTurnRail({
      selection: prepare.routingSelection,
      model: prepare.modelDefinition,
    }) === "hosted";
  // …OR an EXTERNAL-ACCOUNT harness, whose host carries a sentinel model
  // (`cursor/auto`) that is deliberately not MCPJam-hosted: without it the
  // branch below would send a Cursor turn down the org-BYOK path, which never
  // reaches `runHarnessTurn`. …OR a brokered harness on the ORGANIZATION'S own
  // key. `isMCPJam` means "MCPJam pays for this model"; the other two are
  // different facts, so the rail keeps them apart (`harnessTurnRail`).
  const rail = harnessTurnRail({
    harness: persist.harness,
    model: {
      id: String(prepare.modelDefinition.id),
      provider: prepare.modelDefinition.provider,
      hosted: prepare.modelDefinition.hosted,
    },
    selection: prepare.routingSelection,
    mcpjamProvided: isMCPJam,
    stepUpResume: !!scopeStepUpResume,
  });
  assertAgentLoopResume(persist.agentLoop, Boolean(scopeStepUpResume));
  const usesMcpjamFreePath = rail.usesFreePath;

  // A harness turn never takes the org-BYOK branch below: that branch runs the
  // EMULATED engine on the org's key, which would report the harness's name
  // over a turn the harness never touched. The route pre-flight refuses a
  // non-MCPJam model on a brokered harness already; this refuses the same
  // thing here, with the same sentence, for any caller that reaches this
  // helper without one. (An org-key harness turn's step-up resume is the one
  // exception, above: it is the emulated engine on any path.)
  if (persist.harness && !usesMcpjamFreePath && (persist.agentLoop !== undefined || !rail.orgStepUpResume)) {
    const { refusal } = harnessModelRefusal({
      adapter: getHarnessAdapter(persist.harness),
      model: {
        id: String(prepare.modelDefinition.id),
        provider: prepare.modelDefinition.provider,
        hosted: prepare.modelDefinition.hosted,
      },
      purpose: harnessModelPurposeForSourceType(persist.sourceType),
      ...(prepare.routingSelection
        ? { selection: prepare.routingSelection }
        : {}),
    });
    throw new WebRouteError(
      503,
      ErrorCode.INTERNAL_ERROR,
      refusal?.reason ??
        "This client cannot use this model. Choose a supported model or connection.",
    );
  }

  // Resolve the host config now that `resolvedTemperature` is known.
  // Legacy chat-v2 fed `resolvedTemperature` into `buildDirectHostConfig`;
  // callers preserve that by passing a closure here.
  const resolvedHostConfig: DirectHostConfig | null =
    typeof persist.hostConfig === "function"
      ? (persist.hostConfig({ resolvedTemperature }) ?? null)
      : (persist.hostConfig ?? null);

  const captureSetup = (
    maxSteps: number,
    tools = preparedTools,
    modelVenue: "local" | "remote" = "remote",
  ) =>
    capturePreparedWebSetup({
      prepare,
      persist,
      prepared,
      tools,
      maxSteps,
      secretsUnavailable,
      modelVenue,
      systemPrompt: executionSystemPrompt,
      serverIds: prepare.selectedServerIds.filter(
        (id) =>
          (typeof manager.hasServer !== "function" || manager.hasServer(id)) &&
          !prepared.unavailableServers?.has(id),
      ),
    });

  let setupAtTurn = await captureSetup(
    runtime.maxSteps ?? DEFAULT_TURN_MAX_STEPS,
  );

  // Build the persist callback once — it's a closure over a lot of context
  // and is identical between MCPJam-free and org-BYOK other than the modelId
  // + modelSource.
  const buildOnConversationComplete = (
    modelId: string,
    modelSource: "mcpjam" | "byok" | "local_byok" | "external-account",
  ) => {
    if (!hostedChatSessionId) return undefined;
    return async (
      fullHistory: ModelMessage[],
      turnTrace: PersistedTurnTrace,
      harnessSessionCommit?: HarnessCallerSessionCommitPayload,
      _turnResult?: TurnResult,
      interruptedLease?: InterruptedTurnLease,
    ) => {
      const chatHarnessSessionCommit =
        assertChatHarnessSessionCommit(harnessSessionCommit);
      if (prepared.connectionsAtTurn)
        turnTrace = {
          ...turnTrace,
          connectionsAtTurn: prepared.connectionsAtTurn,
        };
      const isDirectChat = !isScenarioSession;
      // Capture the live tool catalog. Failures must never block the persist.
      // Surfaces with synthetic server ids (mcpjam-agent) opt out via
      // `persist.captureToolSnapshot === false`.
      let toolSnapshot: unknown;
      const interrupted = turnTrace.finishReason === "interrupted";
      if (!interrupted && persist.captureToolSnapshot !== false) {
        try {
          const knownIds =
            typeof manager.hasServer === "function"
              ? persist.selectedServerIds.filter((id) => manager.hasServer(id))
              : persist.selectedServerIds;
          if (knownIds.length > 0) {
            toolSnapshot =
              await exportConnectedServerToolSnapshotForEvalAuthoring(
                manager,
                knownIds,
                { logPrefix: "chat-v2.persist" },
              );
          }
        } catch {
          toolSnapshot = undefined;
        }
      }

      // Returned, not discarded: the engine turns this into the turn's
      // `data-persist-receipt` so the client is TOLD what happened to its save
      // rather than inferring it from a version poll.
      let authHeader: string | undefined;
      let authorizationFailure: { status?: number } | undefined;
      const getAuthorization = interrupted
        ? runtime.turnAuthorization?.getCleanupAuthorization ?? persist.getAuthorization
        : persist.getAuthorization;
      try {
        authHeader = getAuthorization ? await getAuthorization() : runtime.authHeader;
      } catch (error) {
        const status =
          error instanceof WebRouteError ? error.status : undefined;
        logger.warn("Chat save authorization unavailable", {
          status,
          errorName: error instanceof Error ? error.name : typeof error,
        });
        authorizationFailure = { status };
      }
      const persistOptions: Parameters<typeof persistChatSessionToConvex>[0] = {
        claudeEvidence: runtime.claudeEvidence,
        chatSessionId: hostedChatSessionId,
        authorizationFailure,
        ...(interrupted && HOSTED_MODE && getAuthorization ? { refreshInterruptedAuthorization: getAuthorization } : {}),
        retryOwner: persist.retryOwner,
        interruptedLease,
        // Applied to the SERIALIZED ingest body, so it covers every payload
        // this call can carry — session messages, the tool snapshot, assistant
        // text, a nested JSON string a tool returned — without a per-field list
        // somebody has to remember to extend.
        ...(secretScrubber ? { secretScrubber } : {}),
        modelId,
        // Backfill origin cannot be stored on a session selection.
        modelSelection: prepare.routingSelectionOrigin
          ? undefined
          : ranTurnSelection({
              selection: prepare.routingSelection,
              model: prepare.modelDefinition,
              reasoningEffort: prepare.reasoningEffort,
            }),
        modelSource,
        ...(persist.projectId ? { projectId: persist.projectId } : {}),
        sourceType: persist.sourceType,
        origin: persist.origin,
        ...(isScenarioSession && persist.surface
          ? { surface: persist.surface }
          : {}),
        scenarioId: persist.scenarioId,
        authHeader,
        // WHAT WAS SENT, for the Raw view and `get_chat_session` — distinct
        // from `resumeConfig.systemPrompt` below, which is what a RESUMED turn
        // replays.
        //
        // Those are different questions and the hosted path only ever answered
        // the second, so Raw showed the bare host prompt while the model had
        // been given more: the skills catalog, widget model context, the
        // environment block. A debugger that cannot show what the model was
        // told cannot answer "did it even know that skill existed?" — which is
        // the first question anyone asks when an agent ignores a skill.
        //
        // Resume must NOT read this one. Turn-injected content is true of the
        // turn that happened, not of the next one: replaying "your sandbox was
        // reset" long after the fact is the confabulation `resumeConfig`'s raw
        // prompt exists to prevent. Hence two fields, both already on the
        // ingest contract — the local route has always filled this one.
        systemPrompt: executionSystemPrompt,
        sessionMessages: preservePluginMessageTitles(
          stampSenderUserIdsOnSessionMessages(
            stripUiContextModelParts(
              // Signed as the server's own where it is: this turn's output,
              // and history that verified on the way in (MJ-009).
              provenance
                ? signHistoryForPersistence(
                    stripPluginModelContext(
                      preserveNativeUiPresentations(
                        fullHistory,
                        uiMessagesForTurn,
                      ),
                    ),
                    provenance,
                    allTools as ToolSet,
                  )
                : stripPluginModelContext(fullHistory),
            ),
            // The verified copy when there is one: it is the same list, with a
            // system message now a user message, so user ordinals line up.
            // Without the old instruction messages, as the history above is:
            // both are paired by user-message position.
            withoutLegacyServerInstructions(
              (provenanceReport &&
              persist.originalMessages === prepare.uiMessages
                ? provenanceReport.messages
                : persist.originalMessages) as unknown[],
            ),
            { authenticatedUserId: persist.authenticatedUserId },
          ),
          withoutLegacyServerInstructions(
            persist.originalMessages as unknown[],
          ),
        ),
        startedAt: sessionStartedAt,
        lastActivityAt: Date.now(),
        ...(toolSnapshot ? { toolSnapshot } : {}),
        ...(isDirectChat
          ? {
              directVisibility: persist.directVisibility,
              ...(persist.rewind ? { rewind: persist.rewind } : {}),
              ...(persist.multiModel ? { multiModel: persist.multiModel } : {}),
              resumeConfig: {
                ...(persist.executionTarget
                  ? { executionTarget: persist.executionTarget }
                  : {}),
                systemPrompt: persist.systemPrompt,
                temperature: persist.temperature,
                // The effort this conversation ran at, so a reopened chat keeps
                // it. Absent when the turn had none.
                ...(prepare.reasoningEffort !== undefined
                  ? { reasoningEffort: prepare.reasoningEffort }
                  : {}),
                requireToolApproval: persist.requireToolApproval,
                requireNativeToolDiscovery: persist.requireNativeToolDiscovery,
                respectToolVisibility: persist.respectToolVisibility,
                runUnloadedToolCalls: prepare.runUnloadedToolCalls,
                modelVisibleMcpToolResults: prepare.modelVisibleMcpToolResults,
                mcpToolResultImageRendering:
                  persist.mcpToolResultImageRendering,
                selectedServers: resumableServers(persist),
                // WHAT THIS CONVERSATION RAN ON — the missing half of resume.
                //
                // Every other field here restores how the turn was configured;
                // none of them said WHERE it executed. So a browser Playground
                // conversation reopened later had no recorded execution target
                // at all, and the client fell back to whatever the VIEWER had
                // selected in localStorage — a conversation that ran on a
                // Cursor harness in a Project Environment reopened showing an
                // unrelated host and model, and a follow-up typed there ran on
                // that unrelated target without ever saying so.
                //
                // Only `origin: "api"` sessions wrote this before (see
                // `routes/v1/chat-session-turn.ts`), which is why the browser
                // half was blind.
                //
                // Sent on EVERY turn, not just the first, and that is correct:
                // `preserveAgentResumePins` makes the four
                // `AGENT_RESUME_PIN_KEYS` — this among them — first-write-wins
                // at the ingest boundary, so a continuation cannot repin a
                // conversation onto a different environment, while a session
                // that started before this field existed still gets filled in
                // on its next turn instead of staying unpinned forever.
                //
                // Absent ⇒ this turn had no environment (a plain host-mode or
                // untargeted turn). Nothing is written rather than a
                // placeholder: an empty pin would read as "recorded, and it
                // was nothing", which is exactly the false certainty the
                // client's "as-run configuration unavailable" disclosure
                // exists to avoid.
                ...(persist.environmentId &&
                persist.persistEnvironmentPin !== false
                  ? { environmentId: persist.environmentId }
                  : {}),
              },
              ...(resolvedHostConfig ? { hostConfig: resolvedHostConfig } : {}),
            }
          : {}),
        // Merged OUTSIDE the `isDirectChat` gate above: a scenario turn runs
        // through an environment too, and skipping it there would leave User
        // Testing's most environment-driven surface with no record of what it
        // ran. Distinct from `resumeConfig`, which is gated because it is the
        // restorable-resume surface; this is provenance and restores nothing.
        turnTrace: (() => {
          // Read HERE, at persist time, so a turn that navigated records the
          // set its last steps had rather than the one it opened with.
          const pageToolsAtTurn = persist.pageToolsAtTurn?.();
          return {
            ...turnTrace,
            ...(persist.turnProvenance ?? {}),
            setupAtTurn,
            // An EMPTY array is meaningful and is written: "this turn advertised
            // no page tools" is a different fact from "we do not know", and the
            // pane says something different about each.
            ...(pageToolsAtTurn ? { pageToolsAtTurn } : {}),
            ...(persist.eventAtTurn
              ? { eventAtTurn: persist.eventAtTurn }
              : {}),
            ...(persist.appMessageAtTurn
              ? { appMessageAtTurn: persist.appMessageAtTurn }
              : {}),
          };
        })(),
        ...(persist.expectedVersion !== undefined
          ? { expectedVersion: persist.expectedVersion }
          : {}),
        // §3: chat-backed harness resume-state commit, applied atomically with
        // the transcript inside the ingest mutation.
        ...(chatHarnessSessionCommit
          ? { harnessSessionCommit: chatHarnessSessionCommit }
          : {}),
        forwardHeaders: pickEnrichmentHeaders(c.req.raw.headers),
      };
      return await persistChatSessionToConvex(persistOptions, c);
    };
  };

  // A stopped turn, or one that failed without its conversation saved, keeps
  // its trace: same conversation, caller and provenance as the save above.
  const onPartialTurn = buildOnPartialTurn({
    chatSessionId: hostedChatSessionId,
    sourceType: persist.sourceType,
    projectId: persist.projectId,
    scenarioId: persist.scenarioId,
    getAuthorization:
      runtime.turnAuthorization?.getCleanupAuthorization ??
      persist.getAuthorization,
    authHeader: runtime.authHeader,
    ...(secretScrubber ? { secretScrubber } : {}),
    turnFields: () => ({
      ...(persist.turnProvenance ?? {}),
      ...(persist.eventAtTurn ? { eventAtTurn: persist.eventAtTurn } : {}),
      ...(persist.appMessageAtTurn
        ? { appMessageAtTurn: persist.appMessageAtTurn }
        : {}),
    }),
    c,
  });

  if (!usesMcpjamFreePath && prepare.directProvider) {
    const provider = await prepareDirectProvider({
      input: prepare.directProvider,
      model: prepare.modelDefinition,
      projectId: persist.projectId || undefined,
      selection: prepare.routingSelection,
      auth: {
        authHeader: runtime.authHeader,
        scenarioId: persist.scenarioId,
        accessVersion: persist.accessVersion,
        serverIds: persist.selectedServerIds,
      },
      reasoningEffort: prepare.reasoningEffort,
      explicitTemperature: prepare.explicitTemperature,
    });
    // Same venue rule as the org path's local runtime: an Ollama or custom
    // endpoint is reached from this machine.
    const directProviderKey = prepare.modelDefinition.provider;
    setupAtTurn = await captureSetup(
      runtime.maxSteps ?? DEFAULT_TURN_MAX_STEPS,
      preparedTools,
      directProviderKey === "ollama" || directProviderKey === "custom"
        ? "local"
        : "remote",
    );
    const onComplete = buildOnConversationComplete(String(prepare.modelDefinition.id), "byok");
    // One array for the stream and the transcript: settling a call a sign-in
    // suspended inserts its answer here, and the saved history must carry it.
    const directHistory = scrubMessages(modelMessages);
    return streamDirectChatWithLiveTrace({
      ...traceContextOption,
      turnAuthorization: runtime.turnAuthorization,
      llmModel: provider.model,
      provider: prepare.modelDefinition.provider,
      priceStepCall: createDirectCallPricer({
        providerKey: String(prepare.modelDefinition.provider),
        modelId: String(prepare.modelDefinition.id),
      }),
      maxSteps: runtime.maxSteps ?? DEFAULT_TURN_MAX_STEPS,
      reportError: (error, phase) => failureReporter({
        message: `[chat-v2/direct] ${phase} error`, error,
        source: `chat-v2.direct.${phase}`, hop: "user_server_hop",
        transport: "http_stream",
      }),
      modelId: String(prepare.modelDefinition.id),
      messageHistory: directHistory,
      mapChunk: provenance
        ? createUiChunkProvenanceSigner(
            provenance,
            toolCallLookupFor(() => directHistory),
          )
        : undefined,
      systemPrompt: effectiveEnhancedSystemPrompt,
      temperature: resolvedTemperature,
      providerOptions: provider.providerOptions,
      tools: allTools,
      // The system prompt tells the model every tool result is fenced; this
      // is what fences them, as on every other engine.
      ...(historyPresentation
        ? {
            transformStepMessages: (stepMessages: ModelMessage[]) =>
              presentHistoryForModel(
                stepMessages,
                allTools,
                historyPresentation,
              ),
          }
        : {}),
      progressivePlan,
      discoveryState,
      abortSignal: runtime.abortSignal,
      chatSessionId: persist.chatSessionId,
      onPartialTurn,
      scopeStepUpResume,
      ...(settleSuspendedHistoryToolCall
        ? { settleSuspendedHistoryToolCall }
        : {}),
      shouldPauseAfterStep: () => suspendedScopeStepUpToolCallIds.size > 0,
      suspendedToolCallIds: () => suspendedScopeStepUpToolCallIds,
      onStreamComplete: cleanupStream,
      ...(persist.eventAtTurn ? { eventAtTurn: persist.eventAtTurn } : {}),
      onStreamWriterReady: (writer) => {
        scopeChallengeWriter = writer;
        emitTurnNotices(writer);
        runtime.rpcCollector?.attachStreamWriter(writer);
        runtime.elicitationBridge?.attachStreamWriter(writer);
        runtime.taskCreatedBridge?.attachStreamWriter(writer);
      },
      onPersist: onComplete ? async (event) => {
        return onComplete(
          appendCurrentMcpToolResults(
            directHistory,
            event.responseMessages,
            event.toolResults,
          ),
          event.turnTrace,
        );
      } : undefined,
    });
  }

  if (!usesMcpjamFreePath) {
    const providerKeyResult = deriveOrgProviderKeyResult(
      prepare.modelDefinition,
    );
    if (!providerKeyResult.ok) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        providerKeyResult.error,
      );
    }
    const providerKey = providerKeyResult.key;
    const modelId = String(prepare.modelDefinition.id);
    const scrubbedMessages = scrubMessages(modelMessages);
    const localTools = withoutServerVerifiedApprovalTools(allTools as ToolSet);

    // Cloud-only providers skip the /stream/org/resolve round-trip — the
    // answer is always "cloud" for those. See chat-v2 history for the
    // BYOK regression that motivated this fast path.
    // Every eligible provider asks, local-only MCP servers or not: the cloud
    // route refuses a local-runtime connection (`local_runtime_required`),
    // and either runtime runs this turn's tools from this process.
    // A refusal by the organization's AI-key policy (a local-runtime
    // connection when the org requires its own keys, a connection that is
    // gone) is answered as the refusal it is, never as an outage and never by
    // falling back to another rail.
    const orgRuntime: OrgProviderRuntime = isLocalRuntimeEligible(providerKey)
      ? await resolveOrgProviderRuntime(
          persist.projectId,
          providerKey,
          modelId,
          {
            authHeader: runtime.authHeader,
            scenarioId: persist.scenarioId,
            accessVersion: persist.accessVersion,
            serverIds: persist.selectedServerIds,
          },
          {
            modelWorkload: modelWorkloadFor({
              sourceType: persist.sourceType,
              tools: localTools.tools,
              messages: scrubbedMessages,
            }),
            // The saved org connection, re-checked by the backend before it
            // hands back any key.
            ...(prepare.routingSelection?.source === "org"
              ? {
                  modelSelection: backendModelSelection(
                    prepare.routingSelection,
                  ),
                }
              : {}),
          },
        ).catch((error: unknown) => {
          throw asAiRefusalRouteError(error) ?? error;
        })
      : { runtimeLocation: "cloud", providerKey };

    assertNativeDiscovery({ required: persist.requireNativeToolDiscovery });
    const orgMaxSteps =
      runtime.maxSteps ??
      (orgRuntime.runtimeLocation === "local"
        ? resolveLocalOrgMaxSteps(undefined)
        : DEFAULT_TURN_MAX_STEPS);
    setupAtTurn = await captureSetup(
      orgMaxSteps,
      orgRuntime.runtimeLocation === "local" ? localTools.tools : preparedTools,
      orgRuntime.runtimeLocation === "local" ? "local" : "remote",
    );

    const onConversationComplete = buildOnConversationComplete(
      modelId,
      orgRuntime.runtimeLocation === "local" ? "local_byok" : "byok",
    );

    warnIfChatAbortSignalMissing(runtime.abortSignal, "web/chat-v2");

    if (orgRuntime.runtimeLocation === "local") {
      // Withhold approval tools because the local runtime cannot resume them.
      if (localTools.removed.length > 0) {
        logger.warn(
          "[web-chat-turn] local-runtime org provider cannot serve workspace tools that pause for approval; withholding them",
          { toolNames: localTools.removed },
        );
      }
      const localEffort = directChatEffort({
        providerKey: orgRuntime.provider.providerKey,
        modelId,
        effort: prepare.reasoningEffort,
        explicitTemperature: prepare.explicitTemperature,
      });
      if (!localEffort.ok) {
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          localEffort.reason,
        );
      }
      return handleLocalOrgChatModel({
        ...traceContextOption,
        turnAuthorization: runtime.turnAuthorization,
        maxSteps: orgMaxSteps,
        provider: orgRuntime.provider,
        admission: orgRuntime.admission,
        modelSelection: prepare.routingSelection?.source === "org" ? prepare.routingSelection : undefined,
        modelSelectionOrigin: prepare.routingSelectionOrigin,
        reasoningEffort: prepare.reasoningEffort,
        ...(historyPresentation ? { historyPresentation } : {}),
        failureReporter,
        projectId: persist.projectId,
        modelId,
        chatSessionId: hostedChatSessionId,
        sourceType: persist.sourceType,
        messages: scrubbedMessages,
        systemPrompt: effectiveEnhancedSystemPrompt,
        temperature: resolvedTemperature,
        ...(localEffort.providerOptions
          ? { providerOptions: localEffort.providerOptions }
          : {}),
        tools: localTools.tools,
        progressivePlan,
        discoveryState,
        authHeader: runtime.authHeader,
        scenarioId: persist.scenarioId,
        accessVersion: persist.accessVersion,
        selectedServers: persist.selectedServerIds,
        serverIds: persist.selectedServerIds,
        requireToolApproval: persist.requireToolApproval,
        onConversationComplete,
        onPartialTurn,
        onStreamComplete: cleanupStream,
        ...(persist.eventAtTurn ? { eventAtTurn: persist.eventAtTurn } : {}),
        onStreamWriterReady: (writer) => {
          scopeChallengeWriter = writer;
          emitSandboxNotices(
            writer,
            runtime.sandboxNotices,
            runtime.ackSandboxNotices,
            runtime.abortSignal,
          );
          emitTurnNotices(writer);
          runtime.rpcCollector?.attachStreamWriter(writer);
          runtime.elicitationBridge?.attachStreamWriter(writer);
          runtime.taskCreatedBridge?.attachStreamWriter(writer);
        },
        ...(scopeStepUpResume ? { scopeStepUpResume } : {}),
        ...(settleSuspendedHistoryToolCall
          ? { settleSuspendedHistoryToolCall }
          : {}),
        shouldPauseAfterStep: () =>
          suspendedScopeStepUpToolCallIds.size > 0,
        suspendedToolCallIds: () => suspendedScopeStepUpToolCallIds,
        abortSignal: runtime.abortSignal,
      });
    }

    return handleHostedOrgChatModel({
      ...traceContextOption,
      turnAuthorization: runtime.turnAuthorization,
      maxSteps: orgMaxSteps,
      projectId: persist.projectId,
      failureReporter,
      providerKey: orgRuntime.providerKey,
      modelId,
      contextWindowTokens: prepare.modelDefinition.contextLength,
      hostedMode: runtime.hostedMode,
      isGuest: runtime.isGuest,
      ...(prepare.routingSelection?.source === "org"
        ? { modelSelection: { ...prepare.routingSelection, source: "org" as const }, modelSelectionOrigin: prepare.routingSelectionOrigin }
        : {}),
      ...(typeof prepare.modelDefinition.nativeModelId === "string"
        ? { nativeModelId: prepare.modelDefinition.nativeModelId }
        : {}),
      chatSessionId: hostedChatSessionId,
      sourceType: persist.sourceType,
      messages: scrubbedMessages,
      systemPrompt: effectiveEnhancedSystemPrompt,
      serverInstructions,
      temperature: resolvedTemperature,
      ...(prepare.reasoningEffort !== undefined
        ? { reasoningEffort: prepare.reasoningEffort }
        : {}),
      tools: refreshingEngineTools(),
      progressivePlan,
      discoveryState,
      authHeader: runtime.authHeader,
      clientIp: runtime.clientIp ?? getSpendClientIp(c),
      scenarioId: persist.scenarioId,
      accessVersion: persist.accessVersion,
      mcpClientManager: manager,
      selectedServers: persist.selectedServerIds,
      serverIds: persist.selectedServerIds,
      requireToolApproval: persist.requireToolApproval,
      modelVisibleMcpToolResults: prepare.modelVisibleMcpToolResults,
      // The browser sent this history (MJ-008): its unresolved calls run only
      // under a verified approval.
      clientSuppliedHistory: true,
      ...(historyPresentation ? { historyPresentation } : {}),
      // The hosted loop is the ONE engine that can grow its tool set between
      // steps, so it is the one that gets this.
      ...(refreshTools ? { refreshTools } : {}),
      onConversationComplete,
      onPartialTurn,
      onStreamComplete: cleanupStream,
      ...(persist.eventAtTurn ? { eventAtTurn: persist.eventAtTurn } : {}),
      onStreamWriterReady: (writer) => {
        scopeChallengeWriter = writer;
        emitSandboxNotices(
          writer,
          runtime.sandboxNotices,
          runtime.ackSandboxNotices,
          runtime.abortSignal,
        );
        emitTurnNotices(writer);
        runtime.rpcCollector?.attachStreamWriter(writer);
        runtime.elicitationBridge?.attachStreamWriter(writer);
        runtime.taskCreatedBridge?.attachStreamWriter(writer);
      },
      ...(scopeStepUpResume ? { scopeStepUpResume } : {}),
      ...(settleSuspendedHistoryToolCall
        ? { settleSuspendedHistoryToolCall }
        : {}),
      abortSignal: runtime.abortSignal,
    });
  }

  // MCPJam-free path.
  const mcpjamModelId = String(prepare.modelDefinition.id);
  // …except when the HARNESS pays for its own model. An external-account
  // runtime (Cursor) reaches its provider on the customer's account with the
  // runtime vendor, so MCPJam is not charged for the turn and must not record
  // it as though it were — `'mcpjam'` is what makes a turn consume the org's
  // MCPJam spend limit.
  //
  // `'external-account'` rather than `'byok'`, though both mean "not charged to
  // MCPJam": byok additionally asserts a configured model PROVIDER and its key,
  // which this turn does not have. See `chatModelSourceValidator` in the
  // backend for the two surfaces that read it that way.
  // A harness turn on the organization's own key is the org's spend, never
  // MCPJam's: `'byok'`, exactly like an org-BYOK chat turn.
  const onConversationComplete = buildOnConversationComplete(
    mcpjamModelId,
    rail.modelSource,
  );
  const interruptedSaveOwner = persist.retryOwner && persist.chatSessionId
    ? { ...persist.retryOwner, chatSessionId: persist.chatSessionId }
    : undefined;
  warnIfChatAbortSignalMissing(runtime.abortSignal, "web/chat-v2");

  // Harness MCP proxy — WEB-AUTHORIZED plane: this is an /api/web request, so
  // the harness reaches MCPJam either directly (public inspector) or via a
  // scoped harness-web relay (private/dev inspector), decided purely by whether
  // the inspector is publicly reachable. The token (with the user's identity) is
  // minted by Convex from the same bearer. If relay infra is needed but absent,
  // the turn fails closed later, at tunnel creation.
  const harnessMcpProxy: HarnessMcpProxyStrategy | undefined = persist.harness
    ? resolveWebAuthorizedHarnessStrategy()
    : undefined;

  // Harness observation: the turn's MCP traffic arrives as separate
  // `/api/web/harness-mcp` requests (not through THIS request's manager), so
  // bridge the in-process rpc-log bus into this turn's collector while the
  // stream is live — the Logs panel then fills exactly like an emulated turn.
  // Subscribed at stream start (not before — a pre-stream failure must not
  // leave a live subscription) and torn down with the stream.
  let stopHarnessRpcLogBridge: (() => void) | undefined;
  // COMP-21: cross-instance half of the harness log bridge (polls the shared
  // Convex sink for frames other instances produced). Paired with the bus bridge.
  let stopCrossInstanceRpcLogPoll: (() => void) | undefined;

  return handleMCPJamFreeChatModel({
    claudeEvidence: runtime.claudeEvidence,
    ...traceContextOption,
    messages: modelMessages,
    failureReporter,
    ...(persist.harness && plannedSkills && skillsSurface
      ? {
          onBoxSkillsWritten: (written: BoxSkillsResult) =>
            reportBoxSkillsDelivered(skillsSurface, plannedSkills, written),
        }
      : {}),
    // Ask MCPJam's platform-billing claim. Rides `extraBodyFields`, which the
    // step loop already merges into every per-step Convex body — the same
    // channel org BYOK uses for its providerKey.
    ...(runtime.billingFeature
      ? { extraBodyFields: { billingFeature: runtime.billingFeature } }
      : {}),
    ...(runtime.maxSteps !== undefined ? { maxSteps: runtime.maxSteps } : {}),
    ...(runtime.failureCapture
      ? { failureCapture: runtime.failureCapture }
      : {}),
    modelId: mcpjamModelId,
    contextWindowTokens: prepare.modelDefinition.contextLength,
    isGuest: runtime.isGuest,
    hostedMode: runtime.hostedMode,
    provider: prepare.modelDefinition.provider,
    chatSessionId: hostedChatSessionId,
    ...(persist.hostId ? { hostId: persist.hostId } : {}),
    ...(persist.hostStyle ? { hostStyle: persist.hostStyle } : {}),
    sourceType: persist.sourceType,
    systemPrompt: executionSystemPrompt,
    serverInstructions,
    temperature: resolvedTemperature,
    // Hosted `/stream`: the top-level body field. Harness: the typed field its
    // adapter's declared efforts gate (refused, never dropped).
    ...(prepare.reasoningEffort !== undefined
      ? { reasoningEffort: prepare.reasoningEffort }
      : {}),
    tools: refreshingEngineTools(),
    progressivePlan,
    discoveryState,
    authHeader: runtime.authHeader,
    clientIp: runtime.clientIp ?? getSpendClientIp(c),
    scenarioId: persist.scenarioId,
    accessVersion: persist.accessVersion,
    projectId: persist.projectId,
    // Phase 3: thread the runtime-config execution scope into the harness path
    // (sandbox reserve, skills, broker, session-state, commit).
    ...(persist.executionScope
      ? { executionScope: persist.executionScope }
      : {}),
    mcpClientManager: manager,
    selectedServers: persist.selectedServerIds,
    unavailableServerIds: [
      ...Object.keys(prepare.isolatedServers?.refused ?? {}),
      ...Array.from(unavailableServers?.keys() ?? []),
    ],
    requireToolApproval: persist.requireToolApproval,
    requireNativeToolDiscovery: persist.requireNativeToolDiscovery,
    harnessHostCapabilities: prepare.harnessHostCapabilities,
    harnessStartupRequestId: prepare.harnessStartupRequestId,
    turnAuthorization: runtime.turnAuthorization,
    ...(runtime.turnTiming ? { turnTiming: runtime.turnTiming } : {}),
    modelVisibleMcpToolResults: prepare.modelVisibleMcpToolResults,
    // The browser sent this history (MJ-008): its unresolved calls run only
    // under a verified approval.
    clientSuppliedHistory: true,
    ...(historyPresentation ? { historyPresentation } : {}),
    ...(refreshTools ? { refreshTools } : {}),
    // Harness engine only: it builds its own MCP tool set (host-executed
    // delivery) rather than consuming `allTools`, so the host's
    // tool-construction policies have to reach it separately. Inert on the
    // emulated path, which is handed tools already built by prepareChatV2.
    ...(prepare.respectToolVisibility !== undefined
      ? { respectToolVisibility: prepare.respectToolVisibility }
      : {}),
    ...(prepare.tasks ? { tasks: prepare.tasks } : {}),
    ...(persist.harness ? { harness: persist.harness } : {}),
    ...(persist.agentLoop ? { agentLoop: persist.agentLoop } : {}),
    harnessTurnContext: widgetModelContextSystemPrompt,
    harnessAppTools: persist.harness === "codex" ? prepare.appTools : undefined,
    harnessUnavailableAppTools: Boolean((persist.harness !== "codex" && prepare.appTools?.length) || prepare.pageTools?.length || prepare.uiTools?.length),
    // Preserve the resolved selection for hosted steps and harness leases.
    ...(forwardableSelection(prepare.routingSelection)
      ? { modelSelection: forwardableSelection(prepare.routingSelection), modelSelectionOrigin: prepare.routingSelectionOrigin }
      : {}),
    ...(persist.harness && persist.harnessExecutionTarget
      ? { harnessExecutionTarget: persist.harnessExecutionTarget }
      : {}),
    // A host-executed harness runs MCP tools in this process; they take the
    // same plugin executor the emulated engine's tools do.
    ...(persist.harness && prepare.modelToolExecutor
      ? { hostToolExecutor: prepare.modelToolExecutor }
      : {}),
    // The conversation's disposable box. Never alongside a local target:
    // a local harness runs on the member's machine and is never given one.
    ...(persist.harness &&
    persist.scenarioBox &&
    !persist.harnessExecutionTarget
      ? { harnessSandboxBinding: persist.scenarioBox.binding }
      : {}),
    ...(persist.scenarioParticipant ? { scenarioParticipant: true } : {}),
    // The turn's skill plan, which the harness carries out: its box's skills, a
    // live turn's servers' own, and "leave the box as it is" for a turn that
    // read none.
    ...(persist.harness && plannedSkills ? { skillPlan: plannedSkills } : {}),
    ...(persist.effectiveCapabilities
      ? { effectiveCapabilities: persist.effectiveCapabilities }
      : {}),
    ...(persist.environmentId ? { environmentId: persist.environmentId } : {}),
    // Presence is semantic: supplied (even empty) means "this turn's secrets are already resolved".
    //
    // ABSENT MEANS NO SECRETS ARE DELIVERED — it does not mean somebody else
    // fetches them. `run-harness-turn` takes the list from its caller and never
    // reads Convex itself (`runtimeSecretsOverride ?? null`), deliberately, so
    // that delivery and transcript-scrubbing come from ONE read. A driver that
    // has not wired secrets therefore runs with an empty env bag, silently.
    // That is fail-closed, and it is exactly why the eval and swarm drivers
    // need wiring rather than inheriting this for free.
    ...(runtimeSecrets !== null ? { runtimeSecrets } : {}),
    ...(secretsUnavailable ? { secretsUnavailable: true } : {}),
    ...(persist.onSecretEnvDelivered
      ? { onSecretEnvDelivered: persist.onSecretEnvDelivered }
      : {}),
    ...(harnessMcpProxy ? { harnessMcpProxy } : {}),
    ...(runtime.elicitationBridge
      ? { onHarnessElicitation: runtime.elicitationBridge.callback }
      : {}),
    harnessOwnedInput: runtime.harnessOwnedInput,
    playgroundProxyForms: runtime.playgroundProxyForms,
    harnessOwnedTasks: runtime.taskCreatedBridge?.canDeliverOwnedTasks === true,
    // Hosted MRTR (§12.5) resume: emulated engine only. On a fresh resume
    // request the engine drives one retry leg (reconstructing tool
    // output-schema validation) before the first model call, splices the
    // driven result, and resumes the loop to a final assistant message.
    ...(runtime.mrtrResume ? { mrtrResume: runtime.mrtrResume } : {}),
    ...(scopeStepUpResume ? { scopeStepUpResume } : {}),
    ...(settleSuspendedHistoryToolCall
      ? { settleSuspendedHistoryToolCall }
      : {}),
    ...(persist.harness && createScopeStepUpContinuation
      ? {
          createHarnessScopeStepUpContinuation: createScopeStepUpContinuation,
          ...(runtime.scopeStepUp && !runtime.localScopeStepUp && persist.chatSessionId && !persist.agentLoop
            ? { managedScopeStepUp: true }
            : {}),
        }
      : {}),
    // Forwarded SEPARATELY (also merged into `tools` for the emulated engine)
    // so the harness path can hand MCPJam's server-executed built-ins
    // (web_search) to HarnessAgent without the MCP-server tools, which the
    // harness gets via .mcp.json.
    ...(prepare.builtInTools ? { builtInTools: prepare.builtInTools } : {}),
    // COMP-16: root the harness Shell at the host-configured working directory
    // (same source as the bash tool's cwd).
    ...(prepare.computerWorkdir
      ? { computerWorkdir: prepare.computerWorkdir }
      : {}),
    abortSignal: runtime.abortSignal,
    onConversationComplete,
    onPartialTurn,
    ...(interruptedSaveOwner ? {
      onInterruptedSaveSkipped: async (turnId: string) => {
        await completedTurnPersistence.rememberInterrupted(
          { ...interruptedSaveOwner, turnId },
          { outcome: "skipped" },
        );
      },
    } : {}),
    onStreamComplete: async (turnResult) => {
      if (turnResult?.state === "awaiting") {
        logger.info("[chat] harness turn parked", {
          reason: turnResult.reason,
          resumable: turnResult.resumable,
          dispatch: turnResult.dispatch,
        });
      } else if (turnResult && turnResult.state !== "finished") {
        logger.warn("[chat] harness turn did not finish", {
          state: turnResult.state,
          dispatch: turnResult.dispatch,
        });
      }
      stopHarnessRpcLogBridge?.();
      stopHarnessRpcLogBridge = undefined;
      stopCrossInstanceRpcLogPoll?.();
      stopCrossInstanceRpcLogPoll = undefined;
      await cleanupStream();
    },
    ...(persist.eventAtTurn ? { eventAtTurn: persist.eventAtTurn } : {}),
    onStreamWriterReady: (writer) => {
      scopeChallengeWriter = writer;
      emitSandboxNotices(
        writer,
        runtime.sandboxNotices,
        runtime.ackSandboxNotices,
        runtime.abortSignal,
      );
      emitTurnNotices(writer);
      runtime.rpcCollector?.attachStreamWriter(writer);
      // Native Claude elicitation uses this same owned bridge and writer.
      runtime.elicitationBridge?.attachStreamWriter(writer);
      // MRTR suspend emits `data-mrtr-input-required` on this same stream.
      runtime.mrtrBridge?.attachStreamWriter(writer);
      runtime.modelFormBridge?.attachStreamWriter(writer);
      // A task can be created on ANY engine path, so unlike the MRTR bridge
      // this one attaches at all three sites, following the elicitation bridge.
      runtime.taskCreatedBridge?.attachStreamWriter(writer);
    },
    onHarnessMcpReady: (scopeIds) => {
      if (persist.harness && runtime.rpcCollector && !stopHarnessRpcLogBridge) {
        stopHarnessRpcLogBridge = bridgeHarnessRpcLogsToCollector(
          persist.selectedServerIds,
          runtime.rpcCollector,
          scopeIds,
        );
        // COMP-21: cross-instance frames (harness-mcp landed on another
        // instance) arrive via the shared Convex sink. No-op single-instance.
        stopCrossInstanceRpcLogPoll = startCrossInstanceRpcLogPoll(
          persist.selectedServerIds,
          runtime.rpcCollector,
          scopeIds,
        );
      }
    },
  });
}
