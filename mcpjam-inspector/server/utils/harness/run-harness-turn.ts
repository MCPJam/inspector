import { firstPromptGate, needsFirstPromptGate } from "./first-prompt.js";
import type { PersistChatOutcome } from "../chat-ingestion.js";
import { createHash, randomBytes } from "node:crypto";
import { inspectorDiscoveryRunMetadata } from "../discovery-run-metadata";
import {
  liveChatTraceUsageFromAiSdk,
  mergeLiveChatTraceUsage,
  type LiveChatTraceUsage,
} from "@/shared/live-chat-trace";
import {
  assertHarnessPromptAllowed,
  classifyFinalizedHarnessTurn,
  harnessTurnHasUncommittedAction,
  type HarnessFinalizationEvidence,
  HarnessTurnEvidenceCollector,
  type TurnResult,
} from "../turn-result";
import type { ScopeStepUpRequiredEvent } from "@/shared/scope-step-up";
import { finalizeManagedScopeStepUp } from "./scope-step-up-handoff.js";
import { createHostToolCancellation } from "./host-tool-cancellation";
import { startEarly, takeEarly, type EarlyStart } from "../early-start.js";
import { retainedAppResourcesEligible } from "./forwarding/retained-app-eligibility";
import { cursorRuntimeLogin } from "./runtime-login.js";
import { startLeaseHeartbeat } from "./lease-heartbeat.js";
import { isCallToolResult } from "@modelcontextprotocol/client";
import {
  deferCompletedTurnLeaseRelease,
  finishPendingPersist,
  markRetainedTurnUnknownAfterPersistFailure,
  retryUnknownResultMarker,
} from "../completed-turn-finalization.js";
import { harnessAppTools } from "./app-tools";
import { HOSTED_MODE } from "../../config.js";
import type { InterruptedTurnLease } from "../../services/hosted-interrupted-chat-save.js";
import { harnessStartupPart } from "@/shared/harness-startup";
import { withRetainedResourceSource } from "@/shared/retained-app-resources";
import { retainedResourceExecutor, type RetainedResourcePresentation } from "./forwarding/retained-resources";
import { nativeForwardingSelection, prepareNativeForwarding, hasForwardingOrganization,
  nativeToolMetadata,
} from "./forwarding/native-turn.js";
import { forwardingAdmission } from "./forwarding/enhanced-admission.js";
import { startHarnessForwardingGrant } from "./forwarding/forwarding-grant.js";
import { APPROVAL_UNAVAILABLE, answerOnlyDecidedCalls, decidedCalls, pausedCallsForDecisions, type DecidedCall } from "./forwarding/approval-bindings.js";
import { resolveHarnessMcpPlan, type HarnessMcpPlan } from "./harness-mcp-plan.js";
import { isWebClientRuntimeId } from "@/shared/web-clients";
import { runWebClientHarnessTurn } from "../../services/web-clients/web-client-harness-turn.js";
import { buildHarnessMcpAtTurn } from "./harness-mcp-receipt.js";
import { assertHarnessMcpDiscoveryGate } from "./harness-mcp-discovery-gate.js";
import {
  presentNativeTranscript,
  type NativeResultPresentation,
} from "./forwarding/native-transcript.js";
import {
  harnessProxyConnectionProfile,
  supportsProxyPlaygroundForms,
  harnessConnectionFingerprint,
  enhancedConnectionProfiles,
} from "./harness-connection-profile.js";
import { withHarnessTurnContext, unavailableAppToolsSpan,
} from "./harness-turn-input.js";
import { resolveAgentLoop, hasAccountRouting } from "./agent-loop-dispatch.js";
import { harnessToolOrigin, type ToolOrigin } from "@/shared/tool-origin";
import { toolSkillSpanField, type ToolSkill } from "@/shared/tool-skill";
import {
  diskResumeState,
  sessionResumeStateFrom,
} from "./local/resume-state.js";
import { APPROVE_NATIVE_REQUEST, DENIED_BY_PERSONA, DENY_UNANSWERED, nativeCaseApprovalAnswer, withAnsweredNativeRequests, withDeniedGatedHostTools, withNativeRequestDecisions } from "./auto-approve-harness.js";
import { nativeApprovalTimings, nativeMcpApprovalDriver } from "./scoped-native-approval.js";
import { evalCaseApprovalForTurn } from "../../services/evals/model-tool-approvals.js";
import { withHarnessElicitation } from "./with-harness-elicitation.js";
import { isNativeElicitationProfile } from "./forwarding/native-elicitation-profile.js";
import { hostedWarmAgentEligible, qualifiedForwardingRuntime } from "./forwarding/runtime-contract.js";
import { warmApprovalBindings, isWarmChatManager } from "./warm-approval-binding.js";
import { assertPendingPolicy, stampNativeForwardingPolicy, stampSessionEnvelopes, startedOnSessionEnvelopes, nativePolicyDigest,
  forwardingToolPolicy,
} from "./forwarding/native-policy.js";
import { localHarnessEvidence } from "./local/evidence.js";
import { withLocalRuntimeBootstrap } from "./local/pack-bootstrap.js";
import { startLocalHarnessMcpPlane } from "./local/mcp-plane.js";
import { endParkIfWaiting, type ParkedLocalSession } from "./local/approval-park.js";
import { bridgeGenerationOf, keptLocalRuntimeTurn, type KeptRuntimeTurn } from "./local/kept-runtime.js";
import { getManagerConnections } from "../mcp-connections.js";
import { claudeNativeMcpContentResult, harnessToolOutputError, toToolResultOutput } from "./tool-result-output.js";
import { coerceToolInput } from "./tool-input.js";
import { sessionProxyInputs, toolCatalogVersion, type HarnessSessionTurn } from "./session-mcp-config.js";
import { swarmMcpTrafficByManager } from "../mcp-backpressure.js";
import { startHarnessSessionGrant } from "./session-grant.js";
import {
  assertEvalHarnessClaimIdentity,
  assertEvalNativeResumeFailure,
  assertEvalResumeCheckpoint,
  requiredEvalNativeSessionId,
  evalHarnessCommitOwner,
  evalHarnessOwnerForTurn,
  deferCursorEvalContinuity,
} from "./eval-harness-continuity.js";
export { toToolResultOutput } from "./tool-result-output.js";
import {
  mergeMcpToolConnectionMetadata,
  mergeMcpOriginalResult,
  toolConnectionAttribution,
  type McpConnectionAttribution,
} from "@/shared/mcp-tool-origin-metadata";
/**
 * `runHarnessTurn` — the real Claude Code runtime behind a host's
 * `harness: "claude-code"` field. Drop-in alternative to `runChatEngineLoop`:
 * same `(MCPJamHandlerOptions, streamSink)` in, same `ChatEngineLoopResult`
 * out, same callbacks/trace, so chat / playground / eval all reuse it through
 * `runAssistantTurn`.
 *
 * Instead of MCPJam's emulated Convex `/stream` loop, it runs the AI SDK
 * **Claude Code harness** inside the host's E2B computer (Phase 2 provider),
 * attaches the host's MCP servers via the adapter's native configuration, and
 * adapts the harness event stream back into MCPJam's UI chunks + persistence.
 *
 * ── dual-`ai` boundary ────────────────────────────────────────────────────
 * The harness packages run on `ai@7-canary` (installed nested); this server is
 * `ai@6`. We never let v7 types cross into the typed server code: the harness
 * `fullStream` is read LOOSELY (by part `type`) and we hand-build `ai@6`
 * `UIMessageChunk`s. The `agent.stream(...)` input is cast at the call site.
 *
 * ── What is verified, and where ───────────────────────────────────────────
 * VERIFIED IN CI on a real box (`.github/workflows/hosted-harness-docker.yml`,
 * test `docker/__tests__/hosted-harness-docker.e2e.test.ts`): this function,
 * end to end, for Claude Code and Codex (app-server), with the real
 * `HarnessAgent`, adapters, bridges and vendor CLIs inside a container baked
 * from the computer template's bake context (`docker/test-image.Dockerfile`),
 * reached through the Docker sandbox provider, against the conformance mock
 * upstreams (`local/conformance/mock-anthropic.mjs`, `mock-responses.mjs`).
 * Pinned there:
 *   - the fullStream → UI chunk mapping and the transcript / tool evidence it
 *     reconstructs, as golden files (`docker/__tests__/goldens/`);
 *   - native (Claude Code) and host-executed (Codex) MCP calls attributed to
 *     their server;
 *   - a baked start (no install at turn time), a stream failure after partial
 *     output reported once, cancellation, stream termination with at most one
 *     terminal part, one broker revoke, and no runtime process left in the box.
 * NOT verified by that job — it mocks them at their module boundary: E2B
 * itself (`Sandbox.connect`, the egress baseline, the broker lease's egress
 * transform, brokered secrets, box reservation and teardown) and the control
 * plane (continuity sidecar, runtime skills, MCP proxy-token mint and the
 * public proxy route). Docker coverage says nothing about the E2B path, and
 * no automated check exercises it; it is verified by hand on staging when a
 * computer template is rolled out (mcpjam-backend
 * `templates/computer/README.md`).
 */
import type { ModelMessage } from "@ai-sdk/provider-utils";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  type FinishReason,
  type ToolSet,
  type UIMessageChunk,
} from "ai";
import { HarnessAgent } from "@ai-sdk/harness/agent";
import {
  apiFormClaim, commitApiFormSuspension, createApiFormSuspension,
  isMatchingApiFormContinuation, projectApiFormResult, requireFormResumeState,
} from "./api-turn-mrtr-suspension.js";
import { approvedContinuationCalls, pendingApprovalContinuations } from "./pending-approval-continuations.js";
import {
  emitTraceSnapshot,
  getPromptIndex,
  setToolSpanMessageRangesFromResults,
} from "../live-chat-trace-stream.js";
import { StreamTurnDriver } from "../stream-turn-driver.js";
import { ClaudeTurnCapture } from "./claude-turn-capture.js";
import {
  getHarnessAdapter,
  buildBrokerDummyAuth,
  supportsDurableManagedToolResults,
  type HarnessAuth,
} from "./registry.js";
import type { HarnessV1PermissionMode, HarnessV1NetworkSandboxSession } from "@ai-sdk/harness";
import { destroySuspendedBridge, forceDestroySessionBridge } from "./destroy-suspended-bridge.js";
import {
  revokeHarnessModelBroker,
  type HarnessBrokerBox,
} from "./harness-model-broker.js";
import {
  releaseHarnessBoxReservation,
  renewHarnessBoxReservation,
} from "./harness-box-reservation.js";
import { withWarmBridgeRuntime } from "./warm-bridge-runtime.js";
import { withWarmBridgeBootstrap } from "./warm-bridge-files.js";
import { warmBridgeWindowMs, warmRetentionFor } from "./warm-retention.js";
import { OrgLeaseTurn } from "./org-lease-turn.js";
import { failedTurnErrorText } from "./harness-org-lease.js";
import {
  harnessBrokerDeliveryEnabled,
  nativeForwardingEnabled,
} from "./harness-flags.js";
import {
  emitError,
  emitFinish,
  emitReasoningDelta,
  emitReasoningEnd,
  emitReasoningStart,
  emitTextDelta,
  emitTextEnd,
  emitTextStart,
  emitToolApprovalRequest,
  emitToolInput,
  emitToolOutput,
  emitToolOutputDenied,
  emitToolOutputError,
} from "../chat-stream-chunks.js";
import { mergeMcpToolOriginMetadata } from "@/shared/mcp-tool-origin-metadata";
import { approvalAnswerOf, caseApprovalBlockedResult, clientDenialOf, type ClientDenial, needsApprovalFor, RECORDED_APPROVAL_DENIAL, refusedCallResult } from "@/shared/tool-approval";
import { clientDenialResultOf, withoutClientDenial } from "./proxy-denial-receipt.js";
import { caseToolInvocationId, consumeCaseToolDecision, type CaseToolScope } from "./case-tool-decision";
import { requiresServerVerifiedApproval } from "../tool-approval-token.js";
import {
  pluginOriginByServerId,
  type RuntimePluginVersion,
} from "../../services/environments/effective-capabilities.js";
import {
  projectSelectedMcpServersAsHostTools,
  type HostExecutedMcpProjection,
} from "./host-executed-mcp-tools.js";
import { gatewayToolNameTarget, identifyHarnessTool } from "./harness-tool-names.js";
import {
  logPluginSkillDelivery,
  pluginVersionsFingerprint,
  selectDeliverableServerIds,
} from "./plugin-delivery.js";
import { logger } from "../logger.js";
import { reportToolNameRejection } from "../tool-name-rejection.js";
import { participantSafeStudyError } from "../scenario-runtime-config.js";
import {
  createUiChunkProvenanceSigner,
  historyProvenanceContextFor,
  toolCallLookupFor,
} from "../history-provenance.js";
import {
  createSystemStreamFailureReporter,
  oncePerTurn,
} from "../stream-failure-reporter.js";
import type {
  ChatEngineLoopResult,
  MCPJamHandlerOptions,
} from "../mcpjam-stream-handler.js";
import {
  writePersistReceipt,
  type PersistedTurnTrace,
} from "../chat-ingestion.js";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { createOffsetInterval } from "@/shared/eval-trace";
import { createHarnessSandboxProvider } from "./sandbox-provider-factory.js";
import { ScenarioHarnessRepublishRequiredError } from "../scenario-runtime-config.js";
import {
  harnessBootstrapLogFields,
  harnessBootstrapObservation,
  harnessBootstrapOutcome,
  logHarnessBootstrapOnFailure,
  watchNewBoxForStaleBake,
} from "./harness-bake-observer.js";
import { HarnessTurnRecord } from "./harness-turn-event.js";
import type { PreparedLocalHarnessTurn } from "./local/local-turn.js";
import { assertLocalSecretDelivery } from "./local/secret-delivery.js";
import { localPermissionModeFor, localSandboxPolicyFor } from "./local/compatibility.js";
import { HOSTED_APPROVAL_SANDBOX_POLICY } from "./codex-appserver/hosted-sandbox-policy.js";
import { sandboxPolicyFingerprint } from "./codex-appserver/shared/sandbox-policy.js";
import {
  resolveWorkingDirectory,
  HOME_ROOT,
} from "../computers/path-confine.js";
import {
  HarnessSandboxResolutionError,
  resolveHarnessSandbox,
} from "./resolve-sandbox.js";
import {
  HarnessInfraSetupError,
  codexProviderEvidenceFromNotification,
  harnessFailureEvidenceOf,
  harnessFailureMessageOf,
} from "./harness-provider-error.js";
import type {
  InfraFailureEvidence,
  ModelEndpointOwnership,
} from "../infra-failure-evidence.js";
import { deliveredSecretsFingerprint, toSecretEnv } from "./runtime-secrets.js";
import {
  externalAccountPlanWallError,
  isExternalAccountPlanWallTurn,
} from "./external-account-plan-wall.js";
import { resolveOrgKeyCredentialPlan } from "./external-account-credentials.js";
import {
  capturesModelDispatch,
  harnessSurfaceOfSource,
  harnessSurfaceRefusal,
} from "@/shared/harness-descriptors";
import {
  HOSTED_HARNESS_ATTACHMENTS_DIR,
  buildHarnessAttachmentNote,
  computerQuotaReserver,
  decodeHarnessAttachments,
  releaseHarnessAttachmentDecodes,
  saveHarnessAttachments,
  takeHarnessPromptAttachments,
  unsavedHarnessAttachments,
  withHarnessAttachmentNote,
} from "./harness-attachments.js";
import {
  harnessPromptImageHistory,
  prepareHarnessPromptImages,
  shouldPrepareHarnessPromptImages,
  withHarnessPromptImages,
  type HarnessPromptImage,
} from "./harness-prompt-images.js";
import { harnessTurnSkillsFromPlan } from "./skill-delivery.js";
import {
  harnessServerSkills,
  withServedSkills,
  withServerSkillTools,
} from "./harness-server-skills.js";
import { harnessServerInstructions } from "../../services/environments/turn-instructions.js";
import {
  COMMAND_GATE_PERMISSION_MODE,
  commandGateTurn,
  hostToolApproval,
  withServerSkillCommandGate,
} from "./server-skill-command-gate.js";
import {
  boxSkillsFolder,
  failedBoxSkills,
  planBoxSkills,
  writeBoxSkills,
  type BoxSkillsResult,
} from "./box-skills-writer.js";
import { appendManagedSkills } from "./reconcile-skill-dirs.js";
import {
  adoptSandboxSkills,
  shouldAdoptSandboxSkills,
} from "./adopt-sandbox-skills.js";
import {
  ApiFormCommitUnconfirmedError,
  claimHarnessSessionState,
  sessionClaimConflictMessage,
  getHarnessResumeEligibility,
  markHarnessTurnResultUnknown,
  releaseHarnessSessionState,
  settleStoppedHarnessLease,
  type HarnessOwnerRef,
  type HarnessCallerSessionCommitPayload,
} from "./harness-session-state.js";
import {
  createHarnessTurnFinalizer,
} from "./harness-turn-finalization.js";
import { sessionSnapshotSaver } from "./session-snapshot/save-session-snapshot.js";
import {
  SESSION_RESTORED_NOTE,
  startSessionSnapshotRestore,
} from "./session-snapshot/restore-session-snapshot.js";
import {
  buildHarnessSessionDataPart,
  harnessBackgroundTaskInfoFromRaw,
  harnessPlanFromRaw,
  harnessSubagentStepFromRaw,
  harnessToolOutputFromRaw,
  type HarnessBackgroundTaskInfo,
  type HarnessResetReason,
} from "@/shared/harness-session";
import {
  buildHarnessProxyMcpJson,
  harnessServerKeyToName,
  hostChannelToolName,
  type HarnessProxyServerInput,
} from "./mcp-config.js";
import {
  resolveHarnessProxyUrl,
  type HarnessMcpProxyStrategy,
} from "./harness-proxy-strategy.js";
import { fetchHarnessProxyTokens } from "./harness-proxy-token-client.js";
import type { HarnessEvidenceDecision } from "./harness-proxy-token-client.js";
import {
  isSealedHarnessProxyToken,
  sealHarnessProxyToken,
} from "./harness-proxy-policy-seal.js";
import {
  readHarnessPolicyBlockFromResult,
  type HarnessPolicyBlockRecord,
} from "./harness-proxy-policy-enforcement.js";
import {
  startCrossInstanceHarnessPolicyBlockPoll,
  subscribeHarnessPolicyBlocks,
  type HarnessPolicyBlockEvent,
} from "./harness-policy-block-channel.js";
import type { ToolPolicySnapshot } from "@mcpjam/sdk/contract";
import { withoutStructuredContentRule, type McpCallSpanFields } from "@mcpjam/sdk";
import {
  harnessScopeStepUpServerMatches,
  matchHarnessScopeStepUpToolCall,
  subscribeHarnessScopeStepUp,
  type HarnessScopeStepUpEvent,
  type ObservedHarnessToolCall,
} from "./harness-scope-step-up.js";
import {
  emitInsufficientScopeChunk,
  emitScopeStepUpRequiredChunk,
} from "../../routes/web/hosted-elicitation.js";
import {
  harnessModelPurposeForSourceType,
  harnessReasoningEffortRefusalReason,
  harnessToolApprovalRefusalReason,
  turnReasoningEffortOf,
} from "./harness-availability.js";

/** A minimal writer matching what `createUIMessageStream` hands `execute` and
 *  what the no-op (`streamSink: "none"`) path supplies. */
type HarnessAgentSession = Awaited<ReturnType<HarnessAgent["createSession"]>>;
type HarnessSuspendedState = Awaited<ReturnType<HarnessAgentSession["suspendTurn"]>>;

type ChunkWriter = { write: (chunk: UIMessageChunk) => void };

export const HARNESS_EMPTY_VISIBLE_OUTPUT_TEXT =
  "The harness completed the turn without returning a visible message.";

/**
 * Build the harness `.mcp.json` — "always-proxy". Every selected, registered
 * server points at MCPJam's own proxy (carrying a signed `X-MCPJam-Proxy-Token`
 * and NO upstream credentials); MCPJam forwards to the real server, so the
 * harness's MCP runs through the playground. The `harnessMcpProxy` strategy
 * (set by the caller route, NOT a global env) decides the URL per plane —
 * tunnel + adapter-http (local) or direct `/api/web/harness-mcp` (hosted). A
 * selected id with no live config is skipped.
 */
export async function buildHarnessProxyMcpJsonFromManager(args: {
  toolCallTimeoutForServer?: MCPJamHandlerOptions["toolCallTimeoutForServer"];
  caseToolScope?: (serverId: string) => CaseToolScope | undefined;
  refuseUnattendedTools?: true;
  manager: MCPJamHandlerOptions["mcpClientManager"];
  selectedServerIds: string[];
  unavailableServerIds?: readonly string[];
  authHeader: string;
  projectId: string;
  strategy: HarnessMcpProxyStrategy;
  scopeStepUpCorrelationId: string;
  /** Plugin origin per server id (INS-7). A plugin-contributed server that
   *  can't be delivered fails the turn instead of being skipped. */
  pluginOrigins?: Record<string, RuntimePluginVersion>;
  /**
   * Per-server resolved `toolPolicy` decisions for this run. A server with a
   * snapshot gets a SEALED token (policy + credential in one opaque value) so
   * the out-of-process MCP calls are enforced at the proxy; a server without
   * one keeps today's bare token.
   */
  toolPolicy?: Record<string, ToolPolicySnapshot>;
  /** Seal expiry for the sealed envelope (unix ms). */
  toolPolicySealExpiresAtMs?: number;
  /** Only this running chat lease can use the issued credential. */
  proxyTurn?: { laneId: string; leaseId: string };
  /** The lane's session handles replace per-turn tokens (`session-mcp-config.ts`). */
  session?: HarnessSessionTurn;
  /** The runtime fingerprints its configuration: its session entries carry
   *  nothing that varies between turns (`fingerprintsMcpConfig`). */
  fingerprintedSession?: boolean;
  /**
   * The eval iteration and turn this `.mcp.json` is being built for.
   *
   * Present only for a harness eval turn on a run that froze evidence capture
   * on. It makes the mint ask for tokens carrying an AUTHORIZED iteration
   * claim, and puts the turn id on every server entry's headers — the two
   * halves the proxy needs before it will record anything. Absent for
   * playground traffic and for capture-off runs, which mint and build exactly
   * as they did before evidence existed.
   */
  evidenceScope?: { iterationId: string; turnId: string };
  /** Interactive Playground chat session id for hosted proxy form elicitation. */
  chatSessionId?: string;
  playgroundForms?: true;
}) {
  const {
    manager,
    selectedServerIds,
    authHeader,
    projectId,
    strategy,
    pluginOrigins,
    scopeStepUpCorrelationId,
    toolPolicy,
    evidenceScope,
  } = args;
  const configured = selectDeliverableServerIds({
    selectedServerIds,
    unavailableServerIds: args.unavailableServerIds,
    hasLiveConfig: (id) => Boolean(manager.getServerConfig(id)),
    ...(pluginOrigins ? { pluginOrigins } : {}),
    onSkipped: (id) =>
      logger.warn(
        `[harness] selected server has no live config; skipping serverId=${id}`,
      ),
  });

  const inputs: HarnessProxyServerInput[] = [];
  let mintedHarnessEvidence: HarnessEvidenceDecision | undefined;
  if (configured.length > 0 && strategy.plane === "web-authorized" && args.session) {
    const sessionInputs = await sessionProxyInputs({ manager, serverIds: configured, strategy, authHeader, toolPolicy, session: args.session,
      caseToolScope: args.caseToolScope,
      toolCallTimeoutForServer: args.toolCallTimeoutForServer,
      refuseUnattendedTools: args.refuseUnattendedTools,
      playgroundForms: args.playgroundForms,
      ...(args.fingerprintedSession ? { fingerprinted: true } : {}),
      ...(args.chatSessionId ? { chatSessionId: args.chatSessionId } : {}) });
    inputs.push(...sessionInputs.servers);
    mintedHarnessEvidence = sessionInputs.harnessEvidence;
  } else if (configured.length > 0 && strategy.plane === "web-authorized") {
    // HOSTED plane: servers are persisted Convex rows, and the harness-mcp route
    // rebuilds the connection per-request via acting-as. Convex mints a signed
    // identity token per server (bearer-authed + access-checked). Fail closed:
    // no tokens ⇒ the harness can't proxy.
    const minted = await fetchHarnessProxyTokens({
      projectId,
      serverIds: configured,
      bearer: authHeader,
      // All-or-nothing on the scope too: a 422 here fails the turn rather than
      // quietly minting claimless tokens, which would run the whole iteration
      // recording nothing.
      ...(evidenceScope
        ? { evalScope: { iterationId: evidenceScope.iterationId } }
        : {}),
    });
    if (!minted.ok) {
      throw new Error(
        `Couldn't mint harness MCP proxy tokens (${minted.status}): ${minted.error}`,
      );
    }
    mintedHarnessEvidence = minted.harnessEvidence;
    // Every admitted server needs a token. Refused servers were removed before
    // minting; a partial mint response is an unexpected authorization failure.
    for (const id of configured) {
      const token = minted.tokens[id];
      if (!token) {
        throw new Error(
          `Harness MCP proxy: no token minted for selected serverId=${id} — refusing to run with missing MCP tools`,
        );
      }
      const url = await resolveHarnessProxyUrl({
        strategy,
        serverId: id,
        authHeader,
      });
      const profile = harnessProxyConnectionProfile(manager, id, args.playgroundForms);
      const policy = forwardingToolPolicy(toolPolicy?.[id]);
      inputs.push({
        name: id,
        proxyUrl: url,
        // The sealed profile carries connection behavior and the tool policy together.
        sealedProxyToken: sealHarnessProxyToken({
          toolCallTimeoutMs: args.toolCallTimeoutForServer?.(id),
          caseToolScope: args.caseToolScope?.(id),
          refuseUnattendedTools: args.refuseUnattendedTools,
          turn: args.proxyTurn,
          scopeTurn: scopeStepUpCorrelationId,
          token,
          serverId: id,
          policy,
          profile,
          ...(args.chatSessionId ? { chatSessionId: args.chatSessionId } : {}),
          ...(args.playgroundForms && supportsProxyPlaygroundForms(profile) ? { playgroundForms: true } : {}),
          swarmMcpTraffic: swarmMcpTrafficByManager.get(manager)?.get(id),
          expiresAtMs:
            args.toolPolicySealExpiresAtMs ??
            Date.now() + DEFAULT_POLICY_SEAL_TTL_MS,
        }),
        scopeStepUpCorrelationId,
        // Only when the MINT confirmed capture: the run's frozen decision is
        // the authority, and sending a turn id for a run that froze capture
        // off would arm nothing while still changing the sandbox's config.
        ...(evidenceScope && minted.harnessEvidence?.captureEnabled
          ? { evidenceTurnId: evidenceScope.turnId }
          : {}),
      });
    }
  } else if (strategy.plane === "local-loopback") {
    for (const id of configured) {
      inputs.push({ name: id, proxyUrl: await resolveHarnessProxyUrl({ strategy, serverId: id, authHeader }), proxyToken: strategy.token, scopeStepUpCorrelationId });
    }
  } else if (configured.length > 0) {
    // LOCAL plane: servers live in the persistent manager (often just local
    // names with no Convex row), reached through the per-server adapter tunnel.
    // The tunnel's `?k=` secret is the auth (adapter-http validate-when-present)
    // — no Convex identity token to mint.
    // The local plane's route (`adapter-http`) is validate-when-present: a
    // dropped token still works, so a sealed policy would not be enforceable
    // there. A policied run must never reach it.
    if (toolPolicy) {
      throw new Error(
        "TOOL_POLICY_UNSUPPORTED: a tool policy cannot be enforced on the local-mcp harness plane (adapter-http accepts an absent proxy token), so the run is refused rather than run unenforced",
      );
    }
    for (const id of configured) {
      const url = await resolveHarnessProxyUrl({
        strategy,
        serverId: id,
        authHeader,
      });
      inputs.push({ name: id, proxyUrl: url, scopeStepUpCorrelationId });
    }
  }
  // DERIVE, don't declare: verify the assembled config actually carries a
  // sealed token for every policied server. A policied entry that ended up with
  // a bare token would be an unenforced run.
  const mcpJson = buildHarnessProxyMcpJson(inputs);
  if (toolPolicy && strategy.plane !== "local-loopback") {
    const keyToName = harnessServerKeyToName(inputs);
    for (const [key, entry] of Object.entries(mcpJson.mcpServers)) {
      const serverId = keyToName[key];
      if (!serverId || !toolPolicy[serverId]) continue;
      const header = entry.headers?.["X-MCPJam-Proxy-Token"];
      if (!isSealedHarnessProxyToken(header)) {
        throw new Error(
          `TOOL_POLICY_UNSEALED: harness .mcp.json entry for serverId=${serverId} carries an unsealed proxy token while a tool policy is in force — refusing to run unenforced`,
        );
      }
    }
  }
  return {
    mcpJson,
    // Sanitized .mcp.json key → serverId, so Claude Code's mcp__<key>__<tool>
    // tool names map back to a serverId for eval matching / spans / MCP App
    // rendering (which all key off serverId + the un-namespaced tool name).
    keyToServerId: harnessServerKeyToName(inputs),
    // What the MINT said this run froze, when a scope was asked for. The
    // caller reads it rather than the flag: this is the run's decision as the
    // control plane recorded it at creation, not today's flag value.
    ...(mintedHarnessEvidence
      ? { harnessEvidence: mintedHarnessEvidence }
      : {}),
  };
}

/** Per-process id for lease attribution (logs/debugging). */
const HARNESS_INSTANCE_ID = crypto.randomUUID();
/** Lease TTL handed to Convex; heartbeats extend it while streaming. Real Claude
 *  Code turns can exceed this, so it's the crash-recovery bound, not the normal
 *  run bound (we heartbeat well within it). */
const HARNESS_LEASE_TTL_MS = 5 * 60_000;
const HARNESS_HEARTBEAT_MS = 90_000;
// The backend reservation TTL is deliberately much longer than this interval.
// A missed renewal aborts preparation immediately; the longer server-side TTL
// is the crash-recovery backstop for a worker that disappears altogether.
const HARNESS_RESERVATION_HEARTBEAT_MS = 60_000;
// v8: image-capable adapter pins and `$HOME/.ai-sdk-harness` bake layout.
// Resumed sessions keep the old bridge binary, so force a fresh session.
const HARNESS_RUNTIME_COMPAT_VERSION = 8;

/** Stable hash of the session-scoped runtime inputs. A change forces a fresh
 *  harness session (a resumed Claude Code thread keeps the model/tools it was
 *  created with, so changing those mid-session is unsafe).
 *
 *  Deliberately EXCLUDES the system prompt. The inspector hands us the per-turn
 *  `effectiveEnhancedSystemPrompt`, which app/widget chats augment EVERY turn
 *  with live widget model context (web-chat-turn buildWidgetModelContextSystem-
 *  Prompt). Hashing it flipped the fingerprint each turn and cold-started every
 *  app/widget conversation. A resumed thread keeps its original instructions
 *  regardless, so the prompt isn't a safe fork trigger; model + server set are
 *  the stable, resume-invalidating dimensions. */
export function harnessRuntimeFingerprint(parts: {
  /** The harness id MUST be part of the fingerprint: two hosts that share
   *  model/servers/permission but run different runtimes are NOT resume-
   *  compatible, so a Codex turn must never reuse a Claude Code session lane. */
  harnessId: string;
  modelId: string;
  selectedServers?: string[];
  unavailableServerIds?: readonly string[];
  permissionMode: string;
  /** Session instructions retain the skill catalog they start with. */
  serverSkillCatalog?: string;
  /** And the servers' instructions they start with, when MCPJam added them. */
  serverInstructions?: string;
  /**
   * INS-7: the plugin versions materialized for this turn. A resumed session
   * keeps whatever plugin runtime was delivered when it was CREATED, so an
   * environment that now pins a different version — or the same version with
   * different bundle content — is not resume-compatible and must fork.
   *
   * Neither existing dimension covers this. The server-id set does not: a new
   * immutable version can expose the SAME materialized server ids. `skillsHash`
   * does not either: it folds skill text, not the bundle a skill's supporting
   * files and component servers come from.
   *
   * Appended ONLY when non-empty, so a plugin-less turn hashes byte-identically
   * to before this dimension existed and its sessions keep resuming.
   */
  pluginVersions?: RuntimePluginVersion[];
  /**
   * The MATERIALIZED project secrets delivered into this turn's box
   * (`deliveredSecretsFingerprint` — a digest, never a value).
   *
   * A resumed session reattaches to a bridge process holding the environment it
   * was CREATED with, so a rotated credential would otherwise be delivered to a
   * box that already has the old one. Forking is the only way a rotation
   * reaches an in-flight conversation.
   *
   * Appended ONLY when non-empty, so a secretless turn hashes byte-identically
   * to before this dimension existed and its sessions keep resuming. A fetch
   * FAILURE omits it entirely (see the call site) rather than sending `""`,
   * which would read as "the secrets were removed".
   */
  secretsHash?: string;
  /**
   * WHICH TRANSPORT the adapter speaks, when a harness has more than one.
   *
   * Codex has two: the published `codex exec` adapter and MCPJam's own
   * `codex app-server` one. They share a harness id — one Codex host, one
   * history — but they are NOT resume-compatible: a session created over exec
   * has no app-server thread to resume, and a live bridge speaks one protocol
   * only. Flipping the transport flag under a running conversation would
   * otherwise reattach it to a bridge that cannot understand the next frame.
   *
   * Appended ONLY when set and not the default `"exec"`, so every existing
   * session — Codex and Claude Code and Cursor alike — hashes byte-identically
   * to before this dimension existed and keeps resuming. An unconditional
   * append would fork the whole fleet on deploy, which is the cost
   * `HARNESS_RUNTIME_COMPAT_VERSION` exists to make deliberate.
   */
  transport?: string;
  nativeForwarding?: string;
  forwardingConfigurationVersion?: string;
  requireNativeToolDiscovery?: boolean;
  connectionProfile?: string;
  /**
   * WHERE this turn runs, and — for the local target — exactly what it runs.
   *
   * A resumed harness session reattaches to a bridge process that already
   * exists, so a session created against a cloud box can never be resumed on a
   * laptop, or the other way round. That much the kind alone settles.
   *
   * The runtime id, the workspace grant and the policy version are folded in
   * for the reason every other dimension here is: a resumed session keeps the
   * runtime, directory and permission policy it was CREATED with, so a change
   * to any of them has to fork rather than silently continue under terms the
   * user did not agree to. Consent is bound to exactly this set, so a resumed
   * session that skipped the fork would be running under a grant that no longer
   * describes it.
   *
   * Appended ONLY for a local turn, so every hosted turn hashes byte-identically
   * to before this dimension existed and its sessions keep resuming.
   */
  localTarget?: {
    runtimeId: string;
    workspaceGrantId: string;
    policyVersion: string;
    /**
     * The CONSENTED profile, named rather than inferred.
     *
     * `permissionMode` above already differs per profile today, so this is
     * redundant — right up until two profiles map to the same mode, at which
     * point a profile change would stop forking the session and a resumed
     * thread would keep terms the user has since changed. Consent binds to the
     * profile, so the fingerprint names the profile.
     */
    permissionProfile: string;
  };
  /**
   * The command-sandbox policy an unattended local turn runs under
   * (`sandboxPolicyFingerprint`). A resumed Codex thread keeps the sandbox it
   * was started with, so a policy change must fork rather than continue under
   * terms nobody chose. Appended only when set — after `localTarget`, which
   * only local turns carry — so no existing session's hash moves.
   */
  commandSandbox?: string;
  /** Whose key the runtime runs on (`OrgLeaseTurn.fingerprint`). */
  credential?: string;
  /**
   * EXTERNAL-ACCOUNT harnesses need no field of their own here, and this note
   * is why rather than an oversight. Their credential is a materialized project
   * secret, so a rotation already forks through `secretsHash`; and the harness
   * id is a literal PREFIX of the returned fingerprint, so a cursor session can
   * never resume into a brokered lane whatever else matches. The one dimension
   * that looks missing — the model — is genuinely absent from the turn: the
   * adapter passes none, so there is nothing to fork on.
   */
}): string {
  const pluginDimension = pluginVersionsFingerprint(parts.pluginVersions ?? []);
  const unavailable = [...new Set(parts.unavailableServerIds ?? [])]
    .filter((id) => parts.selectedServers?.includes(id))
    .sort();
  const s = [
    String(HARNESS_RUNTIME_COMPAT_VERSION),
    // Older Claude sessions have workspace .mcp.json files. Start a new lane
    // when moving to SDK config so stale servers cannot be loaded from disk.
    ...(parts.harnessId === "claude-code" ? ["session-mcp-v1"] : []),
    // A resumed OpenCode lane reattaches to the bridge that started it, so this
    // names the bridge an OpenCode turn needs: the 1.0.160 adapter's, started
    // reading only its own skills (`opencode-adapter.ts`). A lane on an older
    // bridge forks; every other harness hashes as before.
    ...(parts.harnessId === "opencode" ? ["opencode-bridge-own-skills"] : []),
    (parts.selectedServers ?? []).slice().sort().join(","),
    // Resumed native sessions keep the MCP config they started with.
    ...(unavailable.length ? [`unavailable:${unavailable.join(",")}`] : []),
    parts.permissionMode,
    ...(parts.nativeForwarding ? [`native-forwarding:${parts.nativeForwarding}`]
      : []),
    ...((parts.nativeForwarding || parts.requireNativeToolDiscovery) && parts.forwardingConfigurationVersion
      ? [`forwarding-config:${parts.forwardingConfigurationVersion}`] : []),
    ...(parts.requireNativeToolDiscovery ? ["native-discovery:required"] : []),
    ...(parts.connectionProfile
      ? [`connection-profile:${parts.connectionProfile}`] : []),
    ...(pluginDimension ? [pluginDimension] : []),
    ...(parts.secretsHash ? [parts.secretsHash] : []),
    ...(parts.transport && parts.transport !== "exec"
      ? [`transport:${parts.transport}`]
      : []),
    // Appended like every other optional dimension, and separated by the same
    // 0x01 delimiter above — so a runtime id ending where a grant id begins
    // cannot hash the same as a different pair.
    //
    // AFTER `transport`, deliberately. Order is the hash: keeping `transport`
    // where it already sits means every Codex app-server session created
    // before this branch merged still hashes byte-identically and keeps
    // resuming. Only a local turn — which no existing session is — picks up a
    // new dimension.
    ...(parts.localTarget
      ? [
          `local-native:${parts.localTarget.runtimeId}:` +
            `${parts.localTarget.workspaceGrantId}:` +
            `${parts.localTarget.policyVersion}:` +
            `${parts.localTarget.permissionProfile}`,
        ]
      : []),
    ...(parts.commandSandbox ? [`command-sandbox:${parts.commandSandbox}`] : []),
    ...(parts.credential ? [`credential:${parts.credential}`] : []),
    ...(parts.serverSkillCatalog
      ? [JSON.stringify(["server-skill-catalog", parts.serverSkillCatalog])]
      : []),
    ...(parts.serverInstructions
      ? [JSON.stringify(["server-instructions", parts.serverInstructions])]
      : []),
  ].join("");
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${parts.harnessId}|${parts.modelId}|${(h >>> 0).toString(16)}`;
}

/** Per-turn settings are reapplied before prompting a retained agent. */
export function warmHarnessRuntimeFingerprint(
  parts: Parameters<typeof harnessRuntimeFingerprint>[0],
): string {
  return harnessRuntimeFingerprint({
    ...parts,
    modelId: "warm-agent-v1",
    selectedServers: [],
    unavailableServerIds: [],
    permissionMode: "per-message",
    connectionProfile: undefined,
    commandSandbox: undefined,
  });
}

/**
 * Deadline for every network call on the TURN-END path.
 *
 * These all run after the model stream has finished, when nothing is waiting on
 * the result and a miss is backstopped by something else (lease TTL, the broker
 * cron, the sandbox GC, the next turn's re-claim). What they must never do is
 * BLOCK: the harness turn does not return until they settle, so on the swarm
 * surface an unbounded one holds `runSyntheticHostSession` open, which holds
 * the runner's per-attempt `finally` open — the disposable box is never
 * released and the transcript and terminal attempt are never persisted. A
 * single slow dependency silently eats a worker slot and loses the run's data.
 *
 * Note that `.catch(() => {})` on these calls does NOT cover this. It swallows
 * REJECTIONS; a hang never rejects. That is precisely what makes the failure
 * invisible on inspection, so the deadline is the thing doing the work here.
 *
 * Same shape and rationale as `RELEASE_REQUEST_TIMEOUT_MS` in
 * `sessionSimulation/swarm-sandbox.ts` — one idiom for bounded cleanup.
 */
const HARNESS_TEARDOWN_TIMEOUT_MS = 15_000;
/** How often a turn waiting on background agents writes a keepalive chunk. */
const HARNESS_DRAIN_KEEPALIVE_MS = 20_000;
/** Live output forwarded per command; the result carries the rest. */
const HARNESS_LIVE_OUTPUT_MAX_CHARS = 64 * 1024;

/**
 * A failed harness tool call's error, as the text its card shows. A failed
 * command's error is its result (`{ status, exitCode, output }` from Codex),
 * so its output, under its exit code, is the readable part.
 */
function harnessToolErrorText(part: unknown): string {
  const error =
    (part as { error?: unknown }).error ??
    (part as { errorText?: unknown }).errorText;
  let text: string;
  if (typeof error === "string") text = error;
  else if (error instanceof Error) text = error.message;
  else if (
    error &&
    typeof error === "object" &&
    typeof (error as { output?: unknown }).output === "string"
  ) {
    const { output, exitCode } = error as {
      output: string;
      exitCode?: unknown;
    };
    text = [
      typeof exitCode === "number" ? `Exit code ${exitCode}` : "",
      output.trim(),
    ]
      .filter(Boolean)
      .join("\n");
  } else {
    try {
      text = JSON.stringify(error) ?? "";
    } catch {
      text = "";
    }
  }
  return (text.trim() || "Tool call failed").slice(0, 4000);
}

/** Sealed-policy envelope lifetime when the caller doesn't set one. Long enough
 *  for a real harness turn, short enough to bound a leaked seal (§3's
 *  out-of-scope replay is bounded by exactly this and the inner token's own
 *  expiry). */
const DEFAULT_POLICY_SEAL_TTL_MS = 6 * 60 * 60_000;

export async function runHarnessTurn(
  options: MCPJamHandlerOptions,
  streamSink: "ui" | "none",
): Promise<ChatEngineLoopResult> {
  // A website has no box, no broker and no proxy: its turn drives the page.
  if (isWebClientRuntimeId(options.harness)) {
    return runWebClientHarnessTurn(options, streamSink);
  }
  const harnessRequestId = options.chatSessionId
    ? options.harnessStartupRequestId ?? crypto.randomUUID()
    : undefined;
  const hostToolCancellation = createHostToolCancellation();
  const {
    messages,
    modelId: rawModelId,
    provider,
    systemPrompt,
    authHeader,
    projectId,
    mcpClientManager,
    selectedServers,
    abortSignal: callerSignal,
    onConversationComplete,
    onStreamComplete,
    onStreamWriterReady,
    onHarnessMcpReady,
    onHarnessElicitation,
    onToolCall,
    onToolResult,
    onStepFinish,
    onEngineError,
    failureReporter: failureReporterOption,
    onLiveTextDelta,
    requireToolApproval,
    approvalMode,
    modelVisibleMcpToolResults: hostModelVisibleMcpToolResults,
    respectToolVisibility,
    tasks,
    chatSessionId,
    scenarioId,
    sourceType,
    journeyRunId,
    hostId,
    harness,
    harnessMcpProxy,
    harnessToolPolicy,
    hostToolExecutor,
    evalIterationId,
    onHarnessEvidenceDecision,
    onHarnessPolicyBlocks,
    onBoxSkillsWritten,
    builtInTools,
    computerWorkdir,
    harnessSandboxBinding,
    harnessExecutionTarget,
    executionScope,
    scenarioParticipant,
    skillPlan,
    effectiveCapabilities,
    environmentId,
    environmentUnresolvedReason,
    runtimeSecrets: runtimeSecretsOverride,
    secretsUnavailable,
    onSecretEnvDelivered,
    createHarnessScopeStepUpContinuation,
    turnTiming,
  } = options;
  // Harness runs keep today's projection even when the client row records its
  // rule (KES-1007): admission, fingerprints and relayed results stay as they were.
  const modelVisibleMcpToolResults = withoutStructuredContentRule(
    hostModelVisibleMcpToolResults,
  );
  // One typed route.operation.failed per turn; the system fallback covers
  // callers with no request context (evals/swarms).
  const failureReporter = oncePerTurn(
    failureReporterOption ?? createSystemStreamFailureReporter("harness-turn"),
  );
  // Canonicalize the model id up front (bare hosted ids like `gpt-5-nano` →
  // `openai/gpt-5-nano`). Everything downstream — supportsModel, the adapter's
  // toNativeModel (Codex only maps the `openai/gpt-5*` form), credential
  // attribution, fingerprint — relies on the canonical form, so a bare id can't
  // make Codex silently fall back to its default model.
  const org = new OrgLeaseTurn(options);
  const modelId = org.modelId(rawModelId, provider);
  // The harness adapter declares the per-harness bits (auth, native model
  // mapping, MCP delivery, tool-name attribution, file-change naming, approval,
  // skills). runHarnessTurn stays harness-agnostic and reads capabilities off it.
  //
  // Defensive: this path is only reached when a harness is selected (the dispatch
  // gates on a validated id), but eval/synthetic forward `harness` unconditionally
  // — so require it here rather than silently defaulting to claude-code, and let
  // getHarnessAdapter throw on an unknown id instead of mis-attributing the turn.
  if (!harness) {
    throw new Error("runHarnessTurn: harness id is required");
  }
  // A SCENARIO-scoped harness (`executionScope.kind === "swarm"`) runs on the
  // conversation's disposable box and nowhere else. With no binding the only
  // machine left to resolve is a persistent computer — the member's personal
  // one or the host's — which User Testing never uses, and which the backend
  // now refuses the broker lease for. The chat routes refuse this before the
  // turn starts, with copy for the asker; this is the last resort, before
  // anything is reserved or woken, and typed (a 409) so it never reads as a
  // 500. It cannot tell a member from a participant, so it says what is safe
  // for both.
  if (executionScope?.kind === "swarm" && !harnessSandboxBinding && !harnessExecutionTarget) {
    throw new ScenarioHarnessRepublishRequiredError();
  }
  // An ephemeral binding and an execution scope MAY travel together: a
  // scenario conversation's harness runs on its disposable box while the scope
  // still resolves its session lane and its skills. They never meet at the
  // broker, where the two authorize and bill differently and the backend
  // rejects the pair: the scope rides only the `computer` arm of the broker's
  // box (`HarnessBrokerBox`), so a sandbox lease cannot carry it.

  // Venue-aware, and decided ONCE: the fingerprint's `transport`, the
  // approval mode and the tool catalog all come from this adapter, so a local
  // Codex turn must see the app-server arm here exactly as its preflight did.
  const harnessAdapter = getHarnessAdapter(harness);
  // The turn's `harness_turn_completed` event, sent when its response closes.
  const turnEvent = new HarnessTurnRecord(
    turnTiming,
    harnessAdapter.id,
    Boolean(harnessExecutionTarget),
  );
  // A warm agent exits after its box's idle window (or ceiling, when kept
  // through the box's pause), so it runs only on a box whose window the backend sent.
  const warmRetention = warmRetentionFor(harnessSandboxBinding);
  const warmAgentPilot = isWarmChatManager(mcpClientManager) && hostedWarmAgentEligible(harnessAdapter) &&
    sourceType === "direct" && !harnessExecutionTarget && warmRetention !== undefined && !!chatSessionId &&
    harnessMcpProxy?.plane === "web-authorized";
  // The effort this turn asked for: the typed field, else the saved selection it
  // was forwarded with (`extraBodyFields.modelSelection`). Read once so the
  // refusal below and `createHarness` further down cannot disagree.
  const turnReasoningEffort = turnReasoningEffortOf(options);

  // The engine mutates a single messageHistory ref through the turn (parity
  // with runChatEngineLoop); we seed it with the inbound prompt messages.
  const messageHistory: ModelMessage[] = [...messages];
  const nativePresentations = new Map<string, NativeResultPresentation>();
  // What this turn streams is signed as the server's own, as the emulated
  // engine's turns are (MJ-009), so its replies stay in model context when
  // the conversation continues on another engine. A no-op where nothing can
  // be signed (local mode, or no signing key).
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
  const turnStartedAt = Date.now();
  const turnId = crypto.randomUUID();
  let resumedApprovalContinuation = false;
  const runtimeAuthorization = options.turnAuthorization?.getAuthorization ?? (async () => {
    if (!authHeader) throw new Error("Harness authorization is unavailable");
    return authHeader;
  });
  // Use the last normal runtime send for reads. Capture never mints or renews.
  let lastAuthorization = "";
  const remember = (authorization: string) => (lastAuthorization = authorization);
  const currentAuthorization = () => runtimeAuthorization().then(remember);
  const cleanupAuthorization = () => (options.turnAuthorization?.getCleanupAuthorization ?? runtimeAuthorization)().then(remember);
  // A stopped turn is saved under its request ID, so a resent Stop cannot add
  // a second turn.
  const interruptedRequestId =
    streamSink === "ui" && sourceType === "direct" && chatSessionId && projectId
      ? harnessRequestId
      : undefined;
  const claudeCapture = streamSink === "ui" && sourceType === "direct" &&
    capturesModelDispatch(harnessAdapter.id) && !options.harnessApiInput && !options.harnessApiApproval &&
    options.isGuest === false && authHeader && chatSessionId && projectId &&
    !scenarioId && !evalIterationId && !journeyRunId &&
    (!executionScope || (executionScope.kind === "project" && executionScope.projectId === projectId))
    ? new ClaudeTurnCapture({ sessionId: chatSessionId, turnId: interruptedRequestId ?? turnId }, projectId, async () => lastAuthorization, options.claudeEvidence)
    : undefined;
  // A captured turn uses that request ID from the start. Live Raw and
  // every save of the turn, including a Stop save, then agree on one turn.
  const traceTurnId = claudeCapture ? interruptedRequestId ?? turnId : turnId;
  // Per-turn prompt index (user-message count − 1), computed from the inbound
  // history like runChatEngineLoop's getPromptIndex. Hardcoding 0 collapses a
  // multi-turn session: persisted traces rehydrate sorted by promptIndex, so
  // every turn claiming 0 mislabels/merges them in the Trace tab.
  const promptIndex = getPromptIndex(messages);
  // Native Eval turns carry only the latest user message, even on resume.
  const gate = streamSink === "none" && promptIndex === 0 &&
    ((sourceType === "eval" && !options.evalRequireResume) || sourceType === "swarm") &&
    selectedServers && needsFirstPromptGate(harness, selectedServers.length)
      ? firstPromptGate(harnessAdapter.displayName, selectedServers, options.firstPersonaMessage, options.harnessServerNames, options.harnessDeadlineAt)
      : undefined;
  const abortSignal = gate ? AbortSignal.any([gate.signal, ...(callerSignal ? [callerSignal] : [])]) : callerSignal;
  let aborted = false;
  let runSucceeded = false;
  // The turn failed with an error, not a Stop. Kept apart from the pause
  // flags, which the continuation save still reads after a failure.
  let turnErrored = false;
  // The file-capable sandbox session, captured from `onSandboxSession` so the
  // turn-end adoption pass (in the finally, before the box is released) can read
  // `~/.claude/skills` and write the managed-skills manifest. The finally's own
  // `session` is the AI-SDK AGENT session (detach/destroy), which has no file I/O.
  let sandboxFileSession:
    | {
        readTextFile(args: { path: string }): PromiseLike<string | null>;
        writeTextFile(args: {
          path: string;
          content: string;
        }): PromiseLike<unknown>;
        run(args: {
          command: string;
          abortSignal?: AbortSignal;
        }): PromiseLike<{ exitCode: number; stdout: string; stderr: string }>;
      }
    | undefined;
  let cleanupSandbox: import("@ai-sdk/provider-utils").Experimental_SandboxSession | undefined;
  let bridgeEndpoint: HarnessV1NetworkSandboxSession["getPortEndpoint"] | undefined;
  // Cleanup uses its own deadline: cancelling the turn must not cancel removal.
  let runtimeCredentialsRemoved = false;
  let cursorLogin: ReturnType<typeof cursorRuntimeLogin> | undefined;
  const removeTurnRuntimeCredentials = async () => {
    if (runtimeCredentialsRemoved) return;
    runtimeCredentialsRemoved = true;
    await cursorLogin?.clear();
  };
  // WS3: the turn paused awaiting a tool approval (a third terminal alongside
  // success/abort). Treated like a clean end that happens to await input — the
  // continuation is committed with `awaitingApproval` and the next request
  // resumes it. Hoisted so the finally + onFinishEngine see it.
  let pausedForApproval = false;
  // The approval ids this turn paused on, for a LOCAL runtime that has to stay
  // alive across the decision (`liveApprovalRuntime`, `local/approval-park.ts`).
  const pendingApprovalIds: string[] = [];
  const harnessTurnEvidence = new HarnessTurnEvidenceCollector();
  let approvalPolicyStamp: string | undefined;
  // Set once a local runtime has been parked on those approvals, or kept for
  // the next turn: the parked record now owns its teardown, so this turn must
  // not run it.
  let localParked = false;
  // A runtime kept for the next turn, ended below if this turn did not commit.
  let keptPark: ParkedLocalSession | null = null;
  // Set while a turn that parked is still finalizing its response; see
  // `honourStopAfterPark`.
  let releaseStopAfterPark: (() => void) | null = null;
  const stopListeningAfterPark = () => releaseStopAfterPark?.();
  // A Stop can reach the server after the turn has already paused and parked
  // its runtime, while the response is still open (finalizing and saving the
  // paused turn). Ignored, it left the parked process, and anything it had
  // started (a long `sleep` in the E2E), running until the idle TTL. Until the
  // response closes, a Stop ends the parked session the way a Stop ends a
  // running one; afterwards the listener is gone, so a later socket close can
  // never end a session that is legitimately waiting for a decision. Only the
  // park THIS turn made, while it still waits: a newer turn may have adopted it.
  const honourStopAfterPark = (park: ParkedLocalSession) => {
    if (!abortSignal) return;
    const stop = () => {
      void endParkIfWaiting(park, "stopped");
    };
    if (abortSignal.aborted) {
      stop();
      return;
    }
    abortSignal.addEventListener("abort", stop, { once: true });
    releaseStopAfterPark = () => {
      abortSignal.removeEventListener("abort", stop);
      releaseStopAfterPark = null;
    };
  };
  let localUnpark: (() => void) | null = null;
  let pausedForScopeStepUp = false;
  // Internal liveness abort: the heartbeat fires this when the lease is
  // DEFINITIVELY lost (stolen/expired) or when transient heartbeat failures
  // span the lease TTL. Combined with the caller's abortSignal so either tears
  // the turn down; declared at function scope so the catch can read it.
  const livenessAbort = new AbortController();
  const effectiveAbortSignal: AbortSignal = abortSignal
    ? AbortSignal.any([abortSignal, livenessAbort.signal])
    : livenessAbort.signal;
  // A later lease failure must not turn a deliberate user Stop into an error.
  const isLivenessFailure = () => livenessAbort.signal.aborted &&
    effectiveAbortSignal.reason === livenessAbort.signal.reason;
  let usage: LiveChatTraceUsage | undefined;
  let turnFinishReason: FinishReason = "stop";
  // Tool calls that returned a NON-error result this turn. Read only by the
  // external-account entitlement-wall check, which must never fire on a turn
  // that actually did work — see `external-account-plan-wall.ts`.
  let successfulToolCalls = 0;
  // The runtime version this box actually installed, for adapters whose CLI is
  // not version-pinned by the package pin. Telemetry only — see the capture in
  // `onSandboxSession` and `runtimeVersionCommand` in the registry.
  let installedRuntimeVersion: string | undefined;
  let capturedTurnTrace: PersistedTurnTrace | undefined;
  let capturedTurnResult: TurnResult | undefined;
  let capturedHarnessFinalizationEvidence: HarnessFinalizationEvidence | undefined;
  // A Stop or the caller's deadline ended a Claude Code background drain: the
  // answer was delivered, so the turn is committed as finished (see
  // `backgroundDrainActive` below). Reported on the result for the `/v1` route.
  let drainEndedByAbort = false;
  // §3 atomic commit: built in executeEngine's finally (after session.detach()),
  // consumed by onFinishEngine's onConversationComplete so the resume state
  // rides /ingest-chat with the transcript. `releaseHarnessLease` lets either
  // closure free the lane if the commit can't happen (detach/persist failure).
  let capturedHarnessCommit: HarnessCallerSessionCommitPayload | undefined;
  // Copies the CLI's session files off the box once the commit has landed.
  let saveSnapshotAfterCommit: (() => void) | undefined;
  let sandboxWorkDir: string | undefined;
  let releaseHarnessLease: (() => Promise<void>) | undefined;
  let settleLocalStoppedLease: ((bearer: string, sessionDocId: string) => Promise<boolean>) | undefined;
  let claimedHostedLease: InterruptedTurnLease | undefined;
  let markClaimedTurnUnknown: (() => Promise<void>) | undefined;
  // Broker-delivery run identity, set after the lease is installed into E2B's
  // egress transform; used to revoke + clear the rule on teardown.
  let brokerRunId: string | undefined;
  let brokerRevoked = false;
  /**
   * The LOCAL path's own teardown: revoke the gateway, revoke the lease, stop
   * the supervised tree.
   *
   * Held out here, next to `brokerRunId`, because it has to run on EVERY
   * terminal path — normal finish, abort, and the outer catch — for the same
   * reason the broker revoke does. It is idempotent, so calling it from more
   * than one of them is harmless and is what makes each of them able to stop
   * caring which other one also ran.
   */
  let localTeardown: (() => Promise<void>) | null = null;
  let discardLocalState: (() => Promise<void>) | undefined;
  let localMcpPlane: Awaited<ReturnType<typeof startLocalHarnessMcpPlane>> | undefined;
  let retainLocalState = false;
  let localStateCommitted = false;
  const observedHarnessToolCalls: Array<ObservedHarnessToolCall & { syntheticId?: true }> = [];
  let resumedActions: ReturnType<typeof approvedContinuationCalls> = { callIds: [], unbound: false };
  const observedActionIds = () => [
    ...observedHarnessToolCalls.map((call) => call.toolCallId),
    ...resumedActions.callIds,
  ];
  let failedSuspensionUncommitted = false;
  let managedHandoffUncommitted = false;
  let finalPersistFailureRetainsHarnessLease = false;
  let unobservedInterruptedAction = false;
  const mustRetainHarnessLease = (includeCompletedActions = false) => finalPersistFailureRetainsHarnessLease || failedSuspensionUncommitted || managedHandoffUncommitted ||
    (!localStateCommitted && (unobservedInterruptedAction || harnessTurnHasUncommittedAction(capturedHarnessFinalizationEvidence, observedActionIds(), includeCompletedActions)));
  // This turn's claim on the box, held across the preparation window (step 3a)
  // and given up the moment the lease is recorded — recording it consumes the
  // claim, and from then on the lease's own per-box fence is what excludes other
  // turns. True only while the claim is ours to hand back, so onFinishEngine can
  // free the box on any exit before that point instead of leaving the next turn
  // to wait out the reservation TTL.
  let reservationHeld = false;
  let releaseBoxReservation: (() => Promise<void>) | undefined;
  let reservationHeartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let reservationRenewalInFlight = false;
  const clearReservationHeartbeat = () => {
    if (reservationHeartbeatTimer !== undefined) {
      clearInterval(reservationHeartbeatTimer);
      reservationHeartbeatTimer = undefined;
    }
  };
  // Ownership handoff for the claimed continuity lane: false from the moment the
  // lane is claimed until the harness session is established (the point the
  // finalizer/heartbeat take over). While false, ANY failure (sandbox wake,
  // broker start, runtime/agent construction, createSession) must release the
  // lane in onFinishEngine, or the next chat turn is blocked until the lease TTL.
  let sessionEstablished = false;
  // The last box write's result, reported once: a fresh session after a
  // failed resume writes the box again.
  let boxSkillsWritten: BoxSkillsResult | undefined;
  // The caller's report of that write runs before the session's cleanup is
  // armed, so a throw from it is logged rather than skipping the cleanup.
  const reportBoxSkillsWritten = (written: BoxSkillsResult) => {
    try {
      onBoxSkillsWritten?.(written);
    } catch (error) {
      logger.warn("[harness] box skills report failed", { error });
    }
  };
  // Cumulative tool spans for the turn trace, hoisted so onFinishEngine (a
  // sibling closure) can read them into PersistedTurnTrace.spans.
  const unprojectableAppTools = options.harnessAppTools?.filter((entry) =>
    harness !== "codex" || !chatSessionId || !entry.bridgeId).length ?? 0;
  const capturedSpans: EvalTraceSpan[] = options.harnessUnavailableAppTools || unprojectableAppTools
    ? [unavailableAppToolsSpan(unprojectableAppTools)] : [];
  // Tool calls the MCP proxy refused on this run's sealed `toolPolicy`. The
  // block happens on whichever replica served the call; it is accounted for
  // HERE — from the proxy's own correlated report, and from the result the
  // harness reports back — and handed to the caller (`onHarnessPolicyBlocks`)
  // as the same records the in-process gate produces.
  const harnessPolicyBlocks: HarnessPolicyBlockRecord[] = [];
  const flushHarnessPolicyBlocks = () => {
    if (harnessPolicyBlocks.length === 0) return;
    onHarnessPolicyBlocks?.([...harnessPolicyBlocks]);
    harnessPolicyBlocks.length = 0;
  };
  const hasHarnessToolPolicy =
    !!harnessToolPolicy && Object.keys(harnessToolPolicy).length > 0;
  // Blocks the proxy reported over the authoritative channel, and the count of
  // blocks this turn already accounted off a result. A channel event is claimed
  // by the matching result when one arrives; whatever is left at turn end is
  // still reported (the harness may never surface the refusal as a result), and
  // an already-accounted key absorbs its late channel event so one refusal
  // cannot be counted twice.
  const channelPolicyBlocks: Array<
    HarnessPolicyBlockEvent & { claimed?: boolean }
  > = [];
  const accountedPolicyBlocks = new Map<string, number>();
  const policyBlockKey = (serverId: string, toolName: string) =>
    `${serverId}\u0000${toolName}`;
  const claimChannelPolicyBlock = (
    serverId: string,
    toolName: string,
  ): HarnessPolicyBlockEvent | undefined => {
    const event = channelPolicyBlocks.find(
      (candidate) =>
        !candidate.claimed &&
        candidate.serverId === serverId &&
        candidate.toolName === toolName,
    );
    if (event) event.claimed = true;
    return event;
  };
  const noteAccountedPolicyBlock = (serverId: string, toolName: string) => {
    const key = policyBlockKey(serverId, toolName);
    accountedPolicyBlocks.set(key, (accountedPolicyBlocks.get(key) ?? 0) + 1);
  };
  /** Report channel blocks no result ever accounted for. */
  const drainUnclaimedChannelPolicyBlocks = () => {
    for (const event of channelPolicyBlocks) {
      if (event.claimed) continue;
      event.claimed = true;
      const key = policyBlockKey(event.serverId, event.toolName);
      const accounted = accountedPolicyBlocks.get(key) ?? 0;
      if (accounted > 0) {
        accountedPolicyBlocks.set(key, accounted - 1);
        continue;
      }
      harnessPolicyBlocks.push({
        toolName: event.toolName,
        reason: event.reason,
        classification: event.classification,
        at: event.at,
        serverId: event.serverId,
      });
    }
  };
  // ── Live trace emission (parity with runChatEngineLoop's writeTraceEvent) ──
  // The Trace tab is built entirely from `data-trace-event` SSE parts; the
  // harness path must emit turn_start / trace_snapshot / turn_finish or the tab
  // stays on its "Sample trace" placeholder forever. `traceTurnStarted` gates
  // the error-path finish so a pre-stream failure can't emit a phantom turn.
  // `stepStartedAt` clocks the synthetic per-step agent (llm) span — the span
  // that renders the "Agent:" row and guarantees non-empty spans even for
  // text-only turns (capturedSpans otherwise holds tool spans only).
  // `toolSetForTrace` is the harness-side stand-in for an `ai` ToolSet (there
  // is none — it drives the in-sandbox CLI via .mcp.json): a toolName→serverId
  // map so emitTraceSnapshot can attach actualToolCalls.serverId.
  // `traceBaseMs` is the zero-point for span offsets — set to STREAM start (after
  // credential/claim/box-wake/connect), not `turnStartedAt` (function entry).
  // Basing on function entry painted the per-turn setup latency as an empty gap
  // before every turn's bar; the emulated engine clocks from stream start too,
  // so this keeps the harness trace gapless and on parity. Setup time still
  // shows in the [harness][timing] phase log.
  let traceBaseMs = turnStartedAt;
  let streamEndedAt: number | undefined;
  const markStreamEnded = (at: number = Date.now()) => {
    streamEndedAt ??= at;
  };
  let stepStartedAt = turnStartedAt;
  const toolSetForTrace: Record<string, { _serverId?: string }> = {};
  // The shared per-turn ritual (turn_start / onStepFinish / turn_finish /
  // PersistedTurnTrace / abort). Constructed at STREAM start once `traceBaseMs`
  // is finalized; read by `onFinishEngine` (a sibling closure) for the trace.
  let driver: StreamTurnDriver | undefined;
  // A Stop can arrive before the current assistant/tool segment has been flushed.
  let flushInterruptedSegment: (() => void) | undefined;
  // The route decided after servers connect, recorded on the turn trace.
  let turnMcpPlan: HarnessMcpPlan | undefined;
  /**
   * Whether the model request was HANDED OVER — the boundary between our own
   * preparation and the provider's turn.
   *
   * Not `driver.traceStarted`, which was the first version of this and is set
   * far too late: the driver is only built after `agent.stream(...)` RESOLVES,
   * so an immediate provider rejection (auth, quota, a rate limit) would be
   * reported as our setup failing when the model had in fact been asked.
   *
   * Set immediately before the call instead, so the flag marks the handover
   * itself rather than a successful one.
   */
  let modelInvoked = false;
  /** The turn's cloud sandbox provider (bootstrap-observed), once built — so a
   *  FAILED turn can still report whether its runtime install failed. */
  let bakeObservedSandbox: unknown = null;
  /**
   * The last TERMINAL model-call failure an agent runtime reported as typed
   * data mid-stream (Codex forwards `codexErrorInfo` as a `raw` notification).
   * Consulted by the turn's catch when the thrown error itself carries no
   * structured evidence — never derived from the error's text.
   */
  let rawProviderEvidence: InfraFailureEvidence | undefined;
  /**
   * Whose model endpoint the agent runtime called, once its auth is decided:
   * MCPJam's model proxy (broker lease, local loopback gateway), or the
   * customer's own account with a first-party provider (external account).
   */
  let modelEndpoint: ModelEndpointOwnership | undefined;

  const executeEngine = async ({ writer }: { writer: ChunkWriter }) => {
    const caseApproval = evalCaseApprovalForTurn();
    onStreamWriterReady?.(writer);
    options.turnAuthorization?.start(turnId, writer);
    if (gate?.failure) return;
    if (effectiveAbortSignal.aborted) {
      aborted = true;
      return;
    }
    // Harness MCP-server tools run out of process through the generated
    // `.mcp.json`. The proxy publishes an actionable scope challenge under
    // this turn's opaque id; bridge it into the same transient stream part the
    // in-process tool wrapper emits. Exact turn correlation handles concurrent
    // chats; the registry's server fallback is used only when one live turn can
    // possibly receive a stale resumed-session event.
    // HOST-EXECUTED delivery only: the RAW MCP result of a projected call,
    // captured at `execute()` time and keyed by the AI SDK `toolCallId`. The
    // relay carries the MODEL-FACING projection instead (see
    // `projectSelectedMcpServersAsHostTools`), and the runtime echoes back only
    // what it was given — so without this the UI, the trace and the transcript
    // would all see the scrubbed copy, diverging from the emulated engine,
    // which shows the raw result and projects for the model alone. Claimed once
    // per tool result and then dropped, so the map cannot outgrow the turn.
    const hostExecutedRawResults = new Map<string, unknown>();
    // HOST-EXECUTED delivery only: each settled call's MCP span fields, by `toolCallId`.
    const hostExecutedCallFields = new Map<string, McpCallSpanFields>();
    const localClientDenials = new Map<string, ReturnType<typeof caseApprovalBlockedResult>>();
    const nativePersonaDenials = new Set<string>();
    const rememberClientDenial = (callId: string, decision: ClientDenial, reason?: string) => {
      localClientDenials.set(callId, decision === "refused" ? refusedCallResult(reason) : caseApprovalBlockedResult(decision));
    };
    const retainedResourceSources = new Map<string, RetainedResourcePresentation>();
    const retainedResourceRefusals = new Set<string>();
    const drainOpenToolCalls = new Set<string>();
    const outstandingScopeCalls = () => observedHarnessToolCalls.filter(call => !call.syntheticId && drainOpenToolCalls.has(call.toolCallId));
    let pendingConfiguredChallenge = false;
    let pendingScopeChallenge: HarnessScopeStepUpEvent | undefined;
    let suspendedHarnessToolCallId: string | undefined;
    const managedScopeStepUp = Boolean(options.managedScopeStepUp) && sourceType === "direct" && !scenarioId;
    let supportsScopeStepUpHandoff = false;
    let managedScopeHandoff: ScopeStepUpRequiredEvent | undefined;
    let finishScopePause: (() => void) | undefined;
    let scopeStepUpCreation: Promise<void> | undefined;
    const tryCreateHarnessScopeStepUp = () => {
      if (
        !pendingScopeChallenge?.toolName ||
        !createHarnessScopeStepUpContinuation ||
        scopeStepUpCreation
      ) {
        return;
      }
      const challenge = pendingScopeChallenge;
      const matchingCall = matchHarnessScopeStepUpToolCall({
        observed: pendingConfiguredChallenge ? outstandingScopeCalls() : observedHarnessToolCalls,
        requireTuple: pendingConfiguredChallenge,
        challenge,
      });
      if (!matchingCall) return;
      suspendedHarnessToolCallId = matchingCall.toolCallId;
      if (managedScopeStepUp && !supportsScopeStepUpHandoff) {
        managedHandoffUncommitted = true;
        pausedForScopeStepUp = true;
        scopeStepUpCreation = Promise.resolve();
        return;
      }
      scopeStepUpCreation = Promise.resolve(
        createHarnessScopeStepUpContinuation({
          info: {
            ...challenge,
            toolCallId: matchingCall.toolCallId,
          },
          toolName: matchingCall.toolName,
          toolInput: matchingCall.input,
        }),
      )
        .then((event) => {
          if (managedScopeStepUp) {
            managedScopeHandoff = event;
            managedHandoffUncommitted = true;
          } else emitScopeStepUpRequiredChunk(writer, event);
          harnessTurnEvidence.markScopeStepUpAuthorityPersisted();
          pausedForScopeStepUp = true;
        })
        .catch((error) => {
          logger.warn("[harness-scope-step-up] continuation create failed", {
            serverId: challenge.serverId,
            error: error instanceof Error ? error.message : String(error),
          });
          emitInsufficientScopeChunk(writer, undefined, challenge);
        });
    };
    /**
     * The turn's ONE scope step-up intake, with two publishers:
     *
     *  - NATIVE delivery — the signed proxy, which saw the sandbox's own
     *    `tools/call` and publishes under this turn's correlation id
     *    (subscription below);
     *  - HOST-EXECUTED delivery — the in-process projected tools, which raise
     *    the challenge inside `execute()` and hand it straight here
     *    (`onScopeStepUpChallenge`, wired at the projection below).
     *
     * Both arrive as the same event and take the same path, so a Codex turn
     * pauses for a step-up exactly like a Claude Code turn does. Ordering
     * against the tool-call observation is handled by `tryCreate…` being called
     * from both sides — whichever lands second completes the correlation.
     */
    const receiveScopeStepUpChallenge = (info: HarnessScopeStepUpEvent, configured = false) => {
      if (!harnessScopeStepUpServerMatches(selectedServers, info.serverId)) {
        return;
      }
      pendingConfiguredChallenge = configured;
      pendingScopeChallenge = info;
      if (!info.toolName || !createHarnessScopeStepUpContinuation) {
        emitInsufficientScopeChunk(writer, undefined, info);
        return;
      }
      tryCreateHarnessScopeStepUp();
    };
    const stopScopeStepUpBridge = harnessMcpProxy
      ? subscribeHarnessScopeStepUp(
          turnId,
          (info) => {
            // Older proxy replicas published the JSON-RPC id in toolCallId.
            // Bind only at receipt, while exactly one matching vendor call is open.
            const challenge = { ...info, toolCallId: harnessAdapter.id === "claude-code" ? info.claudeToolUseId : undefined };
            const callId = challenge.toolCallId ?? matchHarnessScopeStepUpToolCall({
              observed: outstandingScopeCalls(), challenge,
            })?.toolCallId;
            if (callId) receiveScopeStepUpChallenge({ ...challenge, toolCallId: callId }, true);
            else if (!managedScopeStepUp) emitInsufficientScopeChunk(writer, undefined, info);
          },
          selectedServers,
          managedScopeStepUp,
        )
      : () => {};

    // The proxy's own report of every call it refused on this run's sealed
    // policy. Authoritative (the proxy knows it blocked) and independent of what
    // the harness does to the result it hands back — which for Claude Code is to
    // flatten it to a bare string, dropping the `_meta` marker. Same shape as
    // the scope step-up bridge: correlate on this turn's opaque id, plus a poll
    // of the shared sink for the replica that served the call being another one.
    const stopPolicyBlockBridge =
      harnessMcpProxy && hasHarnessToolPolicy
        ? subscribeHarnessPolicyBlocks(
            turnId,
            (event) => {
              channelPolicyBlocks.push({ ...event });
            },
            selectedServers,
          )
        : () => {};
    const stopPolicyBlockPoll =
      harnessMcpProxy && hasHarnessToolPolicy
        ? startCrossInstanceHarnessPolicyBlockPoll(selectedServers ?? [])
        : () => {};

    // Hoisted so the catch can close an open text block if the turn fails
    // after emitting text-start.
    let textId: string | undefined;
    let nativeForwarding: Awaited<ReturnType<typeof prepareNativeForwarding>> | undefined;
    // True once any assistant text reached the writer this turn. If the harness
    // delivers its answer as a final result instead of streamed `text-delta`
    // parts, this stays false and we synthesize chunks from `res.text` below so
    // the Chat pane never renders a blank reply on a successful turn.
    let emittedAnyText = false;
    let emittedAnyVisiblePart = false;
    const seenHarnessPartTypes = new Set<string>();
    // BACKGROUND DRAIN (Claude Code, `claude-code-background-drain.ts`): the
    // bridge holds the turn open after its first answer until the background
    // agents report back, and narrates that as `raw` parts.
    //  - `splitNextText`: a background task's status landed between two texts,
    //    so the next text is a new part (UI block AND transcript entry) rather
    //    than a continuation of the answer before it. Only ever set by those
    //    parts, so an ordinary turn's text is untouched.
    //  - `backgroundDrainActive`: the bridge said it is WAITING ("draining"),
    //    and "follow-up" once a background agent's report starts streaming.
    //    The bridge re-announces the phase when an approval resumes the turn
    //    in a new request. While waiting with no tool call in flight, the
    //    answer is already delivered, so a Stop or the caller's deadline ENDS
    //    the drain and keeps the turn (`drainEndedByAbort`) instead of failing
    //    it. During a follow-up a Stop is an ordinary abort, as is losing the
    //    lease.
    //  - `drainStepUsage`: usage summed from `finish-step` parts. A drain
    //    ended by a Stop leaves before the bridge's `finish`, the only part
    //    that carries the turn total.
    let splitNextText = false;
    let backgroundDrainActive = false;
    let drainStepUsage: LiveChatTraceUsage | undefined;
    let drainKeepalive: ReturnType<typeof setInterval> | undefined;
    // Live command output already sent, per tool call (Codex).
    const liveOutputChars = new Map<string, number>();
    // A plan whose notification names no turn still gets one part per turn.
    const harnessPlanFallbackId = crypto.randomUUID();
    const writeBackgroundTaskChunk = (data: HarnessBackgroundTaskInfo) => {
      writer.write({
        type: "data-harness-background-task",
        data,
        transient: true,
      } as unknown as UIMessageChunk);
    };
    const stopDrainKeepalive = () => {
      if (drainKeepalive) clearInterval(drainKeepalive);
      drainKeepalive = undefined;
    };
    const drainCanEndOnAbort = () =>
      backgroundDrainActive &&
      drainOpenToolCalls.size === 0 &&
      !livenessAbort.signal.aborted;
    // A Stop can also surface as the harness stream THROWING (the bridge
    // socket closes mid-iteration) rather than as a part or a clean end.
    // During a waiting drain that ends the wait, like the other two.
    async function* drainAwareParts<T>(parts: AsyncIterable<T>) {
      try {
        yield* parts;
      } catch (err) {
        if (effectiveAbortSignal.aborted && drainCanEndOnAbort()) {
          drainEndedByAbort = true;
          return;
        }
        throw err;
      }
    }
    // Open reasoning block id (separate UI part from text). The harness emits
    // reasoning-* as a distinct block; we close it before any text/tool/finish.
    let reasoningId: string | undefined;
    const closeReasoning = () => {
      if (reasoningId !== undefined) {
        emitReasoningEnd(writer, reasoningId);
        reasoningId = undefined;
      }
    };

    try {
      if (harnessExecutionTarget?.permissionProfile === "unrestricted" && sourceType !== "eval" && sourceType !== "swarm") {
        throw new Error("Unrestricted local execution requires an authorized eval or swarm session");
      }
      if (!projectId) {
        throw new Error(
          "harness turn requires a projectId to resolve the computer",
        );
      }
      if (!authHeader) {
        throw new Error(
          "harness turn requires an auth bearer to resolve the computer",
        );
      }
      // WS3: requireToolApproval is now SUPPORTED via the harness's native
      // permissionMode (built-ins) + toolApproval (host tools) — the turn pauses
      // on a `tool-approval-request`, we surface MCPJam's approval chunk, then
      // resume with the decision. This is ONE path for all three surfaces —
      // built-ins, host-executed tools, and (for an adapter whose permission
      // mode reaches them) MCP-server tools delivered through `.mcp.json`. The
      // adapter decides which calls pause; nothing here is per-surface, which
      // is why widening Claude Code's coverage needed no change on this side.
      // The availability preflight still refuses a harness that cannot pause on
      // the surface its MCP tools actually run on — Codex, today.
      // Detect an approval-response resume up front (the inbound messages carry
      // the user's decision as trailing tool-approval-response parts); a resume
      // continues the paused turn rather than starting a new prompt.
      const approvalContinuations = pendingApprovalContinuations(messages);
      const isApprovalResume = approvalContinuations.length > 0;
      const isFormResume = options.harnessApiInputResume !== undefined;
      // Composer attachments come OUT of the prompt here (no adapter takes a
      // file part), land on the session's disk in `onSandboxSession`, and reach
      // `stream()` as a note naming each path (`harness-attachments.ts`). A
      // resume carries no new prompt, so it has nothing to take.
      const promptAttachments = isApprovalResume || isFormResume
        ? { messages, attachments: [] }
        : takeHarnessPromptAttachments(messages);
      decodeHarnessAttachments(promptAttachments.attachments);
      const promptImages = shouldPrepareHarnessPromptImages({
        isApprovalResume: isApprovalResume || isFormResume,
        promptImageInput: harnessAdapter.promptImageInput,
        attachmentCount: promptAttachments.attachments.length,
      })
        ? prepareHarnessPromptImages({
            attachments: promptAttachments.attachments,
            history: harnessPromptImageHistory(promptAttachments.messages),
            abortSignal,
          })
        : Promise.resolve<HarnessPromptImage[]>([]);
      let attachmentOutcomes = unsavedHarnessAttachments(
        promptAttachments.attachments,
      );

      // Phase timing — log where a turn spends its wall-clock (claim / box
      // wake / broker start / session connect / model stream / finalize) so
      // "takes forever" can be attributed instead of guessed.
      const tStart = turnEvent.mark("start");
      const startupBinding = chatSessionId && harnessRequestId
        ? { chatSessionId, requestId: harnessRequestId }
        : undefined;
      const reportStartup = (phase: Parameters<typeof harnessStartupPart>[0]) => {
        if (startupBinding) writer.write(harnessStartupPart(phase, startupBinding));
      };
      reportStartup("preparing");
      let tClaim = tStart;
      let tSandbox = tStart;
      let tBroker = tStart;
      let tConnect = tStart;
      let tDispatch = tStart;
      let resumedSession = false;

      // 0. Capability prechecks — BEFORE any credential/sandbox work (defense in
      // depth for eval/synthetic/unified paths that don't hit the route preflight).
      // Cheap + pure, so a misconfigured turn fails before we fetch/audit/rate-
      // limit the Gateway credential or wake the box.
      //   (a) the runtime must be able to run this model — else createX() would
      //       silently substitute its own default model.
      //       SKIPPED for an external-account harness: the model MCPJam knows
      //       about is not the model that runs. Cursor's adapter passes no
      //       model at all and Cursor Auto picks one on the customer's own
      //       account, so there is no substitution to catch here — asking
      //       `supportsModel` would only be asking the adapter to rubber-stamp
      //       a value nothing consumes.
      //       Read from the version-keyed evidence table at the adapter's
      //       pinned CLI version. An UNVERIFIED pair runs only in Playground
      //       chat (`sourceType: "direct"`), matching the pre-flight's purpose
      //       rule; evals, scenarios and swarms refuse it here too.
      //       Skipped on an organization gateway too: the selection names the
      //       gateway's model (`custom:<slug>/<name>`), which no evidence row
      //       matches. Lease start judges the catalog model it maps to, at
      //       the reported CLI version, as the pre-flight leaves it to.
      if (
        harnessAdapter.modelAccess !== "external-account" &&
        org.upstreamProfile !== "org-gateway" &&
        !harnessAdapter.supportsModel(modelId, {
          allowUnknown:
            harnessModelPurposeForSourceType(sourceType) === "chat",
        })
      ) {
        throw new Error(
          `The ${harnessAdapter.displayName} harness can't run model "${modelId}": ` +
            `${harnessAdapter.modelSupport(modelId).reason}.`,
        );
      }
      //   (a2) capability/hook invariant for plugin BUNDLE install: advertising
      //       it means implementing it. No adapter does today (see the registry's
      //       `supportsPluginBundles`), so this only guards a future one from
      //       claiming a native plugin install MCPJam would then silently skip.
      if (
        harnessAdapter.supportsPluginBundles &&
        !harnessAdapter.deliverPluginBundles
      ) {
        throw new Error(
          `The ${harnessAdapter.displayName} harness advertises plugin-bundle ` +
            "support but has no deliverPluginBundles strategy (adapter misconfigured).",
        );
      }
      //   (b) approval invariant (advertise = enforce). The route pre-flight
      //       already refuses every unsound approval combination; the eval,
      //       synthetic and unified paths never call it, which is exactly what
      //       this backstops. It asks the SAME helper the pre-flight asks, so
      //       the two can't drift — and it is deliberately NOT conditioned on
      //       there being selected servers: a runtime that can't pause on its
      //       own native tools (Codex) is unsound under approval whether or not
      //       any MCP server is attached, and its host-executed built-ins
      //       (web_search) would otherwise run unapproved here.


      //   (c) reasoning effort (refuse, never drop). The turn's own effort, else
      //       the one on the selection it was sent with, must be one this
      //       adapter is verified to apply. The interactive rails refuse at the
      //       pre-flight and the dispatch refuses in `assistant-turn`; this is
      //       the seam every eval, synthetic and unified harness turn shares,
      //       so the check holds however the turn got here.
      const effortRefusal = harnessReasoningEffortRefusalReason({
        adapter: harnessAdapter,
        ...(turnReasoningEffort !== undefined
          ? { reasoningEffort: turnReasoningEffort }
          : {}),
      });
      if (effortRefusal) {
        throw new Error(`Can't run this turn: ${effortRefusal}.`);
      }

      // 1. Credential delivery gate. BROKER-ONLY (COMP-23): the lease is
      // installed into E2B's egress transform AFTER the sandbox id is known
      // (step 3b) and the CLI runs with dummy creds — the inspector never
      // holds a model credential. The raw-key client path (resolveAuth →
      // /web/harness/model-credential) was removed because it spent the
      // system AI Gateway key with zero metering. With the kill switch off,
      // EVERY scope fails closed here (guests were already broker-only —
      // this now covers members too); the chat-v2 routes surface the same
      // condition pre-stream via checkHarnessRuntimeAvailable.
      //
      // An EXTERNAL-ACCOUNT harness is exempt, and not as a favour: it has no
      // broker to disable. Its credential is the customer's own materialized
      // project secret and its model traffic never touches MCPJam's proxy, so
      // refusing it here would be switching off a path it never uses.
      if (
        harnessAdapter.modelAccess !== "external-account" &&
        !harnessBrokerDeliveryEnabled()
      ) {
        throw new Error(
          "Harness runs require broker credential delivery, but it is " +
            "disabled on this server (MCPJAM_HARNESS_BROKER_DELIVERY=false). " +
            "There is no fallback credential path — re-enable the broker to " +
            "run harness turns.",
        );
      }

      // 2. Build the .mcp.json — always-proxy: ensure a per-server tunnel and
      // point every entry at MCPJam's own adapter-http (no upstream creds in the
      // box). Done BEFORE waking the computer so a tunnel/grant failure doesn't
      // provision (or bump activity on) the box only to fail.
      //
      // Progressive tool discovery (progressivePlan / discoveryState) is
      // intentionally NOT applied here. It is an EMULATED-engine mechanism:
      // runChatEngineLoop injects MCPJam's meta-tools (search_mcp_tools, …) and
      // narrows the advertised tool catalog per step to mimic how a host lazily
      // reveals tools. In harness mode the REAL Claude Code runs its own native
      // tool discovery from the .mcp.json (the CLI's real progressiveToolDiscovery
      // behavior), so we attach the full selected-server set and let the runtime
      // own discovery. Re-applying the emulation would double it, defeat the
      // "observe the real runtime" purpose, and isn't expressible anyway —
      // .mcp.json has no knob to inject MCPJam meta-tools into the real loop.
      // Which of the two delivery modes this adapter uses. Mutually exclusive
      // by construction (`HarnessMcpDelivery`), so the model can never see the
      // same MCP tool twice.
      // Account selectors and resource conversion must execute together in
      // the inspector; native sandbox MCP clients cannot own that dispatch.
      const accountGroups = getManagerConnections(mcpClientManager) ?? {};
      const dispatchInput = { agentLoop: options.agentLoop, harness: options.agentLoop ? undefined : harnessAdapter.id, defaultMcpClient: harnessAdapter.mcpDelivery === "harness" ? "harness" as const : "mcpjam" as const };
      // Routing between accounts would move this client onto MCPJam's MCP
      // client, and an eval of a client must exercise the client's own.
      if (evalIterationId && hasAccountRouting(accountGroups) && resolveAgentLoop(dispatchInput).mcpClient === "harness") {
        throw new Error("This client runs evals on one account per server. Choose one account for each server in the suite's settings.");
      }
      const dispatch = resolveAgentLoop({ ...dispatchInput, hasAccountRouting: hasAccountRouting(accountGroups) });
      let nativeMcpDelivery = dispatch.mcpClient === "harness";
      // Fail closed: with MCP servers selected but no plane strategy, a NATIVE
      // adapter would silently get zero MCP tools (the exact failure we hit).
      // Host-executed delivery needs no proxy at all — its tools run in THIS
      // process against the already-authorized manager — so requiring a
      // strategy there would refuse a turn that has everything it needs.
      if (
        nativeMcpDelivery &&
        (selectedServers?.length ?? 0) > 0 &&
        !harnessMcpProxy && !harnessExecutionTarget
      ) {
        throw new Error(
          "harness turn has MCP servers but no harnessMcpProxy strategy — the caller route must set options.harnessMcpProxy",
        );
      }
      const pluginServerOrigins = effectiveCapabilities
        ? pluginOriginByServerId(effectiveCapabilities)
        : undefined;
      // Member evidence is captured where a NATIVE runtime's MCP traffic
      // crosses MCPJam's local plane. A host-executed runtime (Codex) has no
      // such traffic — its relayed calls run below in this process, under the
      // same tool policy — so there is nothing to capture, the run was frozen
      // with capture off, and asking the backend would only cost a round trip
      // (and fail outright on a deployment that predates the narration
      // answer). Report the decision the run actually has: narration grading.
      const localEvidence =
        harnessExecutionTarget && evalIterationId && nativeMcpDelivery
          ? await localHarnessEvidence(authHeader, evalIterationId, turnId)
          : undefined;
      if (localEvidence) {
        onHarnessEvidenceDecision?.({ ...localEvidence.decision, turnId });
      } else if (harnessExecutionTarget && evalIterationId && !nativeMcpDelivery) {
        onHarnessEvidenceDecision?.({
          captureEnabled: false,
          gradingSource: "narration",
          turnId,
        });
      }
      const proxyDecidesCaseTools = caseApproval && evalIterationId && !harnessExecutionTarget &&
        harnessMcpProxy?.plane === "web-authorized";
      const buildNativeProxyConfig = (proxyTurn?: { laneId: string; leaseId: string }, session?: HarnessSessionTurn) => buildHarnessProxyMcpJsonFromManager({
        ...((sourceType === "swarm" || sourceType === "scenario") && requireToolApproval &&
          approvalAnswerOf(approvalMode) === "deny" && !nativeMcpApprovalDriver()
          ? { refuseUnattendedTools: true } : {}),
        ...(proxyDecidesCaseTools ? {
          caseToolScope: (serverId: string) => {
            const scope = caseApproval.proxyScope(serverId);
            return scope && { ...scope, iterationId: evalIterationId, attemptId: options.evalExecutionAttemptId };
          },
        } : {}),
        proxyTurn,
        session,
        ...(session && harnessAdapter.fingerprintsMcpConfig ? { fingerprintedSession: true } : {}),
        manager: mcpClientManager,
        toolCallTimeoutForServer: options.toolCallTimeoutForServer,
        selectedServerIds: selectedServers ?? [],
        unavailableServerIds: options.unavailableServerIds,
        authHeader,
        projectId,
        strategy: localMcpPlane?.strategy ?? harnessMcpProxy ?? { plane: "local-mcp" },
        scopeStepUpCorrelationId: turnId,
        // The SAME per-turn id the scope-step-up correlation uses. It is
        // already minted fresh for every turn attempt, which is exactly
        // what evidence needs: a retry or resume files its calls under a
        // new turn, so a stale attempt's rows stay addressable but out of
        // the current turn's completeness check.
        ...(evalIterationId
          ? { evidenceScope: { iterationId: evalIterationId, turnId } }
          : {}),
        // Policied servers get a SEALED token instead of a bare one, so
        // the sandbox's own MCP calls are enforced at the proxy.
        ...(harnessToolPolicy ? { toolPolicy: harnessToolPolicy } : {}),
        // INS-7: plugin-contributed servers ride this SAME proxy path as
        // ordinary server ids (they are ordinary server ids) — the origin
        // map only decides how a delivery failure is reported.
        ...(pluginServerOrigins
          ? { pluginOrigins: pluginServerOrigins }
          : {}),
        ...(sourceType === "direct" && !evalIterationId && !journeyRunId && !scenarioId &&
          !options.harnessApiInput && streamSink === "ui" && chatSessionId
          ? { chatSessionId, ...(options.playgroundProxyForms ? { playgroundForms: true } : {}) }
          : {}),
      });
      const forwardingRuntime = qualifiedForwardingRuntime(harnessAdapter);
      const mcpPlan = resolveHarnessMcpPlan({
        dispatch, forwardingRuntime, forwardingEnabled: nativeForwardingEnabled(),
        forwardingOrganization: hasForwardingOrganization(mcpClientManager), accountRouting: hasAccountRouting(accountGroups),
        plane: harnessMcpProxy?.plane, selectedServerCount: selectedServers?.length ?? 0,
        hostId, scenarioId, evalIterationId, journeyRunId, localExecution: !!harnessExecutionTarget,
        mcpTrafficLimited: swarmMcpTrafficByManager.has(mcpClientManager),
        admit: () => forwardingAdmission({ manager: mcpClientManager, hostCapabilities: options.harnessHostCapabilities, serverIds: selectedServers ?? [], respectToolVisibility, modelVisibleMcpToolResults, hasClientTools: options.harnessUnavailableAppTools || !!options.harnessAppTools?.length, hasTasks: tasks !== undefined,
          elicitationRuntimeVersion: onHarnessElicitation ? harnessAdapter.pinnedRuntimeVersion : undefined,
          nativeClient: forwardingRuntime?.nativeClient,
          modernInputAvailable: options.harnessOwnedInput === true,
          ownedTasksAvailable: options.harnessOwnedTasks === true && tasks?.mode === "expose",
        }),
      });
      turnMcpPlan = mcpPlan;
      if ((options.harnessApiInput || isFormResume) &&
          !supportsDurableManagedToolResults(harnessAdapter, mcpPlan.delivery)) {
        throw new Error("This client cannot resume MCP forms on this connection. Use a client that supports MCP forms.");
      }
      const approvalRefusal = harnessToolApprovalRefusalReason({
        adapter: harnessAdapter,
        mcpClient: mcpPlan.delivery === "host-tools" ? "mcpjam" : "harness",
        requireToolApproval: requireToolApproval === true,
        hasSelectedMcpServers: (selectedServers?.length ?? 0) > 0,
      });
      if (approvalRefusal) {
        throw new Error(`Can't run this turn: ${approvalRefusal}.`);
      }
      const enhancedApps = mcpPlan.forwardingKind === "profiled";
      const useNativeForwarding = mcpPlan.forwardingKind !== undefined;
      const cursorEvalContinuityDeferred =
        sourceType === "eval" &&
        deferCursorEvalContinuity(harnessAdapter.id, options);
      if (cursorEvalContinuityDeferred && options.evalRequireResume) {
        throw new HarnessInfraSetupError(
          "This Cursor Eval's connection changed. Rerun the Eval to start a new session.",
          { source: "platform_setup", code: "eval_cursor_native_resume_unavailable", httpStatus: 503 },
        );
      }
      const evalContinuitySourceType = cursorEvalContinuityDeferred ? undefined : sourceType;
      const evalRequireResume = options.evalRequireResume;
      assertHarnessMcpDiscoveryGate({
        required: options.requireNativeToolDiscovery, plan: mcpPlan, harnessId: harnessAdapter.id,
        pinnedRuntimeVersion: harnessAdapter.pinnedRuntimeVersion, adapterVersion: forwardingRuntime?.configurationVersion,
        manager: mcpClientManager, serverIds: selectedServers ?? [], hostCapabilities: options.harnessHostCapabilities,
        scenarioParticipant, modelId, sourceType, plane: harnessMcpProxy?.plane,
        localExecution: !!harnessExecutionTarget, brokeredEndpoint: org.brokeredEndpoint,
        upstreamProfile: org.upstreamProfile,
      });
      // Enrolled client profiles keep their existing delivery unless this exact
      // server/profile combination qualifies for the forwarding adapter.
      nativeMcpDelivery = mcpPlan.delivery === "mcp-endpoint";
      if (mcpPlan.candidate && !useNativeForwarding)
        logger.info(
          `[harness] retaining configured bridge (${mcpPlan.gaps.join(", ")})`, { gaps: mcpPlan.gaps },
        );
      if (!useNativeForwarding) onHarnessMcpReady?.();
      // A hosted chat turn gets its lane's session handles once the lane is
      // claimed, so its configuration is the same on every turn of the lane;
      // Native Eval turns use their attempt-scoped owner lane.
      const fingerprintedEvalSessionConfig =
        nativeMcpDelivery && !harnessExecutionTarget && !useNativeForwarding &&
        sourceType === "eval" && !!evalIterationId && !!options.evalExecutionAttemptId &&
        harnessAdapter.fingerprintsMcpConfig === true &&
        harnessMcpProxy?.plane === "web-authorized" && harnessMcpProxy.mode === "direct";
      const deferSessionConfig =
        (nativeMcpDelivery && !harnessExecutionTarget && !useNativeForwarding && !evalIterationId &&
          harnessMcpProxy?.plane === "web-authorized") || fingerprintedEvalSessionConfig;
      const proxyConfig = nativeMcpDelivery && !harnessExecutionTarget && !useNativeForwarding && !deferSessionConfig
        ? await buildNativeProxyConfig()
        : { mcpJson: { mcpServers: {} }, keyToServerId: {} };
      let { mcpJson, keyToServerId } = proxyConfig;

      // Report the run's frozen decision as the mint saw it. The driver reads
      // this to decide whether to read evidence for the turn at all — and it
      // is a REPORT: a turn cannot turn capture on, only observe what the run
      // froze at creation.
      if (onHarnessEvidenceDecision) {
        const decision = (
          proxyConfig as { harnessEvidence?: HarnessEvidenceDecision }
        ).harnessEvidence;
        if (decision) {
          onHarnessEvidenceDecision({ ...decision, turnId });
        }
      }

      // HOST-EXECUTED delivery (COMP-39): the runtime can't make an MCP tool
      // model-callable, so MCPJam enumerates each selected server's tools NOW
      // and hands them to the agent as host-executed tools named exactly as
      // Claude Code names them (`mcp__<key>__<tool>`). Enumerated once, at turn
      // start — there is no `tools/list_changed` subscription, so a mid-turn
      // schema change is only picked up on the next turn. Done here, before the
      // box is woken, so an unreachable server fails the turn cheaply.
      const retainedExecutor = retainedResourceExecutor({
        manager: mcpClientManager, existing: hostToolExecutor,
        enabled: retainedAppResourcesEligible({
          plane: harnessMcpProxy?.plane, delivery: mcpPlan.delivery,
          chatSessionId, hostRendersApps: streamSink === "ui" && options.harnessHostCapabilities !== undefined,
          scenarioId, evalIterationId, journeyRunId, localExecution: !!harnessExecutionTarget,
        }),
        laneId: () => continuity?.laneId, sources: retainedResourceSources, refused: retainedResourceRefusals, turnId,
      });
      let session: Awaited<ReturnType<HarnessAgent["createSession"]>>;
      let suspendedState: HarnessSuspendedState | undefined;
      let suspensionStarted = false;
      const apiForm = createApiFormSuspension(options.harnessApiInput, {
        isSuspending: () => suspensionStarted,
        suspendTurn: () => {
          suspensionStarted = true;
          return session.suspendTurn();
        },
      });
      const hostExecutedMcp: HostExecutedMcpProjection =
        !nativeMcpDelivery && (selectedServers?.length ?? 0) > 0
          ? await projectSelectedMcpServersAsHostTools({
              toolNameTarget: org.upstreamProfile === "org-gateway"
                ? gatewayToolNameTarget(harnessAdapter.id)
                : { provider, modelId, harness: harnessAdapter.id },
              manager: mcpClientManager,
              selectedServerIds: selectedServers ?? [],
              serverDisplayNames: Object.fromEntries(
                (effectiveCapabilities?.servers ?? []).map((server) => [server.serverId, server.name]),
              ),
              unavailableServerIds: options.unavailableServerIds,
              connectionsByServerId: accountGroups,
              ...(pluginServerOrigins
                ? { pluginOrigins: pluginServerOrigins }
                : {}),
              // No proxy on this path, so the run's `toolPolicy` is enforced
              // IN-PROCESS instead of by a sealed proxy token — same decision
              // function, same block envelope.
              ...(harnessToolPolicy ? { toolPolicy: harnessToolPolicy } : {}),
              caseApproval: caseApproval && (proxyDecidesCaseTools ? {
                ...caseApproval,
                decide: (request) => caseApproval.decide({
                  ...request,
                  hostedDecision: async (call, scope) => {
                    const result = await consumeCaseToolDecision({
                      ...call, tool: call.toolName, projectId, turnId,
                      authorization: await currentAuthorization(),
                      scope: { ...scope, iterationId: evalIterationId, attemptId: options.evalExecutionAttemptId },
                    });
                    if (!result || result.replayed) return;
                    if (result.ruleIndex !== undefined) return {
                      action: result.answer === "approved" ? "approve" : "deny",
                      index: result.ruleIndex,
                    };
                    if (result.answer === "refused" || result.answer === "unmanaged") return { action: "deny", reason: result.matched ? "over-cap" : "no-rule" };
                  },
                }),
              } : caseApproval),
              onClientDenial: rememberClientDenial,
              // The plugin executor an emulated turn wraps its tools with:
              // a server's OpenAI form reaches the composer card, and an App
              // result becomes an owned model App with its own context.
              ...(retainedExecutor ? { executor: retainedExecutor } : {}),
              // …and, for the same reason, no proxy to extract a SEP-2350
              // challenge either. Publish straight into the turn's step-up
              // intake so a hosted-OAuth server pauses this turn instead of
              // reporting an ordinary tool failure to the model.
              onScopeStepUpChallenge: receiveScopeStepUpChallenge,
              projectSavedResult: isFormResume,
              onMrtrSuspended: apiForm.onMrtrSuspended,
              // The relay carries the MODEL-FACING projection of each result;
              // keep the raw one for the UI/trace/transcript so a Codex turn
              // shows what the server returned, like every other engine.
              onRawResult: ({ toolCallId, raw }) => {
                hostExecutedRawResults.set(toolCallId, raw);
              },
              onCallFields: ({ toolCallId, fields }) => hostExecutedCallFields.set(toolCallId, fields),
              // The host's own tool-CONSTRUCTION inputs. Everything the
              // emulated engine derives for `getToolsForAiSdk` lands here too,
              // via the same shared builder — this projection is the host's
              // MCP tool set for a Codex turn, so a policy that changes how a
              // tool is built has to reach it or it does not exist on this
              // delivery mode at all — `needsApproval` included, since the
              // turn's `toolApproval` map is derived from it below.
              toolOptions: {
                needsApproval: needsApprovalFor(
                  "setting",
                  requireToolApproval === true,
                ),
                modelVisibleMcpToolResults,
                includeAppOnly: respectToolVisibility === false,
                tasks,
                toolCallTimeoutForServer: options.toolCallTimeoutForServer,
              },
            })
          : { tools: {}, keyToServerId: {}, toolRegistry: new Map() };
      // The attribution map is whichever mode produced one; they are the same
      // shape and the same sanitize+dedup, so `parseToolName` is identical.
      let harnessKeyToServerId = nativeMcpDelivery
        ? keyToServerId
        : hostExecutedMcp.keyToServerId;
      const serverToolNames = (serverId: string): string[] =>
        Object.keys(mcpClientManager.getAllToolAnnotations(serverId));

      // 2b. Claim the harness session lane (multi-turn continuity). Done BEFORE
      // waking the box so a "turn already running" (409) doesn't provision it.
      // Continuity needs a chat owner (chatSessionId + auth + a supported
      // ownerType); eval/synthetic harness turns (streamSink "none", no
      // chatSessionId, or eval/sandbox sourceType) run fresh with no lane.
      // The turn's skills, read from the one source that speaks for it
      // (`harnessTurnSkills`), feed BOTH the box (the writer and the adapter's
      // `skills` param) and resume invalidation (a skill change must force a
      // fresh session). TRI-STATE: a turn that names no source leaves the set
      // unknown (`null`) and `skillsHash` undefined, so it is OMITTED from
      // claim/commit and the backend reuses the stored hash (no resume churn,
      // no empty-hash commit), and the box is left exactly as it is.
      const turnSkills = harnessTurnSkillsFromPlan(skillPlan, harnessAdapter.id);
      const skillsArePinned = turnSkills.mode === "pinned";
      const runtimeSkills = turnSkills.skills;
      const skillsHash = turnSkills.skillsHash;

      // MATERIALIZED PROJECT SECRETS, taken from the CALLER — never fetched
      // here, and the difference is load-bearing rather than a wiring detail.
      //
      // Delivering a value into the box and SCRUBBING it out of the transcript
      // are two uses of one list, and they have to come from one read. The
      // persist callback is built by the caller (`web-chat-turn` /
      // `chat-v2`), so only the caller can hand the scrubber to it — a turn
      // that fetched its own secrets here would put them in the box and then
      // persist them verbatim, which is strictly worse than delivering none.
      //
      // So a caller that has not wired secrets delivers none. Fail-closed and
      // visible: the env bag is empty and the runtime fingerprint omits the
      // dimension entirely, so those sessions keep resuming exactly as before.
      //
      // Brokered secrets are NOT here and never will be: their values reach the
      // box through E2B's egress proxy, outside this process entirely.
      if (harnessExecutionTarget) {
        await assertLocalSecretDelivery({
          bearer: await currentAuthorization(),
          projectId,
          environmentId,
          environmentUnresolvedReason,
        });
      }
      const runtimeSecrets = runtimeSecretsOverride ?? null;
      const secretEnv = runtimeSecrets
        ? toSecretEnv(runtimeSecrets)
        : undefined;

      // EXTERNAL-ACCOUNT CREDENTIAL. A harness that runs on a vendor account
      // (Cursor) runs on the ORGANIZATION's key, which never enters this
      // process or the box: the backend's egress injects it on the vendor's
      // hosts and the adapter gets a placeholder. Resolved HERE, before the
      // sandbox provider is built and before any box is reserved, so a turn
      // with no key stops before anything starts. A project secret of the same
      // name is kept out of the box's session env bag either way.
      //
      // A NON-MEMBER PARTICIPANT never runs an external-account harness. Its
      // credential is the organization's vendor key; egress keeps the
      // raw value out of the box, but the box's agent still holds a shell and the
      // egress proxy injects the key on the vendor's host, so a participant can
      // have the CLI exchange it for a reusable vendor token (Cursor:
      // `/auth/exchange_user_api_key`) and read it back. That crosses the
      // project-to-guest boundary. Refused here, before any credential is
      // planned or anything is provisioned, with copy that names neither the
      // credential nor the project's settings.
      if (
        harnessAdapter.modelAccess === "external-account" &&
        scenarioParticipant
      ) {
        throw new Error(
          `${harnessAdapter.displayName} isn't available to participants of this study. ` +
            "Ask the study owner to choose a different agent.",
        );
      }
      // A runtime never runs on a surface it declares it does not run on (Cursor
      // in User Testing), whoever reached the turn. The callers' pre-turn
      // checks refuse first; `direct` turns are checked by their routes.
      const sourceSurface = harnessSurfaceOfSource(sourceType);
      const surfaceRefusal =
        sourceSurface && harnessSurfaceRefusal(harnessAdapter.id, sourceSurface);
      if (surfaceRefusal) throw new Error(surfaceRefusal);
      const externalAccountCredentialNames =
        harnessAdapter.modelAccess === "external-account"
          ? harnessAdapter.externalAccountCredentialEnv
          : undefined;
      // The same check the Playground routes run before they boot a box (a
      // refused credential must provision nothing); it THROWS rather than
      // starting the CLI with no usable key.
      const externalAccountAuth = (
        await resolveOrgKeyCredentialPlan({
          harness: harnessAdapter,
          modelId,
          bearer: await currentAuthorization(),
          projectId,
          ...(abortSignal ? { signal: abortSignal } : {}),
        })
      )?.auth;
      // What the BOX's session env carries: everything the project materialized
      // MINUS the credential names the adapter authenticates with. An empty
      // result is treated exactly like "no secrets" below.
      const sessionSecretEnv = externalAccountCredentialNames
        ? Object.fromEntries(
            Object.entries(secretEnv ?? {}).filter(
              ([name]) => !externalAccountCredentialNames.includes(name),
            ),
          )
        : secretEnv;
      // What the box gets, by the runtime's own rules (`planBoxSkills`). A
      // runtime that takes no skills gets none, and its turn still clears
      // MCPJam's skill folders from what it reads. An unknown set gets no plan,
      // which leaves the box as it is.
      const boxSkills = !harnessAdapter.supportsSkills
        ? planBoxSkills(harnessAdapter.skills, [])
        : runtimeSkills && planBoxSkills(harnessAdapter.skills, runtimeSkills);

      // Local attended turns always keep the runtime's ask mode. Off answers
      // native requests in MCPJam, so toggle changes preserve the fingerprint
      // and any waiting approval. Unattended profiles and hosted modes retain
      // their existing mapping.
      const localScope = sourceType === "eval" || sourceType === "swarm" || sourceType === "event" ? "unattended" : "attended";
      const localPermissionMode =
        harnessExecutionTarget != null
          ? localPermissionModeFor(
              harnessAdapter.id,
              harnessExecutionTarget.permissionProfile,
              harnessExecutionTarget.kind,
              localScope,
            )
          : null;
      // D2: an unattended local Codex turn is `allow-all` (nobody is there to
      // approve) INSIDE Codex's own command sandbox, with an explicit policy —
      // never `danger-full-access` on a user's machine. Same manifest, same
      // pre-flight position as the mode above; preparation then refuses any
      // target that sandbox was not measured on.
      const localSandboxPolicy =
        harnessExecutionTarget != null
          ? localSandboxPolicyFor(
              harnessAdapter.id,
              harnessExecutionTarget.permissionProfile,
              harnessExecutionTarget.kind,
              localScope,
            )
          : null;
      if (localSandboxPolicy !== null && !harnessAdapter.acceptsSandboxPolicy) {
        throw new Error(
          `${harnessAdapter.displayName} cannot apply a command sandbox on this ` +
            `transport, so it cannot run unattended on this machine.`,
        );
      }
      // MCP-server skills through MCPJam's skill tools, and the gate that holds
      // the runtime's commands while one is in use.
      const serverSkills = await harnessServerSkills(harnessAdapter, {
        live: turnSkills.live,
        capturedServerSkills: skillPlan?.set.serverSkills ?? [],
        manager: mcpClientManager,
        serverIds: selectedServers ?? [],
        messages,
        signal: abortSignal,
      });
      // The servers' instructions, where MCPJam's MCP client serves the tools.
      const serverInstructions = harnessServerInstructions(
        turnMcpPlan?.delivery,
        options.serverInstructions,
      );
      const instructions =
        `${[systemPrompt, serverInstructions].filter(Boolean).join("\n\n")}${serverSkills?.promptSection ?? ""}` ||
        undefined;
      const permissionMode: HarnessV1PermissionMode =
        harnessExecutionTarget != null
          ? // A host asking for approval narrows further: `allow-reads` is the
            // only mode under which tool calls pause. An unresolvable profile
            // falls to the NARROWEST mode rather than the adapter's default —
            // the turn is refused moments later in preparation, and until then
            // it must not be the widest thing on the menu.
            (sourceType !== "eval" && sourceType !== "swarm") || requireToolApproval || serverSkills?.gated || localPermissionMode === null
            ? "allow-reads"
            : localPermissionMode
          : (requireToolApproval || (serverSkills?.gated && harnessAdapter.hostToolApprovalAtRuntime)) &&
              harnessAdapter.supportsNativeToolApproval
            ? harnessAdapter.approvalPermissionMode
            : serverSkills?.gated
              ? COMMAND_GATE_PERMISSION_MODE
              : harnessAdapter.defaultPermissionMode;
      // The command sandbox the runtime applies: the local unattended policy,
      // or, for a hosted turn that pauses for approval, one as wide as the box
      // (see `HOSTED_APPROVAL_SANDBOX_POLICY`) so an approved command can do
      // what the same command does with approval off.
      const commandSandboxPolicy =
        localSandboxPolicy ??
        (harnessExecutionTarget == null &&
        harnessAdapter.acceptsSandboxPolicy &&
        permissionMode !== "allow-all"
          ? HOSTED_APPROVAL_SANDBOX_POLICY
          : null);

      const sessionConfiguration = {
        harnessId: harnessAdapter.id,
        requireNativeToolDiscovery: options.requireNativeToolDiscovery,
        forwardingConfigurationVersion: forwardingRuntime?.configurationVersion,
        ...(nativeMcpDelivery && harnessMcpProxy?.plane === "web-authorized"
          ? {
              connectionProfile: harnessConnectionFingerprint(
                mcpClientManager,
                selectedServers ?? [],
                modelVisibleMcpToolResults,
              ),
            }
          : {}),
        ...(useNativeForwarding ? {
          nativeForwarding: enhancedApps ? "bridge-v1" : "v2",
        } : {}),
        modelId,
        selectedServers: selectedServers ?? [],
        unavailableServerIds: options.unavailableServerIds,
        permissionMode,
        serverSkillCatalog: serverSkills?.promptSection,
        ...(serverInstructions ? { serverInstructions } : {}),
        // INS-7: fold the plugin runtime in, so a version upgrade / bundle
        // change forks the session instead of resuming onto a sandbox that
        // still holds the previously delivered plugin material.
        ...(effectiveCapabilities
          ? { pluginVersions: effectiveCapabilities.pluginVersions }
          : {}),
        // ROTATION FORKS THE SESSION. A resumed harness session reattaches to a
        // bridge process that already holds its environment — the exact failure
        // the `ANTHROPIC_BASE_URL` compat bump above was minted for — so a
        // rotated value delivered without forking would land everywhere except
        // the conversation the user is sitting in.
        //
        // A caller that delivered no secrets omits the dimension rather than
        // sending `""`: omitting leaves the fingerprint exactly where it was
        // and the session resumes, while an empty value would read as "the
        // secrets were removed" and cold-start the conversation.
        //
        // A caller that could not FIND OUT is the third case, and it must not
        // be treated as either. Resuming would reattach to a bridge that may
        // still hold previously delivered values — which this turn cannot
        // enumerate, and therefore cannot scrub out of the transcript. A
        // sentinel forks instead: the fresh bridge holds nothing, so there is
        // nothing left to leak. It is a CONSTANT on purpose — two consecutive
        // failed turns share it and resume onto each other, which is right,
        // because neither delivered anything either.
        ...(secretsUnavailable
          ? { secretsHash: "unavailable" }
          : runtimeSecrets !== null
          ? { secretsHash: deliveredSecretsFingerprint(runtimeSecrets) }
          : {}),
        // Two Codex transports share this harness id and are not
        // resume-compatible; see the field's note. Absent or `"exec"` hashes
        // exactly as before, so no existing session forks on deploy.
        ...(harnessAdapter.transport
          ? { transport: harnessAdapter.transport }
          : {}),
        // WHERE, and on exactly what. A hosted turn omits this entirely and
        // keeps hashing as it always did.
        ...(harnessExecutionTarget
          ? {
              localTarget: {
                runtimeId: harnessExecutionTarget.runtimeId,
                workspaceGrantId: harnessExecutionTarget.workspaceGrantId,
                policyVersion: harnessExecutionTarget.policyVersion,
                permissionProfile: harnessExecutionTarget.permissionProfile,
              },
            }
          : {}),
        ...(commandSandboxPolicy !== null
          ? { commandSandbox: sandboxPolicyFingerprint(commandSandboxPolicy) }
          : {}),
        ...org.fingerprint(),
      } satisfies Parameters<typeof harnessRuntimeFingerprint>[0];
      const approvalConfiguration = harnessRuntimeFingerprint(sessionConfiguration);
      const runtimeFingerprint = warmAgentPilot
        ? warmHarnessRuntimeFingerprint(sessionConfiguration)
        : approvalConfiguration;
      const evalOwner = evalHarnessOwnerForTurn(
        evalContinuitySourceType,
        options,
        harnessAdapter.id,
        modelId,
      );
      const ownerType: HarnessOwnerRef["ownerType"] | undefined =
        sourceType === "scenario"
          ? "scenario-chat"
          : sourceType === "swarm"
          ? "swarm-chat"
            : sourceType === "eval"
              ? evalOwner?.ownerType
              : sourceType === "sandbox" || sourceType === "event"
          ? undefined
          : "direct-chat";
      // FAIL CLOSED on incomplete swarm continuity identity. The `swarm-chat`
      // lane is keyed on (journeyRunId, hostId, chatSessionId); if the swarm
      // runner reached a harness turn without ALL of them, silently skipping
      // continuity would run a fresh un-keyed session — losing multi-turn
      // resume AND emitting a transcript whose harness sidecar can't be
      // attributed to its run. That's a runner wiring bug; surface it.
      if (
        ownerType === "swarm-chat" &&
        !(journeyRunId && hostId && chatSessionId)
      ) {
        throw new Error(
          "Swarm harness turn is missing continuity identity " +
            "(journeyRunId, hostId, and chatSessionId are all required for " +
            "the swarm-chat owner lane)",
        );
      }
      let continuity:
        | {
            owner: HarnessOwnerRef;
            leaseId: string;
            laneId?: string;
            stateVersion: number;
            state: {
              harnessSessionId: string;
              resumeState: unknown;
              computerId: string;
              awaitingApproval?: boolean;
            } | null;
            /** This chat had a committed session under a different runtime
             *  fingerprint (model, servers, skills, permission mode,
             *  transport…), so this turn starts fresh. */
            runtimeChanged: boolean;
          }
        | undefined;
      let settledScopeHandoff = false;
      let decided: DecidedCall[] | undefined;
      assertEvalHarnessClaimIdentity({
        sourceType: evalContinuitySourceType,
        evalIterationId,
        projectId,
        authHeader,
        owner: evalOwner,
      });
      const hasOwnerIdentity =
        ownerType === "eval-case" ? !!evalOwner : !!chatSessionId;
      if (
        hasOwnerIdentity &&
        (ownerType === "eval-case" || !!harnessRequestId) &&
        projectId &&
        authHeader &&
        ownerType &&
        (ownerType !== "scenario-chat" || scenarioId) &&
        // swarm-chat completeness is enforced (throw) above, so reaching here
        // with ownerType === "swarm-chat" implies all three key dimensions.
        (ownerType !== "swarm-chat" || (journeyRunId && hostId))
      ) {
        const owner: HarnessOwnerRef = evalOwner ?? {
          projectId,
          // Lane key dimension: a Codex turn and a Claude Code turn for the same
          // chat occupy SEPARATE lanes, so neither can resume the other's
          // sidecar. The backend keys (projectId, harnessId, ownerType, ownerKey).
          harnessId: harnessAdapter.id,
          ownerType,
          ...(ownerType === "eval-case"
            ? { evalIterationId: evalIterationId!, modelId }
            : { chatSessionId: chatSessionId! }),
          ...(scenarioId ? { scenarioId } : {}),
          // Swarm continuity lane — the run + pinned host key the owner so a
          // multi-turn swarm harness session resumes ONLY its own sidecar.
          ...(ownerType === "swarm-chat" && journeyRunId
            ? { journeyRunId }
            : {}),
          ...(ownerType === "swarm-chat" && hostId ? { hostId } : {}),
          // Phase 3: route owner resolution through resolveExecutionAccess so a
          // host-funded swarm guest can claim/resume their OWN lane.
          ...(executionScope ? { executionScope } : {}),
        };
        const leaseId = crypto.randomUUID();
        // Only this local Inspector keeps the preimage, independently of the
        // lease ID. Send it solely after a confirmed save and settled cleanup.
        const localStoppedProof =
          !HOSTED_MODE && harnessExecutionTarget && interruptedRequestId &&
          (!executionScope || (executionScope.kind === "project" && executionScope.projectId === projectId))
            ? randomBytes(32).toString("hex")
            : undefined;
        // A runtime that binds approvals renumbers them per process: a decision names its call too.
        decided =
          isApprovalResume &&
          (forwardingRuntime?.boundApprovals || options.harnessApiApproval)
            ? decidedCalls(messages, approvalContinuations)
            : undefined;
        const claim = await claimHarnessSessionState({
          owner,
          requestId: harnessRequestId ?? options.harnessStartupRequestId,
          ...(warmAgentPilot || isApprovalResume
            ? {
                approvalIds: approvalContinuations.map(
                  ({ approvalId }) => approvalId,
                ),
              }
            : {}),
          ...(decided ? { approvalCalls: decided } : {}),
          ...apiFormClaim(options.harnessApiInputResume),
          ...(options.harnessApiApproval?.resuming ? {apiResume: {
            turnId: options.harnessApiApproval.turnId, executionOwnerToken: options.harnessApiApproval.executionOwnerToken,
            decisions: (decided ?? []).map(call => ({...call, approved: approvalContinuations.find(c => c.approvalId === call.approvalId)?.approved === true})),
          }} : {}),
          runtimeFingerprint,
          ...(skillsHash !== undefined ? { skillsHash } : {}),
          leaseId,
          ...(localStoppedProof ? { localStoppedProofHash: createHash("sha256").update(localStoppedProof).digest("hex") } : {}),
          leasedBy: `${HARNESS_INSTANCE_ID}:${turnId}`,
          leaseTtlMs: HARNESS_LEASE_TTL_MS,
          bearer: await currentAuthorization(),
          ...(abortSignal ? { signal: abortSignal } : {}),
        });
        if (!claim.ok) {
          if (interruptedRequestId && claim.status === 409 && claim.error === "harness_turn_cancelled") {
            aborted = true;
            return;
          }
          // FAIL CLOSED for owned lanes. Never silently start a fresh,
          // non-persisted harness session when continuity can't be guaranteed —
          // that would mislead the user into thinking they're in a continuous
          // conversation.
          // The lane fence refuses a decision that names no paused call: a late decision.
          if (claim.status === 409)
            throw new Error(
              decided && claim.error === "harness_approval_pending"
                ? APPROVAL_UNAVAILABLE
                : sessionClaimConflictMessage(claim.error),
            );
          logger.warn("[harness] session-state claim failed; failing closed", {
            status: claim.status,
            error: claim.error,
          });
          throw new Error(
            `Couldn't start a ${harnessAdapter.displayName} session — the ` +
              "continuity service is unavailable right now. Please try again in " +
              "a moment.",
          );
        } else {
          supportsScopeStepUpHandoff = owner.ownerType === "direct-chat" && claim.supportsScopeStepUpHandoff === true &&
            (!executionScope || (executionScope.kind === "project" && executionScope.projectId === owner.projectId));
          settledScopeHandoff = Boolean(supportsScopeStepUpHandoff && claim.state === null && claim.scopeStepUpHandoff);
          continuity = {
            owner,
            leaseId,
            stateVersion: claim.stateVersion,
            laneId: claim.laneId,
            // A runtime-fingerprint change (model / server set / SKILLS) MUST
            // yield no resumable state, so the adapter re-writes skills on a
            // fresh start (it skips writes on resume). Enforce here rather than
            // trusting the endpoint to null `state` on mismatch.
            state: org.claimed(claim.fingerprintChanged ? null : claim.state),
            // `stateVersion` only moves on a commit, so > 0 means there was a
            // session to lose, not just a lane a failed first turn created.
            runtimeChanged: claim.fingerprintChanged && claim.stateVersion > 0,
          };
          if (HOSTED_MODE && claim.laneId && owner.ownerType === "direct-chat") {
            claimedHostedLease = { laneId: claim.laneId, leaseId };
          }
          const requestId = harnessRequestId ?? options.harnessStartupRequestId;
          if (requestId) {
            markClaimedTurnUnknown = () => retryUnknownResultMarker(async () =>
              markHarnessTurnResultUnknown({
                owner,
                leaseId,
                requestId,
                bearer: await cleanupAuthorization(),
                signal: AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS),
              }),
            );
            if (localStoppedProof) {
              settleLocalStoppedLease = (bearer, sessionDocId) => settleStoppedHarnessLease({
                owner, leaseId, requestId, bearer, sessionDocId, proof: localStoppedProof,
                signal: AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS),
              });
            }
          }
          // Bounded: every caller of this is on the terminal path, and a
          // stalled release would hold the turn open exactly like the broker
          // revoke did. A missed release is recovered by the lane's lease TTL.
          releaseHarnessLease = () =>
            cleanupAuthorization()
              .then((bearer) =>
                releaseHarnessSessionState({
              owner,
              leaseId,
              bearer,
              signal: AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS),
                }),
              )
              .catch((error) => {
                logger.warn("[harness] lease cleanup deferred to expiry", {
                  error,
            });
              });
          assertEvalResumeCheckpoint(
            ownerType === "eval-case" && evalRequireResume === true,
            continuity.state,
          );
          if (warmAgentPilot && !claim.supportsApprovalFence) {
            throw new Error(
              "The server cannot protect pending approvals for this pilot. Disable warm-agent reuse and try again.",
            );
          }
          if (
            warmAgentPilot &&
            claim.state?.awaitingApproval &&
            !isApprovalResume
          ) {
            throw new Error(
              "Answer the pending tool approval before sending another message, or start a new chat.",
            );
          }
        }
      }
      // Bound from the server's saved continuation, and only for the paused calls the decisions name.
      const pausedCalls = decided && pausedCallsForDecisions(continuity?.state?.resumeState, decided, approvalContinuations);
      // The tokens a turn keeps when its lane's session grant cannot reach the
      // proxy: bound to the lane lease for a warm agent, which outlives the
      // turn, and per turn otherwise.
      const perTurnProxyConfig = async () => {
        if (!warmAgentPilot && !options.harnessApiApproval) return buildNativeProxyConfig();
        if (!continuity?.laneId) throw new Error("The chat session is unavailable. Send your message again.");
        return buildNativeProxyConfig({ laneId: continuity.laneId, leaseId: continuity.leaseId });
      };
      // Session envelopes need the session grant egress injects on the public
      // origin: beside the box's model lease, or on a grant of its own for an
      // external-account runtime (`session-grant.ts`).
      let sessionGrantOrigin: string | undefined;
      const publicBaseUrl = harnessMcpProxy?.plane === "web-authorized" && harnessMcpProxy.mode === "direct"
        ? harnessMcpProxy.publicBaseUrl : undefined;
      // A forwarded chat turn's servers take the lane's session envelopes on
      // the same terms (`forwardThrough`). Cursor CLI's forwarding grant
      // carries its session grant already.
      if (useNativeForwarding && !harnessExecutionTarget && !evalIterationId && continuity?.laneId && publicBaseUrl &&
        !harnessAdapter.fingerprintsMcpConfig)
        sessionGrantOrigin = new URL(publicBaseUrl).origin;
      // A brokered turn mints its MCP configuration while its broker starts:
      // nothing reads it before the broker returns, where it is taken
      // (`settleMcpConfig`) and a failed mint throws. The session grant is
      // asked for whenever servers are selected, the one input the broker
      // needs from the configuration. External-account turns mint first.
      let earlyMcpConfig: EarlyStart<Awaited<ReturnType<typeof perTurnProxyConfig>>> | undefined;
      if (deferSessionConfig && !externalAccountAuth) {
        const lane = continuity?.laneId && publicBaseUrl ? continuity : undefined;
        if (fingerprintedEvalSessionConfig && !lane) {
          throw new Error("The Eval session is unavailable. Send the run again.");
        }
        if (lane && publicBaseUrl && (selectedServers?.length ?? 0) > 0) sessionGrantOrigin = new URL(publicBaseUrl).origin;
        earlyMcpConfig = startEarly(() => lane
          ? buildNativeProxyConfig(undefined, { owner: lane.owner, leaseId: lane.leaseId, turnId })
          : perTurnProxyConfig());
      } else if (deferSessionConfig) {
        if (fingerprintedEvalSessionConfig && (!continuity?.laneId || !publicBaseUrl)) {
          throw new Error("The Eval session is unavailable. Send the run again.");
        }
        if (continuity?.laneId && publicBaseUrl) {
          const sessionConfig = await buildNativeProxyConfig(undefined, { owner: continuity.owner, leaseId: continuity.leaseId, turnId });
          ({ mcpJson, keyToServerId } = sessionConfig);
          if (sessionConfig.harnessEvidence) onHarnessEvidenceDecision?.({ ...sessionConfig.harnessEvidence, turnId });
          if (Object.keys(mcpJson.mcpServers).length > 0) sessionGrantOrigin = new URL(publicBaseUrl).origin;
        } else ({ mcpJson, keyToServerId } = await perTurnProxyConfig());
        harnessKeyToServerId = keyToServerId;
      }
      const settleMcpConfig = async () => {
        if (!earlyMcpConfig) return;
        const started = earlyMcpConfig;
        earlyMcpConfig = undefined;
        ({ mcpJson, keyToServerId } = await takeEarly(started));
        harnessKeyToServerId = keyToServerId;
      };
      const sessionGrantMissed = (grantOrigin: string | undefined) => {
        // A Cursor Eval on the direct proxy needs the same audience on every
        // prompt. Falling back here would checkpoint a turn on rotating MCP
        // credentials, which the next prompt could not resume.
        if (fingerprintedEvalSessionConfig) {
          throw new HarnessInfraSetupError(
            "The Cursor Eval could not connect to this Inspector URL. Ask your deployment administrator to match the backend app URL to the public Inspector URL, then rerun the Eval.",
            {
              source: "platform_setup",
              code: "eval_cursor_session_grant_origin_mismatch",
              httpStatus: 503,
            },
          );
        }
        if (options.harnessApiApproval)
          throw new HarnessInfraSetupError("The backend session grant must match the public Inspector origin before this API turn can request approval.", {
            source: "platform_setup", code: "harness_session_grant_unavailable", httpStatus: 503,
          });
        logger.warn("[harness] session grant origin differs from the MCP proxy; using per-turn tokens", {
          proxyOrigin: sessionGrantOrigin, grantOrigin: grantOrigin ?? null,
        });
        sessionGrantOrigin = undefined;
      };
      // A paused process keeps the MCP configuration it started with: it
      // stays on the lane's session envelopes only when it started on them
      // and this turn's grant reaches the same proxy.
      const sessionStable = () => sessionGrantOrigin !== undefined &&
        startedOnSessionEnvelopes(continuity?.state?.resumeState);
      const pausedState = <T,>(state: T): T => sessionGrantOrigin !== undefined ? stampSessionEnvelopes(state) : state;
      tClaim = turnEvent.claimed(continuity?.stateVersion ?? 0);

      // 3. Get the box this turn runs on. TWO paths, and the choice is made by
      //    the CALLER, never inferred here:
      //
      //    EPHEMERAL (`harnessSandboxBinding`, B-isolation phase 6) — the caller
      //    already provisioned a per-attempt disposable box and hands it over.
      //    Nothing is reserved, nothing is woken: the box exists, is live, and
      //    belongs to this session alone. A swarm session takes this path.
      //
      //    PERSONAL (no binding) — reserve and wake the acting user's project
      //    computer, exactly as playground/chat/evals always have.
      //
      //    The binding arrives OUT OF BAND, on the handler options, mirroring
      //    `ctx.sandboxBinding` on the bash path: it is only settable by an
      //    in-process caller that just provisioned. It is deliberately NOT part
      //    of any host config or run snapshot, so nothing parsed off the wire
      //    can point a harness at a box it does not own.
      //
      //    `box` is the CONTROL-PLANE identity the broker leases against and the
      //    continuity lane keys its resume on; `sandboxId` is the vendor id the
      //    runtime connects to. On the personal path the first is a
      //    `projectComputers` id, on the ephemeral path an `evalSandboxes` row
      //    id — distinct id spaces, so a resumed lane can never mistake one for
      //    the other.
      // 3-LOCAL. The user's own machine, which takes NONE of the cloud path
      // below: no box to reserve, none to wake, no egress transform to install,
      // and a lease bound to an installation rather than a computer.
      //
      // Prepared in one call (`prepareLocalHarnessTurn`) rather than as a
      // conditional inside each cloud step, because every one of those steps
      // has a local answer that is not "the same thing with a flag" — and
      // interleaving them would leave neither path legible.
      //
      // A refusal here is FINAL. It is not degraded to a hosted turn: silently
      // relocating work the user deliberately scoped to their machine is the
      // dishonesty this design exists to remove, so the message says what
      // failed and the caller decides.
      // Local providers identify their sandbox by the harness session id. Resolve
      // continuity BEFORE preparation so the gateway, supervisor and SDK all
      // refer to the same session, including approval continuations.
      const localComputerId = harnessExecutionTarget
        ? `${harnessExecutionTarget.machineId}:${harnessExecutionTarget.runtimeId}`
        : undefined;
      let localEligibility = localComputerId
        ? getHarnessResumeEligibility({
            state: continuity?.state ?? null,
            computerId: localComputerId,
            sandboxId: continuity?.state?.harnessSessionId ?? "",
          })
        : undefined;
      if (
        harnessExecutionTarget &&
        isApprovalResume &&
        !(localEligibility?.resume && continuity?.state?.awaitingApproval)
      ) {
        throw new Error(
          "The session for this approval is no longer available; the pending action will not run. Start a new turn.",
        );
      }
      let localSessionId = harnessExecutionTarget
        ? localEligibility?.resume
          ? continuity!.state!.harnessSessionId
          : harnessExecutionTarget.localSessionId ?? `local-${crypto.randomUUID()}`
        : undefined;
      let localPrepared: PreparedLocalHarnessTurn | null = null;
      let keptRuntime: KeptRuntimeTurn | undefined;
      if (harnessExecutionTarget) {
        // Its own run id rather than the cloud path's `turnRunId`, which is
        // minted further down for the broker's revoke key. The local lease is
        // revoked by THIS id, and the two paths never both hold one.
        const localRunId = crypto.randomUUID();
        // A decision for an approval a LIVE local runtime is parked on is
        // delivered to that runtime, never replayed into a new one: bind it to
        // the process generation recorded with the suspended turn.
        let approvalContinuation:
          | { generation: string; approvalIds: string[] }
          | undefined;
        if (harnessAdapter.liveApprovalRuntime && isApprovalResume) {
          const generation = bridgeGenerationOf(continuity?.state?.resumeState);
          if (!generation) {
            throw new Error(
              "The local session for this approval is no longer available. Start a new turn.",
            );
          }
          approvalContinuation = {
            generation,
            approvalIds: approvalContinuations.map((continuation) =>
              String(continuation.approvalId),
            ),
          };
        }
        // Adopt the runtime the lane's last turn kept, and keep this one.
        keptRuntime = keptLocalRuntimeTurn({
          harnessId: harnessAdapter.id, ownerType: continuity?.owner.ownerType, isApprovalResume, continuity,
          configuration: { runtime: approvalConfiguration, reasoningEffort: turnReasoningEffort, skillsHash, systemPrompt, requireToolApproval, env: sessionSecretEnv },
        });
        const preparation = await org.prepareLocal({
          target: harnessExecutionTarget,
          scope: localScope,
          harnessId: harnessAdapter.id,
          modelId,
          runId: localRunId,
          evalIterationId, journeyRunId, hostId,
          targetId: harnessExecutionTarget.targetId,
          sessionIdx: harnessExecutionTarget.sessionIdx,
          actor: {
            isGuest: false,
            isScenarioSession: Boolean(scenarioId),
            isJourneySession: Boolean(journeyRunId),
            ...(executionScope?.kind === "swarm"
              ? { executionScopeKind: "swarm" as const }
              : {}),
          },
          projectId,
          bearer: await currentAuthorization(),
          getCleanupAuthorization: cleanupAuthorization,
          requireToolApproval,
          holdNativeCommands: serverSkills?.gated,
          ...(approvalContinuation ? { approvalContinuation } : {}),
          ...(keptRuntime ? { keptRuntime } : {}),
          onKeptRuntime: turnEvent.keptRuntime,
          scopedEnv: sessionSecretEnv,
          onSecretEnvDelivered,
          ...(turnReasoningEffort !== undefined
            ? { reasoningEffort: turnReasoningEffort }
            : {}),
          ...(abortSignal ? { signal: abortSignal } : {}),
        }, {
          sessionId: localSessionId!,
          eligibility: localEligibility,
          continuity,
          isApprovalResume,
        });
        localEligibility = preparation.eligibility;
        localSessionId = preparation.sessionId;
        localPrepared = preparation.prepared;
        if (claudeCapture) localPrepared.observeClaude?.(claudeCapture.observeLocal);
        // A failed or stopped turn must not erase an already saved conversation.
        retainLocalState = Boolean(localEligibility?.resume && localPrepared.sessionStateExists);
        localTeardown = preparation.prepared.teardown;
        discardLocalState = preparation.prepared.discardState;
        localUnpark = preparation.prepared.unpark;
        if (nativeMcpDelivery && (selectedServers?.length ?? 0) > 0) {
          localMcpPlane = await localPrepared.bindMcpPlane({
            manager: mcpClientManager, serverIds: selectedServers ?? [], turnId,
            toolPolicy: harnessToolPolicy, evidence: localEvidence?.evidence, failureReporter,
            toolCallTimeoutForServer: options.toolCallTimeoutForServer,
            caseApproval: caseApproval && (async (call) => {
              if (!caseApproval.applies(call.serverId, call.toolName)) return;
              if (call.invocationId === null) return "refused";
              const answer = await caseApproval.decide({
                ...call,
                invocationId: caseToolInvocationId({ ...call, invocationId: call.invocationId, turnId, tool: call.toolName }),
                signal: effectiveAbortSignal,
              });
              return answer === "approved" ? undefined : answer;
            }),
          });
          ({ mcpJson, keyToServerId } = await buildNativeProxyConfig());
          harnessKeyToServerId = keyToServerId;
        }
        // The mode the agent was already built around, against the mode the
        // prepared plan actually launched under. They come from the same
        // manifest mapping and should be identical; if they ever are not, the
        // agent is enforcing something other than what the user consented to
        // and the only safe answer is to stop. Cheap, and it is the assertion
        // that keeps the split between "resolved early for the fingerprint"
        // and "resolved during preparation" honest.
        if (localPrepared.permissionMode !== permissionMode) {
          throw new Error(
            `Can't run this turn on your machine: the consented permission ` +
              `profile resolves to ${localPrepared.permissionMode} but the ` +
              `agent was configured for ${permissionMode}.`,
          );
        }
      }

      let box: HarnessBrokerBox | null = null;
      let sandboxId: string | null = null;
      if (localPrepared !== null) {
        // No box exists. Both stay null, and every cloud step below is guarded
        // on that rather than on the option — so a future caller that sets the
        // target without going through the preparation cannot half-run the
        // cloud path.
      } else if (harnessSandboxBinding) {
        box = {
          kind: "sandbox",
          sandboxRowId: harnessSandboxBinding.sandboxRowId,
        };
        sandboxId = harnessSandboxBinding.sandboxId;
      } else {
        reportStartup("computer");
        const resolved = await resolveHarnessSandbox({
          bearer: await currentAuthorization(),
          projectId,
          ...(executionScope ? { executionScope } : {}),
          signal: abortSignal,
        }).catch((error: unknown) => {
          // TYPED at the producer: the control plane could not hand us a live
          // box (provision / wake / lookup). Our sandbox layer, never the
          // model's.
          if (error instanceof HarnessSandboxResolutionError) {
            throw new HarnessInfraSetupError(error.message, {
              source: "sandbox_setup",
              code: "harness_sandbox_unavailable",
              httpStatus: error.status,
            });
          }
          throw error;
        });
        box = {
          kind: "computer",
          computerId: String(resolved.computerId),
          projectId,
          ...(executionScope ? { executionScope } : {}),
        };
        sandboxId = resolved.sandboxId;
      }
      // The box's control-plane id as a plain string — what the resume
      // eligibility check compares and what the sidecar commit persists. Named
      // `computerId` because that is the field name on the persisted state and
      // in the session-state wire contract; broadening that contract to say
      // "box id" is a cross-repo rename with no behavioural gain, and the two
      // id spaces cannot collide.
      //
      // On the LOCAL path there is no box, so the continuity lane keys on the
      // installation and the runtime instead: `<machineId>:<runtimeId>`. That
      // is the right identity for the same reason a box id is on the cloud
      // path — it is what a resumed session must still be attached to — and it
      // cannot collide with either id space, both of which are Convex row ids
      // with no colon in them.
      const computerId =
        localPrepared !== null
          ? localComputerId!
          : box!.kind === "computer"
            ? box!.computerId
            : box!.sandboxRowId;
      // The id the CUMULATIVE-UPLOAD QUOTA is metered against — a real
      // `projectComputers` row, or nothing.
      //
      // Deliberately not `computerId` above. That one is a BOX identity and is
      // an `evalSandboxes` row id on the ephemeral path; handing it to
      // `/computers/upload/reserve` looks up a computer that does not exist,
      // and the non-413 branch there fails OPEN — so every write would skip
      // quota accounting silently while still paying for an on-box size sweep.
      // Omitting it is also the RIGHT answer, not just the safe one: the quota
      // bounds what accumulates on a persistent machine, and an ephemeral box
      // is deleted with its attempt. The per-turn `MATERIALIZE_BUDGET_BYTES`
      // still bounds the write either way.
      const uploadQuotaComputerId =
        box !== null && box.kind === "computer" ? box.computerId : undefined;
      tSandbox = turnEvent.mark("box");
      // A replaced box: fetch the saved session files now, alongside the cold
      // start, so they can be written before the CLI starts.
      const snapshotRestore = startSessionSnapshotRestore({
        hosted: localPrepared === null && !warmAgentPilot && !isApprovalResume,
        owner: continuity?.owner,
        state: continuity?.state,
        stateVersion: continuity?.stateVersion,
        computerId,
        sandboxId,
        getBearer: currentAuthorization,
        ...(abortSignal ? { abortSignal } : {}),
      });

      // Brokered turns acquire their exclusive box lease before any sandbox
      // bootstrap. External-account runtimes have no broker lease, so their
      // separate reservation must protect preparation and the full turn.
      const turnRunId = crypto.randomUUID();

      if (box !== null && externalAccountAuth) {
        await org.reserve({
          box: box!,
          harnessId: harnessAdapter.id,
          modelId,
          runId: turnRunId,
          bearer: await currentAuthorization(),
          ...(abortSignal ? { signal: abortSignal } : {}),
        });
        // From here until the lease is minted, ANY exit must hand the box back —
        // otherwise the next turn waits out the reservation's TTL for nothing.
        // Cleared once the broker start succeeds, because recording the lease
        // consumes the claim and the lease's own fence takes over.
        reservationHeld = true;
        releaseBoxReservation = async () => {
          await cleanupAuthorization().then((bearer) => releaseHarnessBoxReservation({
            box: box!,
            harnessId: harnessAdapter.id,
            modelId,
            runId: turnRunId,
            bearer,
            signal: AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS),
          })).catch((error) => {
            logger.warn("[harness] reservation cleanup deferred to expiry", { error });
          });
        };
        reservationHeartbeatTimer = setInterval(() => {
          if (!reservationHeld || reservationRenewalInFlight) return;
          reservationRenewalInFlight = true;
          void currentAuthorization().then((bearer) => renewHarnessBoxReservation({
            box: box!,
            harnessId: harnessAdapter.id,
            modelId,
            runId: turnRunId,
            bearer,
            signal: AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS),
          }))
            .then((renewed) => {
              if (!renewed.ok && reservationHeld) {
                logger.error(
                  "[harness] preparation reservation was lost; aborting the turn",
                );
                livenessAbort.abort(new Error("harness box reservation lost"));
              }
            })
            .catch((err) => {
              if (reservationHeld) {
                logger.error(
                  "[harness] preparation reservation renewal failed; aborting the turn",
                  err,
                );
                livenessAbort.abort(new Error("harness box reservation lost"));
              }
            })
            .finally(() => {
              reservationRenewalInFlight = false;
            });
        }, HARNESS_RESERVATION_HEARTBEAT_MS);
      }

      // Root the Shell at the host-configured working directory (COMP-16) — the
      // same `computer.workdir` the chat bash tool honors — confined under
      // /home/user, defaulting to the box home. The harness framework nests a
      // per-session `<workdir>/claude-code-<sessionId>` dir beneath it, so both
      // planes share one configured root even though the Shell gets its own
      // session subdir. An escaping value falls back to the default rather than
      // failing the turn (the UI + bash path already reject escapes loudly).
      // On the ephemeral path the workdir comes back WITH the box: the control
      // plane resolved it from the same pinned target spec when it reserved the
      // row, so it is the authoritative value for THIS box. Falling through to
      // `computerWorkdir` keeps the personal path identical. Both still go
      // through `resolveWorkingDirectory`, so neither can escape /home/user.
      const resolvedHarnessWorkdir = resolveWorkingDirectory(
        harnessSandboxBinding?.workdir ?? computerWorkdir,
      );
      const defaultWorkingDirectory =
        "error" in resolvedHarnessWorkdir
          ? HOME_ROOT
          : resolvedHarnessWorkdir.workdir ?? HOME_ROOT;
      // ONE provider for the turn: the streaming session below attaches to the
      // box through it. One provider per turn is still the right shape even
      // without a separate prewarm pass.
      // On the LOCAL path the provider was already built by
      // `prepareLocalHarnessTurn`: it supervises a real process tree on this
      // machine, so there is no sandbox id to attach to and nothing to
      // construct here. The cloud provider is built only when there is a box,
      // through the factory: E2B unless `HARNESS_SANDBOX_PROVIDER=docker`
      // (dev/CI only, refused in production).
      let connectionPreparedByBroker = false;
      const sandbox =
        localPrepared !== null
          ? localPrepared.sandbox
          : createHarnessSandboxProvider({
              harnessId: harnessAdapter.id,
              sandboxId: sandboxId!,
              connectionPreparedByBroker: () => connectionPreparedByBroker,
              // Not a lane's first turn alone: an earlier attempt that never
              // committed may have left its bridge on the same box.
              unusedBox: () => harnessSandboxBinding?.unused === true,
              defaultWorkingDirectory,
              proxyUrl: () => auth.ANTHROPIC_BASE_URL ?? auth.OPENAI_BASE_URL,
              // The materialized secrets, as a session-wide env bag on every `run`
              // and `spawn`. This is the whole of materialized delivery on the
              // harness path: the agent runs `stripe customers list`, and
              // `STRIPE_API_KEY` is simply in that process's environment.
              //
              // In `envs`, never in the command line — the rule `plugin-box.ts`
              // already states: argv is readable by every process in the box through
              // `/proc`, and it lands in shell history.
              ...(sessionSecretEnv && Object.keys(sessionSecretEnv).length > 0
                ? {
                    sessionEnv: sessionSecretEnv,
                    // Stamped when the env is MERGED INTO A COMMAND, not here.
                    //
                    // Constructing this provider only puts the values in a local
                    // object — nothing has reached E2B yet, and harness setup can
                    // still throw before any command runs (`startHarnessModelBroker`
                    // below is the usual one). Stamping at construction made
                    // `lastDeliveredAt` mean "a turn got this far", when the question
                    // it is read for, before deleting a credential believed dormant,
                    // is "did anything actually receive it".
                    ...(onSecretEnvDelivered
                      ? { onSessionEnvUsed: onSecretEnvDelivered }
                      : {}),
                  }
                : {}),
            });
      if (localPrepared === null) bakeObservedSandbox = sandbox;
      // A conversation's first turn (no commit on its lane yet) runs on the
      // box just provisioned for it, so a bake miss there says the template
      // new boxes boot is stale. Later turns' boxes may predate that template.
      if (harnessSandboxBinding && continuity?.stateVersion === 0 && continuity.owner.ownerType !== "eval-case") {
        watchNewBoxForStaleBake(sandbox, harnessAdapter.id);
      }

      // Brokered and external-account turns forward through one preparation;
      // they differ only in which backend call confirmed the owners. A chat
      // turn whose session grant reaches the forwarder gets its lane's session
      // envelopes, as a runtime that fingerprints its MCP config always does.
      const forwardThrough = async (
        confirmed:
          | Pick<Parameters<typeof prepareNativeForwarding>[0], "owners" | "origin">
          | undefined,
        expiresAt: number,
      ) => {
        const lane = harnessAdapter.fingerprintsMcpConfig === true || sessionGrantOrigin !== undefined
          ? continuity : undefined;
        if (!confirmed || !harnessMcpProxy || (harnessAdapter.fingerprintsMcpConfig && !lane?.laneId))
          throw new Error("Native forwarding was not confirmed.");
        nativeForwarding = await prepareNativeForwarding({ ...confirmed, expiresAt, turnId: turnRunId, promptIndex, strategy: harnessMcpProxy, authHeader, policies: harnessToolPolicy, writer,
          toolCallTimeoutForServer: options.toolCallTimeoutForServer,
          correlationKey: forwardingRuntime?.correlationKey, tasks, attributeToolCall: harnessAdapter.attributeToolCall,
          ...(lane ? { session: { owner: lane.owner, leaseId: lane.leaseId, turnId } } : {}),
          ...(lane && !harnessAdapter.fingerprintsMcpConfig
            ? { toolCatalog: (serverId: string) => toolCatalogVersion(mcpClientManager, serverId) }
            : {}),
          ...(enhancedApps
            ? {
                delivery: "bridge" as const,
                profiles: enhancedConnectionProfiles(
                  mcpClientManager,
                  selectedServers ?? [],
                  respectToolVisibility !== false,
                  modelVisibleMcpToolResults,
                  tasks?.mode === "expose",
                ),
              }
            : {}),
        });
        ({ mcpJson, keyToServerId } = nativeForwarding);
        harnessKeyToServerId = keyToServerId;
      };

      // 3b. BROKER delivery (the only credential path): the sandbox id is now
      // known, so have Convex mint the lease, keep the sandbox on its own
      // egress baseline, and install the lease into E2B's egress transform on
      // the model-proxy host — the inspector never sees the lease. Run the CLI
      // with dummy creds pointed at the returned proxy. Fail-fast on install
      // error (the box is awake but no real credential exists anywhere).
      // RECORD the run id before the POST: if the backend installs the E2B rule
      // but the response is lost or aborted, teardown can still revoke by this
      // id (the backend keys revoke on runId). From here on a lease may exist.
      let auth: HarnessAuth;
      if (localPrepared !== null) {
        // LOCAL: the lease was obtained in `prepareLocalHarnessTurn`, before
        // anything was spawned, and it is held by the loopback gateway rather
        // than by the child. What the child gets here is that gateway's URL and
        // a per-session capability that means nothing anywhere else.
        auth = localPrepared.auth;
        modelEndpoint = org.brokeredEndpoint;
      } else if (externalAccountAuth) {
        modelEndpoint = "byok_hosted";
        // EXTERNAL-ACCOUNT: no lease exists to mint, so this whole step is
        // skipped rather than made conditional inside it. `brokerRunId` stays
        // unset unless the turn installs a forwarding or session grant, so
        // teardown revokes only a grant that exists, never a lease that does not.
        //
        // The RESERVATION is deliberately NOT released here. On the brokered
        // path the lease consumes the claim and takes over the per-box fence;
        // with no lease there is nothing to take over, so the claim has to be
        // held by heartbeat for the whole turn — otherwise a second Cursor turn
        // could start bootstrapping the same box mid-run. `reservationHeld`
        // stays true and the turn's own teardown releases it.
        auth = externalAccountAuth;
        if (useNativeForwarding) {
          brokerRunId = turnRunId;
          const grant = await startHarnessForwardingGrant({ box: box!, harnessId: harnessAdapter.id, modelId, runId: turnRunId,
            nativeForwarding: nativeForwardingSelection({ manager: mcpClientManager, laneId: continuity?.laneId, hostId, serverIds: selectedServers ?? [], connections: accountGroups }),
            bearer: await currentAuthorization(), ...(abortSignal ? { signal: abortSignal } : {}) });
          if (!grant.ok) throw new HarnessInfraSetupError(grant.error, { source: "platform_setup", code: grant.code ?? "harness_forwarding_unavailable", httpStatus: grant.status });
          await forwardThrough(grant.forwarding, grant.expiresAt);
        } else if (sessionGrantOrigin && continuity?.laneId) {
          brokerRunId = turnRunId;
          const grant = await startHarnessSessionGrant({ box: box!, harnessId: harnessAdapter.id, modelId, runId: turnRunId,
            laneId: continuity.laneId, leaseId: continuity.leaseId, bearer: await currentAuthorization(), ...(abortSignal ? { signal: abortSignal } : {}) });
          if (!grant.ok) throw new HarnessInfraSetupError(grant.error, { source: "platform_setup", code: grant.code ?? "harness_session_grant_unavailable", httpStatus: grant.status });
          // Egress injects the grant on its origin only, so a proxy served from
          // another one (a preview or self-hosted deployment) never sees it.
          // That turn keeps per-turn tokens, as a relay does; teardown revokes
          // the grant it installed. Every other refusal above fails closed.
          if (grant.origin !== sessionGrantOrigin) {
            sessionGrantMissed(grant.origin);
            ({ mcpJson, keyToServerId } = await perTurnProxyConfig());
            harnessKeyToServerId = keyToServerId;
          }
        }
        if (harnessAdapter.id === "cursor") {
          if (box?.kind !== "sandbox") throw new Error("Cursor requires an owned hosted sandbox.");
          cursorLogin = cursorRuntimeLogin({ sandboxRowId: box.sandboxRowId, runId: turnRunId,
            modelId, authorization: currentAuthorization, signal: effectiveAbortSignal });
        }
      } else {
        reportStartup("authorization");
        brokerRunId = turnRunId;
        const broker = await org.start({
          ...(claudeCapture && options.claudeEvidence && harnessSandboxBinding
            ? { claudeCapture: claudeCapture.binding, claudeEvidence: options.claudeEvidence } : {}),
          ...(useNativeForwarding ? { nativeForwarding: nativeForwardingSelection({ manager: mcpClientManager, laneId: continuity?.laneId, hostId, serverIds: selectedServers ?? [], connections: accountGroups }) } : {}),
          ...(sessionGrantOrigin && continuity?.laneId
            ? { sessionGrant: { laneId: continuity.laneId, leaseId: continuity.leaseId } }
            : {}),
          // The project and the execution scope are fields of `box`'s COMPUTER
          // arm (set where `box` is built, above), so the ephemeral path has no
          // way to send either: the backend derives project + billing org from
          // the sandbox row's run.
          box: box!,
          harnessId: harnessAdapter.id,
          modelId,
          runId: brokerRunId,
          ...(turnReasoningEffort !== undefined
            ? { reasoningEffort: turnReasoningEffort }
            : {}),
          bearer: await currentAuthorization(),
          ...(abortSignal ? { signal: abortSignal } : {}),
        });
        if (broker.ok && broker.claudeCaptureHandle) {
          claudeCapture?.bindHosted(broker.claudeCaptureHandle, broker.runId);
        }
        await settleMcpConfig();
        if (!broker.ok) {
          // Throws propagate to the turn's outer catch; onFinishEngine frees the
          // claimed lane (sessionEstablished still false) and revokes the broker
          // lease (brokerRunId set) if the backend installed before a lost response.
          // Typed: lease installation is OUR platform layer, not the model.
          // The backend's own code rides along when it sent one (a billing
          // refusal, a box that is gone), so it is classified as what it is.
          // A scenario's non-member participant never sees the owner-facing
          // detail ("add credits", "Organization → Budget", "share link");
          // the code and status still classify the failure.
          const boxBusy = broker.status === 409 && broker.code === undefined;
          throw new HarnessInfraSetupError(
            scenarioParticipant && executionScope?.kind === "swarm"
              ? participantSafeStudyError(broker)
              : broker.error,
            {
              source: boxBusy ? "sandbox_setup" : "platform_setup",
              code: broker.code ?? (boxBusy ? "harness_box_reservation_failed" : "harness_broker_unavailable"),
              httpStatus: broker.status,
            },
          );
        }
        // The recorded lease owns the box until this turn's teardown.
        clearReservationHeartbeat();
        reservationHeld = false;
        // As for an external-account grant: a backend that installed none, or
        // injects it on another origin, leaves this turn on per-turn tokens.
        if (sessionGrantOrigin && broker.sessionGrantOrigin !== sessionGrantOrigin) {
          sessionGrantMissed(broker.sessionGrantOrigin);
          if (!useNativeForwarding) {
            ({ mcpJson, keyToServerId } = await perTurnProxyConfig());
            harnessKeyToServerId = keyToServerId;
          }
        }
        if (useNativeForwarding) await forwardThrough(broker.forwarding, broker.expiresAt);
        connectionPreparedByBroker = true;
        // A code-mode cell can yield back to Codex while a host tool still
        // awaits approval, after the parked turn's broker lease is revoked.
        const codexDurableApproval = harnessAdapter.id === "codex" &&
          (options.harnessApiApproval !== undefined ||
            (sourceType === "direct" && requireToolApproval === true && mcpPlan.delivery === "host-tools"));
        auth = buildBrokerDummyAuth(harnessAdapter.id, broker.proxyBaseUrl, warmAgentPilot || codexDurableApproval);
        if (codexDurableApproval) auth = { ...auth, MCPJAM_CODEX_DIRECT_HOST_TOOLS: "1" };
        if (harnessAdapter.id === "opencode" && options.harnessApiApproval !== undefined)
          auth = { ...auth, MCPJAM_OPENCODE_API_APPROVAL: "1" };
        modelEndpoint = org.brokeredEndpoint;
      }
      await settleMcpConfig();
      tBroker = turnEvent.mark("broker");

      continuity = org.continuityOnLeasedKey(continuity);
      if (!isMatchingApiFormContinuation(continuity?.state?.resumeState, options.harnessApiInputResume))
        assertHarnessPromptAllowed(continuity?.state, isApprovalResume);
      // 4. Assemble the harness over the host's E2B computer (the provider and
      // its working directory were resolved in step 3a, so the streaming session
      // uses the same one).
      // (permissionMode was computed above, before the runtime fingerprint.)

      // The adapter maps the host modelId to the harness's native model (for
      // Claude Code: the gateway `creator/model` id becomes a CLI-native alias
      // `sonnet|opus|haiku`; the raw gateway id makes the CLI do zero
      // inference). That model rides on `HarnessAgent` below, not on
      // `createHarness`: the AI SDK adapters removed their deprecated
      // construction-time `model` setting (harness 1.0.108), so a model handed
      // only to the adapter would silently run the runtime's default model.
      const nativeModel = org.nativeModel(harnessAdapter, modelId);

      // `createHarness` returns the HarnessAgent boundary type directly.
      //
      // Narrowed on the delivery MECHANISM rather than called through the
      // union: a `session-config` adapter's `createHarness` REQUIRES `mcpJson`
      // (its only channel for MCP config), and a `sandbox-files` one does not
      // take it at all. Writing the branch here is what makes "the servers
      // cannot be silently dropped at construction" a compile-time fact instead
      // of a convention.
      const elicitationServerIds = new Set(
        onHarnessElicitation && nativeForwarding
          ? (selectedServers ?? []).filter((id) => {
              const info = mcpClientManager.getInitializationInfo(id);
              return info?.protocolVersion === "2025-11-25" &&
                isNativeElicitationProfile(info.clientCapabilities, harnessAdapter.pinnedRuntimeVersion);
            })
          : [],
      );
      // Hosted boxes start the CLI without its non-essential traffic; a local
      // run keeps the person's own CLI settings.
      const nativeResumeId = requiredEvalNativeSessionId(
        evalContinuitySourceType === "eval" && evalRequireResume === true,
        harnessAdapter.id,
        continuity?.state,
      );
      const quietStartup = localPrepared === null;
      const caseApprovalTools = caseApproval && nativeMcpDelivery && quietStartup && !useNativeForwarding
        ? Object.fromEntries(Object.entries(harnessKeyToServerId).flatMap(([key, serverId]) => {
            const tools = caseApproval.toolNames(serverId);
            return tools.length > 0 ? [[key, tools] as const] : [];
          }))
        : undefined;
      const buildRuntime = (startupTimeoutMs?: number, sandboxHomeDir?: string) =>
        harnessAdapter.mcpDelivery === "harness" &&
        harnessAdapter.mcpNativeDelivery === "session-config"
          ? harnessAdapter.createHarness({
              ...(gate ? { waitForTools: true } : {}),
              startupTimeoutMs,
              sandboxHomeDir,
              warmAgent: warmAgentPilot,
              modelId,
              auth,
              mcpJson,
              permissionMode,
              ...(caseApprovalTools && Object.keys(caseApprovalTools).length > 0 ? { caseApprovalTools } : {}),
              ...(options.requireNativeToolDiscovery ? { requireNativeToolDiscovery: true } : {}),
              ...(nativeForwarding ? { forwardingMcpJson: mcpJson } : {}),
              elicitationHandler: elicitationServerIds.size > 0,
              ...(quietStartup ? { quietStartup: true } : {}),
              ...(turnReasoningEffort !== undefined
                ? { reasoningEffort: turnReasoningEffort }
                : {}),
              ...org.runtimeField(),
            })
          : harnessAdapter.createHarness({
              ...(gate ? { waitForTools: true } : {}),
              ...(harnessAdapter.id === "opencode" && sourceType === "eval"
                ? { openCodeEval: { resumeSessionId: nativeResumeId } } : {}),
              startupTimeoutMs,
              sandboxHomeDir,
              warmAgent: warmAgentPilot,
              modelId,
              auth,
              permissionMode,
              ...(options.requireNativeToolDiscovery ? { requireNativeToolDiscovery: true } : {}),
              ...(nativeForwarding ? { forwardingMcpJson: mcpJson } : {}),
              ...(quietStartup ? { quietStartup: true } : {}),
              ...(turnReasoningEffort !== undefined
                ? { reasoningEffort: turnReasoningEffort }
                : {}),
              ...org.runtimeField(),
              ...(commandSandboxPolicy !== null
                ? { sandboxPolicy: commandSandboxPolicy }
                : {}),
            });
      let harnessRuntime =
        warmAgentPilot && warmRetention !== undefined
          ? withWarmBridgeRuntime(
              (ms, home) =>
                withWarmBridgeBootstrap(
                  buildRuntime(ms, home),
                  warmBridgeWindowMs(warmRetention),
                ),
              JSON.stringify([runtimeFingerprint, skillsHash, instructions, auth]),
              warmRetention.idleMs,
              { retainUntil: warmRetention.retainUntil, onAttach: turnEvent.warmAttach },
            )
        : buildRuntime();
      if (gate || (elicitationServerIds.size > 0 && onHarnessElicitation)) {
        harnessRuntime = withHarnessElicitation(harnessRuntime, {
          keyToServerId: harnessKeyToServerId,
          allowedServerIds: elicitationServerIds,
          handle: onHarnessElicitation ?? (async () => ({ action: "cancel" })),
          inventory: gate && (async rows => {
            const prompt = await gate.accept(rows, harnessKeyToServerId, effectiveAbortSignal, !nativeMcpDelivery);
            modelInvoked = !!prompt;
            return prompt;
          }),
          signal: effectiveAbortSignal,
        });
      }
      approvalPolicyStamp = warmAgentPilot || options.harnessApiApproval
        ? nativePolicyDigest(harnessToolPolicy, [approvalConfiguration, warmApprovalBindings(mcpClientManager), nativeForwarding?.policyDigest ?? null])
        : nativeForwarding?.policyDigest;
      if (approvalPolicyStamp && nativeMcpDelivery && !nativeForwarding && forwardingRuntime) {
        harnessRuntime = forwardingRuntime.refresh(harnessRuntime, mcpJson.mcpServers, approvalPolicyStamp,
          { sessionStable: sessionStable() });
      }
      if (nativeForwarding) {
        if (!forwardingRuntime) throw new Error("The runtime forwarding contract is not qualified.");
        const refreshed = forwardingRuntime.refresh(harnessRuntime, mcpJson.mcpServers, approvalPolicyStamp ?? nativeForwarding.policyDigest,
          { sessionStable: sessionStable() });
        // A runtime that binds approvals asks the user itself; the others leave asking to the forwarder.
        harnessRuntime = forwardingRuntime.boundApprovals ? nativeForwarding.approvals.voidOnCallEnd(refreshed)
          : withAnsweredNativeRequests(refreshed, APPROVE_NATIVE_REQUEST, { covers: nativeForwarding.isForwardedTool });
      }
      if (decided) harnessRuntime = answerOnlyDecidedCalls(harnessRuntime, decided);
      if (nativeForwarding) onHarnessMcpReady?.(nativeForwarding.logScopeIds);
      const answeredByPerson = new Set(approvalContinuations.map(continuation => continuation.approvalId));
      const logNativeAnswer = (approvalDecision: string) => (approvalId: string) =>
        logger.info("[harness] native approval answered", { harness: harnessAdapter.id, turnId, approvalId, approvalDecision });
      if (localPrepared) {
        harnessRuntime = await withLocalRuntimeBootstrap(harnessRuntime, localPrepared.plan.runtime);
        if (!serverSkills?.gated && sourceType !== "eval" && sourceType !== "swarm" && requireToolApproval === false) {
          harnessRuntime = withAnsweredNativeRequests(harnessRuntime, APPROVE_NATIVE_REQUEST, { onAnswer: logNativeAnswer("auto-off"), pendingApprovalIds: answeredByPerson });
        }
      }
      const commandGate = serverSkills?.gated
        ? commandGateTurn(options, {
            local: !!localPrepared && localScope === "attended",
            resumable: !!continuity,
            inUse: serverSkills.transcript.inUse,
          })
        : undefined;
      if (commandGate) {
        harnessRuntime = withServerSkillCommandGate(harnessRuntime, {
          ...commandGate,
          pendingApprovals: approvalContinuations,
          onClientDenial: rememberClientDenial,
          log: { harness: harnessAdapter.id, turnId },
        });
      }
      // Nobody answers this turn (`turnApprovalPolicy`): whatever the runtime
      // still asks gets the engine's denial, and the model carries on.
      const nobodyAnswers = approvalAnswerOf(approvalMode) === "deny";
      const savedApprovalDriver = nobodyAnswers ? nativeMcpApprovalDriver() : undefined;
      if (nobodyAnswers) {
        const startTiming = nativeApprovalTimings();
        harnessRuntime = savedApprovalDriver || caseApproval
          ? withNativeRequestDecisions(harnessRuntime, async (call, request) => {
              const timing = startTiming?.();
              timing?.("request");
              if (!call) {
                timing?.("missing_call");
                return DENY_UNANSWERED;
              }
              const hostToolName = (harnessAdapter.attributeToolCall && hostChannelToolName(call.input)) || call.name;
              const hosted = hostExecutedMcp.toolRegistry.get(hostToolName);
              if (harnessAdapter.hostToolApprovalAtRuntime && hosted &&
                  selectedServers?.includes(hosted.serverId) &&
                  (hostExecutedMcp.tools[hostToolName] as { needsApproval?: unknown } | undefined)?.needsApproval === true) {
                // The host executor applies the authored decision to the actual call.
                return APPROVE_NATIVE_REQUEST;
              }
              const attributed = harnessAdapter.attributeToolCall
                ? harnessAdapter.attributeToolCall({ rawToolName: call.name, input: call.input, keyToServerId: harnessKeyToServerId })
                : harnessAdapter.parseToolName(call.name, harnessKeyToServerId);
              const { serverId, toolName } = identifyHarnessTool({
                rawToolName: call.name,
                ...(harnessAdapter.attributeToolCall ? { input: call.input } : {}),
                attributed,
                hostToolRegistry: hostExecutedMcp.toolRegistry,
                serverToolNames,
              });
              if (!serverId || !selectedServers?.includes(serverId)) {
                timing?.("unmatched_server");
                return DENY_UNANSWERED;
              }
              if (caseApproval && (!nativeMcpDelivery || localMcpPlane) &&
                  caseApproval.applies(serverId, toolName)) return APPROVE_NATIVE_REQUEST;
              const input = harnessAdapter.attributeToolCall && call.input && typeof call.input === "object" &&
                "providerIdentifier" in call.input && "toolName" in call.input && "args" in call.input
                ? call.input.args
                : call.input;
              const decision = { serverId, toolName, invocationId: request.toolCallId, input, signal: effectiveAbortSignal };
              if (caseApproval && nativeMcpDelivery && !localMcpPlane) {
                if (proxyDecidesCaseTools && caseApproval.applies(serverId, toolName)) return APPROVE_NATIVE_REQUEST;
                return nativeCaseApprovalAnswer(await caseApproval.decide(decision));
              }
              const answer = await savedApprovalDriver?.(timing ? { ...decision, timing } : decision);
              timing?.(answer === true ? "approved" : answer === "denied" ? "denied" : "unanswered");
              if (answer === "denied") nativePersonaDenials.add(request.toolCallId);
              return answer === true ? APPROVE_NATIVE_REQUEST : answer === "denied" ? DENIED_BY_PERSONA : DENY_UNANSWERED;
            }, { pendingApprovalIds: answeredByPerson, onAnswer: logNativeAnswer("client-driver"), onClientDenial: rememberClientDenial })
          : withAnsweredNativeRequests(harnessRuntime, DENY_UNANSWERED, {
              onAnswer: (id) => {
                startTiming?.()("no_driver");
                logNativeAnswer("policy-deny")(id);
              },
              pendingApprovalIds: answeredByPerson,
              onClientDenial: rememberClientDenial,
            });
      }
      // MCPJam's server-executed tools. The harness forwards each as a tool spec
      // to the runtime; when the runtime calls one it pauses, the agent runs the
      // tool's `execute()` HERE on MCPJam's server, and submits the result back.
      // Cast across the dual-`ai` boundary, same as the harness adapter above
      // (structurally identical ToolSet types).
      //
      // Two sources, and never both for the same MCP tool:
      //   - the host's built-ins (e.g. web_search), always;
      //   - on HOST-EXECUTED delivery only, the selected servers' MCP tools.
      //     Under NATIVE delivery `hostExecutedMcp.tools` is empty by
      //     construction (the branch above never ran), because those tools reach
      //     the runtime via native configuration and its own MCP client — so the model
      //     never sees a tool twice.
      // Built-ins are spread LAST: their names are unprefixed, MCP projections
      // are `mcp__…`-prefixed, so the two sets cannot collide — but if a future
      // built-in ever took an `mcp__` name, the host's own built-in wins rather
      // than being shadowed by a server.
      //
      // A workspace tool that pauses for approval (MJ-008) is handed over only
      // to a runtime that can pause on a host-executed tool. Anywhere else it
      // is left out rather than offered without its pause. Attended setting-floor
      // tools are withheld too; automated runs retain their existing posture.
      const offeredBuiltInTools = Object.fromEntries(
        Object.entries((builtInTools ?? {}) as Record<string, unknown>).filter(
          ([name, definition]) => {
            if (
              harnessAdapter.supportsHostExecutedToolApproval ||
              (!requiresServerVerifiedApproval(definition) &&
                (sourceType === "eval" || sourceType === "swarm" ||
                  ((definition as { needsApproval?: unknown } | undefined)?.needsApproval !== true &&
                    typeof (definition as { needsApproval?: unknown } | undefined)?.needsApproval !== "function")))
            ) {
              return true;
            }
            logger.warn(
              "[harness] tool withheld: this runtime cannot pause on a host-executed tool for approval",
              { harness: harnessAdapter.id, toolName: name },
            );
            return false;
          },
        ),
      );
      const appTools = harness === "codex" && options.harnessAppTools?.length && chatSessionId
        ? harnessAppTools({ entries: options.harnessAppTools, projectId, chatSessionId, turnId, authHeader, getAuthorization: currentAuthorization, getCleanupAuthorization: cleanupAuthorization, signal: effectiveAbortSignal, writer })
        : {};
      const ownHostTools = { ...appTools, ...hostExecutedMcp.tools, ...offeredBuiltInTools };
      const hostExecutedTools = hostToolCancellation.wrap(
        withServerSkillTools(
          // On a turn nobody answers, a host tool that asks is denied where it
          // runs rather than pausing for an answer that never comes.
          nobodyAnswers
            ? withDeniedGatedHostTools(ownHostTools, savedApprovalDriver && (async (name, input, execution) => {
                const identity = hostExecutedMcp.toolRegistry.get(name);
                if (!identity || ownHostTools[name] !== hostExecutedMcp.tools[name] ||
                    !selectedServers?.includes(identity.serverId)) return false;
                const tool = hostExecutedMcp.tools[name] as import("@mcpjam/sdk").ConnectionToolMetadata;
                return savedApprovalDriver({
                  ...identity,
                  toolName: tool._mcpToolName ?? identity.toolName,
                  connectionForInput: tool._connectionForInput,
                  input,
                  invocationId: execution.toolCallId,
                  signal: execution.abortSignal ?? effectiveAbortSignal,
                });
              }), rememberClientDenial)
            : ownHostTools,
          serverSkills,
          commandGate,
        ),
      );
      // The tools that actually ask, read off the same `needsApproval` the
      // other two engines read.
      //
      // A FUNCTION-form declaration counts as asking. `HarnessAgent`'s map is
      // name-keyed and built HERE, before the model has produced any input, so
      // there is no input to evaluate a function against and no per-call hook
      // to defer to — fail-closed is the only sound reading. Nothing reaches
      // this map in that shape today and the branch is defence, not policy:
      // `hostExecutedMcp.tools` are built through `mcpToolOptionsFor`, whose
      // declaration is a boolean, and `builtInTools` is `resolveHostTools`'
      // output, every member of which declares a boolean too. The
      // skill tools (`effective-skill-tools`) reach the
      // emulated engine through `allTools`, which this path does not consume.
      //
      // The adapter capability still gates the whole map — advertise =
      // enforce, and an adapter that cannot pause on a host tool must not be
      // handed a map claiming it will. `harnessToolApprovalRefusalReason`
      // refuses that combination outright at both gate sites; this is the
      // belt to its braces.
      const gatedHostExecutedToolNames =
        harnessAdapter.supportsHostExecutedToolApproval && !harnessAdapter.hostToolApprovalAtRuntime
          ? Object.entries(hostExecutedTools)
              .filter(([, definition]) => {
                const declared = (
                  definition as { needsApproval?: unknown } | undefined
                )?.needsApproval;
                return declared === true || typeof declared === "function";
              })
              .map(([name]) => name)
          : [];
      const hostApproval = hostToolApproval(
        gatedHostExecutedToolNames,
        hostExecutedTools,
        commandGate,
      );
      const skillsHome = localPrepared?.homeDir ?? HOME_ROOT;
      const agent = new HarnessAgent({
        harness: harnessRuntime,
        sandbox,
        ...(nativeModel ? { model: nativeModel } : {}),
        ...(localPrepared
          ? { sandboxConfig: { workDir: localPrepared.sandboxWorkDir } }
          : {}),
        // The adapter's own param, which it writes at every prompt turn; the
        // box writer has already written the same payload, so that write is a
        // no-op and keeps what the writer added around it.
        ...(boxSkills?.payload.length
          ? {
              skills: boxSkills.payload as NonNullable<
                ConstructorParameters<typeof HarnessAgent>[0]["skills"]
              >,
            }
          : {}),
        ...(instructions ? { instructions } : {}),
        ...(Object.keys(hostExecutedTools).length
          ? {
              tools: hostExecutedTools as NonNullable<
                ConstructorParameters<typeof HarnessAgent>[0]["tools"]
              >,
            }
          : {}),
        permissionMode,
        // WS3: gate host-executed tools (web_search, …) behind approval too —
        // permissionMode only covers the harness's native built-ins. Honors the
        // adapter's declared capability (advertise = enforce).
        //
        // DERIVED from each tool's own declaration, not from the flag plus a
        // list of every key. Those agreed while the switch was the only thing
        // that made a host tool ask; they do not now, and asking about a tool
        // that declares `never` — an exa search, a workspace read — is a pill
        // for something the other two engines run without one.
        ...(hostApproval
          ? {
              toolApproval: hostApproval as NonNullable<
                ConstructorParameters<typeof HarnessAgent>[0]["toolApproval"]
              >,
            }
          : {}),
        onSandboxSession: async ({ session, sessionWorkDir }) => {
          // Capture the file-capable sandbox session for the turn-end adoption
          // pass (the finally's agent session has no file I/O). Stays valid until
          // the box is detached/destroyed, which happens AFTER adoption.
          sandboxFileSession = session;
          sandboxWorkDir = sessionWorkDir;
          await snapshotRestore?.apply(session, sessionWorkDir);
          cleanupSandbox = session;
          const networkSession = session as Partial<HarnessV1NetworkSandboxSession>;
          if (typeof networkSession.getPortEndpoint === "function")
            bridgeEndpoint = networkSession.getPortEndpoint.bind(session);
          await cursorLogin?.install();
          // NATIVE delivery only: write the host's MCP servers into the session
          // before the runtime starts, via the adapter's own strategy (Claude
          // runtimes can require config files). A host-executed adapter has nothing to
          // write — its servers already went out as `tools` above — and the
          // adapter union forbids it from carrying `deliverMcpServers` at all.
          if (
            harnessAdapter.mcpDelivery === "harness" &&
            harnessAdapter.mcpNativeDelivery === "sandbox-files"
          ) {
            // The "advertises MCP but has no delivery strategy" throw that used
            // to guard this call is GONE, not relaxed: each native MECHANISM of
            // `HarnessRuntimeAdapter` REQUIRES its own hook, so the
            // misconfiguration it caught is a compile error instead of a
            // turn-time one (tsc reports the old check's body as `never`).
            //
            // The other native mechanism (`session-config`) has nothing to do
            // here by construction: its servers were passed to `createHarness`
            // above, before this session existed.
            await harnessAdapter.deliverMcpServers({
              // Bind to the live session here (it lives behind the dual-`ai`
              // boundary) so the adapter stays free of the harness session type.
              writeTextFile: async (a) => {
                await session.writeTextFile(a);
              },
              sessionWorkDir,
              mcpJson,
            });
          }
          // VERSION CANARY. For an adapter whose CLI version is not pinned by
          // the package pin (Cursor bootstraps `curl … | bash`, which always
          // fetches the current build), ask the box what it actually installed
          // and record it. Two known cursor-agent builds are four months of
          // behaviour apart, so without this a silent upstream change presents
          // as an unattributable regression.
          //
          // FAIL-SOFT in every direction: bounded by the turn's own signal plus
          // a deadline, every error swallowed, and nothing downstream reads the
          // result. A canary must never be able to fail a run.
          if (harnessAdapter.runtimeVersionCommand) {
            try {
              const probe = await session.run({
                command: harnessAdapter.runtimeVersionCommand(sessionWorkDir),
                abortSignal: abortSignal
                  ? AbortSignal.any([
                      abortSignal,
                      AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS),
                    ])
                  : AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS),
              });
              const version = probe.stdout.trim().split("\n")[0]?.trim();
              if (probe.exitCode === 0 && version) {
                installedRuntimeVersion = version;
              }
            } catch {
              // Deliberately silent: see above.
            }
          }
          // Every box write of the turn's skills (`box-skills-writer.ts`).
          // No plan, no write: a failed fetch never deletes anything.
          if (boxSkills) {
            const written = await writeBoxSkills({
              session,
              descriptor: harnessAdapter.skills,
              home: skillsHome,
              plan: boxSkills,
              readFiles: turnSkills.readFiles,
              ...(uploadQuotaComputerId
                ? { computerId: uploadQuotaComputerId }
                : {}),
              ...(localPrepared === null ? { hostedBox: true } : {}),
              ...(abortSignal ? { signal: abortSignal } : {}),
            }).catch((error: unknown) => {
              boxSkillsWritten = failedBoxSkills(boxSkills, error);
              throw error;
            });
            boxSkillsWritten = withServedSkills(written, serverSkills);
            if (effectiveCapabilities) {
              logPluginSkillDelivery({
                set: effectiveCapabilities,
                delivered: written.delivered,
                skillsBaseDir: boxSkillsFolder(
                  harnessAdapter.skills,
                  skillsHome,
                ),
                harness: harnessAdapter.id,
                boxKind: box?.kind ?? "local-native",
                boxId: computerId,
              });
            }
          }
          // Composer attachments onto the disk the runtime is about to start
          // on. Hosted: the box's attachments bucket. Local: the session's
          // private state, never the workspace (the user's own checkout).
          // Fail-soft per file (the note says which ones didn't land), and
          // safe to re-enter: a failed resume calls this again with a fresh
          // session, and the names were chosen once, so it overwrites.
          if (promptAttachments.attachments.length > 0) {
            attachmentOutcomes = await saveHarnessAttachments({
              session,
              dir:
                localPrepared?.attachmentsDir.writeDir ??
                HOSTED_HARNESS_ATTACHMENTS_DIR,
              ...(localPrepared
                ? { agentDir: localPrepared.attachmentsDir.agentDir }
                : {}),
              attachments: promptAttachments.attachments,
              ...(uploadQuotaComputerId
                ? { reserveBytes: computerQuotaReserver(uploadQuotaComputerId) }
                : {}),
              ...(abortSignal ? { abortSignal } : {}),
            });
          }
          // Stream the workdir to the client (transient) so the Playground Shell
          // can open a terminal here instead of the box's home. The client keys
          // the cached path by project + host (it knows both); we only need the
          // path. Fires every turn (fresh or resumed) — always the current dir.
          writer.write({
            // Where that path lives: the Playground's Shell rail opens a
            // terminal on the PERSONAL computer, so a turn that ran on the
            // conversation's disposable box must say so.
            ...buildHarnessSessionDataPart({
              workdir: sessionWorkDir,
              disposable: Boolean(harnessSandboxBinding),
            }),
            transient: true,
          } as unknown as UIMessageChunk);
        },
      });

      // maxSteps (MCPJamHandlerOptions) is intentionally NOT enforced here. It
      // caps MCPJam's *emulated* agentic loop; the harness exposes no equivalent
      // knob and the real Claude Code owns its own loop, so its "steps" aren't
      // MCPJam steps — a client-side cap would cut the real agent off mid-task
      // and defeat the point of observing it (same rationale as progressive tool
      // discovery above). The turn-level abortSignal/timeout (propagated into
      // agent.stream below) is the cost/runaway backstop.
      //
      // Resume-or-fresh: if the claimed lane has resume state captured on THIS
      // computer (the workdir lives there), reattach the Claude Code thread so
      // prior turns carry over. getHarnessResumeEligibility decides whether the
      // sidecar can warm-resume on this computer AND sandbox — a reprovisioned
      // box (sandbox-replaced) can't, so we go fresh and SURFACE a visible reset
      // (below) instead of the adapter silently spawning a blank session. A
      // legacy pre-detach sidecar is cold-resumed (logged, not surfaced).
      const eligibility = localEligibility ??
        getHarnessResumeEligibility({
          state: continuity?.state ?? null,
          computerId,
          sandboxId: sandboxId!,
        });
      // Preparation recreates a missing directory. Use its pre-creation
      // observation, not the now-existing path or the sidecar's own id, to
      // decide whether the SDK can resume from disk.
      const localStateMissing =
        eligibility.resume && localPrepared?.sessionStateExists === false;
      if (localStateMissing && isApprovalResume) {
        throw new Error(
          "The session for this approval is no longer available; the pending action will not run. Start a new turn.",
        );
      }
      // A replaced box resumes too once its saved session files are back.
      const restoring = !eligibility.resume && (await snapshotRestore?.ready()) === true;
      const resumable = (eligibility.resume && !localStateMissing) || restoring
        ? continuity?.state ?? undefined
        : undefined;
      assertEvalResumeCheckpoint(
        evalContinuitySourceType === "eval" && evalRequireResume === true,
        resumable,
      );
      // Categorical reason to surface to the client (never a raw sandbox id).
      // Only hard resets are shown; legacy-cold-resume is a logged attempt.
      let resetReason: HarnessResetReason | undefined = localStateMissing
        ? "resume-failed"
        : eligibility.reason === "sandbox-replaced"
          ? restoring ? "sandbox-restored" : "sandbox-replaced"
          : continuity?.runtimeChanged
            ? "runtime-changed"
            : undefined;
      if (eligibility.reason === "legacy-cold-resume") {
        logger.warn(
          "[harness] resuming a pre-detach sidecar (cold/disk resume; continuity not guaranteed)",
          { harnessSessionId: continuity?.state?.harnessSessionId },
        );
      }
      // WS3: resuming a turn the user just approved/denied. The committed state
      // is a `continue-turn` payload (awaitingApproval), reattached via
      // continueFrom (NOT resumeFrom) and continued with continueStream below.
      const resumeFromApproval =
        isApprovalResume && resumable?.awaitingApproval === true;
      const resumeFromForm = requireFormResumeState(isFormResume, resumable);
      resumedApprovalContinuation = resumeFromApproval;
      if (isApprovalResume && !resumeFromApproval) {
        const reason = eligibility.reason ?? (continuity?.runtimeChanged ? "runtime-changed" : "missing-paused-state");
        logger.info(`[harness] approval continuation refused: ${reason} (${selectedServers?.length ?? 0} servers)`, {
          harness: harnessAdapter.id,
          reason,
          stateVersion: continuity?.stateVersion,
          selectedServerCount: selectedServers?.length ?? 0,
        });
        // A scenario conversation's box stops heartbeating when a turn pauses
        // for approval, and idles out if the answer comes late; this turn was
        // handed its replacement. Say what happened and what to do.
        throw new Error(
          sourceType === "scenario" &&
          harnessSandboxBinding &&
          eligibility.reason === "sandbox-replaced"
            ? "This conversation's computer was recycled while waiting for your approval. Send your message again."
            : "The session for this approval is no longer available; the pending action will not run. Start a new turn.",
        );
      }
      for (const continuation of approvalContinuations) {
        logger.info("[harness] approval answered", { harness: harnessAdapter.id, turnId, approvalId: continuation.approvalId, approvalDecision: "user" });
      }
      reportStartup("agent");
      let abandonedBeforeDispatch = false;
      let nativeStreamClosed = false;
      let lastPartWasStop = false;
      const { capture: captureFinalizationEvidence, commitSuspended: commitSuspendedState } = createHarnessTurnFinalizer({
        evidence: harnessTurnEvidence,
        captureContext: () => ({
          observedToolCallIds: observedActionIds(),
          unboundApprovedAction: resumedActions.unbound,
          ...(suspendedHarnessToolCallId ? { suspendedScopeToolCallId: suspendedHarnessToolCallId } : {}),
          pendingScopeChallenge: Boolean(pendingScopeChallenge),
          sdkHasUnfinishedTurn: !abandonedBeforeDispatch && (session.hasUnfinishedTurn?.() ?? false),
          localStateCommitted,
        }),
        onEvidence: (evidence) => { capturedHarnessFinalizationEvidence = evidence; },
        onCommit: (committed) => { localStateCommitted = committed; },
        harnessSessionId: () => session.sessionId,
        computerId,
        runtimeFingerprint,
        currentAuthorization,
        teardownSignal: () => AbortSignal.any([effectiveAbortSignal, AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS)]),
      });
      const destroySuspension = async () => {
        if (suspendedState && bridgeEndpoint) {
          try { await destroySuspendedBridge(suspendedState, bridgeEndpoint); return; }
          catch (error) { logger.warn("[harness] bridge cleanup unconfirmed; stopping session processes", { error }); }
        }
        if (cleanupSandbox) await forceDestroySessionBridge(session.sessionId, cleanupSandbox);
      };
      if ((resumeFromApproval || resumeFromForm) && resumable) {
        if ((warmAgentPilot || options.harnessApiApproval) && approvalPolicyStamp) assertPendingPolicy(resumable.resumeState, approvalPolicyStamp);
        // No fresh fallback here: if the paused continuation is stale (computer
        // moved / schema drift) the decision can't be applied — fail closed via
        // the throw so the user retries rather than silently losing the call.
        session = await agent.createSession({
          sessionId: resumable.harnessSessionId,
          continueFrom: resumable.resumeState,
        } as unknown as Parameters<typeof agent.createSession>[0]);
        resumedSession = true;
      } else if (resumable) {
        try {
          const retainEvalBridge =
            evalContinuitySourceType === "eval" && evalRequireResume === true &&
            !localPrepared;
          session = await agent.createSession({
            sessionId: resumable.harnessSessionId,
            // Hosted too, not only local: see `diskResumeState`. An approval
            // continuation (above) still reattaches to its paused bridge.
            resumeFrom: (warmAgentPilot || retainEvalBridge) && resumable.resumeState &&
              typeof resumable.resumeState === "object" && "type" in resumable.resumeState &&
              resumable.resumeState.type === "resume-session"
              ? resumable.resumeState
              // A kept local runtime is attached to where it runs.
              : localPrepared?.keptRuntime ? sessionResumeStateFrom(resumable.resumeState)
              : diskResumeState(sessionResumeStateFrom(resumable.resumeState)),
          } as unknown as Parameters<typeof agent.createSession>[0]);
          resumedSession = true;
        } catch (resumeErr) {
          // Preparation has already bound the local gateway and state directory
          // to this identity. Never fall back to an unrelated SDK-generated id.
          assertEvalNativeResumeFailure(
            evalContinuitySourceType,
            evalRequireResume,
          );
          if (localPrepared || externalAccountAuth) throw resumeErr;
          logger.warn("[harness] resume failed; starting fresh", {
            error: resumeErr instanceof Error ? resumeErr.message : resumeErr,
          });
          // Reattach threw — fall back fresh, but make it VISIBLE (the adapter
          // swallows its own reattach failures; this catch is our last signal).
          // A refused restore is still a replaced computer to the user.
          resetReason = restoring ? "sandbox-replaced" : "resume-failed";
          session = await agent.createSession();
        }
      } else {
        session = await agent.createSession(
          localSessionId ? { sessionId: localSessionId } : undefined,
        );
      }
      // Surface a visible reset (transient, never persisted) so a lost session
      // reads as an explained "new session" rather than the model forgetting.
      // Carries only the categorical reason — NEVER a raw E2B sandbox id.
      if (resetReason) {
        writer.write({
          type: "data-harness-reset",
          data: { reason: resetReason },
          transient: true,
        } as unknown as UIMessageChunk);
      }
      tConnect = turnEvent.sessionStarted({
        approval: resumeFromApproval,
        resumed: resumedSession,
        resetReason,
      });
      reportStartup("ready");
      // Session is up: the finalizer + heartbeat now own the continuity lane, so
      // the pre-session cleanup in onFinishEngine no longer needs to free it.
      sessionEstablished = true;
      if (boxSkillsWritten) reportBoxSkillsWritten(boxSkillsWritten);
      else if (serverSkills?.liveDelivery) {
        reportBoxSkillsWritten(withServedSkills({
          delivered: [], failed: [], notDelivered: [],
        }, serverSkills));
      }

      const stopHeartbeat = continuity ? startLeaseHeartbeat({
        owner: continuity.owner,
        leaseId: continuity.leaseId,
        leaseTtlMs: HARNESS_LEASE_TTL_MS,
        intervalMs: HARNESS_HEARTBEAT_MS,
        timeoutMs: HARNESS_TEARDOWN_TIMEOUT_MS,
        getAuthorization: currentAuthorization,
        onLost: (error) => livenessAbort.abort(error),
      }) : undefined;
      try {
        // v6 messages → v7 agent input: a documented loose cast at the boundary.
        // `session` is REQUIRED — agent.stream() reads options.session in
        // _startTurn (session.promptTurn); omitting it throws "Cannot read
        // properties of undefined (reading 'promptTurn')".
        // `_resolvePromptTurnInput` accepts `messages` and uses the last
        // role:"user" entry as the prompt, whole: its file parts are already
        // out (see `promptAttachments`), and the note naming where they landed
        // rides as one more text part.
        // WS3: a resume carries no new user prompt — feed the approval decision
        // into the in-flight turn via continueStream (the adapter collapses
        // `messages` to the last user message, so stream() would re-prompt).
        // Everything above this line is ours; everything at or below it is the
        // model's turn. See `modelInvoked`.
        if (resumeFromApproval && pausedCalls) await nativeForwarding?.approvals.record(pausedCalls);
        tDispatch = turnEvent.mark("dispatch");
        logger.info(`[harness][dispatch] setup=${tDispatch - tStart}ms session=${tDispatch - tConnect}ms`, { harnessId: harnessAdapter.id, turnId });
        const images = await promptImages;
        releaseHarnessAttachmentDecodes(promptAttachments.attachments);
        if (resumeFromApproval) {
          // Once the runtime hears an allow, the call can run even if Stop
          // arrives before its first stream event. Setup and denials stay safe.
          effectiveAbortSignal.throwIfAborted();
          resumedActions = approvedContinuationCalls(resumable?.resumeState, approvalContinuations);
        }
        const currentPrompt = promptAttachments.messages.at(-1);
        if (settledScopeHandoff && currentPrompt?.role !== "user") {
          throw new Error("Send a new message to continue after server authorization.");
        }
        const turnMessages = settledScopeHandoff && currentPrompt ? [currentPrompt] : promptAttachments.messages;
        const savedForm = options.harnessApiInputResume;
        const toolResultContinuations = savedForm
          ? await projectApiFormResult(savedForm, hostExecutedMcp, hostExecutedRawResults, effectiveAbortSignal)
          : undefined;
        modelInvoked = !gate;
        const res = resumeFromApproval || resumeFromForm
          ? await agent.continueStream({
              session,
              toolApprovalContinuations: approvalContinuations,
              ...(toolResultContinuations ? { toolResultContinuations } : {}),
              abortSignal: effectiveAbortSignal,
            } as unknown as Parameters<typeof agent.continueStream>[0])
          : await agent.stream({
              session,
              messages: withHarnessTurnContext(withHarnessAttachmentNote(
                withHarnessPromptImages(turnMessages, images),
                buildHarnessAttachmentNote(attachmentOutcomes, images),
              ), [options.harnessTurnContext, resetReason === "sandbox-restored" && SESSION_RESTORED_NOTE]
                .filter(Boolean).join("\n\n")),
              // Hand the harness the combined abort signal so a user cancel OR a
              // lost-lease liveness abort propagates into the in-sandbox run.
              abortSignal: effectiveAbortSignal,
            } as unknown as Parameters<typeof agent.stream>[0]);

        // A DENIED call never produces a tool result, so without this its UI
        // part stays `approval-responded` after the turn continues. The chat's
        // `sendAutomaticallyWhen` (`lastAssistantMessageIsCompleteWithApproval
        // Responses`) then re-sends the same decision, which finds no paused
        // turn ("The local session for this approval is no longer available")
        // or trips the duplicate-decision guard. `streamText` closes denied
        // calls the same way for the emulated engine.
        if (resumeFromApproval) {
          // A continuation is the bare approval response; the call it answers
          // is named by the earlier `tool-approval-request` part.
          const toolCallIdByApprovalId = new Map<string, string>();
          for (const message of messages) {
            if (message.role !== "assistant" || typeof message.content === "string") continue;
            for (const part of message.content) {
              if (part.type === "tool-approval-request") {
                toolCallIdByApprovalId.set(part.approvalId, part.toolCallId);
              }
            }
          }
          for (const continuation of approvalContinuations) {
            const toolCallId = toolCallIdByApprovalId.get(continuation.approvalId);
            if (continuation.approved === false && toolCallId) {
              emitToolOutputDenied(writer, { toolCallId });
            }
          }
        }

        // Read the harness fullStream LOOSELY and hand-build ai@6 UI chunks.
        // Reconstruct the transcript INCREMENTALLY so persisted history keeps
        // the required assistant → tool → assistant ordering across steps:
        // assistantParts holds the in-progress assistant message (text
        // interleaved with tool-calls in stream order); pendingResults holds the
        // current step's tool results. New assistant content after results means
        // the next step has begun, so the prior segment is flushed first.
        const assistantParts: Array<
          | { type: "text"; text: string }
          | {
              type: "tool-call";
              toolCallId: string;
              toolName: string;
              input: unknown;
              providerOptions?: Record<string, unknown>;
              providerExecuted: true;
            }
          | { type: "tool-approval-request"; approvalId: string; toolCallId: string;
            }
        > = [];
        const pendingResults: Array<{
          toolCallId: string;
          toolName: string | undefined;
          output: unknown;
          caseDenied?: boolean;
          isError: boolean;
          serverId?: string;
        }> = [];
        const projectAssistantText = (text: string) => {
          const finalTextId = crypto.randomUUID();
          emitTextStart(writer, finalTextId);
          emitTextDelta(writer, finalTextId, text);
          turnTiming?.markFirstText();
          emitTextEnd(writer, finalTextId);
          emittedAnyText = true;
          // Whitespace-only text renders as a blank message to the user, so it
          // must not count toward the "produced visible output" completeness
          // check below (else a whitespace-only harness answer would silently
          // skip the HARNESS_EMPTY_VISIBLE_OUTPUT_TEXT fallback).
          if (text.trim().length > 0) {
            emittedAnyVisiblePart = true;
          }
          onLiveTextDelta?.(text);
          const lastPart = assistantParts[assistantParts.length - 1];
          if (lastPart && lastPart.type === "text") {
            lastPart.text += text;
          } else {
            assistantParts.push({ type: "text", text });
          }
        };
        let stepUsage: LiveChatTraceUsage | undefined;
        let nextNativeStep = false;
        let firstModelSpan: EvalTraceSpan | undefined;
        const flushSegment = (interrupted = false) => {
          let assistantMsgIndex: number | undefined;
          if (assistantParts.length > 0) {
            assistantMsgIndex = messageHistory.length;
            messageHistory.push({
              role: "assistant",
              content: [...assistantParts],
            } as unknown as ModelMessage);
            assistantParts.length = 0;
          }
          // Turn-relative wall time, not provider latency.
          if (!interrupted && (assistantMsgIndex !== undefined || stepUsage)) {
            const span: EvalTraceSpan = {
              id: crypto.randomUUID(),
              name: modelId,
              category: "llm",
              ...createOffsetInterval(traceBaseMs, stepStartedAt, Date.now()),
              promptIndex,
              stepIndex,
              status: "ok",
              messageStartIndex: assistantMsgIndex,
              messageEndIndex: assistantMsgIndex,
              modelId,
              finishReason: turnFinishReason,
              ...stepUsage,
            };
            if (!firstModelSpan && hostExecutedMcp.toolRenames?.length) {
              span.toolRenames = hostExecutedMcp.toolRenames;
            }
            firstModelSpan ??= span;
            capturedSpans.push(span);
          }
          const flushedToolCallIds = new Set(
            pendingResults.map((tr) => tr.toolCallId),
          );
          for (const tr of pendingResults) {
            messageHistory.push({
              role: "tool",
              content: [
                {
                  type: "tool-result",
                  toolCallId: tr.toolCallId,
                  toolName: tr.toolName ?? "tool",
                  // Single-wrap, matching the emulated engine: errors → error-text;
                  // already-typed outputs pass through (no double-nest); else json.
                  output: tr.caseDenied
                    ? { type: "execution-denied", reason: RECORDED_APPROVAL_DENIAL }
                    : toToolResultOutput(tr.output, tr.isError),
                  ...(tr.serverId || tr.caseDenied
                    ? {
                        providerOptions: mergeMcpToolConnectionMetadata(
                          mergeMcpToolOriginMetadata(
                            tr.caseDenied ? { mcpjam: { rejectedToolCall: true } } : undefined,
                            tr.serverId,
                          ),
                          accountByCall.get(tr.toolCallId),
                        ),
                      }
                    : {}),
                },
              ],
            } as unknown as ModelMessage);
          }
          pendingResults.length = 0;
          // Back-fill messageStartIndex/EndIndex on this step's tool spans now
          // that their tool-result messages exist in messageHistory (trace ↔
          // transcript correlation; parity with runChatEngineLoop).
          setToolSpanMessageRangesFromResults(
            capturedSpans,
            messageHistory,
            promptIndex,
            stepIndex,
            flushedToolCallIds,
          );
        };
        // Step + tool-identity tracking. A "step" spans assistant content + its
        // tool results; the next assistant content after results begins the next
        // step. finishStep emits the emulated engine's onStepFinish contract
        // (eval's stream runner turns it into a `step_finish` SSE snapshot).
        let stepIndex = 0;
        const accountByCall = new Map<string, McpConnectionAttribution>();
        flushInterruptedSegment = () => flushSegment(true);
        const toolMeta = new Map<
          string,
          {
            serverId?: string;
            toolName: string;
            toolOrigin?: ToolOrigin;
            skill?: ToolSkill;
          }
        >();
        const toolStartMs = new Map<string, number>();
        const failedToolCallIds = new Set<string>();
        const finishStep = () => {
          stepUsage = undefined;
          nextNativeStep = false;
          if (firstModelSpan) {
            firstModelSpan.harnessFirstRequest =
              localPrepared?.firstGeneration?.() ?? null;
          }
          activeDriver.usage = usage ?? drainStepUsage;
          activeDriver.fireStepFinish(stepIndex, false);
          claudeCapture?.step(activeDriver, writer);
          // Stream the cumulative spans + messages to the live Trace tab. This
          // is the event that flips the tab off its "Sample trace" placeholder.
          emitTraceSnapshot(
            writer,
            messageHistory,
            toolSetForTrace as unknown as ToolSet,
            activeDriver.snapshotContext(messageHistory),
          );
          stepIndex += 1;
          stepStartedAt = Date.now();
        };
        // Emit turn_start here (not at function entry) so a pre-stream failure
        // (credential/box/connect) never creates a phantom turn in the trace.
        // Anchor the trace clock to stream start so setup latency isn't a gap.
        traceBaseMs = Date.now();
        const activeDriver = new StreamTurnDriver({
          turnId: traceTurnId,
          promptIndex,
          modelId,
          engine: "harness",
          harness,
          traceBaseMs,
          spans: capturedSpans,
          onStepFinish,
          ...(options.eventAtTurn ? { event: options.eventAtTurn } : {}),
          harnessMcpAtTurn: turnMcpPlan && buildHarnessMcpAtTurn({
            plan: turnMcpPlan,
            cursorEvalContinuityDeferred,
            // The plane the proxy config was built on, read after the local plane bound.
            connection: {
              plane: (localMcpPlane?.strategy ?? harnessMcpProxy ?? { plane: "local-mcp" }).plane,
              serverCount: Object.keys(harnessKeyToServerId).length,
              profileDigest: () => harnessConnectionFingerprint(mcpClientManager, Object.values(harnessKeyToServerId), modelVisibleMcpToolResults),
            },
            pinnedRuntimeVersion: harnessAdapter.pinnedRuntimeVersion,
            observedRuntimeVersion: installedRuntimeVersion,
            adapterVersion: qualifiedForwardingRuntime(harnessAdapter)?.configurationVersion,
            requireNativeToolDiscovery: options.requireNativeToolDiscovery === true,
          }),
        });
        driver = activeDriver;
        activeDriver.emitTurnStart(writer);
        stepStartedAt = traceBaseMs;
        harnessStream: for await (const part of drainAwareParts(
          res.fullStream as AsyncIterable<
            Record<string, unknown> & { type?: string }
          >,
        )) {
          if (effectiveAbortSignal.aborted) {
            if (isLivenessFailure()) throw effectiveAbortSignal.reason;
            if (drainCanEndOnAbort()) {
              drainEndedByAbort = true;
            } else {
              aborted = true;
            }
            break;
          }
          if (scopeStepUpCreation && suspendedHarnessToolCallId) {
            await scopeStepUpCreation;
            if (pausedForScopeStepUp) break;
          }
          const type = part.type;
          lastPartWasStop = type === "finish" && part.finishReason === "stop";
          if (typeof type === "string") seenHarnessPartTypes.add(type);
          if (type === "start-step") {
            nextNativeStep = stepUsage !== undefined;
          } else if (
            type === "reasoning-start" ||
            type === "reasoning-delta" ||
            type === "reasoning-end"
          ) {
            if (nextNativeStep && type !== "reasoning-end") {
              flushSegment();
              finishStep();
            }
            // Surface the harness's reasoning as a live UI reasoning part (the
            // emulated engine forwards the identical chunks from Convex).
            if (type === "reasoning-end") {
              closeReasoning();
            } else {
              if (reasoningId === undefined) {
                reasoningId = String(
                  (part as { id?: unknown }).id ?? crypto.randomUUID(),
                );
                emitReasoningStart(writer, reasoningId);
              }
              if (type === "reasoning-delta") {
                const rDelta = String(
                  (part as { text?: unknown; delta?: unknown }).text ??
                    (part as { delta?: unknown }).delta ??
                    "",
                );
                if (rDelta) emitReasoningDelta(writer, reasoningId, rDelta);
              }
            }
          } else if (type === "text-delta" || type === "text") {
            closeReasoning();
            const delta = String(
              (part as { text?: unknown; delta?: unknown }).delta ??
                (part as { text?: unknown }).text ??
                "",
            );
            if (!delta) continue;
            // Assistant text after tool results begins the next step.
            if (pendingResults.length > 0 || nextNativeStep) {
              flushSegment();
              finishStep();
            }
            if (textId === undefined) {
              textId = crypto.randomUUID();
              emitTextStart(writer, textId);
            }
            // Append to the open trailing text part, or start a new one, so
            // text keeps its order relative to tool-calls. A background
            // agent's follow-up is its own part (see `splitNextText`).
            const lastPart = assistantParts[assistantParts.length - 1];
            if (lastPart && lastPart.type === "text" && !splitNextText) {
              lastPart.text += delta;
            } else {
              assistantParts.push({ type: "text", text: delta });
            }
            splitNextText = false;
            emitTextDelta(writer, textId, delta);
            turnTiming?.markFirstText();
            emittedAnyText = true;
            // See the whitespace-only note on projectAssistantText above.
            if (delta.trim().length > 0) {
              emittedAnyVisiblePart = true;
            }
            onLiveTextDelta?.(delta);
          } else if (type === "tool-call" || type === "tool-input-available") {
            const toolCallId = String(
              (part as { toolCallId?: unknown }).toolCallId ??
                crypto.randomUUID(),
            );
            // The SDK emits the raw call and its validated projection with the
            // same id. One execution must remain one card and transcript row.
            if (toolMeta.has(toolCallId)) continue;
            closeReasoning();
            // A tool-call after tool results begins the next step.
            if (pendingResults.length > 0 || nextNativeStep) {
              flushSegment();
              finishStep();
            }
            // Flush any open text block before the tool so the UI stream stays
            // balanced (matches the emulated engine's flush-before-tool order);
            // later text opens a fresh block with a new id.
            if (textId !== undefined) {
              emitTextEnd(writer, textId);
              textId = undefined;
            }
            const rawToolName = String(
              (part as { toolName?: unknown }).toolName ?? "tool",
            );
            const input = coerceToolInput(
              (part as { input?: unknown }).input ??
                (part as { args?: unknown }).args ??
                {},
            );
            // Map back to { serverId, un-namespaced toolName } so the UI chunks,
            // engine callbacks, and persisted transcript carry MCPJam tool
            // identity (eval matching + MCP App rendering key off it).
            //
            // Name AND input, because not every runtime puts the identity in the
            // name: Claude Code namespaces MCP tools as `mcp__<server>__<tool>`
            // (native tools have no prefix → serverId stays undefined), while
            // Cursor streams every MCP call as an opaque `acp_tool_<id>` and
            // carries `{ providerIdentifier, toolName }` in the input instead.
            // The adapter decides; this call site only has to hand over both.
            // (Which is why `input` is now resolved FIRST — it is an argument to
            // the attribution, not just something recorded after it.)
            // Then the server's real tool name: a renamed `cad_tray` is `cad.tray`.
            const { serverId, toolName } = identifyHarnessTool({
              rawToolName,
              // Only a runtime whose adapter reads identity from the input
              // (Cursor) wraps the registered name there.
              ...(harnessAdapter.attributeToolCall ? { input } : {}),
              attributed: harnessAdapter.attributeToolCall
                ? harnessAdapter.attributeToolCall({
                    rawToolName,
                    input,
                    keyToServerId: harnessKeyToServerId,
                  })
                : harnessAdapter.parseToolName(rawToolName, harnessKeyToServerId),
              hostToolRegistry: hostExecutedMcp.toolRegistry,
              serverToolNames,
            });
            const account = toolConnectionAttribution(
              hostExecutedMcp.tools[rawToolName],
              input,
              toolCallId,
            );
            if (account) accountByCall.set(toolCallId, account);
            toolMeta.set(toolCallId, {
              ...(serverId ? { serverId } : {}),
              toolName,
              toolOrigin: harnessToolOrigin({
                rawToolName,
                toolName,
                serverId,
                harnessId: harnessAdapter.id,
                hostTools: hostExecutedTools,
                nativeTools: harnessAdapter.listBuiltinTools?.() ?? [],
              }),
              // A server skill MCPJam's own skill tools served on this turn.
              ...toolSkillSpanField(hostExecutedTools[rawToolName], input),
            });
            // Approval continuation can repeat a call already in saved history.
            // Keep its original input and card; only the result is new.
            const savedCall = toolCallLookupFor(() => messageHistory)(toolCallId);
            // An unverified saved call keeps no identity here, as at its result.
            if (savedCall && !savedCall.unverified) {
              toolMeta.set(toolCallId, { ...toolMeta.get(toolCallId), ...savedCall });
              drainOpenToolCalls.add(toolCallId);
              continue;
            }
            // Stand-in ToolSet entry so emitTraceSnapshot's collectActualToolCalls
            // can resolve this tool's serverId (the harness has no `ai` ToolSet).
            toolSetForTrace[toolName] = serverId ? { _serverId: serverId } : {};
            toolStartMs.set(toolCallId, Date.now());
            drainOpenToolCalls.add(toolCallId);
            // providerExecuted:true — the harness runs ALL tools in-sandbox
            // (Claude Code executes them itself). Without it the client treats
            // these as client-side tools to fulfill and `sendAutomaticallyWhen`
            // auto-continues, re-submitting the turn forever.
            const providerMetadata = mergeMcpToolConnectionMetadata(
              mergeMcpToolOriginMetadata(undefined, serverId),
              account,
            );
            writer.write({
              type: "tool-input-available",
              toolCallId,
              toolName,
              input,
              providerExecuted: true,
              ...(providerMetadata ? { providerMetadata } : {}),
            });
            emittedAnyVisiblePart = true;
            await onToolCall?.({
              toolCallId,
              toolName,
              input,
              stepIndex,
              promptIndex,
              serverId,
            });
            assistantParts.push({
              type: "tool-call",
              toolCallId,
              toolName,
              input,
              providerExecuted: true,
              ...(providerMetadata
                ? { providerOptions: providerMetadata }
                : {}),
            });
            observedHarnessToolCalls.push({
              ...(typeof (part as { toolCallId?: unknown }).toolCallId === "string" && toolCallId ? {} : { syntheticId: true }),
              toolCallId,
              ...(serverId ? { serverId } : {}),
              toolName,
              input,
            });
            tryCreateHarnessScopeStepUp();
          } else if (
            type === "tool-result" ||
            type === "tool-output-available" ||
            type === "tool-error" ||
            type === "tool-output-error"
          ) {
            const toolCallId = String(
              (part as { toolCallId?: unknown }).toolCallId ?? "",
            );
            drainOpenToolCalls.delete(toolCallId);
            const errorEvent =
              type === "tool-error" || type === "tool-output-error";
            const savedCall = toolCallLookupFor(() => messageHistory)(
              toolCallId,
            );
            // The stream signer vouches for nothing on an unverified call, so
            // its server and tool name must not attribute this result either.
            const historicalCall = savedCall?.unverified ? undefined : savedCall;
            if (errorEvent) {
              // Ignore duplicate terminal events and errors for calls never issued.
              if (
                failedToolCallIds.has(toolCallId) ||
                (!toolMeta.has(toolCallId) && !historicalCall)
              ) continue;
              failedToolCallIds.add(toolCallId);
            }
            // HOST-EXECUTED delivery: prefer the raw result captured at
            // `execute()` time over the runtime's echo, which is the model-facing
            // projection we handed it. `has` rather than a truthiness check —
            // a tool may legitimately resolve `undefined`.
            const hasRawHostExecuted = hostExecutedRawResults.has(toolCallId);
            const rawHostExecuted = hostExecutedRawResults.get(toolCallId);
            hostExecutedRawResults.delete(toolCallId);
            const retainedSource = retainedResourceSources.get(toolCallId);
            retainedResourceSources.delete(toolCallId);
            const retainedRefused = retainedResourceRefusals.delete(toolCallId);
            const hostPresentation = withRetainedResourceSource(rawHostExecuted, retainedSource ? {...retainedSource, version: 1, toolCallId} : undefined, retainedRefused);
            const modelOutput = (part as { output?: unknown }).output ??
              (part as { result?: unknown }).result;
            if (hasRawHostExecuted && !errorEvent) {
              nativePresentations.set(toolCallId, { result: hostPresentation, metadata: { mcpjam: { resultPresentation: true } } });
            }
            const runtimeOutput = errorEvent ? harnessToolErrorText(part) : modelOutput;
            // Result-only resumes retain the saved MCP identity even when the
            // runtime echoes an unqualified tool name.
            const resultToolName = String(
              (part as { toolName?: unknown }).toolName ??
                historicalCall?.toolName ??
                "tool",
            );
            const parsedMeta = identifyHarnessTool({
              rawToolName: resultToolName,
              attributed: harnessAdapter.parseToolName(resultToolName, harnessKeyToServerId),
              hostToolRegistry: hostExecutedMcp.toolRegistry,
              serverToolNames,
            });
            const meta = toolMeta.get(toolCallId) ?? {
              ...parsedMeta,
              // The saved call names the real tool; this turn's registry may
              // have given its wire name to another tool since.
              ...(historicalCall?.serverId
                ? { serverId: historicalCall.serverId, toolName: historicalCall.toolName }
                : {}),
            };
            const localDenial = localClientDenials.get(toolCallId);
            localClientDenials.delete(toolCallId);
            const deniedByPersona = nativePersonaDenials.delete(toolCallId);
            const verifiedDenial = localDenial ?? (!hasRawHostExecuted && meta.serverId
              ? clientDenialResultOf(runtimeOutput, {
                  plane: localMcpPlane ? "local" : "hosted",
                  turnId, toolCallId, serverId: meta.serverId, toolName: meta.toolName,
                })
              : undefined);
            const output = verifiedDenial ?? withoutClientDenial(errorEvent || !hasRawHostExecuted ? runtimeOutput : rawHostExecuted);
            const clientDenial = clientDenialOf(verifiedDenial);
            const caseDenied = clientDenial === "denied";
            const outputError = errorEvent ? undefined : harnessToolOutputError(output);
            const isError = !caseDenied && (
              clientDenial === "refused" ||
              errorEvent || outputError !== undefined ||
              (part as { isError?: unknown }).isError === true ||
              (part as { error?: unknown }).error != null ||
              (isCallToolResult(output) && output.isError === true));
            // A tool call the MCP proxy blocked on policy, recognised only when
            // THIS run sealed a policy for that server, and only ever with the
            // verdict that snapshot already holds — a server echoing the block
            // text cannot invent one for a tool the policy allows.
            //
            // Two sources, because neither alone is enough: the proxy's own
            // channel report is authoritative but may arrive after this result
            // (cross-replica), and the result itself is synchronous but reaches
            // us as whatever the harness made of it (Claude Code flattens it to
            // a bare string, dropping `_meta`). Either one blocks the call.
            const policySnapshot = meta.serverId
              ? harnessToolPolicy?.[meta.serverId]
              : undefined;
            const channelBlock = policySnapshot
              ? claimChannelPolicyBlock(meta.serverId ?? "", meta.toolName)
              : undefined;
            const resultBlock = policySnapshot
              ? readHarnessPolicyBlockFromResult({
                  output,
                  snapshot: policySnapshot,
                  toolName: meta.toolName,
                })
              : null;
            const policyBlock =
              resultBlock ??
              (channelBlock
                ? {
                    toolName: channelBlock.toolName,
                    reason: channelBlock.reason,
                    classification: channelBlock.classification,
                  }
                : null);
            if (policyBlock) {
              if (!channelBlock && meta.serverId) {
                noteAccountedPolicyBlock(meta.serverId, meta.toolName);
              }
              harnessPolicyBlocks.push({
                toolName: policyBlock.toolName,
                reason: policyBlock.reason,
                classification: policyBlock.classification,
                at: channelBlock?.at ?? Date.now(),
                toolCallId,
                ...(meta.serverId ? { serverId: meta.serverId } : {}),
              });
              // Reported as it happens, not at finish: the caller excludes
              // blocked `toolCallId`s from the matcher off the returned
              // transcript, which it reads as soon as the turn resolves.
              flushHarnessPolicyBlocks();
            }
            if (
              scopeStepUpCreation &&
              toolCallId === suspendedHarnessToolCallId
            ) {
              await scopeStepUpCreation;
            }
            if (
              pausedForScopeStepUp &&
              toolCallId === suspendedHarnessToolCallId
            ) {
              break harnessStream;
            }
            // Provider-executed (in-sandbox) — see tool-input-available above.
            const rawNativeResult = nativeForwarding && meta.serverId && !policyBlock
              ? await nativeForwarding.readToolResult(meta.serverId, toolCallId, meta.toolName)
              : undefined;
            if (rawNativeResult !== undefined)
              nativePresentations.set(toolCallId, {
                result: rawNativeResult,
                metadata: nativeToolMetadata(
                  nativeForwarding,
                  meta.serverId,
                  toolCallId,
                  accountByCall.get(toolCallId),
                ),
              });
            if (!caseDenied && (errorEvent || outputError) && rawNativeResult === undefined) {
              emitToolOutputError(writer, {
                toolCallId,
                errorText: outputError ?? harnessToolErrorText(part),
                providerExecuted: true,
              });
            } else {
              emitToolOutput(writer, {
                toolCallId,
                output: hasRawHostExecuted && !errorEvent ? modelOutput : enhancedApps ? output : (rawNativeResult ?? output),
                providerMetadata: hasRawHostExecuted && !errorEvent
                  ? mergeMcpOriginalResult({ mcpjam: { resultPresentation: true } }, hostPresentation)
                  : nativeToolMetadata(
                  nativeForwarding,
                  meta.serverId,
                  toolCallId,
                  accountByCall.get(toolCallId),
                  rawNativeResult,
                ),
                providerExecuted: true,
              });
            }
            // A policy block is neither a tool result nor a tool span: it never
            // reached the server, so counting it as either would attribute a
            // MCPJam refusal to the customer's tool (a `notMeasured` +
            // `blockedByPolicy` outcome, never `failed`). It stays in the
            // transcript below, because the model did see the refusal.
            if (!policyBlock) {
              const appResult = rawNativeResult === undefined && meta.serverId &&
                !hasRawHostExecuted && !isError && nativeMcpDelivery &&
                harnessAdapter.id === "claude-code"
                ? claudeNativeMcpContentResult(output)
                : rawNativeResult;
              // Record a tool span for the turn trace (cumulative; snapshotted
              // into each onStepFinish and the final PersistedTurnTrace.spans).
              const toolSpan: EvalTraceSpan = {
                id: crypto.randomUUID(),
                name: meta.toolName,
                category: "tool",
                // Turn-relative offsets (see the llm span above).
                ...createOffsetInterval(
                  traceBaseMs,
                  toolStartMs.get(toolCallId) ?? Date.now(),
                  Date.now(),
                ),
                promptIndex,
                stepIndex,
                status: isError ? "error" : "ok",
                ...(clientDenial === "refused" ? { clientDenial } : {}),
                ...(deniedByPersona ? { clientRefused: true } : {}),
                toolCallId,
                toolName: meta.toolName,
                toolOrigin:
                  toolMeta.get(toolCallId)?.toolOrigin ??
                  harnessToolOrigin({
                    rawToolName: String((part as { toolName?: unknown }).toolName ?? meta.toolName),
                    toolName: meta.toolName,
                    serverId: meta.serverId,
                    harnessId: harnessAdapter.id,
                    hostTools: hostExecutedTools,
                    nativeTools: harnessAdapter.listBuiltinTools?.() ?? [],
                  }),
                ...(meta.serverId ? { serverId: meta.serverId } : {}),
                ...(accountByCall.get(toolCallId)
                  ? {
                      connectionId: accountByCall.get(toolCallId)!.connectionId,
                    }
                  : {}),
                ...(toolMeta.get(toolCallId)?.skill
                  ? { skill: toolMeta.get(toolCallId)!.skill }
                  : {}),
                ...hostExecutedCallFields.get(toolCallId),
              };
              capturedSpans.push(toolSpan);
              await onToolResult?.({
                toolCallId,
                toolName: meta.toolName,
                output,
                ...(appResult !== undefined ? { rawResult: withoutClientDenial(appResult) } : {}),
                isError,
                ...(clientDenial ? { notDispatched: true as const } : {}),
                ...(toolSpan.clientRefused || toolSpan.clientDenial === "refused"
                  ? { refusalSpan: toolSpan }
                  : {}),
                stepIndex,
                promptIndex,
                serverId: meta.serverId,
              });
              hostExecutedCallFields.delete(toolCallId);
            }
            // `!policyBlock` for the SAME reason the result and span above
            // exclude it: a policy block never reached the server, so no tool
            // ran. Counting it here would let a turn whose every call MCPJam
            // refused look like a turn that did work — and the entitlement-wall
            // check reads this counter to decide whether an "upgrade your plan"
            // answer is a real answer. A blocked call plus that text is exactly
            // the case where the wall must still be caught.
            if (harnessTurnEvidence.recordToolExecution(toolCallId, policyBlock !== null || !!clientDenial, isError))
              successfulToolCalls += 1;
            pendingResults.push({
              toolCallId,
              toolName: meta.toolName,
              output: hasRawHostExecuted && !errorEvent ? withoutClientDenial(modelOutput) : output,
              isError,
              caseDenied,
              ...(meta.serverId ? { serverId: meta.serverId } : {}),
            });
          } else if (type === "file-change") {
            // Some runtimes (Codex) report file mutations as a `file-change`
            // stream part that does NOT originate from a model-callable tool.
            // Surface it as a synthetic NATIVE provider-executed tool (serverId
            // undefined, like Bash) so it flows through the same UI emit + trace
            // span + transcript path. No serverId ⇒ eval MCP-tool matching
            // ignores it automatically. Only adapters that declare a
            // `fileChangeToolName` emit these (Claude Code does not).
            const fcName = harnessAdapter.fileChangeToolName;
            if (fcName) {
              // Begins a new step after prior results; close any open text block.
              if (pendingResults.length > 0) {
                flushSegment();
                finishStep();
              }
              if (textId !== undefined) {
                emitTextEnd(writer, textId);
                textId = undefined;
              }
              const toolCallId = crypto.randomUUID();
              const input = coerceToolInput({
                event: (part as { event?: unknown }).event,
                path: (part as { path?: unknown }).path,
              });
              // This is a completed mutation even if Stop interrupts its UI callbacks.
              observedHarnessToolCalls.push({ toolCallId, toolName: fcName, input });
              harnessTurnEvidence.recordToolExecution(toolCallId, false, false);
              const startMs = Date.now();
              toolMeta.set(toolCallId, {
                toolName: fcName,
                toolOrigin: "native",
              });
              toolSetForTrace[fcName] = {};
              emitToolInput(writer, {
                toolCallId,
                toolName: fcName,
                input,
                providerExecuted: true,
              });
              emittedAnyVisiblePart = true;
              await onToolCall?.({
                toolCallId,
                toolName: fcName,
                input,
                stepIndex,
                promptIndex,
                // Native file mutation — not an MCP-server tool.
                serverId: undefined,
              });
              assistantParts.push({
                type: "tool-call",
                toolCallId,
                toolName: fcName,
                input,
                providerExecuted: true,
              });
              // The part is self-contained (no separate result frame) — emit a
              // matching result immediately so the pair stays balanced.
              emitToolOutput(writer, {
                toolCallId,
                output: input,
                providerExecuted: true,
              });
              await onToolResult?.({
                toolCallId,
                toolName: fcName,
                output: input,
                isError: false,
                stepIndex,
                promptIndex,
                serverId: undefined,
              });
              capturedSpans.push({
                id: crypto.randomUUID(),
                name: fcName,
                category: "tool",
                ...createOffsetInterval(traceBaseMs, startMs, Date.now()),
                promptIndex,
                stepIndex,
                status: "ok",
                toolCallId,
                toolName: fcName,
                toolOrigin: "native",
              });
              pendingResults.push({
                toolCallId,
                toolName: fcName,
                output: input,
                isError: false,
              });
            }
          } else if (type === "tool-approval-request") {
            // WS3: the turn paused awaiting a tool approval. Surface MCPJam's
            // approval chunk (the SAME one the emulated engine emits → zero
            // client changes), close open blocks, and break — the finally
            // suspends the turn and commits the continuation (awaitingApproval).
            // NOTE: how the pause surfaces (this stream part vs turnState/
            // stream-end for built-in permissionMode tools) needs live
            // confirmation; host-tool `toolApproval` reliably emits this part.
            // Fail closed without a continuity lane: the finally can only
            // suspend + commit the continuation when `continuity` exists, so
            // emitting the approval chunk here would show the user a prompt
            // for a turn that can never resume.
            if (!continuity) {
              throw new Error(
                "Tool approval requested on a turn without a resumable harness session; aborting instead of pausing unresumably.",
              );
            }
            const approvalId = String(
              (part as { approvalId?: unknown }).approvalId ??
                crypto.randomUUID(),
            );
            // HarnessAgent's fullStream nests the call under `toolCall`
            // (`{ approvalId, toolCall: { toolCallId, … } }`); a flat
            // `toolCallId` is the adapter-level shape. Without the nested read
            // the UI got an empty id and could not render the approval.
            const approvalPart = part as {
              toolCall?: { toolCallId?: unknown };
              toolCallId?: unknown;
            };
            const toolCallId = String(
              approvalPart.toolCall?.toolCallId ?? approvalPart.toolCallId ?? "",
            );
            if (!toolCallId) {
              throw new Error("Tool approval request is missing its tool call id.");
            }
            closeReasoning();
            if (textId !== undefined) {
              emitTextEnd(writer, textId);
              textId = undefined;
            }
            assistantParts.push({ type: "tool-approval-request", approvalId, toolCallId });
            emitToolApprovalRequest(writer, { approvalId, toolCallId });
            pendingApprovalIds.push(approvalId);
            harnessTurnEvidence.recordApprovalBinding({ approvalId, toolCallId });
            harnessTurnEvidence.recordNotDispatchedToolCall(toolCallId);
            pausedForApproval = true;
            // The SDK settles the pause after this event, publishing buffered
            // results first. Cancelling its iterator here loses those results
            // and can leave the saved continuation without a pending turn.
            continue;
          } else if (type === "raw") {
            const rawValue = (part as { rawValue?: unknown }).rawValue;
            if (harnessAdapter.hostToolApprovalAtRuntime && hostToolCancellation.cancel(rawValue)) continue;
            // The Claude Code bridge's background drain: progress becomes a
            // transient chunk; notices are logged too, because the bridge's
            // own warnings only ever reach its stderr.
            const drainInfo = harnessBackgroundTaskInfoFromRaw(rawValue);
            if (drainInfo) {
              writeBackgroundTaskChunk(drainInfo);
              if (drainInfo.kind === "task") {
                closeReasoning();
                if (textId !== undefined) {
                  emitTextEnd(writer, textId);
                  textId = undefined;
                }
                splitNextText = true;
              } else if (drainInfo.kind === "notice") {
                logger.info(`[harness][background-drain] ${drainInfo.reason}`, {
                  harness: harnessAdapter.id,
                });
                if (drainInfo.reason === "follow-up") {
                  backgroundDrainActive = false;
                  // The follow-up streams on its own; the keepalive is only
                  // for the silent wait.
                  stopDrainKeepalive();
                } else if (drainInfo.reason === "draining") {
                  backgroundDrainActive = true;
                  if (!drainKeepalive) {
                    drainKeepalive = setInterval(
                      () => writeBackgroundTaskChunk({ kind: "keepalive" }),
                      HARNESS_DRAIN_KEEPALIVE_MS,
                    );
                    drainKeepalive.unref?.();
                  }
                }
              }
              continue;
            }
            // A Claude Code subagent's step: shown on its Agent call's card,
            // never part of the transcript, the spans or the text.
            const subagentStep = harnessSubagentStepFromRaw(rawValue);
            if (subagentStep) {
              writer.write({
                type: "data-harness-subagent-step",
                data: subagentStep,
                transient: true,
              } as unknown as UIMessageChunk);
              continue;
            }
            // Codex's plan for the turn: one checklist part, replaced in
            // place on every update (the notification carries the whole plan).
            const plan = harnessPlanFromRaw(rawValue);
            if (plan) {
              writer.write({
                type: "data-harness-plan",
                id: `harness-plan-${plan.turnId ?? harnessPlanFallbackId}`,
                data: plan.plan,
              } as unknown as UIMessageChunk);
              continue;
            }
            // A running Codex command's output, live. Bounded per command:
            // the full output still arrives as the tool call's result.
            const toolOutput = harnessToolOutputFromRaw(rawValue);
            if (toolOutput) {
              const sent = liveOutputChars.get(toolOutput.toolCallId) ?? 0;
              if (sent < HARNESS_LIVE_OUTPUT_MAX_CHARS) {
                const delta = toolOutput.delta.slice(
                  0,
                  HARNESS_LIVE_OUTPUT_MAX_CHARS - sent,
                );
                liveOutputChars.set(toolOutput.toolCallId, sent + delta.length);
                writer.write({
                  type: "data-harness-tool-output",
                  data: { toolCallId: toolOutput.toolCallId, delta },
                  transient: true,
                } as unknown as UIMessageChunk);
              }
              continue;
            }
            // Otherwise a passthrough of the runtime's own protocol message.
            // Only a typed, terminal model-call failure is kept.
            const evidence = codexProviderEvidenceFromNotification(rawValue);
            if (evidence) rawProviderEvidence = evidence;
          } else if (type === "finish-step") {
            const reported = liveChatTraceUsageFromAiSdk(part.usage);
            // Some bridges synthesize an all-zero finish when no usage arrived.
            if (reported && Object.values(reported).some((value) => value > 0)) {
              stepUsage = stepUsage ? mergeLiveChatTraceUsage(stepUsage, reported) : reported;
              drainStepUsage = drainStepUsage ? mergeLiveChatTraceUsage(drainStepUsage, reported) : reported;
            }
          } else if (type === "finish") {
            const fr = (part as { finishReason?: unknown }).finishReason;
            if (typeof fr === "string" && fr)
              turnFinishReason = fr as FinishReason;
            const u =
              (part as { totalUsage?: unknown; usage?: unknown }).totalUsage ??
              (part as { usage?: unknown }).usage;
            const reported = liveChatTraceUsageFromAiSdk(u);
            if (reported && Object.values(reported).some((value) => value > 0)) usage = reported;
          }
        }
        nativeStreamClosed = lastPartWasStop;
        // Close any open text block first so BOTH the cancelled and normal
        // paths leave a balanced UI stream.
        closeReasoning();
        if (textId !== undefined) emitTextEnd(writer, textId);
        textId = undefined;
        stopDrainKeepalive();
        // The stream can also end on its own when a Stop lands (the agent
        // settles the turn as aborted). During a drain that is the end of the
        // wait, not of the turn: the answer is already here.
        if (
          !aborted &&
          !drainEndedByAbort &&
          effectiveAbortSignal.aborted &&
          drainCanEndOnAbort()
        ) {
          drainEndedByAbort = true;
        }
        if (effectiveAbortSignal.aborted && !drainEndedByAbort) aborted = true;
        if (drainEndedByAbort) {
          logger.info(
            "[harness][background-drain] ended by a stop or deadline; keeping the delivered answer",
            { harness: harnessAdapter.id },
          );
          usage ??= drainStepUsage;
        }

        // Cancelled mid-stream: do NOT drain res.text (it would block until the
        // full harness run finishes). The finally below destroys the harness
        // session, stopping the in-sandbox Claude Code run.
        if (isLivenessFailure()) throw effectiveAbortSignal.reason;
        if (aborted) {
          markStreamEnded();
          return;
        }

        // Paused awaiting approval or form input. Do NOT `await res.text` — the turn
        // hasn't finished (it's suspended), so awaiting it would hang. Close
        // open blocks, emit a finish (tool-calls = "ended awaiting tool
        // resolution"), and let the finally suspend + commit the continuation.
        // runSucceeded stays false because the turn is still pending.
        // onFinishEngine saves the transcript for an approval pause. For a
        // public API form, the caller route reads the committed checkpoint and
        // saves the transcript when the resumed turn completes.
        if (pausedForApproval || apiForm.pending) {
          closeReasoning();
          flushSegment();
          finishStep();
          emitFinish(writer, {
            finishReason: "tool-calls" as FinishReason,
            messageMetadata: usage,
          });
          // turn_finish WITHOUT driver.finishTurn — that would mark a
          // suspended turn succeeded, and hand its commit to the ingest.
          activeDriver.usage = usage;
          activeDriver.finishReason = "tool-calls" as FinishReason;
          activeDriver.emitErrorTurnFinish(writer);
          markStreamEnded();
          return;
        }
        if (pausedForScopeStepUp) {
          closeReasoning();
          flushSegment();
          finishStep();
          finishScopePause = () => {
            emitFinish(writer, { finishReason: "tool-calls" as FinishReason, messageMetadata: usage });
            activeDriver.usage = usage;
            activeDriver.emitErrorTurnFinish(writer);
          };
          if (!managedHandoffUncommitted) finishScopePause();
          markStreamEnded();
          return;
        }

        // The AI SDK terminal result is authoritative for the final assistant
        // answer + usage. `res.text` settles the complete answer even when the
        // bridge delivered it as a final result rather than streamed
        // `text-delta` parts. Drain it before building the persisted transcript.
        // Not after a drain ended by a stop: the agent settled the turn as
        // aborted, so `res.text` rejects. What streamed is the answer.
        let finalText: string | undefined;
        if (drainEndedByAbort) {
          Promise.resolve(res.text).catch(() => {});
        } else {
          finalText = await res.text;
        }
        closeReasoning();

        // ENTITLEMENT WALL (external-account harnesses only). Cursor answers a
        // plan-gated request with a normal, successful-looking turn whose whole
        // text is an upgrade notice — so without this check chat would persist
        // it as the assistant's answer and an eval would SCORE it, producing a
        // verdict about a model that never ran. Fail the turn instead. The rule
        // is deliberately narrow (exact text, no successful tool call, plain
        // stop); see `external-account-plan-wall.ts` for why each condition is
        // there and why a substring match would be wrong.
        if (
          externalAccountAuth &&
          isExternalAccountPlanWallTurn({
            finalText,
            finishReason: turnFinishReason,
            successfulToolCalls,
          })
        ) {
          throw externalAccountPlanWallError(harnessAdapter.displayName);
        }

        // Settle cumulative usage + finish reason on the driver NOW — usage is
        // known from the finish part. Set before the completeness fallback below
        // so the synthesized tool step's finishStep() (and every step settling
        // after this point) reports the known cumulative turnUsage, not undefined.
        activeDriver.usage = usage;
        activeDriver.finishReason = turnFinishReason;

        // Completeness reconciliation against the authoritative result: if the
        // live stream yielded no assistant text (answer arrived as a final
        // result, not deltas), the hand-built transcript + UI projection would
        // be blank on an otherwise-successful turn. Project the authoritative
        // `res.text` into both the UI stream and the persisted assistant
        // message so live render + persistence match the terminal result.
        if (
          !emittedAnyText &&
          typeof finalText === "string" &&
          finalText.trim().length > 0
        ) {
          // Final assistant text after tool results begins the next step — flush
          // the pending tool segment FIRST (mirrors the `text-delta` path),
          // otherwise the synthesized text would be appended to the same
          // assistant message as the preceding tool-call, persisting
          // assistant(tool-call + text) → tool instead of the correct
          // assistant(tool-call) → tool → assistant(text) ordering.
          if (pendingResults.length > 0) {
            flushSegment();
            finishStep();
          }
          projectAssistantText(finalText);
        }

        if (!emittedAnyVisiblePart) {
          const streamTypes =
            [...seenHarnessPartTypes].sort().join(",") || "none";
          const finalTextLength =
            typeof finalText === "string" ? finalText.length : 0;
          logger.warn(
            `[harness] completed without visible chat parts; streamTypes=${streamTypes}; finalTextLength=${finalTextLength}`,
          );
          projectAssistantText(HARNESS_EMPTY_VISIBLE_OUTPUT_TEXT);
        }

        // Flush the final step's assistant message + its tool results. Earlier
        // steps were flushed as new assistant content arrived after results, so
        // the persisted history preserves assistant → tool → assistant ordering.
        flushSegment();
        // Final step settles now that usage is known from the finish part.
        finishStep();
        emitFinish(writer, {
          finishReason: turnFinishReason,
          messageMetadata: usage,
        });
        // Shared ritual: write turn_finish + mark success (finish chunk already
        // emitted above).
        activeDriver.finishTurn(writer, { alreadyEmittedFinish: true });
        runSucceeded = true;
        const tStream = turnEvent.mark("stream");
        markStreamEnded(tStream);
        // Whether the box's runtime came from the baked template or was
        // installed this turn (and if so why), plus the pinned versions —
        // empty on the local path. Inlined for the console, and passed as
        // context too: Axiom keeps the context, and the bake-miss monitor
        // reads those fields (mcpjam-backend templates/computer/OPS.md). A
        // failed turn reports the same fields as `[harness][bootstrap]`.
        const bootstrapLog = harnessBootstrapLogFields(
          await harnessBootstrapObservation(sandbox),
          harnessAdapter.pinnedRuntimeVersion,
        );
        // Values inlined into the message — the console drops the 2nd arg.
        logger.info(
          `[harness][timing] claim=${tClaim - tStart}ms boxWake=${
            tSandbox - tClaim
          }ms brokerStart=${tBroker - tSandbox}ms sessionConnect=${
            tConnect - tBroker
          }ms dispatchSetup=${tDispatch - tStart}ms modelStream=${tStream - tConnect}ms total=${
            tStream - tStart
          }ms resumed=${resumedSession}${turnTiming?.text() ?? ""}${bootstrapLog.text}`,
          // `harnessId` rides both outcome lines so the feature-health monitor
          // can compare failed against completed turns per harness. The route's
          // stages and `firstTextMs` are measured from the start of the request.
          {
            ...bootstrapLog.context,
            ...turnTiming?.fields(),
            harnessId: harnessAdapter.id,
          },
        );
        if (localPrepared !== null) {
          // Its own line, with LOCAL-only names.
          //
          // Not folded into the line above, and the names are not reused: the
          // cloud fields mean "reserve and wake an E2B box" and "install an
          // egress transform", and neither happened here. A local turn
          // reporting `boxWake` would be a metric that reads as a box wake and
          // is not one — which is how a dashboard ends up averaging two
          // different things under one name.
          //
          // Durations and a boolean. No path, no machine id, no digest.
          logger.info(
            `[harness][timing][local] runtimeVerify=${
              localPrepared.timings.localRuntimeVerifyMs
            }ms gatewayReady=${
              localPrepared.timings.localGatewayReadyMs
            }ms permissionMode=${localPrepared.permissionMode} resumed=${resumedSession}`,
          );
        }
        if (installedRuntimeVersion) {
          // Its own line, and greppable: the canary alert watches for this
          // value CHANGING between sessions of the same harness, which is not a
          // question the timing line above could answer.
          logger.info(
            `[harness][runtime-version] harness=${harnessAdapter.id} version=${installedRuntimeVersion}`,
          );
        }
      } finally {
        markStreamEnded();
        if (scopeStepUpCreation) await scopeStepUpCreation;
        captureFinalizationEvidence(suspendedState);
        if (effectiveAbortSignal.aborted && !drainEndedByAbort) aborted = true;
        const evidence = capturedHarnessFinalizationEvidence;
        // A stopped native stream may have missed an action before its first event.
        unobservedInterruptedAction = aborted &&
          modelInvoked && !nativeStreamClosed && evidence?.sdkHasUnfinishedTurn === true &&
          !evidence.pendingApprovals.length && !evidence.pendingApprovalBindings.length &&
          !evidence.suspendedScopeToolCallId && !observedActionIds().length;
        stopHeartbeat?.();
        stopDrainKeepalive();
        let credentialCleanupError: unknown;
        try {
          await removeTurnRuntimeCredentials();
        } catch (error) {
          credentialCleanupError = error;
          runSucceeded = false;
          pausedForApproval = false;
        }
        try {
          // Turn-end adoption: sync filesystem-installed skills up into Convex
          // while the session is still LIVE (before detach/destroy below). Only on
          // a clean success — never on abort/error/pausedForApproval — and only
          // for a skills-capable adapter with a healthy fetch (`runtimeSkills`),
          // outside guest/swarm scopes (v1 skips `executionScope`). Fully
          // fail-soft. NOTE: a fresh adoption adds a new skillId to the runtime set
          // NEXT turn, so the runtime fingerprint intentionally forks then (the
          // adapter (re)writes on the fresh start) — expected, not a bug.
          //
          // See `shouldAdoptSandboxSkills` for why each condition is there —
          // in particular why a PINNED turn and the hosted app never adopt.
          if (
            shouldAdoptSandboxSkills({
              runSucceeded,
              aborted,
              pausedForApproval,
              supportsSkills: harnessAdapter.supportsSkills,
              runtimeSkillsKnown: runtimeSkills !== null,
              skillsArePinned,
              hasExecutionScope: Boolean(executionScope),
              hasCredentials: Boolean(authHeader && projectId),
              hasFileSession: Boolean(sandboxFileSession),
            }) &&
            authHeader &&
            projectId &&
            sandboxFileSession
          ) {
            const fileSession = sandboxFileSession;
            const { adopted } = await currentAuthorization().then((authHeader) => adoptSandboxSkills({
              session: fileSession,
              authHeader,
              projectId,
              // Names already delivered as cloud skills this turn are the adapter's
              // own dirs — not adoptions.
              managedNames: new Set(boxSkills?.deliver.map((s) => s.name)),
              skillsBase: boxSkillsFolder(harnessAdapter.skills, skillsHome),
              // The turn's `abortSignal` bounded nothing here: this branch only
              // runs on a CLEAN success, where that signal is by definition not
              // aborted. Compose it with a deadline so a stalled adoption can't
              // hold the turn open (and a real abort still cancels immediately).
              signal: abortSignal
                ? AbortSignal.any([
                    abortSignal,
                    AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS),
                  ])
                : AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS),
            })).catch(() => ({
              adopted: [] as { skillId: string; name: string }[],
            }));
            // Only TRUE 'adopted' dirs become managed (decision 3b): never convert
            // a hand-placed dir into a cloud-deletable cache.
            if (adopted.length > 0) {
              await appendManagedSkills({
                session: fileSession,
                skills: adopted,
                skillsBase: boxSkillsFolder(harnessAdapter.skills, skillsHome),
              }).catch(() => {});
            }
          }
          // On a clean turn with continuity: detach to park the live bridge and
          // get a warm resume payload, then BUILD the commit (don't send it
          // here). The commit rides /ingest-chat atomically with the transcript
          // in onFinishEngine so transcript + sidecar advance together. On
          // abort/error: keep the lease when this turn may have dispatched a tool.
          if (managedScopeHandoff && continuity?.owner.ownerType === "direct-chat" &&
              !aborted && !turnErrored && !pausedForApproval && !credentialCleanupError) {
            const event = managedScopeHandoff;
            suspensionStarted = session.hasUnfinishedTurn();
            await finalizeManagedScopeStepUp({
              event,
              suspend: suspensionStarted ? () => session.suspendTurn() : undefined,
              capture: (state) => { suspendedState = state; captureFinalizationEvidence(state); return capturedHarnessFinalizationEvidence; },
              commit: (state, marker) => commitSuspendedState(continuity, state, org.commitState(marker), false),
              destroy: () => suspendedState ? destroySuspension() : session.destroy(),
            });
            managedHandoffUncommitted = false;
            emitScopeStepUpRequiredChunk(writer, event);
            finishScopePause?.();
          } else if (pausedForApproval && !managedHandoffUncommitted && continuity && !aborted) {
            // WS3: keep the runtime/sandbox alive (suspendTurn, NOT stop) and
            // standalone-commit the continuation with awaitingApproval. The
            // commit releases the MCPJam lease (don't hold it across the human
            // decision — it would TTL-expire); the next request re-claims the
            // lane and resumes via continueFrom. The continuation goes through
            // the standalone endpoint, never the ingest: onFinishEngine saves
            // this paused turn's transcript WITHOUT a sidecar commit, because
            // this commit has already advanced the state version and released
            // the lease, so an ingest carrying it would be refused.
            effectiveAbortSignal.throwIfAborted();
            suspensionStarted = true;
            const continueState = await session.suspendTurn();
            suspendedState = continueState;
            captureFinalizationEvidence(continueState);
            effectiveAbortSignal.throwIfAborted();
            const apiApproval = options.harnessApiApproval;
            const ok = await commitSuspendedState(
              continuity,
              continueState,
              org.commitState(pausedState(approvalPolicyStamp ? stampNativeForwardingPolicy(continueState, approvalPolicyStamp) : continueState)),
              true,
              {
                guardedApprovalIds: warmAgentPilot || apiApproval ? pendingApprovalIds : undefined,
                apiPause: apiApproval && {
                  turnId: apiApproval.turnId,
                  executionOwnerToken: apiApproval.executionOwnerToken,
                  hostConfigId: apiApproval.hostConfigId,
                  resumeRequestJson: apiApproval.resumeRequestJson,
                },
              },
            );
            effectiveAbortSignal.throwIfAborted();
            retainLocalState ||= ok;
            if (!ok && !localPrepared) {
              await destroySuspension();
              suspendedState = undefined;
              if (!mustRetainHarnessLease()) await releaseHarnessLease?.();
            }
            if (!ok && options.harnessApiApproval) throw new Error("The runtime could not save this approval. Start a new turn.");
            // A runtime whose pending approval lives in its process (Codex
            // app-server) is PARKED rather than torn down: the decision has to
            // reach this exact process. Model traffic is held and the lease
            // revoked now; a Stop, the idle TTL or a process death ends it.
            // Only once the continuation is committed — an uncommitted pause
            // can never be continued, so there is nothing to keep alive for.
            if (
              ok &&
              localPrepared &&
              harnessAdapter.liveApprovalRuntime &&
              pendingApprovalIds.length > 0
            ) {
              const generation = bridgeGenerationOf(continueState);
              if (generation) {
                const park = localPrepared.park({
                  generation,
                  pendingApprovalIds,
                });
                if (park) {
                  localParked = true;
                  localTeardown = null;
                  honourStopAfterPark(park);
                }
              }
            }
          } else if (apiForm.pending) {
            const form = await apiForm.pending();
            suspensionStarted = true;
            suspendedState = form.continueState;
            if (credentialCleanupError) throw credentialCleanupError;
            const ok = !managedHandoffUncommitted && continuity?.laneId && await commitApiFormSuspension(form, {
              owner: continuity.owner,
              leaseId: continuity.leaseId,
              expectedStateVersion: continuity.stateVersion,
              harnessSessionId: session.sessionId,
              computerId,
              runtimeFingerprint,
              bearer: await currentAuthorization(),
              signal: AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS),
            }, (state) => org.commitState(approvalPolicyStamp ? stampNativeForwardingPolicy(state, approvalPolicyStamp) : state));
            if (!ok) throw new Error("The runtime could not commit this form pause. Start a new turn.");
            localStateCommitted = true;
            retainLocalState = true;
          } else if (!managedHandoffUncommitted && continuity && !aborted && !runSucceeded && !credentialCleanupError && session.hasUnfinishedTurn()) {
            suspensionStarted = true;
            failedSuspensionUncommitted = true;
            suspendedState = await session.suspendTurn();
            captureFinalizationEvidence(suspendedState);
            const evidence = capturedHarnessFinalizationEvidence;
            // Losing a stream before its final frame cannot exclude an unseen call.
            const beforeDispatch = (!modelInvoked || nativeStreamClosed) && !resumeFromApproval &&
              evidence && !evidence.pendingApprovals.length && !evidence.pendingApprovalBindings.length &&
              !evidence.suspendedScopeToolCallId && !harnessTurnHasUncommittedAction(evidence, observedActionIds(), true);
            if (!beforeDispatch) {
              failedSuspensionUncommitted = !await commitSuspendedState(continuity, suspendedState, org.commitState(suspendedState), false);
            }
            await destroySuspension();
            suspendedState = undefined;
            if (beforeDispatch) {
              abandonedBeforeDispatch = true;
              failedSuspensionUncommitted = false;
              captureFinalizationEvidence();
              if (!localPrepared) await releaseHarnessLease?.();
            }
          } else if (!managedHandoffUncommitted && runSucceeded && !aborted && continuity) {
            captureFinalizationEvidence();
            const resumeState = await session.detach();
            const commitOwner =
              continuity.owner.ownerType === "eval-case"
                ? evalHarnessCommitOwner(continuity.owner)
                : {
              ownerType: continuity.owner.ownerType as
                | "direct-chat"
                | "scenario-chat"
                | "swarm-chat",
              chatSessionId: continuity.owner.chatSessionId as string,
              ...(continuity.owner.scenarioId
                ? { scenarioId: continuity.owner.scenarioId }
                : {}),
                  };
            capturedHarnessCommit = {
              ...commitOwner,
              leaseId: continuity.leaseId,
              expectedStateVersion: continuity.stateVersion,
              harnessId: harnessAdapter.id,
              harnessSessionId: session.sessionId,
              resumeState: org.commitState(resumeState),
              computerId,
              runtimeFingerprint,
              // Persist only a real (ok:true) hash; omit on failure so the
              // backend keeps the prior stored hash (no empty-hash regression).
              ...(skillsHash !== undefined ? { skillsHash } : {}),
              // Phase 3: the ingest commit re-resolves the guest's own lane.
              ...(executionScope ? { executionScope } : {}),
            };
            // Keep the local runtime for the next turn instead of stopping it.
            keptPark = keptRuntime && localPrepared ? await localPrepared.parkTurn({ kept: keptRuntime, resumeState, stateVersion: continuity.stateVersion + 1, toolCalls: observedHarnessToolCalls }) : null;
            if (keptPark) {
              localParked = true;
              localTeardown = null;
              honourStopAfterPark(keptPark);
            }
            saveSnapshotAfterCommit = sessionSnapshotSaver({
              hosted: !localPrepared && !warmAgentPilot,
              session: sandboxFileSession,
              owner: continuity.owner,
              harnessSessionId: session.sessionId,
              stateVersion: continuity.stateVersion + 1,
              resumeState,
              workDir: sandboxWorkDir,
              secrets: secretsUnavailable ? undefined : runtimeSecretsOverride,
              getBearer: cleanupAuthorization,
            });
          } else {
            captureFinalizationEvidence(suspendedState);
            if (localPrepared && retainLocalState) await session.stop();
            else await session.destroy();
            if (continuity && !localPrepared && !mustRetainHarnessLease(true)) {
              await releaseHarnessLease?.();
            }
          }
        } catch (finalizeErr) {
          if (effectiveAbortSignal.aborted && !drainEndedByAbort) aborted = true;
          logger.warn(
            "[harness] session finalize failed; sidecar not committed",
            { error: finalizeErr },
          );
          // stop()/destroy() threw → no resume payload to commit. Drop any
          // half-built commit and retain the lane if dispatch cannot be ruled out.
          capturedHarnessCommit = undefined;
          if (finalizeErr instanceof ApiFormCommitUnconfirmedError) {
            failedSuspensionUncommitted = true;
            retainLocalState = true;
            throw finalizeErr;
          }
          if (suspensionStarted && !localPrepared) {
            try {
              await destroySuspension();
            } catch (error) {
              logger.warn("[harness] suspended runtime cleanup failed", { error });
            }
          }
          if (!localPrepared && !mustRetainHarnessLease(true)) {
            await releaseHarnessLease?.();
          }
          if (runSucceeded) turnErrored = true; // The model finished, but its native checkpoint failed.
          if (turnErrored || options.harnessApiApproval || apiForm.pending) throw finalizeErr;
        }
        if (credentialCleanupError) throw credentialCleanupError;
        if (managedHandoffUncommitted && !aborted) throw new Error(
          "Couldn't confirm the pending action for server authorization. Check whether it ran before starting a new chat.",
        );
      }
    } catch (err) {
      if (!sessionEstablished && boxSkillsWritten) {
        reportBoxSkillsWritten(boxSkillsWritten);
      }
      if (gate?.failure) return;
      const unconfirmedCheckpoint = err instanceof ApiFormCommitUnconfirmedError;
      const livenessFailed = isLivenessFailure();
      if (!unconfirmedCheckpoint && !livenessFailed && (effectiveAbortSignal.aborted || isAbortError(err))) {
        aborted = true;
        return;
      }
      turnErrored = true;
      // A bridge's typed provider failure is a PLAIN OBJECT (the harness wire
      // flattens Error instances), so `String(err)` would read
      // "[object Object]". Its structured fields ride separately below.
      const rawErrorText = livenessFailed && !unconfirmedCheckpoint
        ? "This turn lost access to its runtime. Check any tool results before trying again."
        : harnessFailureMessageOf(err);
      if (!livenessFailed) reportToolNameRejection(err, provider, harnessAdapter.id);
      const evidence = harnessFailureEvidenceOf(err) ?? rawProviderEvidence;
      const failedTurn = await org.failedTurnEvidence(evidence, modelInvoked);
      const typedEvidence = failedTurn.evidence;
      const errorText = !livenessFailed && sourceType === "direct" &&
        modelEndpoint === "platform" && typedEvidence?.source === "harness_runtime" &&
        typedEvidence.code === "spend_admission"
        ? `Couldn't run ${harnessAdapter.displayName}. Your current plan doesn't cover this request with the credits available. Choose another client or ask an organization admin to review your plan and credits.`
        : rawErrorText;
      // A runtime's provider failure says whose endpoint it came from.
      const failureEvidence =
        typedEvidence?.source === "harness_runtime" && modelEndpoint
          ? { ...typedEvidence, endpoint: modelEndpoint }
          : typedEvidence;
      // Reporter, not a bare logger.error: the old call captured to Sentry
      // unconditionally and left no typed record (the response is a 200
      // stream the HTTP failure events never see). Classify first, page only
      // on origin=mcpjam, emit route.operation.failed.
      const report = failureReporter({
        message: "[harness] turn failed",
        error: err,
        source: "chat.harness-turn",
        hop: "user_server_hop",
        transport: "http_stream",
        context: { promptIndex, harnessId: harnessAdapter.id },
      });
      // A turn-time install that failed (the pnpm 11 / deny-all egress class)
      // never reaches the timing line, so the failure path reports the
      // bootstrap too. Not awaited: the bounded manifest probe must not delay
      // the error the client is waiting for.
      void logHarnessBootstrapOnFailure(
        bakeObservedSandbox,
        harnessAdapter.pinnedRuntimeVersion,
        harnessAdapter.id,
      );
      // Close any open text block so the UI stream stays balanced.
      closeReasoning();
      if (textId !== undefined) emitTextEnd(writer, textId);
      const failureText = failedTurnErrorText(
        errorText,
        failureEvidence?.code,
        failedTurn.recovery,
      );
      emitError(writer, failureText.streamText);
      // A mid-stream failure still gets a final snapshot + turn_finish so the
      // Trace tab renders what happened (parity with runChatEngineLoop). Guarded
      // by the driver's `traceStarted` so a pre-stream failure emits no phantom
      // turn.
      if (driver?.traceStarted) {
        driver.usage = usage;
        emitTraceSnapshot(
          writer,
          messageHistory,
          toolSetForTrace as unknown as ToolSet,
          driver.snapshotContext(messageHistory),
        );
        driver.emitErrorTurnFinish(writer);
      }
      onEngineError?.({
        message: errorText,
        rawText: failedTurn.recovery ? failureText.rawText : rawErrorText,
        ...(unconfirmedCheckpoint ? { code: ApiFormCommitUnconfirmedError.code } : {}),
        promptIndex,
        // This catch covers the WHOLE turn, preparation included: the throws
        // for a missing projectId, a missing auth bearer and disabled broker
        // delivery all land here, and none of them ever reached a model.
        //
        // The flag is set at the HANDOVER, not once the stream is running, so
        // a provider that rejects the request outright still reads as the
        // model's failure rather than ours.
        phase: modelInvoked ? "stream" : "setup",
        // STRUCTURED evidence, preserved from the producer that knew it: a
        // typed setup step, a bridge's typed provider failure, or Codex's
        // terminal `codexErrorInfo`. Absent when the producer had none — the
        // failure then stays unclassified rather than being guessed from the
        // sentence above.
        ...(failureEvidence ? { infra: failureEvidence } : {}),
        // Whether it paged, never its origin: the reporter had only the
        // message, which reads our own broker's 401/429 as the user's. With
        // no origin, the eval driver still captures what it declined.
        reportedCaptured: report.captured,
      });
    } finally {
      markStreamEnded();
      if (!sessionEstablished) {
        try {
          await removeTurnRuntimeCredentials();
        } catch (error) {
          // Backend quarantine still applies; report failure without skipping teardown.
          const message = harnessFailureMessageOf(error);
          emitError(writer, message);
          onEngineError?.({ message, rawText: message, promptIndex, phase: "setup" });
        }
      }
      stopScopeStepUpBridge();
      await nativeForwarding?.stop();
      stopPolicyBlockBridge();
      stopPolicyBlockPoll();
      // Refusals the harness never surfaced as a result still have to reach the
      // iteration, or the calls the policy prevented look like they never
      // happened.
      drainUnclaimedChannelPolicyBlocks();
      flushHarnessPolicyBlocks();
    }
  };

  // `receiptWriter` is the raw stream writer, passed in only on the ui-sink
  // path. See the `createUIMessageStream` call below for why this now runs from
  // `execute`'s finally rather than the SDK's `onFinish`.
  const onFinishEngine = async (receiptWriter?: ChunkWriter) => {
    clearReservationHeartbeat();
    // Anything not already reported at detection (a turn that ended between a
    // block and its flush) still has to be accounted for.
    flushHarnessPolicyBlocks();
    // Broker teardown runs FIRST — the model stream has ended, so revoke the lease
    // + clear the E2B egress rule before the persistence/cleanup callbacks below,
    // which could hang and would otherwise keep the credential live until TTL/cron.
    // Runs on BOTH stream paths (UI onFinish + inline finally). Idempotent
    // (guarded) + best-effort; a miss is backstopped by lease TTL + the cron.
    //
    // That ordering assumed revoke itself cannot hang, and nothing used to
    // enforce it — the call passed no signal, so a stalled backend parked this
    // await forever and took the whole turn's teardown with it. The deadline
    // below is what makes the assumption true.
    // LOCAL teardown runs first, and for the same reason the broker revoke does:
    // the model stream has ended, so the gateway must stop serving, the lease
    // must be revoked, and the supervised tree must be stopped BEFORE the
    // persistence callbacks below, which could hang and would otherwise leave a
    // live credential and a running agent behind them.
    //
    // Idempotent by construction (`onceAsync` in `local-turn.ts`), so the abort
    // path and this one can both call it without either having to know whether
    // the other did. Bounded, because a stop that hangs must not take the whole
    // turn's teardown with it — the same lesson the revoke deadline below
    // encodes.
    if (!localParked) await localMcpPlane?.close();
    localMcpPlane = undefined;
    // A continuation that finished without pausing again (or failed) hands
    // its runtime back to ordinary teardown; a parked one keeps it.
    if (!localParked) localUnpark?.();
    if (localTeardown) {
      const teardown = localTeardown;
      localTeardown = null;
      await Promise.race([
        teardown(),
        new Promise<void>((resolvePromise) =>
          setTimeout(resolvePromise, HARNESS_TEARDOWN_TIMEOUT_MS).unref?.(),
        ),
      ]).catch(() => {});
    }
    if (!brokerRevoked && brokerRunId && authHeader) {
      brokerRevoked = true;
      // `runId` alone. The backend resolves the box to clear from the LEASE it
      // revokes, never from a caller-supplied id — it always ignored the
      // `computerId` we used to send, and with two kinds of box now possible,
      // sending a sandbox row id under that name would be a lie the reader has
      // to unpick.
      await cleanupAuthorization().then((bearer) => revokeHarnessModelBroker({
        runId: brokerRunId!,
        ...(projectId ? { projectId } : {}),
        bearer,
        signal: AbortSignal.timeout(HARNESS_TEARDOWN_TIMEOUT_MS),
      })).catch((error) => {
        logger.warn("[harness] broker cleanup deferred to expiry", { error });
      });
    }
    // With no driver, a Stop saves this trace, so its proof binds the same fields.
    const finalInventory = await claudeCapture?.finish(driver, receiptWriter, {
      turnId: traceTurnId, promptIndex, traceBaseMs: turnStartedAt,
    });
    // The box was claimed but never leased — preparation failed, or the turn was
    // aborted during it. Hand the box back now; the reservation's TTL would
    // otherwise make the next turn wait minutes for a box nobody is using.
    // Reaching here with the claim still held means no lease exists, so there is
    // no egress rule to clear and nothing else to undo.
    if (reservationHeld && releaseBoxReservation) {
      reservationHeld = false;
      await releaseBoxReservation();
    }
    capturedTurnResult = classifyFinalizedHarnessTurn(
      capturedHarnessFinalizationEvidence,
      {
        completed: runSucceeded,
        failed: turnErrored,
        cancelled: aborted,
        backgroundDrainEnded: drainEndedByAbort,
        pausedForScopeStepUp,
        unobservedInterruptedAction,
      },
    );

    const hasUnsettledAction = mustRetainHarnessLease();
    const markUnknown = () => markClaimedTurnUnknown?.() ?? Promise.resolve();
    const reportMarkError = (error: unknown) =>
      logger.warn("[harness] could not record uncertain turn before lease expiry", { error });
    const cancelledBeforeDispatch =
      capturedTurnResult?.state === "cancelled" &&
      capturedTurnResult.dispatch === "not-started";
    const skipInterruptedSave = cancelledBeforeDispatch && !resumedApprovalContinuation;
    if (interruptedRequestId && aborted && !turnErrored && skipInterruptedSave) {
      await options.onInterruptedSaveSkipped?.(interruptedRequestId);
    }
    const interruptedSaveContext =
      interruptedRequestId &&
      chatSessionId &&
      aborted &&
      !turnErrored &&
      !skipInterruptedSave &&
      onConversationComplete
        ? {
            requestId: interruptedRequestId,
            chatSessionId,
            save: onConversationComplete,
          }
        : undefined;
    const interruptedSavePending = interruptedSaveContext !== undefined;
    const fenceBeforeSave = hasUnsettledAction || (!interruptedSavePending && mustRetainHarnessLease(true));
    if ((aborted || turnErrored) && fenceBeforeSave) {
      finalPersistFailureRetainsHarnessLease = true;
      await markUnknown().catch(reportMarkError);
    }
    const fenceFailedSave = async (outcome: PersistChatOutcome | void) => {
      if (finalPersistFailureRetainsHarnessLease || !mustRetainHarnessLease(true)) return;
      finalPersistFailureRetainsHarnessLease = true;
      await markRetainedTurnUnknownAfterPersistFailure(outcome, markUnknown, reportMarkError);
    };
    const interruptedSaveConfirmed = (outcome: PersistChatOutcome | void) =>
      outcome?.outcome === "saved" || (outcome?.outcome === "duplicate" && !capturedHarnessCommit);
    const reconcileInterruptedSave = async (outcome: PersistChatOutcome | void) => {
      // Saving history cannot settle a call still running on the server.
      if (hasUnsettledAction || !mustRetainHarnessLease(true)) return;
      if (interruptedSaveConfirmed(outcome)) {
        if (!discardLocalState) await releaseHarnessLease?.();
      } else {
        await fenceFailedSave(outcome);
      }
    };
    let localInterruptedRetry: Promise<PersistChatOutcome | void> | undefined;
    let finishLocalCleanup: (() => void) | undefined;
    if (interruptedSaveContext) {
      const {
        requestId: interruptedRequestId,
        chatSessionId,
        save: onConversationComplete,
      } = interruptedSaveContext;
      flushInterruptedSegment?.();
      const trace: PersistedTurnTrace = {
        ...(driver?.buildPersistedTrace(streamEndedAt) ?? {
          promptIndex,
          modelId,
          startedAt: turnStartedAt,
          endedAt: streamEndedAt ?? Date.now(),
          spans: [],
          ...(finalInventory ? { claudeInventory: finalInventory } : {}),
        }),
        // A redelivery of the same cancelled request must not append another turn.
        turnId: interruptedRequestId,
        finishReason: "interrupted",
      };
      const receipt = { chatSessionId, turnId: interruptedRequestId };
      const recoverableLease =
        !hasUnsettledAction && mustRetainHarnessLease(true) &&
        !discardLocalState && !capturedHarnessCommit
          ? claimedHostedLease
          : undefined;
      let interruptedOutcome: PersistChatOutcome | void = undefined;
      try {
        const outcome = await onConversationComplete(
          presentNativeTranscript(messageHistory, nativePresentations),
          trace,
          undefined,
          capturedTurnResult,
          ...(recoverableLease ? [recoverableLease] : []),
        );
        if (!HOSTED_MODE && receiptWriter && outcome?.outcome === "failed" && outcome.retryHandle) {
          // The recovery request returns its own receipt. Let the UI stream and
          // connection close while holding the lane for that bounded retry.
          const cleanupFinished = new Promise<void>((resolve) => { finishLocalCleanup = resolve; });
          const settle = !hasUnsettledAction && mustRetainHarnessLease(true)
            ? settleLocalStoppedLease
            : undefined;
          localInterruptedRetry = finishPendingPersist(outcome, receiptWriter, receipt, undefined,
            settle && (async (saved, bearer) => {
              if (!interruptedSaveConfirmed(saved)) return true;
              await cleanupFinished;
              return !!saved.sessionDocId && settle(bearer, saved.sessionDocId);
            }),
          ).catch((error): PersistChatOutcome => {
            reportMarkError(error);
            return { outcome: "failed", failureKind: "exception" };
          });
        } else {
          interruptedOutcome = await finishPendingPersist(outcome, receiptWriter, receipt);
          if (interruptedOutcome) writePersistReceipt(receiptWriter, interruptedOutcome, receipt);
        }
      } catch (error) {
        interruptedOutcome = { outcome: "failed", failureKind: "exception" };
        writePersistReceipt(receiptWriter, interruptedOutcome, receipt);
        logger.warn("[harness] interrupted transcript save failed", {
          errorName: error instanceof Error ? error.name : typeof error,
        });
      }
      if (!localInterruptedRetry) await reconcileInterruptedSave(interruptedOutcome);
    }

    // A turn paused on approval is saved like a completed one (the emulated
    // engine does the same), but without a sidecar commit: its continuation
    // was committed through the standalone endpoint in the stream's finally.
    if (
      (runSucceeded || pausedForScopeStepUp || pausedForApproval) &&
      !aborted &&
      driver
    ) {
      // Stream start (matches the span offset base) so rehydrated traces align
      // with the live ones — see traceBaseMs.
      const trace: PersistedTurnTrace = {
        ...driver.buildPersistedTrace(streamEndedAt),
        ...(turnErrored ? { finishReason: "error" as const } : {}),
        ...inspectorDiscoveryRunMetadata(undefined, true),
      };
      capturedTurnTrace = trace;
      // §3: hand the resume-state commit to onConversationComplete so it rides
      // /ingest-chat atomically with the transcript. Caller-mode persistence
      // happens outside this handler; failed sidecar persistence keeps an
      // ambiguous dispatch fenced.
      let persistOk = false;
      let completedRetry: Awaited<ReturnType<NonNullable<typeof onConversationComplete>>> | void = undefined;
      try {
        let persistOutcome = await onConversationComplete?.(
          presentNativeTranscript(messageHistory, nativePresentations),
          trace,
          runSucceeded ? capturedHarnessCommit : undefined,
          capturedTurnResult,
        );
        if (chatSessionId) persistOutcome = await finishPendingPersist(persistOutcome, receiptWriter, { chatSessionId, turnId: trace.turnId }, abortSignal);
        completedRetry = persistOutcome;
        // The callback RESOLVING is not the same as the turn being saved. Only
        // an actual commit or recognized duplicate counts. Caller-mode owners
        // persist the returned commit separately.
        persistOk =
          !onConversationComplete ||
          persistOutcome === undefined ||
          persistOutcome.outcome === "saved" ||
          (persistOutcome.outcome === "duplicate" && !capturedHarnessCommit);
        if (capturedHarnessCommit && onConversationComplete && persistOk) {
          retainLocalState = true;
          localStateCommitted = true;
          if (capturedHarnessFinalizationEvidence) {
            capturedHarnessFinalizationEvidence = {
              ...capturedHarnessFinalizationEvidence,
              localStateCommitted: true,
            };
          }
          saveSnapshotAfterCommit?.();
        }
        if (persistOutcome && chatSessionId) {
          writePersistReceipt(receiptWriter, persistOutcome, {
            chatSessionId,
            turnId: trace.turnId,
          });
        }
      } catch (persistErr) {
        completedRetry = { outcome: "failed", failureKind: "exception" };
        logger.error("[harness] onConversationComplete failed", persistErr);
        if (chatSessionId) writePersistReceipt(receiptWriter,
          { outcome: "failed", failureKind: "exception" },
          { chatSessionId, turnId: trace.turnId });
      }
      if (!persistOk) await fenceFailedSave(completedRetry);
      if (
        runSucceeded &&
        capturedHarnessCommit &&
        !discardLocalState &&
        onConversationComplete &&
        !persistOk &&
        !mustRetainHarnessLease() &&
        (!releaseHarnessLease || !deferCompletedTurnLeaseRelease(
          completedRetry,
          releaseHarnessLease,
          (error) => logger.warn("[harness] completed save retry lease cleanup failed", { error }),
        ))
      ) {
        await releaseHarnessLease?.();
      }
    }
    // Swarm owns transcript persistence for inline turns. Return observed
    // evidence even if the turn ended before it could checkpoint a session.
    if (
      streamSink === "none" &&
      sourceType === "swarm" &&
      driver &&
      (aborted || turnErrored) &&
      !capturedTurnTrace
    ) {
      flushInterruptedSegment?.();
      if (capturedSpans.length > 0 || messageHistory.length > messages.length) {
        driver.usage ??= usage;
        capturedTurnTrace = {
          ...driver.buildPersistedTrace(streamEndedAt),
          finishReason: turnErrored ? "error" : "interrupted",
        };
      }
    }
    // A kept runtime whose turn did not commit is not the one the lane names.
    if (keptPark && !localStateCommitted) await endParkIfWaiting(keptPark, "continuation-failed");
    if (discardLocalState && !retainLocalState) {
      // Keep the lane claimed until its private state has been discarded, so
      // a successor cannot resume while this finalizer removes its directory.
      await discardLocalState().catch((error) => {
        logger.warn("[harness] local session state cleanup failed", { error });
      });
    }
    // Pre-session cleanup: if the session was never established (the turn failed
    // or aborted after claimHarnessSessionState but before createSession — sandbox
    // wake, broker start, runtime/agent construction, or createSession threw), no
    // finalizer owns the claimed lane, so free it here or the next chat turn is
    // blocked with "Another turn is already running" until the lease TTL. This runs
    // on BOTH stream paths (UI onFinish + inline finally). Idempotent, and a no-op
    // on non-continuity turns (releaseHarnessLease is undefined).
    if ((!sessionEstablished || (discardLocalState && !localStateCommitted)) &&
      (!localInterruptedRetry || !mustRetainHarnessLease(true)) && !mustRetainHarnessLease()) {
      await releaseHarnessLease?.();
    }
    // Mirror the emulated engine (mcpjam-stream-handler.ts): a cleanup/teardown
    // error must not reject stream finalization after an otherwise successful
    // turn (the trace + onConversationComplete already ran above).
    try {
      await onStreamComplete?.(capturedTurnResult);
    } catch (cleanupError) {
      logger.error(
        "[harness] error while running stream cleanup",
        cleanupError,
      );
    }
    if (localInterruptedRetry) {
      finishLocalCleanup?.();
      void localInterruptedRetry.then(async (outcome) => {
        if (!hasUnsettledAction && !interruptedSaveConfirmed(outcome)) await fenceFailedSave(outcome);
      }).catch(reportMarkError);
    }
  };

  // A turn paused on a decision ended cleanly, unless it then failed. A Stop
  // that only ended a background drain kept the answer, so is not `aborted`.
  const closeTurnEvent = () =>
    turnEvent.close({
      // A lost lease sets `aborted` because the stream saw the liveness abort,
      // then `turnErrored` when that abort is reported. Failed takes
      // precedence: that is not a user Stop.
      aborted: aborted && !turnErrored,
      completed:
        !turnErrored &&
        (runSucceeded || pausedForApproval || pausedForScopeStepUp),
      bootstrap: harnessBootstrapOutcome(bakeObservedSandbox),
    });

  if (streamSink === "ui") {
    const stream = createUIMessageStream({
      // Run finalization from `execute`'s finally rather than the SDK's
      // `onFinish`, mirroring the emulated engine (mcpjam-stream-handler.ts).
      // Two reasons: `onFinish` runs with no writer, so the persist receipt
      // could never be emitted from there; and passing the callback at all
      // enables the SDK's own message-state reducer, which the emulated engine
      // had to abandon because it throws on cross-response tool parts.
      // `onFinishEngine` never consumed the reducer's argument, so this is a
      // strict reduction in exposure.
      execute: async (context) => {
        const writer: ChunkWriter = signChunk
          ? {
              write: (chunk) => {
                for (const out of signChunk(chunk)) context.writer.write(out);
              },
            }
          : context.writer;
        try {
          await executeEngine({ writer });
        } finally {
          await onFinishEngine(context.writer).finally(closeTurnEvent);
          stopListeningAfterPark();
        }
      },
    });
    const response = createUIMessageStreamResponse({ stream });
    return {
      response,
      messageHistory,
      aborted: false,
      ...(harnessRequestId ? { harnessRequestId } : {}),
    };
  }

  // streamSink === "none": run inline against a no-op writer; trace +
  // onConversationComplete still fire via closures.
  const noopWriter: ChunkWriter = { write: () => {} };
  try {
    await executeEngine({ writer: noopWriter });
  } finally {
    gate?.dispose();
    if (gate?.failure && !callerSignal?.aborted) {
      aborted = false;
      turnErrored = true;
      const { message, code } = gate.failure;
      onEngineError?.({ message, rawText: message, code, promptIndex, phase: "setup" });
    }
    // onFinishEngine runs the broker teardown for this path too (see above).
    await onFinishEngine().finally(closeTurnEvent);
    stopListeningAfterPark();
  }
  return {
    messageHistory,
    aborted,
    ...(capturedTurnResult ? { turnResult: capturedTurnResult } : {}),
    ...(harnessRequestId ? { harnessRequestId } : {}),
    ...(capturedTurnTrace ? { turnTrace: capturedTurnTrace } : {}),
    ...(capturedTurnTrace && drainEndedByAbort
      ? { backgroundDrainEnded: true }
      : {}),
  };
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  );
}
