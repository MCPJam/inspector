import { useAppSessionIdentity } from "./use-app-session-identity";
import { claudeInventoryPartSchema, type ClaudeInventory } from "@/shared/claude-inventory";
import { useCursorModels } from "./use-cursor-models";
import { useActiveMcpProfile } from "@/contexts/active-mcp-profile-context";
import { shouldDeliverModelContext } from "@/shared/context-delivery";
import type { AppMessageReplyState } from "@/lib/app-message-dispatch";
import { claudeWebModelRows, withClaudeWebRows } from "@/lib/claude-web-models";
import { isClaudeWebModelId } from "@/shared/claude-web-models";
import { harnessModelSupport, harnessPinnedVersion } from "@/shared/harness-model-support";
import { usePlaygroundLocalElicitationStream } from "./use-playground-local-elicitation";
import { isRuntimeAccountModel } from "@/shared/model-provider";
import { reportCaught } from "@/lib/error-reporting";
import { useHarnessApprovalStop, useStoppedTurnSendBlock } from "./use-harness-approval-stop";
import { LOCAL_FOLDER_CONSENT_REVOKED } from "@/shared/local-harness-consent-terms";
import { isWebClientRuntimeId } from "@/shared/web-clients";
import { isHarness } from "@mcpjam/sdk/host-config/internal";
import { createTurnAuthorizationRenewal } from "@/lib/turn-authorization-renewal";
import { createStoppedTurnRecovery, type StopScope } from "@/lib/stopped-turn-persistence";
import { createPersistReceiptRecovery } from "@/lib/persist-receipt-recovery";
import { appToolInvocationEvent, appToolInvocations } from "@/shared/app-tool-rendezvous";
import { fulfillHarnessAppTool } from "@/components/playground/fulfill-harness-app-tool";
import { isCurrentHarnessStartup, isHarnessStartupPart, type HarnessStartupPhase } from "@/shared/harness-startup";
import { nextResumedVersion } from "./use-resumed-thread-persistence";
import { isForwardingApprovalId, withoutForwardingGateParts, stripForwardingRequestBody } from "@/shared/forwarding-approval";
import { dispatchAppToolCall } from "@mcpjam/widget-react";
import { useSavedClientSendGuard } from "./use-saved-client-send-guard";
import { stableStringifyJson } from "@/lib/client-config";
import { prepareRestoredHarnessApproval, type ApprovalServerSelection } from "@/lib/prepare-restored-harness-approval";
import {
  orgPolicyBlocksChatSend,
  orgPolicySendRefusal,
  orgPolicyChatTransport,
} from "./org-policy-chat";
import {
  pluginMessageParts,
  type PluginMessageIntent,
} from "@/shared/plugin-message";
import { buildMentionContextMessages } from "@/shared/user-context-message";
import type { PluginMentionSelection } from "@/shared/plugin-mentions";
import type { PluginWorkspaceDescriptor } from "@/shared/plugin-workspace";
import { createPrivateFormAnswer } from "@/lib/apis/private-form-answer";
import { sameChatAuthSession } from "@/lib/chat-auth-session";
import {
  claimMissingCallCancellation,
  CHAT_AUTH_RECOVERY_MESSAGE,
  clearChatAuthRecoveryFailure,
  recordChatAuthRecoveryFailure,
  traceChatAuthRecovery,
  useChatAuthRecoveryFailures,
} from "@/lib/chat-auth-recovery";
import { hydrateTurnRequestPayloads } from "@/components/evals/turn-trace-spans";
import { releaseBrowserForChat } from "@/lib/browser-shell/chat-handoff";
import type { ChatRequestLocation } from "@/shared/strict-posthog";
import { startChatRequest } from "@/lib/request-outcomes";
import { markChatDispatch, withWebMcpTraffic } from "@/lib/webmcp-traffic";
import { useBrowserReadinessStore } from "@/stores/browser-readiness-store";
import { BROWSER_CONSENT_HEADER } from "@/lib/local-browser-consent";
import {
  LOCAL_PLAYGROUND_MRTR_VERSION,
  type LocalPlaygroundElicitationEvent,
} from "@/shared/local-playground-elicitation";
/**
 * useChatSession
 *
 * Shared hook that encapsulates common chat infrastructure:
 * - Auth header management
 * - Model selection and persistence
 * - Ollama detection
 * - Transport creation
 * - useChat wrapper
 * - Token usage calculation
 *
 * Used by both ChatTabV2 (multi-server) and PlaygroundMain (single-server).
 */

import {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useLayoutEffect,
  useSyncExternalStore,
} from "react";
import {
  pageToolRowsFromRecords,
  type MintedPageToolRecord,
} from "@/shared/declared-tools";
import { useChat, type UIMessage } from "@ai-sdk/react";
import { toast } from "sonner";
import { track } from "@/lib/analytics";
import { trackChatBannerRefusal } from "@/lib/billing-error-telemetry";
import { askStdioCommandApprovalForChatError } from "@/lib/stdio-command-approval";
import {
  convertToModelMessages,
  type ChatTransport,
  DefaultChatTransport,
  generateId,
  getToolName,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  lastAssistantMessageIsCompleteWithToolCalls,
  type ModelMessage,
} from "ai";
import {
  autoResumeStopReason,
  describeAutoResumeStop,
  lastStepHasPendingApproval,
  type AutoResumeStopReason,
} from "@/lib/chat-auto-resume";
import { DEFAULT_TURN_MAX_STEPS } from "@/shared/turn-step-budget";
import {
  useAppToolsRegistryApi,
  recordAppToolInvocation,
} from "@/components/chat-v2/thread/mcp-apps/app-tools-registry";
import { scrubAppToolResultForModel } from "@/components/chat-v2/thread/mcp-apps/app-tools-sanitizer";
import {
  beginChatTurnScopeStepUpHold,
  driveChatScopeStepUp,
  endChatTurnScopeStepUpHold,
  resetScopeStepUp,
  resolveScopeStepUpServer,
} from "@/lib/scope-step-up";
import { getChatHistoryDetail } from "@/lib/apis/web/chat-history-api";
import { useAuth } from "@workos-inc/authkit-react";
import { useConvex, useConvexAuth } from "convex/react";
import {
  useOwnedChatElicitations,
  mergeChatElicitations,
} from "./use-owned-chat-elicitations";
import { useIsMemberActor } from "@/hooks/use-is-member-actor";
import { ModelDefinition, type ModelProvider } from "@/shared/types";
import type { HostConfigHarnessV2 } from "@/lib/client-config-v2";
import {
  MODEL_REASONING_EFFORTS,
  type ModelReasoningEffort,
  type RequestedModelSelection,
} from "@mcpjam/sdk/browser";
import { chatRequestSelection } from "@/lib/chat-request-selection";
import { compareSelectionForRow, replaceLeadCompareSelection, resolveCompareSelectionRow } from "@/lib/compare-cards";
import {
  reasoningEffortMemoryKey,
  reasoningEffortOptions,
  reasoningEffortRouteForRow,
} from "@/lib/reasoning-effort-options";
import {
  loadRememberedReasoningEffort,
  saveRememberedReasoningEffort,
} from "@/lib/reasoning-effort-storage";
import {
  ProviderTokens,
  useAiProviderKeys,
} from "@/hooks/use-ai-provider-keys";
import { useCustomProviders } from "@/hooks/use-custom-providers";
import { usePersistedModel } from "@/hooks/use-persisted-model";
import {
  loadLeadModelProviderHint,
  saveLastOwnProviderModelId,
  saveLeadModelProviderHint,
  loadSelectedModelSelections,
  saveSelectedModelSelections,
  type LeadModelProviderHint,
} from "@/lib/selected-model-storage";
import { loadPickedTarget, savePickedTarget } from "@/lib/playground-picked-target-storage";
import { withReasoningEffort } from "@/lib/reasoning-effort-selection";
import { resolveModelSelection } from "@/lib/model-selection";
import {
  harnessChoiceRefusalReason,
  harnessDefaultModel,
  harnessPickerModels,
  isNoRunnableHarnessModel,
  noRunnableHarnessModel,
  type HarnessModelTarget,
} from "@/lib/harness-model-locks";
import type { ModelSelectorHarnessScope } from "@/components/chat-v2/chat-input/model-selector";
import {
  getDefaultModel,
  isMCPJamProvidedModelMenuItem,
  type OrgVisibleConfig,
} from "@/components/chat-v2/shared/model-helpers";
import {
  GUEST_LOCKED_MODEL_REASON,
  OUT_OF_CREDITS_MODEL_REASON,
  composeAvailableModels,
  orgKeysDisallowedRow,
} from "@/components/chat-v2/shared/available-models";
import { orgRequiresOwnKeys } from "@/shared/org-ai-key-policy";
import {
  isOrgPolicyLockReason,
  ORG_KEYS_MODEL_REASON,
} from "@/lib/org-keys-refusal";
import {
  useFreeTierOnly,
  useOutOfCreditsReason,
} from "@/hooks/useCreditBalance";
import { isMCPJamGuestAllowedModel } from "@/shared/types";
import { providerForModelId } from "@/shared/model-provider";
import { runtimeChosenModelRow } from "@/lib/runtime-chosen-model";
import { useDetectedOllamaModels } from "@/hooks/use-detected-ollama-models";
import { useHostedModelCatalog } from "@/hooks/use-hosted-model-catalog";
import {
  DEFAULT_SYSTEM_PROMPT,
  formatErrorMessage,
} from "@/components/chat-v2/shared/chat-helpers";
import { logPluginExtensionIssue } from "@/lib/plugin-extension-logs";
import { isAbortError } from "@/shared/abort-errors";
import { getToolsMetadata, ToolServerMap } from "@/lib/apis/mcp-tools-api";
import {
  withBuiltInToolDefinitions,
  type SerializedModelRequestTool,
} from "@/shared/model-request-payload";
import { countTextTokens } from "@/lib/apis/mcp-tokenizer-api";
import { authFetch } from "@/lib/session-token";
import type { HarnessBoxPreparationRequest } from "@/hooks/use-harness-box-preparation";
import {
  classifyScenarioAccessResponse,
  patchBodyAccessVersion,
} from "@/lib/scenario-access-errors";
import {
  AUTO_TOPUP_DECLINED_CODE,
  notifyMCPJamLimitError,
  notifyMCPJamLimitErrorFromResponse,
} from "@/lib/mcpjam-limit";
import {
  readChatResponseMeta,
  reportChatFailure,
  type ChatResponseMeta,
} from "@/lib/chat-error-reporting";
import { getGuestBearerToken } from "@/lib/guest-session";
import { HOSTED_MODE } from "@/lib/config";
import { LOCAL_CONSENT_HEADER } from "@/lib/local-computer-consent";
import {
  prepareLocalHarnessSendRequest,
  withSdkSendFields,
  normalizeSendHeaders,
  type ChatSendRequestOptions,
} from "@/lib/chat-send-request";
import type { LocalHarnessTargetIds } from "@/lib/local-harness-consent";
import {
  buildRawToolResultOverrides,
  preserveHydratedMessageIds,
  transcriptToUIMessages,
} from "@/lib/transcript-to-ui-messages";
import {
  hydrateMessageTimestamps,
  timestampMessageById,
  withMessageTimestampMetadata,
} from "@mcpjam/chat-ui";
import {
  getCachedBlobJson,
  invalidateChatHistoryPrefetch,
} from "@/components/chat-v2/history/chat-history-prefetch";
import type { ToolRenderOverride } from "@/components/chat-v2/thread/tool-render-overrides";
import {
  snapshotsToTraceWidgetSnapshots,
  buildToolRenderOverridesFromSnapshots,
} from "@/components/evals/trace-viewer-adapter";
import { useSharedChatWidgetCapture } from "@/hooks/useSharedChatWidgetCapture";
import { useAppActivityCapture } from "@/hooks/use-app-activity-capture";
import {
  ingestHostedHttpLogs,
  ingestHostedRpcLogs,
  useTrafficLogStore,
} from "@/stores/traffic-log-store";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type {
  ChatMultiModelColumn,
  ChatRewind,
  WidgetModelContextEntry,
} from "@/shared/chat-v2";
import {
  isScopeStepUpDataPart,
  isScopeStepUpFinishedDataPart,
} from "@/shared/scope-step-up";
import {
  claimCancelledChatScopeStepUp,
  claimWaitingChatScopeStepUpForCancel,
  claimPendingChatScopeStepUp,
  clearPendingChatScopeStepUp,
  isPendingChatAuthRequired,
  preparePendingChatAuthRequired,
  listPendingChatScopeStepUps,
  pendingRecoveryContext,
  subscribePendingChatScopeStepUps,
  pendingChatScopeStepUpRevision,
  type PendingChatScopeStepUp,
  markPendingChatScopeStepUpCancelled,
  readPendingChatScopeStepUp,
  savePendingChatScopeStepUp,
} from "@/lib/scope-step-up-pending";
import {
  isAuthChallengeNoticeDataPart,
  isAuthRequiredDataPart,
  type AuthRequiredEvent,
} from "@/shared/auth-challenge";
import {
  clearChatAuthChallengeCard,
  presentChatAuthRequired,
  useAuthChallengeNoticeStore,
} from "@/lib/auth-challenge-lifecycle";
import { parseToolResultAuthChallenge } from "@mcpjam/sdk/browser";
import {
  getTraceSpansDurationMs,
  liveChatTraceTurnEvents,
  mergeLiveChatTraceUsage,
  rebaseTraceSpans,
  type LiveChatTraceEnvelope,
  type LiveChatTraceEvent,
  type LiveChatTraceRequestPayloadEntry,
  type LiveChatTraceToolCall,
  type LiveChatTraceUsage,
} from "@/shared/live-chat-trace";
import { readEventAtTurn, type EventAtTurn } from "@/shared/event-at-turn";
import {
  readAppMessageAtTurn,
  type AppMessageAtTurn,
} from "@/shared/app-message-at-turn";
import {
  applyPreviewSpansUserMessageIndices,
  buildLiveChatPreviewSpans,
  pickTranscriptForLiveTracePreview,
} from "@/shared/live-chat-trace-preview";
import {
  isHostedHttpLogDataPart,
  isHostedRpcLogDataPart,
} from "@/shared/hosted-rpc-log";
import {
  HOSTED_ELICITATION_VERSION,
  HOSTED_HARNESS_INPUT_VERSION,
  HOSTED_PLAYGROUND_FORM_CONSUMER_VERSION,
  isHostedElicitationDataPart,
  type HostedElicitationAction,
  type HostedElicitationRequestEvent,
  type HostedElicitationUrlRequiredEvent,
} from "@/shared/hosted-elicitation";
import {} from "@/state/oauth-orchestrator";
import {
  deferPageToolCallForApproval,
  fulfillApprovedPageToolCall,
  snapshotPageToolsForTurn,
} from "@/lib/webmcp-inspector/chat-dispatch";
import { pageToolCallNeedsApproval } from "@/shared/client-fulfilled-tools";
import {
  eventToolCallNeedsApproval,
  isEventAgentToolName,
  type EventAgentToolName,
  type EventToolsSnapshot,
} from "@/shared/event-agent-tools";
import {
  createUiAwareApprovalResponseHandler,
  findPartByApprovalId,
} from "@/lib/webmcp/ui-tool-approval";
import { respondToChatElicitation } from "@/lib/apis/elicitation-api";
import {
  HOSTED_MRTR_VERSION,
  isCompatibleMrtrVersion,
  isMrtrContinuationDataPart,
  type MrtrElicitationResponse,
  type MrtrInputRequiredEvent,
} from "@/shared/mrtr-continuation";
import { acknowledgeHostedMrtrContinuation, cancelHostedMrtrContinuation } from "@/lib/apis/web/mrtr-api";
import {
  buildMrtrChatResumeBody,
  buildOwnedMrtrChatResumeBody,
  createInlineFormOutcomes,
  createMrtrResumeOutcomes,
  findSuspendedReadToolCallId,
  findUnresolvedMrtrToolCallId,
} from "@/lib/mrtr-chat-resume";
import { ownLegacyFormAnswers } from "@/lib/legacy-form-answers";
import {
  useHostedMrtrStore,
  type HostedMrtrRound,
} from "@/stores/hosted-mrtr-store";
import {
  isHarnessBackgroundTaskDataPart,
  isHarnessSessionDataPart,
  isHarnessResetDataPart,
  isHarnessSubagentStepDataPart,
  isHarnessToolOutputDataPart,
  type HarnessResetReason,
} from "@/shared/harness-session";
import {
  isPersistReceiptDataPart,
  type PersistReceiptData,
} from "@/shared/persist-receipt";
import {
  isSandboxNoticeDataPart,
  type SandboxNoticeReason,
} from "@/shared/sandbox-notice";
import { noteTurnNoticePart } from "@/lib/turn-notice-parts";
import {
  HOSTED_TASKS_VERSION,
  HOSTED_TASK_OWNER_VERSION,
  isTaskCreatedDataPart,
} from "@/shared/hosted-task-created";
import { TaskOwnerRequests } from "@/lib/task-owner-requests";
import { trackCreatedTask } from "@/lib/task-created-tracking";
import { getTrackedTaskScope, getOwnedTaskScope } from "@/lib/task-tracker";
import { useHarnessWorkdirStore } from "@/stores/harness-workdir-store";
import { useHarnessAgentActivityStore } from "@/stores/harness-agent-activity-store";
import { useHarnessLiveOutputStore } from "@/stores/harness-live-output-store";
import { isToolNotificationDataPart } from "@/shared/tool-notification";
import { useToolNotificationStore } from "@/stores/tool-notification-store";
import { useActiveChatSessionStore } from "@/stores/active-chat-session-store";
import { ingestHostedRpcLogsFromResponse } from "@/lib/apis/web/rpc-logs";
import type { ExecutionConfig } from "@/lib/chat-execution-config";
import type {
  McpToolResultImageRenderingPolicy,
  ModelVisibleMcpToolResults,
} from "@/lib/client-config-v2";
import type {
  HiddenEnvironmentRecovery,
  HostedRuntimeContext,
} from "@/lib/hosted-runtime-context";
import {
  hiddenEnvironmentServerOverride,
  plainHiddenEnvironmentFailure,
  readRecoverableHiddenEnvironmentCode,
  retargetHiddenEnvironmentBody,
} from "@/lib/plugins/hidden-environment";
import type { HostedExecutionTarget } from "@/shared/execution-target";
import {
  buildResolvedServerBatchRequest,
  getApiContextRevision,
  subscribeApiContext,
} from "@/lib/apis/web/context";
import * as AppStateContext from "@/state/app-state-context";
import { type AppState } from "@/state/app-types";
import { isClientFulfilledToolName } from "@/shared/client-fulfilled-tools";
import { isEmbeddedPreview } from "@/lib/embedded-preview";
import {
  clearScenarioChatTranscript,
  readScenarioChatTranscript,
  writeScenarioChatTranscript,
} from "@/lib/scenario-chat-transcript";
import { fetchArtifact } from "@/lib/artifact-urls";

// User-facing copy for a harness session reset, keyed by reason. Only hard
// resets are shown; `legacy-cold-resume` is a server-side log (resume is still
// attempted) and intentionally maps to no toast.
const HARNESS_RESET_MESSAGES: Record<HarnessResetReason, string | null> = {
  "sandbox-replaced":
    "Started a new session — this conversation's computer was replaced, so earlier context isn't available.",
  "resume-failed":
    "Started a new session — couldn't resume the previous one, so earlier context isn't available.",
  "runtime-changed":
    "Started a new session because this client's runtime changed, so earlier context isn't available.",
  "sandbox-restored":
    "This conversation's computer was replaced. The agent still has the conversation, but files from earlier turns are gone.",
  "legacy-cold-resume": null,
  "web-chat-gone":
    "Started a new chat on the client's site because the earlier one couldn't be reopened, so earlier messages aren't in its context.",
  "web-chat-not-continued":
    "Started a new chat on the client's site because this Inspector doesn't have the earlier one, so earlier messages aren't in its context.",
};

// User-facing copy for a scenario ephemeral-sandbox notice, keyed by reason.
//
// All are shown. A reset is the sharper one: the model may have written files
// in an earlier turn and will otherwise reason confidently about a filesystem
// that no longer exists, so silence is worse than an interruption.
const SANDBOX_NOTICE_MESSAGES: Record<SandboxNoticeReason, string> = {
  sandbox_reset:
    "This conversation's sandbox was reset after being idle — files and shell state from earlier turns are gone.",
  stale_image:
    "This conversation is still running on the computer image it started with; a newer build is available and will be used by your next conversation.",
  sandbox_unavailable:
    "This conversation's bash runs in a disposable cloud sandbox, but this inspector can't execute disposable sandboxes. The conversation continues without bash.",
  secrets_undelivered:
    "This environment's materialized secrets weren't delivered: they are only set in a sandbox the project provisions, and this conversation doesn't have one. Commands that need them will fail.",
  secrets_unavailable:
    "This conversation's secrets couldn't be checked this turn, so bash is paused. Its sandbox may still hold credentials from an earlier turn and there is nothing to redact them with. Your sandbox is untouched — bash returns as soon as secrets can be read again.",
};

// SEP-1865 App-Provided Tools: opaque alias shape minted by
// `useAppToolsRegistry`. Mirrors the regex in `app-tools-registry.ts`,
// `shared/http-tool-calls.ts`, and the server-side validators — kept
// local to avoid coupling the hook to the registry's `__internal` export.
const APP_TOOL_ALIAS_REGEX = /^app_[a-z0-9]{8}$/i;

function resolveSystemPrompt(value: string | null | undefined, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0
    ? value
    : fallback;
}

function getOrgProviderKeyForModel(model: ModelDefinition): string | null {
  if (model.provider === "custom") {
    return model.customProviderName
      ? `custom:${model.customProviderName}`
      : null;
  }
  return model.provider;
}

function isOrgManagedModel(
  orgConfig: OrgVisibleConfig | undefined,
  model: ModelDefinition,
): boolean {
  if (isMCPJamProvidedModelMenuItem(model)) return false;
  const providerKey = getOrgProviderKeyForModel(model);
  if (!providerKey) return false;
  const provider = orgConfig?.providers.find(
    (p) => p.providerKey === providerKey && p.enabled,
  );
  if (!provider) return false;

  if (provider.providerKey === "ollama") {
    return Boolean(
      provider.baseUrl && provider.modelIds?.includes(String(model.id)),
    );
  }

  if (provider.providerKey.startsWith("custom:")) {
    const prefix = `${provider.providerKey}:`;
    const modelId = String(model.id).startsWith(prefix)
      ? String(model.id).slice(prefix.length)
      : String(model.id);
    return Boolean(provider.baseUrl && provider.modelIds?.includes(modelId));
  }

  if (
    (provider.providerKey === "openrouter" ||
      provider.providerKey === "bedrock") &&
    provider.selectedModels &&
    provider.selectedModels.length > 0
  ) {
    return (
      provider.hasSecret && provider.selectedModels.includes(String(model.id))
    );
  }

  return provider.hasSecret;
}

function useMaybeSharedAppState(): AppState | null {
  const maybeContext = AppStateContext as typeof AppStateContext & {
    useOptionalSharedAppState?: () => AppState | null;
  };
  if (typeof maybeContext.useOptionalSharedAppState === "function") {
    return maybeContext.useOptionalSharedAppState();
  }
  try {
    return maybeContext.useSharedAppState();
  } catch {
    return null;
  }
}

/** Global App ownership rides beside the chat's own workspace on each turn. */
function pluginGlobalTurnFields(
  global:
    | {
        workspace: PluginWorkspaceDescriptor;
        references: string[];
      }
    | undefined,
  deliverContext: boolean,
) {
  if (!global) return {};
  return {
    pluginGlobalWorkspace: global.workspace,
    ...(deliverContext && global.references.length
      ? { pluginGlobalContextReferences: global.references }
      : {}),
  };
}

export interface UseChatSessionOptions {
  requestLocation?: ChatRequestLocation;
  playgroundFormConsumer?: boolean;
  onLocalElicitationEvent?: (event: LocalPlaygroundElicitationEvent) => void;
  /**
   * Called after the person's answers to a suspended server question round are
   * sent, with the chat and the messages as they were when the person submitted.
   */
  onMrtrRoundAnswered?: (
    round: HostedMrtrRound,
    responses: Record<string, MrtrElicitationResponse>,
    origin: { chatSessionId: string; messages: readonly UIMessage[] },
  ) => void;
  /** A card's saved choice; its connection and settings remain authoritative. */
  pickedModelSelection?: RequestedModelSelection;
  selectionIntent?: "picked" | "inherit";
  /** Keep the target's "picked" state across reloads (the Playground's lead chat). */
  rememberPickedTarget?: boolean;
  /** Display the named setup's exact choice without turning it into a wire override. */
  inheritedEnvironmentModel?: { modelId: string | null; modelSelection?: RequestedModelSelection | null };
  pluginContextReferences?: string[] | ((workspaceId: string) => string[]);
  /** A comparison column can use a different client from the enclosing tab. */
  deliverWidgetContext?: boolean;
  /**
   * The Playground's global extension owner. Its Apps have no chat of their
   * own, so their context and messages bind to whichever chat sends the turn.
   * Read at send time.
   */
  pluginGlobalContext?: () =>
    | {
        workspace: PluginWorkspaceDescriptor;
        references: string[];
      }
    | undefined;
  pluginWorkspace?:
    | PluginWorkspaceDescriptor
    | ((appSessionScopeId: string) => PluginWorkspaceDescriptor | undefined);
  prepareAuthRecovery?: (
    continuationId: string,
  ) => import("@/lib/scope-step-up-pending").PendingWriteResult;
  authRecoveryPaused?: boolean;
  /** Server names to connect to */
  selectedServers: string[];
  /**
   * The harness this chat's client runs (Codex, Claude Code), when it runs
   * one. Its picker then offers only models that harness can run, and an
   * unrunnable saved model falls back to `preferredModelId` instead of the
   * emulated default (a Claude model).
   */
  harnessModelTarget?: HarnessModelTarget | null;
  /** The client's own configured model: the harness fallback's first choice. */
  preferredModelId?: string | null;
  claudeRawScope?: string | null;
  /** Visibility to apply when persisting a new direct chat */
  directVisibility?: "private" | "project";
  /** Sanitized organization provider config for org-backed projects */
  hostedOrgModelConfig?: OrgVisibleConfig;
  /** Hosted runtime context (project, server IDs, OAuth tokens, share/scenario scope) */
  hostedContext?: HostedRuntimeContext;
  /** Minimal UI mode for shared chat (hides diagnostics surfaces only) */
  minimalMode?: boolean;
  /** Browser location and Browser-only capability, independent of shell. */
  personalBrowserEngine?: {
    engine: "local" | "cloud";
    consentToken: string | null;
  };
  /**
   * Resolved Local⇄Cloud engine for this project's personal computer, provided
   * by the caller (Playground) so the CENTRAL hook stays free of the config
   * fetch `useComputerEngine` runs. When `engine === "local"` a direct
   * /api/mcp/chat-v2 turn forwards `computerEngine:"local"` plus the consent
   * capability header, so the server runs this host's bash on the local
   * machine. Absent ⇒ legacy cloud-family resolution (every other surface).
   */
  personalComputerEngine?: {
    engine: "local" | "cloud";
    consentToken: string | null;
  };
  /**
   * Local Claude Code execution for THIS send, provided by the caller
   * (Playground) for the same reason `personalComputerEngine` is: the central
   * chat hook must not run the availability fetch, the install poll or the
   * consent lifecycle — every chat surface in the app mounts it.
   *
   * `requested` is the caller's answer to the shared host/surface scope
   * predicate (`lib/local-harness-scope.ts`) AND the user's explicit target
   * choice. It is deliberately NOT "is a grant present": a request that cannot
   * be satisfied must FAIL, not quietly become a hosted turn, which is what
   * the backstop in the transport enforces.
   *
   * `resolveSendTarget` is called once per send and re-derives everything from
   * current state. A transport built before Allow, before a sign-out or before
   * an expiry holds values that were true then; the send needs what is true
   * now.
   */
  localHarnessExecution?: {
    requested: boolean;
    consentRevoked?: boolean;
    resolveSendTarget: () => {
      serverAuthorized?: boolean;
      target: LocalHarnessTargetIds;
      token: string;
    } | null;
  };
  /** Execution configuration (model, system prompt, temperature, tool approval) */
  executionConfig?: ExecutionConfig;
  savedClientConfig?: import("@/lib/client-config-v2").HostConfigDtoV2;
  /**
   * The previewed host's real harness. A harness turn offers only the efforts
   * its adapter has verified (none today), so the chip hides rather than
   * offering a level the turn would refuse.
   */
  reasoningEffortHarness?: HostConfigHarnessV2;
  /**
   * Opt in to sending a per-chat reasoning effort. Off (default) for surfaces
   * without the chip (scenario / share-link pages, compare cards), so a level
   * remembered elsewhere never rides a turn the user cannot see or clear.
   */
  reasoningEffortEnabled?: boolean;
  /**
   * A compare card's own effort. When set (`null` = Default, send nothing)
   * it replaces the per-model remembered pick, so two cards of one model
   * send their own levels. Still sent only when the row offers it and
   * `reasoningEffortEnabled` is on.
   */
  fixedReasoningEffort?: ModelReasoningEffort | null;
  /**
   * The provider of the row `executionConfig.modelId` names (a compare
   * card's row). Resolves that id to exactly that row — an OpenRouter row
   * and the hosted row share ids — instead of the global lead's hint.
   */
  pinnedModelProvider?: string;
  /**
   * Phase 3: real host style for direct chat traces. Forwarded into
   * the request body so the backend persists the v2 hostConfig with
   * the user's actual host style rather than defaulting to `'claude'`.
   * Omitted for scenario flows — the
   * backend resolves scenario host style from the scenario row.
   */
  hostStyle?: string;
  /**
   * Host-level opt-in for progressive MCP tool discovery
   * (`search_mcp_tools` / `load_mcp_tools` meta-tools). Sourced from the
   * caller's resolved host config DTO (per-scenario, per-host playground
   * column, or project default — caller knows). `undefined` ⇒ backend
   * orchestrator uses its auto policy; `true`/`false` ⇒ explicit
   * host-level override that the orchestrator forwards into
   * `prepareChatV2.progressiveToolDiscovery.enabled`. Held in a ref so a
   * mid-session toggle flip is reflected on the next send.
   */
  progressiveToolDiscovery?: boolean;
  /**
   * Host-level SEP-1865 visibility policy. When false, tools marked
   * `visibility: ["app"]` are still advertised to the model, matching
   * clients that do not implement visibility filtering. Sourced from the
   * caller's resolved host config; held in a ref so client/profile flips
   * affect the next send without remounting.
   */
  respectToolVisibility?: boolean;
  runUnloadedToolCalls?: boolean;
  /** Host-level MCP tool-result content/resource visibility policy. */
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  /** Host-level UI rendering policy for MCP tool-returned images. */
  mcpToolResultImageRendering?: McpToolResultImageRenderingPolicy;
  /**
   * Catalog ids of host-managed built-in tools (e.g. ["web_search"]) the
   * model should see this turn. Sourced from the caller's resolved host
   * config; held in a ref so a mid-session toggle flip is reflected on the
   * next send. Server resolves via `resolveBuiltInTools`. Falls back to
   * `executionConfig.builtInToolIds` when this top-level option is omitted.
   */
  builtInToolIds?: string[];
  /**
   * This chat is one column of a Playground comparison. Every column runs the
   * same host at once, so a harness column cannot share the member's one
   * personal computer without overwriting its siblings' files; sending this
   * asks the server to give the column's conversation a disposable computer of
   * its own. Read through a ref so it reaches the body builder at POST time.
   */
  comparePane?: boolean;
  /** Saves this chat as a column of a multi-model session. */
  multiModelColumn?: ChatMultiModelColumn;
  /**
   * Definitions for those built-in tools, as the model is shown them — used by
   * the RAW view of a reopened session and nowhere else.
   *
   * A live turn streams a `request_payload` carrying the real advertised set,
   * so this is never consulted then. A rehydrated session replays no such
   * event, so Raw synthesizes one from the currently-resolved tool schemas —
   * and those come from connected MCP servers only. A host whose whole
   * capability is the browser therefore rendered `"tools": {}` next to a
   * conversation in which the model had just driven one. These are merged into
   * the synthesized entry so it says what would actually be sent next.
   */
  builtInToolDefinitions?: SerializedModelRequestTool[];
  /**
   * Offer this turn the WebMCP tools of the page the inspector currently has
   * open. Off unless the caller opts in: a chat that silently gained tools from
   * a browser session opened in another tab would be a surprise, and page tools
   * run code on a third-party site.
   */
  usePageTools?: boolean;
  /**
   * The Playground's MCP Events agent tools (`event-agent-tools.ts`):
   * `snapshot` is read at POST time to advertise them, and `execute` fulfils
   * each call. Absent on surfaces with no Events pane.
   */
  eventAgentTools?: {
    snapshot: (
      selectedServers?: readonly string[],
    ) => EventToolsSnapshot | undefined;
    execute: (
      name: EventAgentToolName,
      toolCallId: string,
      input: unknown,
      selectedServers?: readonly string[],
    ) => Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }>;
  };
  /** Callback when chat is reset */
  onReset?: (
    reason?: ChatSessionResetReason,
    hydration?: ChatSessionHydration,
  ) => void;
}

export interface ChatSessionHydration {
  persistedSnapshotToolCallIds: string[];
  appSessionScopeId: string;
  messages: UIMessage[];
  toolRenderOverrides: Record<string, ToolRenderOverride>;
}

export type ChatSessionResetReason =
  | "auth-bootstrap"
  | "hydrate"
  | "fork"
  | "conflict-fork"
  | "servers-changed"
  | "reset";

/**
 * Shown when `detachToLocalFork` could not confirm its fork went live. The
 * thread is still attached to a session the surface has decided it must not
 * write to, so the copy must NOT promise a new thread the way a successful
 * detach does. Shared so both chat surfaces say the same thing.
 */
export const DETACH_FORK_FAILED_MESSAGE =
  "Couldn't move this conversation to a new thread. Reload the page before sending again.";

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface SetSelectedModelOptions {
  /** History choices stay local to this conversation. */
  persist?: boolean;
  selection?: RequestedModelSelection | null;
  /**
   * True only when this came from the model menu. Restores — a history
   * session, an eval hand-off — go through the same setter but must not
   * update the remembered own-provider model, or opening an old thread would
   * silently re-aim the next out-of-credits hand-off. See BACK2-628.
   */
  userInitiated?: boolean;
}

export interface UseChatSessionReturn {
  harnessStartupPhase: HarnessStartupPhase | null;
  /** A new hosted Claude Code or Codex chat whose computer can be set up early. */
  harnessBoxPreparation: HarnessBoxPreparationRequest | null;
  /**
   * Elicitation requests whose tool call is blocked on this user right now.
   * Turn-scoped: they arrive as transient stream parts and are dropped when the
   * stream ends, because the server has already resolved them to `cancel` by
   * then. FIFO — surfaces render `[0]`.
   */
  pendingElicitations: HostedElicitationRequestEvent[];
  /**
   * Submit accept/decline/cancel. Resolves once the answer is durable: `true`
   * when the server took it, `false` when it was refused or couldn't be sent.
   */
  respondToElicitation: (answer: {
    rendezvousId: string;
    action: HostedElicitationAction;
    content?: Record<string, unknown>;
  }) => Promise<boolean>;
  elicitationResponding: boolean;
  /** -32042 notices — display-only, anchored to the failed tool call. */
  urlElicitationRequired: HostedElicitationUrlRequiredEvent[];
  dismissUrlElicitationRequired: (toolCallId?: string) => void;

  // Chat state
  messages: UIMessage[];
  setMessages: React.Dispatch<React.SetStateAction<UIMessage[]>>;
  sendMessage: (options: {
    text: string;
    files?: Array<{
      type: "file";
      mediaType: string;
      filename?: string;
      url: string;
    }>;
    /** Stamped onto the outgoing UIMessage so transcript renderers can
     *  attribute it before persistence round-trips (shared sessions). */
    metadata?: Record<string, unknown>;
    /** Ephemeral SEP-1865 widget context for the next model turn. */
    pluginMessage?: PluginMessageIntent;
    isCurrent?: () => boolean;
    /**
     * Prompt and skill turns for this send. Written into the thread only
     * after the dispatch-time admission check, so a refused send does not
     * leave them behind for the next try to append again.
     */
    prependMessages?: UIMessage[];

    pluginMentions?: PluginMentionSelection[];
    /** Items an App's editable draft left in the composer, sent as-is. */
    extraParts?: UIMessage["parts"];
    widgetModelContext?: WidgetModelContextEntry[];
    /**
     * The MCP event that started this turn. Sent with every request of the
     * turn, its continuations included, until the next send in this session.
     */
    eventAtTurn?: EventAtTurn;
    /** The MCP App whose `ui/message` this send is; carried like `eventAtTurn`. */
    appMessageAtTurn?: AppMessageAtTurn;
    /**
     * Resolves `true` once the message was actually dispatched, `false` on
     * every fail-closed preflight path (server-id resolution failed, or the
     * target/session changed while it was being prepared). Those paths surface
     * their own toast and RESOLVE rather than reject, so awaiting alone cannot
     * tell "sent" from "swallowed" — `rewindToMessage` needs the boolean to
     * avoid treating a branch whose turn never ran as a success. Fire-and-forget
     * callers can ignore it.
     */
  }) => Promise<boolean>;
  /**
   * Rewind to a past user message and re-run the turn from edited text.
   *
   * The thread BRANCHES rather than being overwritten: the original session
   * keeps its full transcript and the edited thread continues under a fresh
   * `chatSessionId`. Resolves to the previous session id so callers can offer a
   * way back, or `null` when the rewind was refused, which happens for any of
   * four reasons: a turn is in flight (`status` is `"submitted"` or
   * `"streaming"` — a failed turn is deliberately allowed, since rewinding is
   * how a user recovers from one); the message is no longer in the thread; or
   * the branch's session id is not the live one by the time hydration
   * resolves — a concurrent session change (`loadChatSession`/`resetChat`/
   * fork) superseded it first, and the live id could be either the original
   * (nothing else committed) or an unrelated third session (the interloper's
   * own change won), neither of which is safe to send into; or the send itself
   * failed closed after the branch was minted — `sendMessage`'s preflight
   * (hosted server-id resolution, or the target/session changing under it)
   * resolves `false` without dispatching, and an underlying throw is caught.
   * The branch exists in that last case but its turn never ran, so callers
   * must not report success.
   */
  rewindToMessage: (options: {
    messageId: string;
    text: string;
    files?: Array<{
      type: "file";
      mediaType: string;
      filename?: string;
      url: string;
    }>;
    metadata?: Record<string, unknown>;
    /**
     * Runs as the branch is minted, and only then — every refusal above that
     * point returns without calling it. Callers detach from the resumed thread
     * here so the teardown and the branch stay atomic: a refusal must not leave
     * the original session stripped of its optimistic-concurrency guard.
     */
    onBeforeBranch?: () => void;
  }) => Promise<{ previousChatSessionId: string } | null>;
  /**
   * Sends into a new branch holding the whole transcript (a multi-model
   * column), with the same composer context an ordinary send carries.
   */
  branchFromThread: (
    options: Omit<
      Parameters<UseChatSessionReturn["rewindToMessage"]>[0],
      "messageId"
    > &
      Pick<
        Parameters<UseChatSessionReturn["sendMessage"]>[0],
        | "pluginMentions"
        | "extraParts"
        | "widgetModelContext"
        | "eventAtTurn"
        | "appMessageAtTurn"
        | "isCurrent"
      > & {
        /** Attached prompt and skill messages, copied in after the transcript. */
        prependMessages?: UIMessage[];
        /**
         * Runs when the branch's send never ran and its App lifetime is still
         * active. The reset that minted it cleared the composer's context,
         * which is still owed to the next send in that lifetime.
         */
        onDispatchRefused?: () => void;
      },
  ) => Promise<{ previousChatSessionId: string } | null>;
  stop: () => void;
  discardRejectedTurn: (priorMessages: UIMessage[]) => void;
  status: "submitted" | "streaming" | "ready" | "error";
  error: Error | undefined;
  /**
   * One line when a browser-fulfilled tool step was NOT resumed on its own —
   * the reply was cut off, or the turn spent its step budget — else `null`.
   */
  autoResumeNotice: string | null;
  /** Local App lifetime, independent of the persisted conversation row. */
  appSessionScopeId: string;
  chatSessionId: string;

  // Model state
  selectedModel: ModelDefinition;
  setSelectedModel: (
    model: ModelDefinition,
    options?: SetSelectedModelOptions,
  ) => void;
  /**
   * False while the persisted selection has not (yet) matched an entry in
   * `availableModels` — notably during the first renders after a load, when
   * an org-managed provider config is still in flight. `selectedModel` is a
   * derived fallback in that window; callers must not write it back to
   * storage. A verified OpenCode default can also resolve the model.
   */
  isSelectedModelResolved: boolean;
  isUsingOpenCodeDefault: boolean;
  selectedModelIds: string[];
  setSelectedModelIds: (modelIds: string[]) => void;
  multiModelEnabled: boolean;
  setMultiModelEnabled: (enabled: boolean) => void;
  availableModels: ModelDefinition[];
  /** The client `availableModels` is locked for, for the model picker. */
  modelHarnessScope: ModelSelectorHarnessScope;
  /** The authorized catalog before this session's harness filter. */
  catalogModels: ModelDefinition[];
  isMcpJamModel: boolean;
  /** Why the MCPJam models are locked ("Out of MCPJam credits · resets in
   * 3h"), or null while the org can spend. */
  outOfCreditsReason: string | null;

  // Auth state
  isAuthenticated: boolean;
  isAuthLoading: boolean;
  authHeaders: Record<string, string> | undefined;
  isAuthReady: boolean;
  isSessionBootstrapComplete: boolean;

  // Config
  systemPrompt: string;
  setSystemPrompt: (prompt: string) => void;
  temperature: number;
  setTemperature: (temp: number, userInitiated?: boolean) => void;
  /**
   * The effort this chat's selected model runs at, or undefined. Always one
   * of `reasoningEffortLevels` (an effort the model does not support is never
   * reported, so it is never sent). Remembered per model.
   */
  reasoningEffort: ModelReasoningEffort | undefined;
  /** Levels the selected model supports here; empty hides the control. */
  reasoningEffortLevels: ModelReasoningEffort[];
  /** User pick: applies to the selected model and is remembered for it. */
  setReasoningEffort: (effort: ModelReasoningEffort | undefined, userInitiated?: boolean) => void;
  /**
   * Default the effort for `model` (a host's saved effort, a reopened chat's
   * pin). Not remembered: only an explicit pick is.
   */
  seedReasoningEffort: (
    model: ModelDefinition,
    effort: ModelReasoningEffort | undefined,
  ) => void;
  /** Levels `model` supports here (the model menu's per-row efforts). */
  reasoningEffortLevelsFor: (model: ModelDefinition) => ModelReasoningEffort[];
  /** The user picked this target's model or settings, so a reload keeps them. */
  hasPickedModel: boolean;
  /**
   * User pick for `model` (picked with its effort in the model menu), before
   * it is the selected model. Remembered for it, like `setReasoningEffort`.
   */
  setReasoningEffortForModel: (
    model: ModelDefinition,
    effort: ModelReasoningEffort | undefined,
  ) => void;

  // Tools metadata
  toolsMetadata: Record<string, Record<string, unknown>>;
  toolServerMap: ToolServerMap;

  // Token counts
  tokenUsage: TokenUsage;
  mcpToolsTokenCount: Record<string, number> | null;
  mcpToolsTokenCountLoading: boolean;
  mcpToolsTokenCountErrors: Record<string, string> | null;
  systemPromptTokenCount: number | null;
  systemPromptTokenCountLoading: boolean;

  // Tool approval
  requireToolApproval: boolean;
  setRequireToolApproval: (value: boolean) => void;
  /** `true` once the response reached the chat, `false` when it couldn't be given. */
  addToolApprovalResponse: (options: {
    id: string;
    approved: boolean;
    reason?: string;
  }) => Promise<boolean>;

  // Actions
  resetChat: () => void;
  /**
   * Mint a fresh `chatSessionId`, seed it with `messages`, and reset
   * `resumedVersion` to null. Resolves once the seeded messages have been
   * applied (the hydration `useLayoutEffect` has run) to the session id it
   * minted — NOT necessarily the id that's live by the time it resolves: a
   * concurrent session change (another `startChatWithMessages`/
   * `loadChatSession`/`resetChat`/fork) can supersede this one first, in
   * which case the live `chatSessionId` will differ from the resolved value.
   * Callers that need to confirm their own branch actually went live (e.g.
   * `rewindToMessage`) should compare the resolved id against the live one,
   * not just treat resolution as success.
   */
  startChatWithMessages: (
    messages: UIMessage[],
    options?: {
      resetReason?: ChatSessionResetReason;
      toolRenderOverrides?: Record<string, ToolRenderOverride>;
    },
  ) => Promise<string>;
  /**
   * Fork the given transcript onto a fresh `chatSessionId` and confirm the fork
   * is the session that actually went live, so post-detach sends cannot land
   * back on the thread the caller just detached from.
   *
   * Resolves to the minted id, or `null` when a concurrent session change
   * superseded the fork — in which case the caller is still pointed at a thread
   * it must not write to and must say so rather than claiming a new thread.
   * Never clears `resumedVersion` itself; see the implementation's contract.
   */
  detachToLocalFork: (
    messages: UIMessage[],
    options?: {
      /** Set only for a conflict receipt continuing the full live transcript. */
      preserveAppSession?: boolean;
      toolRenderOverrides?: Record<string, ToolRenderOverride>;
    },
  ) => Promise<{ chatSessionId: string } | null>;
  recoverStoppedChat: (chatSessionId: string) => Promise<boolean>;
  loadChatSession: (
    session: {
      chatSessionId: string;
      messagesBlobUrl: string | null;
      resumeConfig?: {
        systemPrompt?: string;
        temperature?: number;
        requireToolApproval?: boolean;
        respectToolVisibility?: boolean;
        runUnloadedToolCalls?: boolean;
        modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
        mcpToolResultImageRendering?: McpToolResultImageRenderingPolicy;
        selectedServers?: string[];
      };
      version: number;
      widgetSnapshots?: Array<{
        toolCallId: string;
        toolName: string;
        serverId: string;
        uiType: "mcp-apps" | "openai-apps";
        resourceUri?: string;
        widgetCsp: Record<string, unknown> | null;
        widgetPermissions: Record<string, unknown> | null;
        widgetPermissive: boolean;
        prefersBorder: boolean;
        widgetHtmlUrl?: string | null;
        toolOutputUrl?: string | null;
      }>;
      turnTraces?: Array<{
        turnId: string;
        promptIndex: number;
        startedAt: number;
        endedAt: number;
        finishReason?: string;
        usage?: LiveChatTraceUsage;
        spansBlobUrl?: string | null;
        requestPayloadsBlobUrl?: string | null;
        modelId?: string;
        pageToolsAtTurn?: MintedPageToolRecord[];
        eventAtTurn?: EventAtTurn;
      }>;
    },
    options?: {
      shouldRestoreResumeConfig?: () => boolean;
      shouldApply?: () => boolean;
      /**
       * The model the caller is about to select for this session. The pinned
       * reasoning effort is seeded for it (not for the pre-restore selection).
       */
      restoredModel?: ModelDefinition;
      restoredSelection?: RequestedModelSelection | null;
    },
  ) => Promise<void>;
  syncResumedVersion: (version: number | null, sessionId?: string) => void;
  /**
   * Take the turn's `data-persist-receipt` — the server's own statement of what
   * happened to the chat-history save — or null when none arrived (a client
   * abort, or a server that predates the part). Consuming: each receipt
   * describes exactly one turn.
   */
  consumePersistReceipt: () => PersistReceiptData | null;
  /**
   * Take whether the turn that just ended was ABORTED (Stop, or any other abort
   * of the active response). The AI SDK reports an abort as `status: "ready"`
   * with no receipt, so without this a stopped turn looks exactly like a turn
   * whose save silently vanished. Consuming: each answer describes one turn.
   */
  consumeTurnAborted: () => boolean;

  // Resumed thread version (for optimistic concurrency)
  resumedVersion: number | null;

  // Restored widget render overrides from loaded session
  restoredToolRenderOverrides: Record<string, ToolRenderOverride>;

  // Live trace state
  liveTraceEnvelope: LiveChatTraceEnvelope | null;
  claudeRaw?: {
    entries: LiveChatTraceRequestPayloadEntry[];
    turns: { turnId: string; inventory?: ClaudeInventory }[];
    generatedPreview?: LiveChatTraceRequestPayloadEntry["payload"];
  };
  requestPayloadHistory: LiveChatTraceRequestPayloadEntry[];
  hasTraceSnapshot: boolean;
  /** True when Timeline can show recorded and/or preview waterfall rows. */
  hasLiveTimelineContent: boolean;
  traceViewsSupported: boolean;

  // Computed state for UI
  readAppMessageReplyState: () => AppMessageReplyState;
  isStreaming: boolean;
  canStopApproval: boolean;
  disableForAuthentication: boolean;
  stoppedTurnSendBlock: string | null;
  /** Records that the owner checked the unknown results from their other chats. */
  confirmOtherChatsChecked: () => Promise<void>;
  confirmingOtherChatsChecked: boolean;
  submitBlocked: boolean;
  submitBlockReason?: string;
  inputDisabled: boolean;
  /**
   * The surface supplied a hidden environment and this chat's turns carry it
   * (see `HostedHiddenEnvironment`). False when none was supplied.
   */
  hiddenEnvironmentActive: boolean;
}

/**
 * Provider for a locked (guest / host-pinned) model id.
 *
 * Delegates to the shared classifier so this fallback agrees with the
 * synthetic-model builder, the public eval API, and the backend mirror.
 *
 * TWO INTENTIONAL BEHAVIOR CHANGES from the switch this replaced: a bare
 * unrecognized id now classifies as `ollama` rather than `openrouter` (bare
 * ids are the Ollama BYOK shape everywhere else in the app, and no catalog id
 * is bare), and `mistralai/...` resolves to `mistral` instead of falling
 * through. `ollama` is also the last-resort answer for a blank id here — the
 * locked model is display-only, and a null provider would have to be rendered
 * as something regardless.
 */
function inferModelProviderFromId(modelId: string): ModelProvider {
  return providerForModelId(modelId) ?? "ollama";
}

/**
 * The selection when the list offers nothing at all (the organization
 * requires its own keys and has no eligible provider). The picker shows its
 * own empty state; this only keeps every reader of `selectedModel` defined.
 */
export const NO_ORG_MODEL_PLACEHOLDER: ModelDefinition = Object.freeze({
  id: "",
  name: "No model available",
  provider: "custom",
  hosted: false,
  disabled: true,
  disabledReason: ORG_KEYS_MODEL_REASON,
}) as ModelDefinition;

function createLockedInitialModel(modelId: string): ModelDefinition {
  // A RUNTIME-CHOSEN SENTINEL is locked for a different reason than everything
  // else this builds, and the copy has to say so. `cursor/auto` is not a model
  // the picker is hiding behind a sign-in wall — it is the placeholder for a
  // runtime that chooses its own model on the customer's own account. Showing
  // the raw id under "Sign in to use MCPJam provided models" gets both halves
  // wrong: the label names a model nothing ran, and the reason names a wall
  // signing in would not lift.
  const sentinel = runtimeChosenModelRow(modelId);
  if (sentinel) return sentinel;
  return {
    id: modelId,
    name: modelId,
    provider: inferModelProviderFromId(modelId),
    disabled: true,
    disabledReason: GUEST_LOCKED_MODEL_REASON,
  };
}

interface ClaudeRawScope {
  viewer: string;
  chatSessionId: string;
  workOsUserId?: string | null;
  hostedHostId?: string | null;
}

interface LiveTraceTurnState {
  claude?: { scope: ClaudeRawScope; inventory: ClaudeInventory };
  turnId: string;
  promptIndex: number;
  spans: EvalTraceSpan[];
  usage?: LiveChatTraceUsage;
  actualToolCalls: LiveChatTraceToolCall[];
  /** From `turn_start.startedAtMs` — anchors wall-clock times in TraceTimeline. */
  startedAtMs?: number;
  /**
   * Wall-clock end time, only populated when the turn was rehydrated from a
   * persisted trace. Enables a duration fallback in `buildLiveTraceEnvelope`
   * when the spans blob fails to load or is genuinely empty.
   */
  endedAtMs?: number;
  /**
   * The page tools this turn advertised (rehydration only).
   *
   * Kept on the TURN rather than in a store keyed by browser: a store answers
   * for the browser as it is now, and this has to answer for the turn as it
   * was.
   */
  pageToolsAtTurn?: MintedPageToolRecord[];
  /** Persisted finish reason (rehydration only). */
  finishReason?: string;
  /** Persisted model id (rehydration only). */
  modelId?: string;
  /** The MCP event that started this turn: from `turn_start` live, or the persisted trace. */
  event?: EventAtTurn;
}

interface LiveTraceAccumulatorState {
  turnOrder: string[];
  turns: Record<string, LiveTraceTurnState>;
  messages: ModelMessage[];
  events: LiveChatTraceEvent[];
  requestPayloadHistory: LiveChatTraceRequestPayloadEntry[];
  activeTurnId: string | null;
  activeTurnHasSnapshot: boolean;
  anySnapshotSeen: boolean;
}

interface PendingSessionHydration {
  sessionId: string;
  appSessionScopeId?: string;
  messages: UIMessage[];
  resumedVersion: number | null;
  toolRenderOverrides?: Record<
    string,
    import("@/components/chat-v2/thread/tool-render-overrides").ToolRenderOverride
  >;
  persistedSnapshotToolCallIds?: string[];
  turnTraces?: HydratedTurnTrace[];
  resolve?: () => void;
}

const MAX_LIVE_TRACE_EVENTS = 400;
// Bounds `turnOrder`/`turns`/`requestPayloadHistory` for long-running agent
// sessions. Without this, a session left open for many hours accumulates one
// entry per turn — each carrying a full resolved model request (system
// prompt + entire message history) — growing roughly quadratically and
// eventually exhausting the renderer's V8 heap (see INSPECTOR-ELECTRON-VR).
const MAX_LIVE_TRACE_TURNS = 200;
// Backstop for `requestPayloadHistory` independent of the turn cap above: a
// single turn can carry many steps (agent tool-call loops), each appending
// its own full request payload keyed by turnId+stepIndex, so bounding by
// turn count alone doesn't bound this array for a pathologically long turn.
const MAX_LIVE_TRACE_REQUEST_PAYLOADS = 2 * MAX_LIVE_TRACE_TURNS;

function createEmptyLiveTraceState(): LiveTraceAccumulatorState {
  return {
    turnOrder: [],
    turns: {},
    messages: [],
    events: [],
    requestPayloadHistory: [],
    activeTurnId: null,
    activeTurnHasSnapshot: false,
    anySnapshotSeen: false,
  };
}

export interface HydratedTurnTrace {
  requestPayloads?: LiveChatTraceRequestPayloadEntry[];
  turnId: string;
  promptIndex: number;
  startedAt: number;
  endedAt: number;
  finishReason?: string;
  usage?: LiveChatTraceUsage;
  spans: EvalTraceSpan[];
  modelId?: string;
  /**
   * The page's own WebMCP tools this turn advertised, as it advertised them.
   *
   * The reason it is persisted rather than re-read: the live browser describes
   * the page it is on NOW. Reopened tomorrow, a card for `webmcp_bookSlot`
   * would be attributed to whatever tool happens to carry that name then, and
   * the Raw view would show a request that was never sent.
   *
   * Absent means "we do not know" — every historical turn, and every turn
   * whose claim the backend could not parse. It is NOT the same as an empty
   * array, which means "this turn advertised none".
   */
  pageToolsAtTurn?: MintedPageToolRecord[];
  /** The MCP event that started this turn, as the backend reader returned it. */
  eventAtTurn?: EventAtTurn;
}

interface PersistedWidgetSnapshot {
  toolCallId: string;
  toolName: string;
  serverId: string;
  uiType: "mcp-apps" | "openai-apps";
  resourceUri?: string;
  widgetCsp: Record<string, unknown> | null;
  widgetPermissions: Record<string, unknown> | null;
  widgetPermissive: boolean;
  prefersBorder: boolean;
  widgetHtmlUrl?: string | null;
  toolOutputUrl?: string | null;
  toolOutput?: unknown;
}

async function resolveHydratedTurnTraces(
  raw:
    | Array<{
        turnId: string;
        promptIndex: number;
        startedAt: number;
        endedAt: number;
        finishReason?: string;
        usage?: LiveChatTraceUsage;
        spansBlobUrl?: string | null;
        requestPayloadsBlobUrl?: string | null;
        modelId?: string;
        pageToolsAtTurn?: MintedPageToolRecord[];
        eventAtTurn?: EventAtTurn;
      }>
    | undefined,
): Promise<HydratedTurnTrace[] | undefined> {
  // Preserve the `undefined` sentinel so `queueSessionHydration` can tell
  // "caller didn't provide traces — leave existing state alone" apart from
  // "caller gave an explicit empty list — zero persisted traces".
  if (raw === undefined) {
    return undefined;
  }
  if (raw.length === 0) {
    return [];
  }
  // Rehydrating a session with more persisted turns than the live cap would
  // otherwise recreate the same unbounded growth this cap prevents
  // (INSPECTOR-ELECTRON-VR) — keep only the most recent turns, and skip
  // fetching span blobs for the ones we're about to discard.
  const boundedRaw =
    raw.length > MAX_LIVE_TRACE_TURNS
      ? [...raw]
          .sort((left, right) => left.promptIndex - right.promptIndex)
          .slice(-MAX_LIVE_TRACE_TURNS)
      : raw;
  const results = await Promise.all(
    boundedRaw.map(async (trace) => {
      const requestPayloads = await hydrateTurnRequestPayloads([trace]).catch(
        (err) => {
          // Same terms as the span blob below: the turn survives, and Raw
          // falls back to the request it would send next. Warn so a failed
          // read is not mistaken for a session that saved none.
          console.warn(
            `[useChatSession] Failed to fetch model requests for turn ${trace.turnId}:`,
            err,
          );
          return [];
        },
      );
      let spans: EvalTraceSpan[] = [];
      if (trace.spansBlobUrl) {
        try {
          const response = await fetchArtifact(trace.spansBlobUrl);
          if (response.ok) {
            const parsed = (await response.json()) as unknown;
            if (Array.isArray(parsed)) {
              spans = parsed as EvalTraceSpan[];
            }
          }
        } catch (err) {
          // Span blob fetch failures are non-fatal; the turn survives
          // without span timing data. Warn so a misconfiguration
          // (bad CORS, expired URL, missing blob) surfaces in the
          // console rather than silently blanking latency/token
          // numbers in the trace viewer.
          console.warn(
            `[useChatSession] Failed to fetch spans for turn ${trace.turnId}:`,
            err,
          );
        }
      }
      const eventAtTurn = readEventAtTurn(trace.eventAtTurn);
      return {
        turnId: trace.turnId,
        promptIndex: trace.promptIndex,
        startedAt: trace.startedAt,
        endedAt: trace.endedAt,
        finishReason: trace.finishReason,
        usage: trace.usage,
        spans,
        requestPayloads,
        modelId: trace.modelId,
        ...(trace.pageToolsAtTurn !== undefined
          ? { pageToolsAtTurn: trace.pageToolsAtTurn }
          : {}),
        ...(eventAtTurn ? { eventAtTurn } : {}),
      };
    }),
  );
  return results;
}

async function resolveHydratedWidgetSnapshots(
  raw: PersistedWidgetSnapshot[] | undefined,
): Promise<PersistedWidgetSnapshot[] | undefined> {
  if (raw === undefined) {
    return undefined;
  }
  if (raw.length === 0) {
    return [];
  }

  return Promise.all(
    raw.map(async (snapshot) => {
      if (!snapshot.toolOutputUrl) {
        return snapshot;
      }

      try {
        const response = await fetchArtifact(snapshot.toolOutputUrl);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        return {
          ...snapshot,
          toolOutput: (await response.json()) as unknown,
        };
      } catch (err) {
        console.warn(
          `[useChatSession] Failed to fetch tool output for snapshot ${snapshot.toolCallId}:`,
          err,
        );
        return snapshot;
      }
    }),
  );
}

function buildLiveTraceStateFromTurnTraces(
  traces: HydratedTurnTrace[],
): LiveTraceAccumulatorState {
  if (traces.length === 0) {
    return createEmptyLiveTraceState();
  }

  const ordered = [...traces].sort(
    (left, right) => left.promptIndex - right.promptIndex,
  );
  const turnOrder: string[] = [];
  const turns: Record<string, LiveTraceTurnState> = {};
  for (const trace of ordered) {
    turnOrder.push(trace.turnId);
    turns[trace.turnId] = {
      turnId: trace.turnId,
      promptIndex: trace.promptIndex,
      spans: trace.spans,
      usage: trace.usage,
      actualToolCalls: [],
      startedAtMs: trace.startedAt,
      endedAtMs: trace.endedAt,
      finishReason: trace.finishReason,
      modelId: trace.modelId,
      ...(trace.pageToolsAtTurn !== undefined
        ? { pageToolsAtTurn: trace.pageToolsAtTurn }
        : {}),
      ...(trace.eventAtTurn ? { event: trace.eventAtTurn } : {}),
    };
  }

  return {
    turnOrder,
    turns,
    messages: [],
    events: [],
    requestPayloadHistory: ordered.flatMap(
      (trace) => trace.requestPayloads?.filter(entry => entry.turnId === trace.turnId) ?? [],
    ),
    activeTurnId: null,
    activeTurnHasSnapshot: false,
    anySnapshotSeen: true,
  };
}

function isTraceEventDataPart(
  value: unknown,
): value is { type: "data-trace-event"; data: LiveChatTraceEvent } {
  if (!value || typeof value !== "object") {
    return false;
  }

  const part = value as { type?: unknown; data?: unknown };
  return part.type === "data-trace-event" && !!part.data;
}

function hasChatToolCall(
  chatMessages: UIMessage[],
  toolCallId: string,
): boolean {
  return chatMessages.some((message) =>
    message.parts?.some((part) => {
      if (!part || typeof part !== "object") return false;
      return (part as { toolCallId?: unknown }).toolCallId === toolCallId;
    }),
  );
}

function hasChatToolResult(
  chatMessages: UIMessage[],
  toolCallId: string,
): boolean {
  return chatMessages.some((message) =>
    message.parts?.some((part) => {
      const tool = part as { toolCallId?: string; state?: string };
      return (
        tool.toolCallId === toolCallId &&
        ["output-available", "output-error", "output-denied"].includes(
          tool.state ?? "",
        )
      );
    }),
  );
}

/**
 * AI SDK's generic completed-tool predicate also matches MCP tools that the
 * server already executed inside the same response. Auto-sending those starts
 * a redundant turn; for a scope-step-up resume it also reuses the same opaque
 * continuation forever. Only browser-fulfilled app/UI tools need the client to
 * POST their newly supplied output back to the server.
 */
export function shouldAutoSendCompletedClientToolCalls(
  options: Parameters<typeof lastAssistantMessageIsCompleteWithToolCalls>[0],
  scopeStepUpResumeInFlight = false,
): boolean {
  if (
    scopeStepUpResumeInFlight ||
    !lastAssistantMessageIsCompleteWithToolCalls(options)
  ) {
    return false;
  }
  return lastStepClientToolCalls(options.messages).length > 0;
}

function lastStepClientToolCalls(messages: UIMessage[]) {
  const message = messages.at(-1);
  if (!message || message.role !== "assistant") return [];
  const lastStepStartIndex = message.parts.reduce(
    (lastIndex, part, index) =>
      part.type === "step-start" ? index : lastIndex,
    -1,
  );
  return message.parts
    .slice(lastStepStartIndex + 1)
    .filter(isToolUIPart)
    .filter((part) => isClientFulfilledToolName(getToolName(part)));
}

// SEP-2350: a JSON-RPC message that carries a `result` (and no `error`) is a
// SUCCESSFUL response — the signal used to clear a server's bounded step-up
// counter once its grant is proven sufficient again.
export function isSuccessfulRpcResponse(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const m = message as Record<string, unknown>;
  if (!("result" in m) || "error" in m) return false;
  // A result carrying a sign-in challenge (`isError` with
  // `_meta["mcp/www_authenticate"]`) is a refusal, not a success: resetting
  // the budget on it would let a server that alternates challenge and refusal
  // loop the user through sign-in.
  return parseToolResultAuthChallenge(m.result) === undefined;
}

// SEP-2350: the JSON-RPC `id` correlating a request with its response. Only
// string/number ids can be matched across the two log frames; a notification
// (no id) or a malformed id yields `undefined` and never correlates.
export function rpcMessageId(message: unknown): string | number | undefined {
  if (!message || typeof message !== "object") return undefined;
  const id = (message as Record<string, unknown>).id;
  return typeof id === "string" || typeof id === "number" ? id : undefined;
}

// SEP-2350: a JSON-RPC message's `method`, present only on requests. Used to
// pick out the outgoing `tools/call` whose later successful response is the
// ONLY signal that clears the bounded step-up counter — a `tools/list`,
// `initialize`, or ping success must NOT reset it, since none of those exercise
// the scope the step-up widened.
export function rpcRequestMethod(message: unknown): string | undefined {
  if (!message || typeof message !== "object") return undefined;
  const method = (message as Record<string, unknown>).method;
  return typeof method === "string" ? method : undefined;
}

export function rpcToolCallOperation(message: unknown): string | undefined {
  if (!message || typeof message !== "object") return undefined;
  const params = (message as Record<string, unknown>).params;
  if (!params || typeof params !== "object") return undefined;
  const name = (params as Record<string, unknown>).name;
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}

/**
 * SEP-2350: reconcile one hosted RPC log frame against the per-server set of
 * outgoing `tools/call` request ids, and report whether this frame is the
 * SUCCESSFUL-`tools/call` signal that should clear the server's bounded step-up
 * counter. Mutates `pending` in place:
 *   - `send` + `tools/call` with an id → record the id under `serverId`.
 *   - `receive` answering a tracked id → EVICT the id (success OR error) so a
 *     failed `tools/call` — the `insufficient_scope` case — can't linger and
 *     later false-match a reused id; returns `true` ONLY when that settled
 *     response is a success (proving the widened grant is now sufficient).
 * Discovery/handshake successes (`initialize`, `tools/list`, ping) were never
 * tracked as `tools/call`, so their ids are never in `pending` and can never
 * return `true`. The caller resolves the server + performs the actual reset.
 */
export function reconcileChatToolCallStepUp(
  pending: Map<string, Map<string | number, string>>,
  log: { direction: string; serverId: string; message: unknown },
): string | undefined {
  if (log.direction === "send") {
    // Track only tool invocations; ids from other methods never gate a reset,
    // so recording them would only grow the map.
    if (rpcRequestMethod(log.message) === "tools/call") {
      const id = rpcMessageId(log.message);
      const operation = rpcToolCallOperation(log.message);
      if (id !== undefined && operation) {
        const operations =
          pending.get(log.serverId) ?? new Map<string | number, string>();
        operations.set(id, operation);
        pending.set(log.serverId, operations);
      }
    }
    return undefined;
  }
  if (log.direction === "receive") {
    const id = rpcMessageId(log.message);
    const operations = pending.get(log.serverId);
    const operation = id !== undefined ? operations?.get(id) : undefined;
    if (id !== undefined && operation) {
      operations!.delete(id);
      if (operations!.size === 0) {
        pending.delete(log.serverId);
      }
      return isSuccessfulRpcResponse(log.message) ? operation : undefined;
    }
  }
  return undefined;
}

function dedupeTraceToolCalls(
  toolCalls: LiveChatTraceToolCall[] | null | undefined,
): LiveChatTraceToolCall[] {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    return [];
  }

  const deduped: LiveChatTraceToolCall[] = [];
  const seen = new Set<string>();

  for (const toolCall of toolCalls) {
    const serializedArguments = (() => {
      try {
        return JSON.stringify(toolCall.arguments ?? {});
      } catch {
        return String(toolCall.toolCallId ?? toolCall.toolName);
      }
    })();
    const dedupeKey =
      toolCall.toolCallId ??
      `${toolCall.toolName}:${toolCall.serverId ?? ""}:${serializedArguments}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    deduped.push(toolCall);
  }

  return deduped;
}

function upsertRequestPayloadEntry(
  entries: LiveChatTraceRequestPayloadEntry[],
  nextEntry: LiveChatTraceRequestPayloadEntry,
): LiveChatTraceRequestPayloadEntry[] {
  const existingIndex = entries.findIndex(
    (entry) =>
      entry.turnId === nextEntry.turnId &&
      entry.stepIndex === nextEntry.stepIndex,
  );

  if (existingIndex < 0) {
    return [...entries, nextEntry];
  }

  return entries.map((entry, index) =>
    index === existingIndex ? nextEntry : entry,
  );
}

// Drops the oldest turns once `turnOrder` exceeds MAX_LIVE_TRACE_TURNS,
// keeping `turns` and `requestPayloadHistory` in sync with what's evicted.
// Also applies a flat backstop cap to `requestPayloadHistory` in case a
// single turn (still within the turn cap) accumulates many step entries.
function trimLiveTraceTurns(
  state: LiveTraceAccumulatorState,
): LiveTraceAccumulatorState {
  let turnOrder = state.turnOrder;
  let turns = state.turns;
  let requestPayloadHistory = state.requestPayloadHistory;

  if (turnOrder.length > MAX_LIVE_TRACE_TURNS) {
    const dropCount = turnOrder.length - MAX_LIVE_TRACE_TURNS;
    const droppedTurnIds = new Set(turnOrder.slice(0, dropCount));
    turnOrder = turnOrder.slice(dropCount);

    const nextTurns: Record<string, LiveTraceTurnState> = {};
    for (const turnId of turnOrder) {
      const turn = turns[turnId];
      if (turn) {
        nextTurns[turnId] = turn;
      }
    }
    turns = nextTurns;

    requestPayloadHistory = requestPayloadHistory.filter(
      (entry) => !droppedTurnIds.has(entry.turnId),
    );
  }

  if (requestPayloadHistory.length > MAX_LIVE_TRACE_REQUEST_PAYLOADS) {
    requestPayloadHistory = requestPayloadHistory.slice(
      -MAX_LIVE_TRACE_REQUEST_PAYLOADS,
    );
  }

  if (
    turnOrder === state.turnOrder &&
    requestPayloadHistory === state.requestPayloadHistory
  ) {
    return state;
  }

  return {
    ...state,
    turnOrder,
    turns,
    requestPayloadHistory,
  };
}

function applyLiveTraceEvent(
  state: LiveTraceAccumulatorState,
  event: LiveChatTraceEvent,
): LiveTraceAccumulatorState {
  // Heartbeat events carry no state. Drop them before any allocation so a
  // long idle stream doesn't bloat the visible event list or trigger
  // re-renders that depend on `state.events.length`.
  if (event.type === "heartbeat") {
    return state;
  }
  const nextEvents = [...state.events, event];
  const baseState: LiveTraceAccumulatorState = {
    ...state,
    events:
      nextEvents.length > MAX_LIVE_TRACE_EVENTS
        ? nextEvents.slice(-MAX_LIVE_TRACE_EVENTS)
        : nextEvents,
  };

  const ensureTurnState = (
    turnId: string,
    promptIndex: number,
  ): LiveTraceTurnState =>
    baseState.turns[turnId] ?? {
      turnId,
      promptIndex,
      spans: [],
      actualToolCalls: [],
    };

  switch (event.type) {
    case "turn_start": {
      const turnExists = baseState.turnOrder.includes(event.turnId);
      const prev = baseState.turns[event.turnId];
      return trimLiveTraceTurns({
        ...baseState,
        turnOrder: turnExists
          ? baseState.turnOrder
          : [...baseState.turnOrder, event.turnId],
        turns: {
          ...baseState.turns,
          [event.turnId]: {
            turnId: event.turnId,
            promptIndex: event.promptIndex,
            spans: prev?.spans ?? [],
            actualToolCalls: prev?.actualToolCalls ?? [],
            usage: prev?.usage,
            startedAtMs: event.startedAtMs,
            ...(event.event ? { event: event.event } : {}),
          },
        },
        activeTurnId: event.turnId,
        activeTurnHasSnapshot: false,
      });
    }
    case "request_payload": {
      const turnState = ensureTurnState(event.turnId, event.promptIndex);
      const turnExists = baseState.turnOrder.includes(event.turnId);
      return trimLiveTraceTurns({
        ...baseState,
        turnOrder: turnExists
          ? baseState.turnOrder
          : [...baseState.turnOrder, event.turnId],
        turns: {
          ...baseState.turns,
          [event.turnId]: {
            ...turnState,
            promptIndex: event.promptIndex,
          },
        },
        requestPayloadHistory: upsertRequestPayloadEntry(
          baseState.requestPayloadHistory,
          {
            turnId: event.turnId,
            promptIndex: event.promptIndex,
            stepIndex: event.stepIndex,
            payload: event.payload,
          },
        ),
      });
    }
    case "trace_snapshot": {
      const turnState = ensureTurnState(
        event.turnId,
        event.snapshot.promptIndex,
      );
      const turnExists = baseState.turnOrder.includes(event.turnId);
      return trimLiveTraceTurns({
        ...baseState,
        turnOrder: turnExists
          ? baseState.turnOrder
          : [...baseState.turnOrder, event.turnId],
        turns: {
          ...baseState.turns,
          [event.turnId]: {
            ...turnState,
            promptIndex: event.snapshot.promptIndex,
            spans: Array.isArray(event.snapshot.spans)
              ? event.snapshot.spans
              : [],
            usage: event.snapshot.usage,
            actualToolCalls: dedupeTraceToolCalls(
              event.snapshot.actualToolCalls,
            ),
          },
        },
        messages: Array.isArray(event.snapshot.messages)
          ? event.snapshot.messages
          : baseState.messages,
        activeTurnId:
          baseState.activeTurnId === null
            ? event.turnId
            : baseState.activeTurnId,
        activeTurnHasSnapshot:
          baseState.activeTurnId === event.turnId ||
          baseState.activeTurnId === null,
        anySnapshotSeen: true,
      });
    }
    case "turn_finish": {
      const turnState = ensureTurnState(event.turnId, event.promptIndex);
      const turnExists = baseState.turnOrder.includes(event.turnId);
      return trimLiveTraceTurns({
        ...baseState,
        turnOrder: turnExists
          ? baseState.turnOrder
          : [...baseState.turnOrder, event.turnId],
        turns: {
          ...baseState.turns,
          [event.turnId]: {
            ...turnState,
            usage: event.usage ?? turnState.usage,
          },
        },
        activeTurnId:
          baseState.activeTurnId === event.turnId
            ? null
            : baseState.activeTurnId,
        activeTurnHasSnapshot:
          baseState.activeTurnId === event.turnId
            ? false
            : baseState.activeTurnHasSnapshot,
      });
    }
    default:
      return baseState;
  }
}

function buildLiveTraceEnvelope(
  state: LiveTraceAccumulatorState,
): LiveChatTraceEnvelope | null {
  if (state.events.length === 0 && !state.anySnapshotSeen) {
    return null;
  }

  const spans: EvalTraceSpan[] = [];
  const turns: LiveChatTraceEnvelope["turns"] = [];
  let usage: LiveChatTraceUsage | undefined;
  const actualToolCalls: LiveChatTraceToolCall[] = [];
  const turnEvents = liveChatTraceTurnEvents(state.turnOrder.map((id) => state.turns[id]));
  let nextOffsetMs = 0;
  let traceStartedAtMs: number | undefined;

  for (const turnId of state.turnOrder) {
    const turn = state.turns[turnId];
    if (!turn) {
      continue;
    }

    if (
      typeof turn.startedAtMs === "number" &&
      Number.isFinite(turn.startedAtMs) &&
      traceStartedAtMs === undefined
    ) {
      traceStartedAtMs = turn.startedAtMs;
    }

    const spansDurationMs = getTraceSpansDurationMs(turn.spans);
    // Fallback to wall-clock (endedAt - startedAt) when spans are empty —
    // happens if we rehydrated a persisted turn whose spans blob failed to
    // load or was never written, so the turn still gets a non-zero row in
    // the timeline instead of collapsing to a zero-duration sliver.
    const wallClockDurationMs =
      typeof turn.startedAtMs === "number" &&
      typeof turn.endedAtMs === "number" &&
      turn.endedAtMs > turn.startedAtMs
        ? turn.endedAtMs - turn.startedAtMs
        : 0;
    const durationMs =
      spansDurationMs > 0 ? spansDurationMs : wallClockDurationMs;
    if (turn.spans.length > 0) {
      spans.push(...rebaseTraceSpans(turn.spans, nextOffsetMs));
    }
    usage = mergeLiveChatTraceUsage(usage, turn.usage);
    actualToolCalls.push(...turn.actualToolCalls);
    turns.push({
      turnId,
      promptIndex: turn.promptIndex,
      durationMs,
      usage: turn.usage,
      actualToolCalls: turn.actualToolCalls,
    });
    nextOffsetMs += durationMs;
  }

  const envelope: LiveChatTraceEnvelope = {
    projectedMessages: true,
    traceVersion: 1,
    messages: state.messages,
    spans: spans.length > 0 ? spans : undefined,
    usage,
    actualToolCalls: dedupeTraceToolCalls(actualToolCalls),
    events: state.events,
    turns,
    ...(turnEvents.length > 0 ? { turnEvents } : {}),
    requestPayloads:
      state.requestPayloadHistory.length > 0
        ? state.requestPayloadHistory
        : undefined,
  };

  if (
    typeof traceStartedAtMs === "number" &&
    Number.isFinite(traceStartedAtMs)
  ) {
    envelope.traceStartedAtMs = traceStartedAtMs;
    envelope.traceEndedAtMs = traceStartedAtMs + nextOffsetMs;
  }

  return envelope;
}

function mergePreviewSpansIntoLiveEnvelope(
  envelope: LiveChatTraceEnvelope,
  state: LiveTraceAccumulatorState,
  previewWallElapsedMs: number | undefined,
  transcriptFromUi: ModelMessage[] | null,
): LiveChatTraceEnvelope {
  if (!state.activeTurnId || state.activeTurnHasSnapshot) {
    return envelope;
  }

  const preview = buildLiveChatPreviewSpans({
    events: state.events,
    activeTurnId: state.activeTurnId,
    previewWallElapsedMs,
  });
  if (preview.length === 0) {
    return envelope;
  }

  const transcript = pickTranscriptForLiveTracePreview({
    snapshotMessages: envelope.messages,
    transcriptFromUi,
  });
  const previewIndexed = applyPreviewSpansUserMessageIndices(
    preview,
    transcript,
  );

  const existing = envelope.spans ?? [];
  const baseOffset =
    existing.length > 0 ? Math.max(...existing.map((s) => s.endMs)) : 0;
  const rebased = rebaseTraceSpans(previewIndexed, baseOffset);
  const merged = [...existing, ...rebased];
  const previewDur = getTraceSpansDurationMs(previewIndexed);
  const extent = baseOffset + previewDur;

  return {
    ...envelope,
    messages: transcript,
    spans: merged,
    traceEndedAtMs:
      typeof envelope.traceStartedAtMs === "number" &&
      Number.isFinite(envelope.traceStartedAtMs)
        ? envelope.traceStartedAtMs + extent
        : envelope.traceEndedAtMs,
  };
}

function isTransientMessage(message: UIMessage): boolean {
  return message.id?.startsWith("widget-state-") ?? false;
}

function shouldForkChatSession(
  previousMessages: UIMessage[],
  nextMessages: UIMessage[],
): boolean {
  const previousPersistentIds = previousMessages
    .filter((message) => !isTransientMessage(message))
    .map((message) => message.id);
  const nextPersistentIds = nextMessages
    .filter((message) => !isTransientMessage(message))
    .map((message) => message.id);

  if (nextPersistentIds.length >= previousPersistentIds.length) {
    return false;
  }

  return nextPersistentIds.every(
    (messageId, index) => messageId === previousPersistentIds[index],
  );
}


type HostedSessionScope = {
  projectId?: string | null;
  /**
   * ONE stable key for "what this session executes against", replacing the
   * previous pair of independently-compared `scenarioId` / `hostId` fields:
   *
   *   `host:<hostId>` | `environment:<environmentId>` |
   *   `scenario:<scenarioId>` | `adhoc:<projectId>`
   *
   * Namespacing matters — the id spaces are different Convex tables, and a bare
   * id comparison would call a host and an environment that happen to share an
   * id string the same session.
   *
   * What is deliberately NOT in the key:
   *   - the environment `revision`. Environments are LIVE config: editing one
   *     mid-conversation changes what the next turn resolves to, which is the
   *     feature. Only changing WHICH environment is selected forks.
   *   - `accessVersion` (see below).
   */
  targetKey?: string;
};

const EMPTY_SERVER_IDS: string[] = [];

/** Build the {@link HostedSessionScope} target key. Exported for tests. */
export function hostedTargetKey(input: {
  projectId?: string | null;
  scenarioId?: string;
  hostId?: string;
  executionTarget?: HostedExecutionTarget;
}): string {
  if (input.executionTarget) {
    return input.executionTarget.kind === "environment"
      ? `environment:${input.executionTarget.environmentId}`
      : `host:${input.executionTarget.hostId}`;
  }
  if (input.scenarioId) return `scenario:${input.scenarioId}`;
  if (input.hostId) return `host:${input.hostId}`;
  return `adhoc:${input.projectId ?? ""}`;
}

// `accessVersion` is intentionally NOT part of the scope. The chat-reset
// path uses this comparison to decide when to blow away `chatSessionId` /
// `messages`, which is only appropriate when *identity* changes (different
// project, different scenario, different previewed host). A pure `accessVersion`
// bump — e.g. from the silent re-redeem triggered by `scenario_access_stale` —
// keeps the same scenario and the same conversation; tearing the chat down on
// those bumps would defeat the purpose of the recovery path.
//
// The execution TARGET is part of the scope: switching the previewed host — or,
// from Phase 2, the previewed environment — in the Playground (same project)
// resolves future turns against a different configuration, so the transcript
// must fork rather than append target B's turns onto target A's.
export function areHostedSessionScopesEqual(
  a: HostedSessionScope,
  b: HostedSessionScope,
): boolean {
  return a.projectId === b.projectId && a.targetKey === b.targetKey;
}

/**
 * A chat turn that failed for an OpenAI plugin extension reason (the server
 * tags those with `details.pluginCode`), or one an App sent, gets a Logs
 * entry beside the chat's own error.
 */
export function logPluginChatFailure(
  error: Error,
  appMessageTurn: boolean,
): void {
  if (isAbortError(error)) return;
  const formatted = formatErrorMessage(error);
  let pluginCode: unknown;
  const start = error.message.indexOf("{");
  if (start >= 0) {
    try {
      pluginCode = JSON.parse(error.message.slice(start))?.details?.pluginCode;
    } catch {
      // Not a JSON envelope (a stream error); only an App turn is logged.
    }
  }
  if (typeof pluginCode !== "string" && !appMessageTurn) return;
  const code =
    typeof pluginCode === "string" ? pluginCode : "APP_MESSAGE_TURN_FAILED";
  const reason = formatted?.message ?? error.message;
  logPluginExtensionIssue({
    code,
    message: appMessageTurn
      ? `The message an App sent to this chat didn't get a reply. ${reason}`
      : reason,
    dedupeKey: `chat-turn:${code}`,
  });
}

function isAuthDeniedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const withStatus = error as { status?: unknown; message?: unknown };
  if (withStatus.status === 401 || withStatus.status === 403) return true;
  if (typeof withStatus.message !== "string") return false;
  return /\b(401|403)\b|unauthorized|forbidden/i.test(withStatus.message);
}

export function useChatSession(
  options: UseChatSessionOptions,
): UseChatSessionReturn {
  const activeProfile = useActiveMcpProfile();
  const deliverWidgetContext = options.deliverWidgetContext ?? shouldDeliverModelContext(activeProfile);
  const {
    selectedServers,
    directVisibility = "private",
    hostedOrgModelConfig,
    hostedContext,
    minimalMode: _minimalMode = false,
    executionConfig,
    hostStyle,
    personalComputerEngine,
    personalBrowserEngine,
    localHarnessExecution,
    onReset,
    harnessModelTarget = null,
    preferredModelId = null,
    reasoningEffortHarness,
    reasoningEffortEnabled = false,
    fixedReasoningEffort,
    pinnedModelProvider,
    pickedModelSelection,
    selectionIntent = "picked",
    rememberPickedTarget = false,
    playgroundFormConsumer = false,
  } = options;
  // Caller-provided (Playground): send local only when it will actually run
  // there. Consent-gated `engine`, device-scoped token — both from the caller.
  const resolvedLocalEngine = personalComputerEngine?.engine === "local";
  const localConsentToken = personalComputerEngine?.consentToken ?? null;
  const localBrowserRequested =
    !HOSTED_MODE &&
    personalBrowserEngine?.engine === "local" &&
    (options.builtInToolIds ?? executionConfig?.builtInToolIds)?.includes(
      "browser",
    ) === true;
  const browserConsentToken = personalBrowserEngine?.consentToken ?? null;
  // Surfaces that omit `executionConfig` entirely (e.g. Playground) own their
  // chat-execution state imperatively and must not be re-synced from prop
  // defaults. Surfaces that pass `executionConfig` are in controlled mode and
  // get synced on every change — including when an upstream value transiently
  // becomes undefined during host bootstrap, in which case fields fall back to
  // hook defaults rather than retaining the prior host's value.
  const isExecutionConfigControlled = "executionConfig" in options;
  const hostedProjectId = hostedContext?.projectId;
  const hostedSelectedServerIds = hostedContext?.selectedServerIds ?? [];
  const hostedEnsureServerIds = hostedContext?.ensureServerIds;
  const hostedScenarioId = hostedContext?.scenarioId;
  const hostedHostId = hostedContext?.hostId;
  // A hidden environment rides a CLIENT-turn context: it needs the client it
  // was composed for, and nothing else may already be saying what to run.
  const hostedHiddenEnvironment =
    hostedHostId && !hostedScenarioId && !hostedContext?.executionTarget
      ? hostedContext?.hiddenEnvironment
      : undefined;
  // CACHE KEYING ONLY — see `HostedRuntimeContext.presentationHostId`. Never
  // added to a request body or to `hostedTargetKey`: the execution target must
  // stay a single statement.
  const hostedPresentationHostId = hostedContext?.presentationHostId ?? null;
  // Project Environments (Phase 2). When present this REPLACES the legacy
  // `hostId` pointer on the wire — `normalizeExecutionTarget` rejects a body
  // carrying both rather than shadowing one with the other.
  const hostedExecutionTarget = hostedContext?.executionTarget;
  const hostedEnvironmentId =
    hostedExecutionTarget?.kind === "environment"
      ? hostedExecutionTarget.environmentId
      : undefined;
  // Only ever sent when the caller explicitly overrode. Absent and
  // `{ serverIds: [] }` mean different things all the way down to the backend
  // resolver, so this must never be defaulted to an empty envelope.
  const hostedEnvironmentOverrides = hostedContext?.environmentOverrides;
  const hostedTargetHostId =
    hostedExecutionTarget?.kind === "host"
      ? hostedExecutionTarget.hostId
      : undefined;
  // Derived from PRIMITIVES, not from the `executionTarget` object: callers
  // build that object inline, so a fresh identity every render would churn any
  // effect that depended on it.
  const hostedTargetKeyValue = hostedTargetKey({
    projectId: hostedProjectId,
    scenarioId: hostedScenarioId,
    hostId: hostedTargetHostId ?? hostedHostId,
    ...(hostedEnvironmentId
      ? {
          executionTarget: {
            kind: "environment" as const,
            environmentId: hostedEnvironmentId,
          },
        }
      : {}),
  });
  // Always-current mirror of the target key, read at both ends of the send-time
  // preflight await. The transport body is built from the LATEST props when the
  // request finally goes out, so a target the user changed mid-preflight would
  // silently receive a message composed for the previous one.
  const hostedTargetKeyRef = useRef(hostedTargetKeyValue);
  hostedTargetKeyRef.current = hostedTargetKeyValue;
  const [restoredChoice, setRestoredChoice] = useState<{
    target: string; selection: RequestedModelSelection;
  } | null>(null);
  const [pickedTarget, setPickedTargetState] = useState<string | null>(() =>
    rememberPickedTarget ? loadPickedTarget() : null);
  const setPickedTarget = useCallback((target: string, remember = true) => {
    setPickedTargetState(target);
    if (rememberPickedTarget && remember) savePickedTarget(target);
  }, [rememberPickedTarget]);
  const effectiveSelectionIntent = hostedScenarioId
    ? "inherit"
    : pickedTarget === hostedTargetKeyValue ? "picked" : selectionIntent;
  const hostedAccessVersion = hostedContext?.accessVersion;
  const hostedScenarioSurface = hostedContext?.scenarioSurface;
  // Published-scenario runtime sessions must use the org-aware web engine
  // on every platform — their servers resolve by Convex id, which the
  // local /api/mcp engine can't connect. See HostedRuntimeContext.
  // The surface's own statement. The effective flag, which also counts a
  // hidden environment this chat carries, is `hostedRequiresWebChatApi` below.
  const explicitRequiresWebChatApi = hostedContext?.requiresWebChatApi === true;
  const requestRefreshAccessVersion =
    hostedContext?.requestRefreshAccessVersion;
  const hostedRefreshAccessSession = hostedContext?.refreshAccessSession;
  const hostedOnAccessRevoked = hostedContext?.onAccessRevoked;
  const appToolsRegistry = useAppToolsRegistryApi();
  const appToolsRegistryRef = useRef(appToolsRegistry);
  appToolsRegistryRef.current = appToolsRegistry;
  const appState = useMaybeSharedAppState();
  const initialModelId = executionConfig?.modelId;
  const defaultSystemPrompt = isWebClientRuntimeId(harnessModelTarget?.harnessId)
    ? ""
    : DEFAULT_SYSTEM_PROMPT;
  const initialTemperature = executionConfig?.temperature ?? 0.7;
  const initialRequireToolApproval =
    executionConfig?.requireToolApproval ?? false;
  const initialRespectToolVisibility =
    executionConfig?.respectToolVisibility ?? true;
  const {
    getAccessToken,
    user: workOsUser,
    isLoading: isWorkOsLoading,
  } = useAuth();

  // Store onReset in a ref to avoid triggering effects when the callback changes identity
  const onResetRef = useRef(onReset);
  useLayoutEffect(() => {
    onResetRef.current = onReset;
  }, [onReset]);
  const { isAuthenticated, isLoading: isAuthLoading } = useConvexAuth();
  const isMemberActor = useIsMemberActor();
  // Elicitation answers go straight to Convex — the blocked replica isn't
  // addressable from here (see `elicitation-api.ts`).
  const convexClient = useConvex();
  const {
    hasToken,
    getToken,
    getOpenRouterSelectedModels,
    getOllamaBaseUrl,
    getAzureBaseUrl,
  } = useAiProviderKeys();
  const { customProviders, getCustomProviderByName } = useCustomProviders();
  const { isOllamaRunning, ollamaModels } =
    useDetectedOllamaModels(getOllamaBaseUrl);

  // Local state
  const [authHeaders, setAuthHeaders] = useState<
    Record<string, string> | undefined
  >(undefined);
  // Whether the turn's Authorization is a real member (WorkOS) bearer vs a
  // guest bearer (which the auth effect attaches when signed out). Defense in
  // depth for the local engine: a stale consent token can outlive sign-out, so
  // never forward the local engine on a guest turn even if the token verifies.
  // The server independently rejects guest local turns — this just avoids
  // sending a header a guest can't use.
  const authIsMemberRef = useRef(false);
  const [isSessionBootstrapComplete, setIsSessionBootstrapComplete] =
    useState(false);
  const [configuredSystemPrompt, setSystemPrompt] = useState(executionConfig?.systemPrompt ?? "");
  const systemPrompt = resolveSystemPrompt(configuredSystemPrompt, defaultSystemPrompt);
  const [temperatureOverride, setTemperatureOverride] = useState<number | undefined>(undefined);
  const [openCodeDefaultTemperature, setOpenCodeDefaultTemperature] = useState<{
    target: string;
    value: number;
  }>();
  /**
   * The scenario whose transcript this surface may resume across a refresh, or
   * null for every other surface.
   *
   * The embedded Preview iframe is excluded for the same reason it is excluded
   * from reading the scenario grant: it is same-origin with the dashboard and
   * shares its sessionStorage, so writing there would leak a preview's
   * conversation into the tester page (and back). A preview reloads by
   * re-redeeming its token anyway.
   */
  const resumableScenarioId =
    hostedScenarioId && !isEmbeddedPreview() ? hostedScenarioId : null;
  /**
   * Read ONCE, during the first render, before anything can overwrite the row:
   * this is what a refresh has to work from, and both the initial
   * `chatSessionId` below and the hydration effect further down consume it.
   *
   * A LAZY `useState` initializer, not `useRef(read(...))`: `useRef` evaluates
   * its argument on every render and throws the result away after the first,
   * so the ref form re-ran a `getItem` + `JSON.parse` on every render while
   * only ever using the first value. This hook re-renders on every streaming
   * chunk, and a transcript here is allowed to approach `MAX_SERIALIZED_LENGTH`
   * (~2MB — one image attachment rides along as a `data:` URL, which is why
   * the oldest-turn trimming exists), so that slip put a multi-megabyte
   * synchronous parse on the streaming path. The value never changes after the
   * first render, so state is the honest shape for it.
   */
  const [restoredScenarioTranscript] = useState(() =>
    resumableScenarioId
      ? readScenarioChatTranscript(resumableScenarioId)
      : null,
  );
  // Restoring the stored id — rather than minting a fresh one and seeding it —
  // is what keeps the resumed turns appending to the SAME server-side thread.
  const {
    chatSessionId,
    setChatSessionId,
    appSessionScopeId,
    appSessionScopeIdRef,
    captureContextRestore,
  } = useAppSessionIdentity(
    () => restoredScenarioTranscript?.chatSessionId ?? generateId(),
  );
  const pluginWorkspace =
    typeof options.pluginWorkspace === "function"
      ? options.pluginWorkspace(appSessionScopeId)
      : options.pluginWorkspace;
  const chatSessionIdRef = useRef(chatSessionId);
  chatSessionIdRef.current = chatSessionId;
  /**
   * This turn's persist receipt, held until a post-stream consumer takes it.
   * Refs rather than state: nothing renders from these, and a re-render between
   * the receipt landing and the post-stream effect reading it would be pure
   * noise.
   */
  const persistReceiptRef = useRef<PersistReceiptData | null>(null);
  const stoppedTurnScopeRef = useRef<StopScope | null>(null);
  const [{ recover: recoverStoppedTurn, recoverProject: recoverStoppedProject }] = useState(() => createStoppedTurnRecovery(authFetch, {
    open: () => window.sessionStorage,
    failed: (error) => reportCaught(error, { source: "interrupted_chat_save_marker" }),
  }, (scope, turnId) => {
    const current = stoppedTurnScopeRef.current;
    if (current?.subject !== scope.subject || current.projectId !== scope.projectId ||
        current.chatSessionId !== scope.chatSessionId) return false;
    toast.error("Couldn't confirm the stopped reply was saved. Check your chat history.", {
      id: `stopped-save-${scope.chatSessionId}-${turnId}`,
    });
    return true;
  }));
  const [recoverPersistReceipt] = useState(() => createPersistReceiptRecovery(authFetch));
  const persistReceiptGenerationRef = useRef(0);
  const workOsUserId = workOsUser?.id;
  // Returning to the same actor after losing access must not revive live names.
  const claudeScope = useMemo(
    () =>
      options.claudeRawScope
        ? { viewer: options.claudeRawScope, chatSessionId, workOsUserId, hostedHostId }
        : undefined,
    [options.claudeRawScope, chatSessionId, workOsUserId, hostedHostId],
  );
  const recoverStoppedChat = useCallback(async (targetChatId: string) => {
    if (!workOsUserId || !hostedProjectId) return false;
    try {
      const receipts = await recoverStoppedTurn({
        subject: workOsUserId, projectId: hostedProjectId, chatSessionId: targetChatId,
      });
      return receipts.some((receipt) => receipt?.outcome === "saved" || receipt?.outcome === "duplicate");
    } catch (error) {
      reportCaught(error, { source: "interrupted_chat_persistence" });
      return false;
    }
  }, [hostedProjectId, recoverStoppedTurn, workOsUserId]);
  useEffect(() => {
    persistReceiptGenerationRef.current++;
    if (workOsUserId && hostedProjectId) {
      const scope = { subject: workOsUserId, projectId: hostedProjectId, chatSessionId };
      stoppedTurnScopeRef.current = scope;
      void recoverStoppedProject(scope)
        .catch((error: unknown) => reportCaught(error, { source: "interrupted_chat_persistence" }));
    }
    return () => {
      stoppedTurnScopeRef.current = null;
      persistReceiptGenerationRef.current++;
    };
  }, [recoverStoppedProject, workOsUserId, hostedProjectId, chatSessionId]);
  /** Session + turn the in-flight turn belongs to; set at `turn_start`. */
  const receiptTurnIdentityRef = useRef<{
    chatSessionId: string;
    turnId: string;
    requestId: string | null;
    claudeRawScope?: ClaudeRawScope;
  } | null>(null);
  /**
   * Whether the turn that just ended was ABORTED rather than allowed to finish.
   *
   * The AI SDK has no distinct "aborted" status — on abort it sets
   * `status: "ready"` and returns (ai/dist/index.mjs, in `makeRequest`'s catch:
   * `if (isAbort || err.name === "AbortError") { this.setStatus({ status:
   * "ready" }); return null; }`). So a stopped turn is indistinguishable from a
   * completed one by status alone, and post-stream consumers that expect a
   * persist receipt would wait out their whole reconciliation window for a
   * receipt the server never sends: it persists only `runSucceeded && !aborted`.
   *
   * Sourced from the SDK's own `onFinish({ isAbort })` rather than from the Stop
   * button, so an abort from ANY source counts — Stop, an unmounting instance
   * aborting its controller, a navigation. Set on every turn end (true or
   * false), so a finished turn always overwrites a stopped predecessor.
   */
  const turnAbortedRef = useRef(false);
  /**
   * How the last response ended, from the same `onFinish`, and in which
   * session. A finish reason reaches the browser nowhere else — it is not
   * stored on the message — and the SDK runs `onFinish` before it asks
   * `sendAutomaticallyWhen`, so the auto-resume bound below always weighs the
   * response it is deciding about.
   */
  const lastFinishRef = useRef<{
    chatSessionId: string;
    finishReason: string | undefined;
    interrupted: boolean;
  } | null>(null);
  /**
   * What the latest auto-resume decision held back, and for which session.
   * Recorded by `sendAutomaticallyWhen` itself — the SDK makes that decision
   * before the settled response renders — and read at render for the notice.
   */
  const autoResumeHeldBackRef = useRef<{
    chatSessionId: string;
    reason: AutoResumeStopReason;
  } | null>(null);
  const [, setHydrationTick] = useState(0);
  const [resumedVersionState, setResumedVersion] = useState<{
    sessionId: string;
    version: number | null;
  } | null>(null);
  const resumedVersion =
    resumedVersionState?.sessionId === chatSessionId
      ? resumedVersionState.version
      : null;
  const [restoredToolRenderOverrides, setRestoredToolRenderOverrides] =
    useState<Record<string, ToolRenderOverride>>({});
  const [liveTraceState, setLiveTraceState] =
    useState<LiveTraceAccumulatorState>(() => createEmptyLiveTraceState());
  /**
   * Elicitations whose tool call is blocked on this user right now. Turn-scoped
   * by nature — the request arrives as a transient stream part and the blocked
   * call dies with the stream, so there is nothing to persist or rehydrate.
   */
  const [pendingElicitations, setPendingElicitations] = useState<
    HostedElicitationRequestEvent[]
  >([]);
  const [elicitationResponding, setElicitationResponding] = useState(false);
  /**
   * Hosted MRTR (§12.5) resume sender. Assigned after `useChat` (it re-drives a
   * chat turn) but referenced by the stream-part consumer, which is defined
   * before it — the same late-binding shape the transport refs use.
   */
  const ownedMrtrAnswers = useRef(new Map<string, ReturnType<typeof createPrivateFormAnswer>>());
  const [inlineFormOutcomes] = useState(createInlineFormOutcomes);
  useEffect(() => {
    // An inline form's answer (a Codex turn) is applied when the running
    // turn's open tool call that asked for it has its output.
    const release = ownLegacyFormAnswers(({ toolCallId }) =>
      toolCallId &&
      (statusRef.current === "submitted" || statusRef.current === "streaming")
        ? inlineFormOutcomes.track(toolCallId, messagesRef.current)
        : undefined,
    );
    const answers = ownedMrtrAnswers.current;
    return () => { release(); for (const answer of answers.values()) answer.dispose(); answers.clear(); };
  }, [inlineFormOutcomes]);
  const onMrtrRoundAnsweredRef = useRef(options.onMrtrRoundAnswered);
  const [mrtrResumeOutcomes] = useState(createMrtrResumeOutcomes);
  const mrtrResumeSenderRef = useRef<
    | ((
        round: HostedMrtrRound,
        responses: Record<string, MrtrElicitationResponse>,
      ) => Promise<false | { applied?: Promise<unknown> }>)
    | null
  >(null);
  /** -32042 notices: display-only, anchored to the tool call that failed. */
  const [urlElicitationRequired, setUrlElicitationRequired] = useState<
    HostedElicitationUrlRequiredEvent[]
  >([]);
  // SEP-2350: ids of outgoing `tools/call` requests per server (keyed by the
  // trusted `serverId`), so a later SUCCESSFUL response can be correlated to an
  // actual tool invocation before resetting that server's bounded step-up
  // counter. Discovery/handshake successes (`initialize`, `tools/list`, ping)
  // that fire on post-OAuth reconnect must NOT clear the budget — only a
  // `tools/call` success proves the widened grant is now sufficient.
  const chatToolCallRequestIdsRef = useRef<
    Map<string, Map<string | number, string>>
  >(new Map());
  const resumedVersionRef = useRef<{
    sessionId: string;
    version: number | null;
  } | null>(null);
  const rewindRef = useRef<{
    chatSessionId: string;
    lineage: ChatRewind;
  } | null>(null);
  const restoredToolRenderOverridesRef = useRef<
    Record<string, ToolRenderOverride>
  >({});
  const [toolsMetadata, setToolsMetadata] = useState<
    Record<string, Record<string, unknown>>
  >({});
  const [toolServerMap, setToolServerMap] = useState<ToolServerMap>({});
  const [serializedTools, setSerializedTools] = useState<
    Record<string, SerializedModelRequestTool>
  >({});
  const [persistedSnapshotToolCallIds, setPersistedSnapshotToolCallIds] =
    useState<string[]>([]);
  const [mcpToolsTokenCount, setMcpToolsTokenCount] = useState<Record<
    string,
    number
  > | null>(null);
  const [mcpToolsTokenCountLoading, setMcpToolsTokenCountLoading] =
    useState(false);
  const [mcpToolsTokenCountErrors, setMcpToolsTokenCountErrors] =
    useState<Record<string, string> | null>(null);
  const [systemPromptTokenCount, setSystemPromptTokenCount] = useState<
    number | null
  >(null);
  const [systemPromptTokenCountLoading, setSystemPromptTokenCountLoading] =
    useState(false);
  const [requireToolApproval, setRequireToolApproval] = useState(
    initialRequireToolApproval,
  );
  const requireToolApprovalRef = useRef(requireToolApproval);
  requireToolApprovalRef.current = requireToolApproval;
  /**
   * The approval value the IN-FLIGHT turn was sent with.
   *
   * Stamped once per send, in the transport's `body` closure, beside
   * `turnTaskScopeRef`. Everything that has to agree with the SERVER's view of
   * this turn reads this rather than the live setting: the server declared
   * every tool's `needsApproval` from the value in that request, and a user is
   * free to flip the switch while the response streams.
   */
  const turnRequireToolApprovalRef = useRef(requireToolApproval);

  // Host-level progressive tool discovery toggle. The value comes from the
  // caller — each useChatSession site knows which host config row applies
  // to its chat surface (per-host playground column, per-scenario session,
  // project default for direct chat, etc.) — and the hook just threads it
  // into the request body. Held in a ref so a mid-session flip is
  // reflected on the very next send without remounting.
  const runUnloadedToolCallsRef = useRef<boolean | undefined>(undefined);
  const resumedRunUnloadedToolCallsRef = useRef<boolean | undefined>(undefined);
  runUnloadedToolCallsRef.current =
    options.runUnloadedToolCalls ??
    options.executionConfig?.runUnloadedToolCalls;
  const progressiveToolDiscoveryRef = useRef<boolean | undefined>(undefined);
  // Prefer the top-level option when set (used by paths that don't go
  // through ExecutionConfig — e.g. the playground per-host column), but
  // fall back to executionConfig so direct chat / multi-model surfaces
  // can forward the host's HostConfigV2.progressiveToolDiscovery field
  // through their existing config plumbing without adding a parallel
  // option at every call site.
  progressiveToolDiscoveryRef.current =
    options.progressiveToolDiscovery ??
    options.executionConfig?.progressiveToolDiscovery;
  const [respectToolVisibility, setRespectToolVisibility] = useState(
    initialRespectToolVisibility,
  );
  const respectToolVisibilityRef = useRef<boolean>(respectToolVisibility);
  respectToolVisibilityRef.current =
    options.respectToolVisibility ??
    options.executionConfig?.respectToolVisibility ??
    respectToolVisibility;
  const resumedModelVisibleMcpToolResultsRef = useRef<
    ModelVisibleMcpToolResults | undefined
  >(undefined);
  const resumedMcpToolResultImageRenderingRef = useRef<
    McpToolResultImageRenderingPolicy | undefined
  >(undefined);
  const modelVisibleMcpToolResultsRef = useRef<
    ModelVisibleMcpToolResults | undefined
  >(undefined);
  modelVisibleMcpToolResultsRef.current =
    resumedModelVisibleMcpToolResultsRef.current ??
    options.modelVisibleMcpToolResults ??
    options.executionConfig?.modelVisibleMcpToolResults;
  const mcpToolResultImageRenderingRef = useRef<
    McpToolResultImageRenderingPolicy | undefined
  >(undefined);
  mcpToolResultImageRenderingRef.current =
    resumedMcpToolResultImageRenderingRef.current ??
    options.mcpToolResultImageRendering ??
    options.executionConfig?.mcpToolResultImageRendering;
  // Host-managed built-in tools. Top-level option wins (mirrors the
  // progressiveToolDiscovery / respectToolVisibility pattern), then
  // executionConfig as a fallback for surfaces that thread everything
  // through executionConfig. `undefined` ⇒ no attached built-ins.
  const builtInToolIdsRef = useRef<string[] | undefined>(undefined);
  builtInToolIdsRef.current =
    options.builtInToolIds ?? options.executionConfig?.builtInToolIds;
  const comparePaneRef = useRef(false);
  comparePaneRef.current = options.comparePane === true;
  const multiModelColumnRef = useRef(options.multiModelColumn);
  multiModelColumnRef.current = options.multiModelColumn;
  // Read through a ref for the same reason the ids above are: the transport's
  // body builder is created once and must see the CURRENT value at POST time,
  // not the one captured when the transport was memoized.
  const usePageToolsRef = useRef(false);
  usePageToolsRef.current = options.usePageTools === true;
  const eventAgentToolsRef = useRef(options.eventAgentTools);
  eventAgentToolsRef.current = options.eventAgentTools;
  // The Events tools reach only the servers selected for this conversation.
  const eventToolServersRef = useRef<readonly string[]>(selectedServers);
  eventToolServersRef.current = selectedServers;
  const isHostedGuest = HOSTED_MODE && !workOsUser && !isWorkOsLoading;
  const sharedGuestMode =
    isHostedGuest && !isAuthLoading && !!hostedProjectId && !!hostedScenarioId;
  const guestMode = sharedGuestMode;
  const skipNextForkDetectionRef = useRef(false);
  const hasResolvedAuthHeadersRef = useRef(false);
  const lastResolvedMemberIdRef = useRef<string | undefined>(undefined);
  const lastResolvedAuthHeadersRef = useRef<Record<string, string> | undefined>(
    undefined,
  );
  const lastResolvedHostedScopeRef = useRef<HostedSessionScope>({
    projectId: undefined,
    targetKey: undefined,
  });
  const pendingSessionHydrationRef = useRef<PendingSessionHydration | null>(
    null,
  );
  const pendingLiveTraceStateRef = useRef<LiveTraceAccumulatorState | null>(
    null,
  );
  const selectedServersSignature = useMemo(
    () => selectedServers.join("\u0000"),
    [selectedServers],
  );
  const apiContextRevision = useSyncExternalStore(
    subscribeApiContext,
    getApiContextRevision,
    getApiContextRevision,
  );
  const liveTraceEnvelopeBase = useMemo(
    () => buildLiveTraceEnvelope(liveTraceState),
    [liveTraceState],
  );
  const hasTraceSnapshot = liveTraceState.activeTurnId
    ? liveTraceState.activeTurnHasSnapshot
    : liveTraceState.anySnapshotSeen;
  const livePreviewSpanCount = useMemo(() => {
    if (!liveTraceState.activeTurnId || liveTraceState.activeTurnHasSnapshot) {
      return 0;
    }
    return buildLiveChatPreviewSpans({
      events: liveTraceState.events,
      activeTurnId: liveTraceState.activeTurnId,
    }).length;
  }, [
    liveTraceState.activeTurnId,
    liveTraceState.activeTurnHasSnapshot,
    liveTraceState.events,
  ]);
  /**
   * Queue a suspended hosted MRTR round on the shared dialog rail (§12.5).
   *
   * Mixed-version rollout: an MRTR round is a multi-step protocol (suspend →
   * display → resume) where a partial understanding is worse than none, so a
   * version this bundle does not speak FAILS FAST — withdraw the continuation
   * and tell the user to refresh — instead of rendering a round it could never
   * complete and leaving the operation to hang until its TTL.
   */
  const handleMrtrInputRequired = useCallback(
    (event: MrtrInputRequiredEvent) => {
      const store = useHostedMrtrStore.getState();
      const withdraw = (reason: string) => {
        for (const [key, answer] of ownedMrtrAnswers.current) if (key.startsWith(`${event.continuationId}:`)) { answer.dispose(); ownedMrtrAnswers.current.delete(key); }
        void cancelHostedMrtrContinuation({
          continuationId: event.continuationId,
          reason,
        }).catch(() => {
          // Best effort — the continuation expires on its own TTL.
        });
      };
      if (!isCompatibleMrtrVersion(event.version)) {
        withdraw("client hosted-MRTR version mismatch");
        toast.error(
          `This tab is running an outdated build (hosted-MRTR v${HOSTED_MRTR_VERSION}; ` +
            `this request needs v${event.version}). Refresh the page and try again.`,
        );
        return;
      }
      const round: HostedMrtrRound = {
        key: `${event.continuationId}:${event.round}`,
        continuationId: event.continuationId,
        round: event.round,
        serverId: event.serverId,
        ...(event.serverName ? { serverName: event.serverName } : {}),
        connectionId: event.connectionId,
        toolCallId: event.toolCallId,
        method: event.method,
        ...(event.operationLabel
          ? { operationLabel: event.operationLabel }
          : {}),
        requests: event.inputRequests,
        // Owned chat rounds come only from an emulated turn (`chatPluginFormPlan`
        // gives harness turns none), so they run the ChatGPT profile.
        ...(event.pluginModelOperation
          ? {
              pluginModelOperation: event.pluginModelOperation,
              pluginFormProfile: event.pluginFormProfile,
              pluginFormServiceScope: event.pluginFormServiceScope,
              hostProfile: "chatgpt" as const,
            }
          : {}),
        expiresAt: event.expiresAt,
        timestamp: new Date().toISOString(),
      };
      // `enqueue` dedupes by round key, so a re-delivered part never stacks a
      // second dialog over one suspended operation.
      store.enqueue(round, {
        submit: async (responses) => {
          const send = mrtrResumeSenderRef.current;
          if (!send) {
            // Unreachable in a mounted hook; throwing keeps the dialog (and the
            // user's answers) rather than silently dropping a live round.
            throw new Error("Chat is not ready to resume this operation.");
          }
          // The chat the person answered in, in case they move to another
          // before the answers are sent.
          const origin = { chatSessionId: chatSessionIdRef.current, messages: messagesRef.current };
          const sent = await send(round, responses);
          if (sent) onMrtrRoundAnsweredRef.current?.(round, responses, origin);
          return sent || undefined;
        },
        cancel: () => withdraw("dismissed by user"),
      });
    },
    [],
  );

  const harnessStartupRequestRef = useRef<string | null>(null);
  const harnessStopBlockedRef = useRef(false);
  const [turnAuthorizationRenewal] = useState(() => createTurnAuthorizationRenewal(() => ({
    chatSessionId: chatSessionIdRef.current,
    requestId: harnessStartupRequestRef.current,
  }), authFetch));
  useEffect(() => () => turnAuthorizationRenewal.stop(), [turnAuthorizationRenewal]);
  const [harnessStartupPhase, setHarnessStartupPhase] = useState<HarnessStartupPhase | null>(null);

  // Mid-session sign-in: show the Connect card for a `data-auth-required`
  // part, saving a resumable call's marker as `awaiting_click` first.
  const presentedSignInCardsRef = useRef(new Set<string>());
  const pendingRecoveryRevision = useSyncExternalStore(
    subscribePendingChatScopeStepUps,
    pendingChatScopeStepUpRevision,
    pendingChatScopeStepUpRevision,
  );
  const recoveryFailures = useChatAuthRecoveryFailures();
  const finishedRecoveryRef = useRef(new Set<string>());
  const completedRecoveryRef = useRef(
    new Map<
      string,
      { pending: PendingChatScopeStepUp; cancelled: boolean; settled?: false }
    >(),
  );
  const attemptedFailureCancellationRef = useRef(new Set<string>());
  const presentChatAuthRequiredEvent = useCallback(
    (event: AuthRequiredEvent) => {
      traceChatAuthRecovery("card", {
        continuationId: event.continuationId,
        toolCallId: event.toolCallId,
        chatSessionId: chatSessionIdRef.current,
        projectId: hostedProjectId,
        serverId: event.serverId,
        serverName: event.serverName,
      });
      const server = resolveScopeStepUpServer(appState, {
        serverId: event.serverId,
        serverName: event.serverName,
        projectId: hostedProjectId,
      });
      // Scenario and share-link turns resolve no server and show no card. A
      // restored card retries every second until its server loads or the
      // call expires. Neither is a failure.
      if (!server) return;
      presentedSignInCardsRef.current.add(event.toolCallId);
      const sessionId = chatSessionIdRef.current;
      const resumable =
        event.action === "prompt" &&
        typeof event.continuationId === "string" &&
        Boolean(sessionId);

      if (
        resumable &&
        sessionId &&
        !readPendingChatScopeStepUp({ continuationId: event.continuationId })
      ) {
        savePendingChatScopeStepUp({
          event: event as AuthRequiredEvent & { continuationId: string },
          serverName: server.name,
          chatSessionId: sessionId,
          projectId: hostedProjectId,
          phase: "awaiting_click",
        });
      }
      if (event.action === "prompt" && !resumable) {
        recordChatAuthRecoveryFailure("missing_continuation", {
          toolCallId: event.toolCallId,
          chatSessionId: sessionId,
          projectId: hostedProjectId,
          serverName: server.name,
        });
      }
      void presentChatAuthRequired({
        server,
        projectId: hostedProjectId,
        chatSessionId: sessionId,
        event: resumable ? event : { ...event, continuationId: undefined },
        ...(resumable && event.continuationId
          ? {
              continuationId: event.continuationId,
              onConnect: () => {
                const comparison = options.prepareAuthRecovery?.(
                  event.continuationId!,
                );
                if (comparison && !comparison.ok) {
                  if (comparison.reason === "loading") return comparison;
                  recordChatAuthRecoveryFailure("save_failed", {
                    continuationId: event.continuationId,
                    toolCallId: event.toolCallId,
                    chatSessionId: sessionId,
                    projectId: hostedProjectId,
                    storageOutcome: "comparison_save_failed",
                  });
                  return comparison;
                }
                const prepared = preparePendingChatAuthRequired({
                  event: event as AuthRequiredEvent & {
                    continuationId: string;
                  },
                  serverName: server.name,
                  chatSessionId: sessionId,
                  projectId: hostedProjectId,
                });
                return prepared;
              },
            }
          : {}),
      }).then((presentation) => {
        if (presentation.kind !== "notice") return;
        useAuthChallengeNoticeStore.getState().add({
          version: 1,
          kind: "auth_challenge_notice",
          serverId: event.serverId,
          ...(event.serverName ? { serverName: event.serverName } : {}),
          toolCallId: event.toolCallId,
          operation: event.operation,
          source: event.source,
          action: event.action,
          reason:
            presentation.reason === "permanent"
              ? "repeat-after-sign-in"
              : presentation.reason === "blocked"
                ? "auth-method-blocked"
                : "honored",
          effectiveAuth: event.effectiveAuth,
          explanation: presentation.message,
        });
      });
    },
    [appState, hostedProjectId, options.prepareAuthRecovery],
  );

  const paidFallbackNotices = useRef(new Set<string>());
  const hasLocalElicitationConsumer = !!options.onLocalElicitationEvent;
  const {
    handleDataPart: handleLocalElicitationDataPart,
    disposeOwners: disposeLocalElicitationOwners,
    setActiveChatSessionId,
  } = usePlaygroundLocalElicitationStream(
    chatSessionId,
    options.onLocalElicitationEvent,
  );
  const handleStreamDataPart = useCallback(
    (part: unknown) => {
      if (handleLocalElicitationDataPart(part, chatSessionIdRef.current)) return;
      if (turnAuthorizationRenewal.accept(part)) return;
      const appToolEvent = appToolInvocationEvent(part);
      if (appToolEvent) {
        void fulfillHarnessAppTool(appToolEvent, {
          registry: appToolsRegistryRef.current,
          chatSessionId: () => chatSessionIdRef.current,
          appSessionScopeId: () => appSessionScopeIdRef.current,
          claim: (args) => convexClient.mutation(appToolInvocations.claim, args),
          complete: (args) => convexClient.mutation(appToolInvocations.complete, args),
        }).catch(() => toast.error("The app tool response could not be delivered. Check whether the action ran before trying again."));
        return;
      }
      if (isHarnessStartupPart(part)) {
        if (isCurrentHarnessStartup(part, {
          chatSessionId: chatSessionIdRef.current,
          requestId: harnessStartupRequestRef.current,
        })) setHarnessStartupPhase(part.data.phase === "ready" ? null : part.data.phase);
        return;
      }
      if (noteTurnNoticePart(part, chatSessionIdRef.current)) return;
      if (
        part &&
        typeof part === "object" &&
        "type" in part &&
        part.type === "data-platform-paid-fallback"
      ) {
        const session = chatSessionIdRef.current ?? "new";
        if (!paidFallbackNotices.current.has(session)) {
          paidFallbackNotices.current.add(session);
          toast.info(
            "MCPJam's shared free allowance is unavailable; this chat is using your credits.",
          );
          track("platform_paid_fallback_notice", { chatSessionId: session });
        }
        return;
      }
      if (
        part &&
        typeof part === "object" &&
        "type" in part &&
        part.type === "data-browser-readiness" &&
        "data" in part
      ) {
        const data = part.data as { reason?: unknown } | null;
        if (!data || typeof data !== "object") return;
        if (data.reason === null || typeof data.reason === "string") {
          useBrowserReadinessStore
            .getState()
            .setReason(
              `${hostedProjectId}:${chatSessionIdRef.current}`,
              data.reason,
            );
        }
        return;
      }
      if (part && typeof part === "object" && "type" in part && part.type === "data-claudeInventory") {
        const scope = claudeScope;
        const expected = receiptTurnIdentityRef.current;
        const parsed = claudeInventoryPartSchema.safeParse(part);
        if (!scope || !parsed.success || expected?.claudeRawScope !== scope ||
            expected.chatSessionId !== chatSessionIdRef.current) return;
        const { turnId, claudeInventory: inventory } = parsed.data.data;
        if (turnId !== expected.turnId) return;
        setLiveTraceState(current => {
          const turn = current.turns[turnId];
          if (!turn) return current;
          return {
            ...current,
            turns: { ...current.turns, [turnId]: { ...turn, claude: { scope, inventory } } },
          };
        });
        return;
      }
      if (!isTraceEventDataPart(part)) {
        if (isScopeStepUpFinishedDataPart(part)) {
          const event = part.data;
          finishedRecoveryRef.current.add(event.continuationId);
          const pending = readPendingChatScopeStepUp({
            continuationId: event.continuationId,
          });

          if (pending?.event.continuationId === event.continuationId) {
            if (
              event.outcome === "completed" ||
              event.outcome === "cancelled"
            ) {
              const server = resolveScopeStepUpServer(appState, {
                serverId: event.serverId,
                serverName: pending.event.serverName,
                projectId: hostedProjectId,
              });
              resetScopeStepUp(server, event.operation, {
                projectId: pending.projectId ?? "local",
                serverId: pending.serverName,
                surface: "chat",
                callId: pending.event.continuationId,
                chatSessionId: pending.chatSessionId,
              });
            }
            clearChatAuthChallengeCard(pending.event.toolCallId);
            traceChatAuthRecovery(
              "server_finished",
              pendingRecoveryContext(pending),
            );
          }
        } else if (isAuthRequiredDataPart(part)) {
          // A mid-session sign-in. Showing the card has no side effects; the
          // marker is saved now (`awaiting_click`) so a send without clicking,
          // or a reload, can still settle the suspended call. Scenario and
          // share-link turns resolve no server and show no card.
          presentChatAuthRequiredEvent(part.data);
        } else if (isAuthChallengeNoticeDataPart(part)) {
          // Display-only: explains why the emulated host did not prompt.
          // Nothing starts a sign-in from it.
          useAuthChallengeNoticeStore.getState().add(part.data);
        } else if (isScopeStepUpDataPart(part)) {
          const event = part.data;
          const server = resolveScopeStepUpServer(appState, {
            serverId: event.serverId,
            serverName: event.serverName,
            projectId: hostedProjectId,
          });
          const sessionId = chatSessionIdRef.current;
          if (!server || !sessionId) {
            toast.error(
              "Authorization is required, but this conversation cannot be resumed automatically. Authorize, then retry the tool.",
            );
            return;
          }
          const saved = savePendingChatScopeStepUp({
            event,
            serverName: server.name,
            chatSessionId: sessionId,
            projectId: hostedProjectId,
          });
          if (!saved.ok) {
            toast.error(CHAT_AUTH_RECOVERY_MESSAGE);
            return;
          }
          driveChatScopeStepUp(
            server,
            {
              requiredScope: event.requiredScope,
              resourceMetadataUrl: event.resourceMetadataUrl,
            },
            event.operation,
            {
              continuationId: event.continuationId,
              connectionId: event.connectionId,
            },
          );
        } else if (isHostedElicitationDataPart(part)) {
          const event = part.data;
          if (event.kind === "request") {
            // Dedupe on rendezvousId: a re-delivered part must not stack a
            // second dialog for the same blocked tool call.
            setPendingElicitations((queue) =>
              queue.some((e) => e.rendezvousId === event.rendezvousId)
                ? queue
                : [...queue, event],
            );
          } else if (event.kind === "resolved") {
            // The server reached a terminal state on its own (TTL expiry, or
            // an answer that landed elsewhere) — close the dialog rather than
            // leave the user submitting into a dead rendezvous.
            setPendingElicitations((queue) =>
              queue.filter((e) => e.rendezvousId !== event.rendezvousId),
            );
          } else if (event.kind === "url_required") {
            setUrlElicitationRequired((current) => [...current, event]);
          } else if (event.kind === "insufficient_scope") {
            // SEP-2350: a tool call in the agent loop failed with a runtime
            // `403 insufficient_scope`. Drive the bounded, union-scope step-up
            // re-authorization (`reauthorize` redirects the browser to the
            // authorization server). Resolve the live server entry from the
            // same store ToolsTab uses; without it there is no stored issuer /
            // granted scopes to widen, so skip.
            //
            // Scenario / share-link turns are DELIBERATELY skipped here: their
            // servers are synthesized in ScenarioChatPage with a placeholder
            // URL and never inserted into the dashboard appState, so this
            // lookup returns undefined and the `if (server && ...)` guard below
            // makes the event a safe no-op. That is correct — a share-link
            // visitor (even an authenticated one) does not own the host's MCP
            // servers and cannot re-authorize the owner's OAuth; connect-time
            // scenario OAuth is handled separately by `useHostedOAuthGate`.
            const server = resolveScopeStepUpServer(appState, {
              serverId: event.serverId,
              serverName: event.serverName,
              projectId: hostedProjectId,
            });
            // The shared lifecycle applies the same actionable-challenge gate
            // (a `requiredScope` OR a `resourceMetadataUrl` is now actionable —
            // discovery consumes the PRM pointer, SEP-2350 follow-up to #3427)
            // and the same cross-surface in-flight dedup.
            //
            // The chat variant additionally DEFERS the redirect to the end of
            // the turn. The redirect is a full-page navigation, and the server
            // only persists the transcript once this stream drains — redirect
            // now and the user returns from the authorization server to a
            // transcript missing the tool call that sent them there.
            driveChatScopeStepUp(server, {
              requiredScope: event.requiredScope,
              resourceMetadataUrl: event.resourceMetadataUrl,
            });
          }
        } else if (isMrtrContinuationDataPart(part)) {
          // Hosted MRTR (§12.5): a tool call returned `input_required` and the
          // operation was SUSPENDED to a durable continuation — unlike a legacy
          // elicitation, nothing server-side is blocking on the answer and the
          // stream ends while the round is still pending. The queue therefore
          // deliberately OUTLIVES the turn (it is cleared on reset/abort, not
          // on stream end) and the answer re-drives a fresh chat turn.
          const event = part.data;
          const store = useHostedMrtrStore.getState();
          if (event.pluginModelOperation)
            mrtrResumeOutcomes.settle(
              event.pluginModelOperation.toolCallId,
              event.kind === "resolved" ? event : undefined,
            );
          if (event.kind === "resolved") {
            store.resolveContinuation(event.continuationId);
            if (event.pluginModelOperation) {
              for (const [key, answer] of ownedMrtrAnswers.current)
                if (key.startsWith(`${event.continuationId}:`)) {
                  answer.dispose();
                  ownedMrtrAnswers.current.delete(key);
                }
              void acknowledgeHostedMrtrContinuation(
                event.continuationId,
              ).catch(() => {});
            }
            if (event.indeterminate) {
              // Exactly-once: a side-effecting call may or may not have run, so
              // never auto-retry — say so and let the user decide.
              toast.error(
                "That tool call was interrupted and may or may not have run. Check the server before retrying.",
              );
            } else if (event.outcome === "expired") {
              toast.info(
                "That request timed out, so the operation was cancelled.",
              );
            }
            return;
          }
          handleMrtrInputRequired(event);
        } else if (isHostedRpcLogDataPart(part)) {
          ingestHostedRpcLogs([part.data]);
          // SEP-2350: chat/agent-loop server tool calls resolve server-side, so
          // (unlike Tools/Resources/Prompts) this hook has no per-call success
          // return to clear the bounded step-up counter on. The per-server
          // success signal is a SUCCESSFUL response to an actual `tools/call` —
          // and ONLY that. A `tools/list`, `initialize`, ping, or logging
          // success (all of which fire on the post-OAuth reconnect that follows
          // a step-up redirect) does NOT exercise the widened scope, so clearing
          // the budget on one would let a server that keeps returning
          // `insufficient_scope` redirect every turn instead of reaching the
          // bounded cap. Responses carry no `method`, so correlate by JSON-RPC
          // id: record outgoing `tools/call` request ids per server, then reset
          // only when a matching successful response arrives. Same store lookup
          // the insufficient_scope branch uses (a share-link scenario resolves to
          // no server, a safe no-op there).
          const log = part.data;
          // Track outgoing `tools/call` ids and evict them on any settled
          // response; a `true` return means a tracked `tools/call` SUCCEEDED —
          // the only signal that clears this server's bounded step-up counter.
          const successfulOperation = reconcileChatToolCallStepUp(
            chatToolCallRequestIdsRef.current,
            log,
          );
          if (successfulOperation) {
            const activeProject =
              appState?.projects?.[
                hostedProjectId ?? appState?.activeProjectId ?? ""
              ];
            const server =
              (log.serverName
                ? (appState?.servers?.[log.serverName] ??
                  activeProject?.servers?.[log.serverName])
                : undefined) ??
              appState?.servers?.[log.serverId] ??
              activeProject?.servers?.[log.serverId];
            resetScopeStepUp(server, {
              method: "tools/call",
              operation: successfulOperation,
            });
          }
        } else if (isHostedHttpLogDataPart(part)) {
          // Headers only, and deliberately NOT run through the step-up
          // reconciliation above: that correlates JSON-RPC ids, and an
          // exchange carries no id (one HTTP round trip can wrap several
          // frames). The `data-rpc-log` part for the same call is what clears
          // the counter; this part exists purely to fill the Tracing view.
          ingestHostedHttpLogs([part.data]);
        } else if (isPersistReceiptDataPart(part)) {
          // What actually happened to this turn's chat-history save. Validated
          // before it is stored, because a receipt is only meaningful for the
          // conversation it describes: it arrives at the very end of a turn, by
          // which point a reset, fork, or thread switch may already have moved
          // this surface somewhere else. Applying a stale receipt would sync a
          // version baseline onto a thread it does not belong to.
          const accept = (receipt: PersistReceiptData) => {
            const expectedTurn = receiptTurnIdentityRef.current;
            if (receipt.chatSessionId !== chatSessionIdRef.current ||
                (receipt.turnId && expectedTurn?.turnId && receipt.turnId !== expectedTurn.turnId && receipt.turnId !== expectedTurn.requestId)) return false;
            const prior = persistReceiptRef.current;
            if (receipt.outcome === "failed" && prior?.chatSessionId === receipt.chatSessionId &&
                prior.turnId === receipt.turnId && (prior.outcome === "saved" || prior.outcome === "duplicate")) return false;
            persistReceiptRef.current = receipt;
            if ((receipt.outcome === "saved" || receipt.outcome === "duplicate") &&
                typeof receipt.version === "number" &&
                resumedVersionRef.current?.sessionId === receipt.chatSessionId &&
                resumedVersionRef.current.version !== null) {
              const next = nextResumedVersion({ previous: resumedVersionRef.current,
                currentSessionId: chatSessionIdRef.current, sessionId: receipt.chatSessionId,
                version: receipt.version });
              resumedVersionRef.current = next;
              setResumedVersion(next);
            }
            return true;
          };
          const currentReceipt = accept(part.data);
          if (currentReceipt && part.data.retryHandle && part.data.chatSessionId === chatSessionIdRef.current &&
              part.data.retryProjectId === hostedProjectId) {
            const generation = persistReceiptGenerationRef.current;
            void recoverPersistReceipt(part.data).then((receipt) => {
              if (generation === persistReceiptGenerationRef.current) accept(receipt);
            }).catch((error: unknown) => {
              reportCaught(error, { source: "chat_persistence_recovery" });
            });
          }
        } else if (isHarnessSessionDataPart(part)) {
          // Cache the harness workdir so the Playground Shell can open a
          // terminal there. Keyed by project + host — and on an ENVIRONMENT
          // turn there is no `hostedHostId` (the target carries no host
          // pointer), so fall back to the presentation host: that is the id the
          // rail reads by, and without it the workdir lands under the project
          // key and the terminal opens at the box home instead.
          // Which machine is recorded per CONVERSATION (a compare column and
          // the main chat run the same host on different machines).
          useHarnessWorkdirStore
            .getState()
            .setWorkdir(
              hostedProjectId ?? null,
              hostedHostId ?? hostedPresentationHostId ?? null,
              part.data.workdir,
              part.data.machine,
              chatSessionIdRef.current,
            );
        } else if (isHarnessSubagentStepDataPart(part)) {
          // A subagent's step, shown live on its Agent call's card.
          useHarnessAgentActivityStore.getState().applyStep(part.data);
        } else if (isToolNotificationDataPart(part)) {
          // A progress or log record a server sent while this tool call ran.
          useToolNotificationStore.getState().apply(part.data);
        } else if (isHarnessToolOutputDataPart(part)) {
          // A running command's output, shown live on its activity row.
          useHarnessLiveOutputStore
            .getState()
            .append(part.data.toolCallId, part.data.delta);
        } else if (isHarnessBackgroundTaskDataPart(part)) {
          // A background agent's status, on the same card. Notices and
          // keepalives carry no tool call and are dropped by the store.
          useHarnessAgentActivityStore
            .getState()
            .applyBackgroundTask(part.data);
        } else if (isSandboxNoticeDataPart(part)) {
          // One-time fact about the scenario's ephemeral sandbox. Exactly-once
          // delivery is the BACKEND's job (it marks the notice consumed in the
          // same transaction that hands it over), so this side just renders
          // whatever arrives — no client-side dedupe that a reconnect could
          // desync.
          toast.info(SANDBOX_NOTICE_MESSAGES[part.data.reason]);
        } else if (isHarnessResetDataPart(part)) {
          // The harness couldn't warm-resume the prior in-box session and
          // started a fresh one. Surface it so a lost conversation reads as an
          // explained reset, not the model silently "forgetting".
          const message = HARNESS_RESET_MESSAGES[part.data.reason];
          if (message) toast.info(message);
        } else if (isTaskCreatedDataPart(part)) {
          trackCreatedTask(
            part.data,
            turnTaskScopeRef.current,
            taskOwnerRequests.current,
          );
        }
        return;
      }

      if (part.data.type === "turn_start") {
        // A dedicated identity for receipt matching, captured while the turn is
        // starting rather than read off trace state later: `activeTurnId` is
        // cleared by `turn_finish`, which lands before the receipt does. A new
        // request also invalidates the previous request's receipt; client-tool
        // continuations have already advanced the tracked version on arrival.
        receiptTurnIdentityRef.current = {
          chatSessionId: chatSessionIdRef.current,
          turnId: part.data.turnId,
          claudeRawScope: claudeScope,
          requestId: harnessStartupRequestRef.current,
        };
        persistReceiptRef.current = null;
        persistReceiptGenerationRef.current++;
        // Same lifetime as the receipt: a new turn invalidates the previous
        // turn's abort just as it invalidates the previous turn's receipt.
        // `onFinish` already clears it at every turn end, so this only matters
        // when nothing consumed the flag (no history rail on this surface).
        turnAbortedRef.current = false;
      }

      setLiveTraceState((current) => applyLiveTraceEvent(current, part.data));
    },
    [
      appSessionScopeIdRef,
      claudeScope,
      hostedProjectId,
      hostedHostId,
      hostedPresentationHostId,
      appState,
      handleLocalElicitationDataPart,
      handleMrtrInputRequired,
      presentChatAuthRequiredEvent,
      convexClient,
      mrtrResumeOutcomes,
    ],
  );

  /**
   * Take this turn's persist receipt, if one arrived and passed validation.
   *
   * Consuming rather than reading: the receipt describes one request, and
   * leaving it in place would let a later reconciliation pass mistake it for a
   * fresh answer about a different turn.
   *
   * Ordering is safe. The AI SDK processes stream chunks in order and only
   * flips `status` to `ready` once the reader completes, so a receipt on the
   * wire advances a tracked version before an automatic continuation starts.
   * The effect consumes the final request's receipt. A client abort
   * or disconnect means no receipt at all — callers fall back to reconciling
   * against the session subscription.
   */
  const consumePersistReceipt = useCallback((): PersistReceiptData | null => {
    const receipt = persistReceiptRef.current;
    persistReceiptRef.current = null;
    persistReceiptGenerationRef.current++;
    // Re-checked at CONSUME time, not just on arrival: the session can change
    // in the window between the receipt landing and a post-stream effect
    // reading it, and handing a receipt for the old thread to the new one would
    // sync its version baseline — or detach it — on the wrong conversation.
    if (receipt && (receipt.chatSessionId !== chatSessionIdRef.current ||
        (receipt.turnId && receiptTurnIdentityRef.current?.turnId &&
         receipt.turnId !== receiptTurnIdentityRef.current.turnId && receipt.turnId !== receiptTurnIdentityRef.current.requestId))) {
      return null;
    }
    return receipt;
  }, []);

  /**
   * Take whether the turn that just ended was aborted.
   *
   * Consuming, like {@link consumePersistReceipt}: the answer describes exactly
   * one turn, and a leftover `true` would tell the next turn's post-stream
   * reconciliation to stand down when it should be watching.
   *
   * Deliberately NOT session-scoped the way the receipt is. The receipt carries
   * data (a version) that would be actively wrong if applied to another thread;
   * this is a bare "nothing was written", which is true of the aborted turn no
   * matter which thread the surface is on when it reads it.
   */
  const consumeTurnAborted = useCallback((): boolean => {
    const aborted = turnAbortedRef.current;
    turnAbortedRef.current = false;
    return aborted;
  }, []);

  const syncResumedVersion = useCallback(
    (version: number | null, sessionId = chatSessionId) => {
      const next = nextResumedVersion({
        previous: resumedVersionRef.current,
        currentSessionId: chatSessionIdRef.current,
        sessionId,
        version,
      });
      resumedVersionRef.current = next;
      setResumedVersion(next);
    },
    [chatSessionId],
  );
  const syncRestoredToolRenderOverrides = useCallback(
    (overrides: Record<string, ToolRenderOverride>) => {
      restoredToolRenderOverridesRef.current = overrides;
      setRestoredToolRenderOverrides(overrides);
    },
    [],
  );
  const clearPendingSessionHydration = useCallback(() => {
    // Drop any queued trace state so a subsequent resetChat / fork does not
    // re-apply stale hydrated spans to the fresh session when the reset
    // effect reads pendingLiveTraceStateRef.
    pendingLiveTraceStateRef.current = null;
    const pendingHydration = pendingSessionHydrationRef.current;
    if (!pendingHydration) {
      return;
    }

    pendingSessionHydrationRef.current = null;
    pendingHydration.resolve?.();
  }, []);

  // Model selection with persistence
  const {
    selectedModelId,
    selectedModelSelection: savedLeadSelection,
    setSelectedModelId,
    selectedModelIds,
    setSelectedModelIds: persistSelectedModelIds,
    multiModelEnabled,
    setMultiModelEnabled,
    isInitialized: isPersistedModelInitialized,
  } = usePersistedModel();
  // The saved lead and compare picks. When the organization's AI key policy
  // no longer offers one, the composition keeps it as a disallowed row, so the
  // saved choice stays selected (the picker warns on its trigger) instead of
  // silently switching to another model.
  const savedModelIdsSignature = [selectedModelId ?? "", ...selectedModelIds]
    .filter(Boolean)
    .join("\u0001");
  const savedModelIds = useMemo(
    () =>
      savedModelIdsSignature ? savedModelIdsSignature.split("\u0001") : [],
    [savedModelIdsSignature],
  );

  // Shared picker composition; scenario embeds use a host-provided org context.
  const outOfCreditsReason = useOutOfCreditsReason();
  const outOfCredits = outOfCreditsReason !== null;
  const freeTierOnly = useFreeTierOnly();
  const { hostedCatalog } = useHostedModelCatalog();
  const cursorCatalog = useCursorModels(hostedProjectId, !isHostedGuest && !hostedScenarioId, [...savedModelIds, initialModelId ?? "", preferredModelId ?? ""]);
  const baseModels = useMemo(
    () =>
      composeAvailableModels({
        orgConfig: hostedOrgModelConfig,
        isAuthenticated: isMemberActor === true,
        isOllamaRunning,
        ollamaModels,
        hasToken,
        getOpenRouterSelectedModels,
        getAzureBaseUrl,
        customProviders,
        outOfCredits,
        freeTierOnly,
        hostedCatalog,
        savedModelIds,
      }),
    [
      hasToken,
      getOpenRouterSelectedModels,
      isOllamaRunning,
      ollamaModels,
      getAzureBaseUrl,
      isMemberActor,
      customProviders,
      hostedOrgModelConfig,
      outOfCredits,
      freeTierOnly,
      hostedCatalog,
      savedModelIds,
    ],
  );
  const claudeWebRows = useMemo(
    () =>
      harnessModelTarget?.harnessId === "claude-web"
        ? claudeWebModelRows([...savedModelIds, initialModelId ?? "", preferredModelId ?? ""])
        : [],
    [harnessModelTarget?.harnessId, savedModelIds, initialModelId, preferredModelId],
  );
  const composedModels = useMemo(
    () => withClaudeWebRows([...baseModels, ...cursorCatalog.models], claudeWebRows),
    [baseModels, cursorCatalog.models, claudeWebRows],
  );
  // A harness client offers only what its runtime can run; see
  // `harnessPickerModels`. Everything below (selection, fallback, the picker
  // and every caller that mirrors the selection back) reads this list. Under
  // the organization's key policy that is only organization models on
  // connections that serve the harness's API.
  const harnessId = harnessModelTarget?.harnessId ?? null;
  const harnessRuntimeVersion = harnessModelTarget?.runtimeVersion ?? null;
  const requireOrgKeys = orgRequiresOwnKeys(hostedOrgModelConfig);
  const availableModels = useMemo(
    () =>
      harnessPickerModels(
        harnessId ? composedModels : baseModels,
        harnessId
          ? { harnessId, runtimeVersion: harnessRuntimeVersion }
          : null,
        { requireOrgKeys },
      ),
    [composedModels, baseModels, harnessId, harnessRuntimeVersion, requireOrgKeys],
  );
  // The same target, for the picker: `availableModels` is already locked for
  // it, and passing it on keeps the picker honest if a caller mixes in rows.
  const modelHarnessScope = useMemo<ModelSelectorHarnessScope>(
    () => ({
      targets: [
        harnessId
          ? { harnessId, runtimeVersion: harnessRuntimeVersion }
          : null,
      ],
      purpose: "chat",
    }),
    [harnessId, harnessRuntimeVersion],
  );

  // Compatibility ids can name several providers; keep their hint in state so
  // a same-id provider change still resolves the intended row.
  const [leadProviderHint, setLeadProviderHint] =
    useState<LeadModelProviderHint | null>(() => loadLeadModelProviderHint());
  useEffect(() => {
    const stored = loadLeadModelProviderHint();
    // A failed storage write must not discard the in-memory hint for this id.
    setLeadProviderHint((current) =>
      stored?.modelId === selectedModelId
        ? stored
        : current?.modelId === selectedModelId
          ? current
          : stored,
    );
  }, [selectedModelId]);
  const selectableModels = useMemo(
    () => availableModels.filter((model) => !model.disabled),
    [availableModels],
  );
  const environmentModel = hostedEnvironmentId ? options.inheritedEnvironmentModel : undefined;
  const harnessFallback = useMemo(
    () => harnessId ? harnessDefaultModel(
      availableModels,
      { harnessId, runtimeVersion: harnessRuntimeVersion },
      preferredModelId,
    ) : undefined,
    [availableModels, harnessId, harnessRuntimeVersion, preferredModelId],
  );
  const useOpenCodeDefault = useMemo(() => {
    if (harnessId !== "opencode" || pickedTarget === hostedTargetKeyValue ||
        !harnessFallback || !isMCPJamProvidedModelMenuItem(harnessFallback)) return false;
    const sharedId = savedLeadSelection?.modelId ?? selectedModelId;
    if (!sharedId || (savedLeadSelection && savedLeadSelection.source !== "hosted") ||
        (!savedLeadSelection && !availableModels.some((row) =>
          row.id === sharedId && isMCPJamProvidedModelMenuItem(row)))) return false;
    const target = { harnessId, runtimeVersion: harnessRuntimeVersion ?? harnessPinnedVersion(harnessId) };
    return harnessModelSupport({ ...target, modelId: sharedId }).status !== "supported" &&
      harnessModelSupport({ ...target, modelId: String(harnessFallback.id) }).status === "supported";
  }, [availableModels, harnessFallback, harnessId, harnessRuntimeVersion, hostedTargetKeyValue,
    pickedTarget, savedLeadSelection, selectedModelId]);
  // The lead preference is shared across Playground clients. If the new
  // harness refuses that hosted model, use its ordinary fallback only when
  // it can keep the turn on MCPJam's key. Explicit selections stay pinned.
  const sharedLead = useMemo(() => {
    if (useOpenCodeDefault) return undefined;
    if (savedLeadSelection?.source !== "hosted" || !harnessId ||
        pickedTarget === hostedTargetKeyValue) return savedLeadSelection;
    const target = { harnessId, runtimeVersion: harnessRuntimeVersion };
    if (!harnessChoiceRefusalReason(savedLeadSelection, target, "chat")) return savedLeadSelection;
    return harnessFallback && !harnessFallback.disabled && isMCPJamProvidedModelMenuItem(harnessFallback)
      ? undefined : savedLeadSelection;
  }, [savedLeadSelection, harnessId, harnessRuntimeVersion, pickedTarget,
    hostedTargetKeyValue, harnessFallback, useOpenCodeDefault]);
  const savedSelection = (restoredChoice?.target === hostedTargetKeyValue
    ? restoredChoice.selection : undefined) ?? pickedModelSelection ?? environmentModel?.modelSelection ??
    (!initialModelId && !environmentModel ? sharedLead : undefined);
  const isUsingOpenCodeDefault = useOpenCodeDefault && !savedSelection && !initialModelId && !environmentModel;
  const selectedModel = useMemo<ModelDefinition>(() => {
    const lockedModel = (id: string) => {
      const model = createLockedInitialModel(id);
      return requireOrgKeys && !isRuntimeAccountModel(id) && !isClaudeWebModelId(id)
        ? orgKeysDisallowedRow(model)
        : model;
    };
    if (savedSelection) {
      const candidates = initialModelId
        ? availableModels.filter((row) => String(row.id) === initialModelId &&
            (!pinnedModelProvider || row.provider === pinnedModelProvider))
        : availableModels;
      const resolved = resolveCompareSelectionRow(savedSelection, candidates, hostedOrgModelConfig);
      if (resolved) return resolved;
      return requireOrgKeys && savedSelection.source !== "org"
        ? lockedModel(savedSelection.modelId)
        : { ...createLockedInitialModel(savedSelection.modelId), disabledReason: "The saved model or connection is unavailable. Choose a model again." };
    }
    if (environmentModel?.modelId) {
      return resolveModelSelection(availableModels, environmentModel.modelId, null) ??
        lockedModel(environmentModel.modelId);
    }
    const fallback =
      harnessFallback ??
      // A harness host lists the rows it can't run, disabled; none is a
      // default.
      getDefaultModel(
        selectableModels.length > 0 || harnessId || requireOrgKeys
          ? selectableModels
          : availableModels,
      ) ??
      // Nothing to offer at all: a disabled stand-in, never `undefined`
      // (INSPECTOR-CLIENT-222), which every reader below dereferences. The
      // chat refuses to send on it (`submitBlocked`). A harness host none of
      // the rows runs on says why; otherwise the organization requires its
      // own keys and has no eligible provider yet.
      (harnessId || !requireOrgKeys
        ? noRunnableHarnessModel(harnessId ?? "", { requireOrgKeys })
        : NO_ORG_MODEL_PLACEHOLDER);
    // Provider-aware: the same id can be a hosted row AND an own-provider row
    // (#5472), and `resolveModelSelection` uses the hint to pick the one the
    // user actually chose.
    const resolveAvailableModel = (modelId?: string | null) =>
      resolveModelSelection(
        availableModels,
        modelId,
        pinnedModelProvider && modelId
          ? { modelId, provider: pinnedModelProvider }
          : leadProviderHint,
      );
    const resolveSelectableModel = (modelId?: string | null) =>
      resolveModelSelection(
        availableModels,
        modelId,
        leadProviderHint,
        (model) =>
          // Keep an out-of-credits model selected so the existing send →
          // limit-error → out-of-credits modal still fires. The gray-out
          // must not silently switch the user off it. The organization's
          // AI key policy (a saved model it no longer allows, its settings
          // still loading, a project no organization owns) never switches
          // a saved choice either. Other locks (guest, ollama-no-tools)
          // stay unselectable.
          !model.disabled ||
          isRuntimeAccountModel(String(model.id)) ||
          isClaudeWebModelId(String(model.id)) ||
          model.disabledReason === OUT_OF_CREDITS_MODEL_REASON ||
          isOrgPolicyLockReason(model.disabledReason),
      );

    if (initialModelId) {
      return (
        resolveAvailableModel(initialModelId) ??
        lockedModel(initialModelId)
      );
    }
    if (environmentModel || !selectedModelId || useOpenCodeDefault) return fallback;
    return resolveSelectableModel(selectedModelId) ?? fallback;
  }, [
    availableModels,
    harnessFallback,
    harnessId,
    initialModelId,
    leadProviderHint,
    pinnedModelProvider,
    requireOrgKeys,
    selectableModels,
    selectedModelId,
    useOpenCodeDefault,
    savedSelection,
    environmentModel,
    hostedOrgModelConfig,
  ]);
  const defaultTemperatureEdit = !hostedScenarioId && isUsingOpenCodeDefault &&
    openCodeDefaultTemperature?.target === hostedTargetKeyValue
    ? openCodeDefaultTemperature.value
    : undefined;
  const requestTemperature = defaultTemperatureEdit ?? temperatureOverride;
  const temperature = requestTemperature ??
    (savedSelection?.source !== "legacy" ? savedSelection?.settings?.temperature : undefined) ?? initialTemperature;

  // Reasoning effort, per model. The state holds only what this hook session
  // set or was seeded with; anything else reads the remembered pick. Derived
  // (not an effect) so a model change never shows the previous model's level.
  const [effortByModel, setEffortByModel] = useState<
    Record<string, ModelReasoningEffort | undefined>
  >({});
  const effortKey = useMemo(
    () => reasoningEffortMemoryKey(selectedModel),
    [selectedModel],
  );
  const reasoningEffortLevelsFor = useCallback(
    (model: ModelDefinition): ModelReasoningEffort[] =>
      !reasoningEffortEnabled
        ? []
        : reasoningEffortOptions(
            model,
            reasoningEffortRouteForRow(model, hostedOrgModelConfig),
            reasoningEffortHarness,
          ),
    [reasoningEffortHarness, reasoningEffortEnabled, hostedOrgModelConfig],
  );
  const reasoningEffortLevels = useMemo(
    () => reasoningEffortLevelsFor(selectedModel),
    [selectedModel, reasoningEffortLevelsFor],
  );
  const rememberedEffort = useMemo(
    () => loadRememberedReasoningEffort(effortKey),
    [effortKey],
  );
  const storedEffort =
    fixedReasoningEffort !== undefined
      ? (fixedReasoningEffort ?? undefined)
      : effortKey in effortByModel
        ? effortByModel[effortKey]
        : savedSelection && savedSelection.source !== "legacy"
          ? savedSelection.settings?.reasoningEffort
          : rememberedEffort;
  // The request boundary refuses unsupported saved efforts instead of dropping them.
  const reasoningEffort =
    reasoningEffortEnabled &&
    storedEffort &&
    reasoningEffortLevels.includes(storedEffort)
      ? storedEffort
      : undefined;
  const setReasoningEffort = useCallback(
    (effort: ModelReasoningEffort | undefined, userInitiated = false) => {
      if (userInitiated) {
        setPickedTarget(hostedTargetKeyValue);
        // The saved lead carries its own effort, which outranks the per-model
        // memory on reload, so a pick must reach it too.
        const saved = loadSelectedModelSelections() ?? [];
        const lead = saved[0];
        if (!initialModelId && lead && lead.source !== "legacy" &&
            resolveCompareSelectionRow(lead, [selectedModel], hostedOrgModelConfig)) {
          saveSelectedModelSelections(
            replaceLeadCompareSelection(saved, withReasoningEffort(lead, effort)));
        }
      }
      setEffortByModel((prev) => ({ ...prev, [effortKey]: effort }));
      saveRememberedReasoningEffort(effortKey, effort);
    },
    [effortKey, hostedTargetKeyValue, setPickedTarget, initialModelId, selectedModel, hostedOrgModelConfig],
  );
  const setTemperature = useCallback((value: number, userInitiated = false) => {
    if (userInitiated && isUsingOpenCodeDefault) {
      setOpenCodeDefaultTemperature({ target: hostedTargetKeyValue, value });
    } else {
      setTemperatureOverride(value);
      if (userInitiated) setPickedTarget(hostedTargetKeyValue);
    }
    if (userInitiated) {
      setEffortByModel((prev) => ({ ...prev, [effortKey]: undefined }));
      saveRememberedReasoningEffort(effortKey, undefined);
    }
  }, [effortKey, hostedTargetKeyValue, isUsingOpenCodeDefault, setPickedTarget]);
  const setReasoningEffortForModel = useCallback(
    (model: ModelDefinition, effort: ModelReasoningEffort | undefined) => {
      const key = reasoningEffortMemoryKey(model);
      setEffortByModel((prev) => ({ ...prev, [key]: effort }));
      saveRememberedReasoningEffort(key, effort);
    },
    [],
  );
  // Keys whose effort came from a restored chat, so a new chat forgets them.
  const restoredEffortKeysRef = useRef<Set<string>>(new Set());
  const seedReasoningEffort = useCallback(
    (model: ModelDefinition, effort: ModelReasoningEffort | undefined) => {
      const key = reasoningEffortMemoryKey(model);
      setEffortByModel((prev) => ({ ...prev, [key]: effort }));
    },
    [],
  );

  // Whether the persisted lead selection actually resolved against
  // `availableModels`. It does NOT while an org-managed provider config is in
  // flight: that's a Convex query, so for the first render(s) after a load
  // `composeAvailableModels` takes the local-BYOK branch and the user's
  // org-key model simply isn't in the list yet. `selectedModel` is a derived
  // fallback during that window, and any caller that mirrors it back into
  // storage would overwrite the real choice — which is what made an
  // own-provider model look like it never survived a new chat. See
  // BACK2-628.
  //
  // Nor before the persisted selection has been READ. It loads in an effect,
  // so the first render sees no id at all, and a caller mirroring that
  // render's fallback back into storage replaced the user's saved model (a
  // Codex client's GPT-5 nano became Claude Haiku on every Playground mount).
  // For a harness client, a saved model the harness cannot run is unresolved
  // too: the fallback is shown, and the shared preference is left alone.
  const isSelectedModelResolved = useMemo(() => {
    if (initialModelId) return true;
    if (isPersistedModelInitialized === false) return false;
    // The organization's AI settings are still loading: the list is a locked
    // placeholder, and its default must not be written back as a choice.
    if (hostedOrgModelConfig?.pending) return false;
    if (savedSelection) return !selectedModel.disabled;
    if (useOpenCodeDefault) return isUsingOpenCodeDefault;
    // Nothing to offer at all: the placeholder is not a choice either.
    if (selectedModel === NO_ORG_MODEL_PLACEHOLDER) return false;
    if (!selectedModelId) return true;
    return availableModels.some(
      (model) =>
        String(model.id) === selectedModelId &&
        (!model.disabled ||
          model.disabledReason === OUT_OF_CREDITS_MODEL_REASON),
    );
  }, [
    availableModels,
    hostedOrgModelConfig?.pending,
    initialModelId,
    isPersistedModelInitialized,
    selectedModel,
    selectedModelId,
    savedSelection,
    isUsingOpenCodeDefault,
    useOpenCodeDefault,
  ]);

  // Whether the organization's AI key policy leaves this chat no model to
  // send to: its settings are still loading, it offers no model yet, or the
  // saved model is one it no longer allows (it stays selected, and the picker
  // warns on its trigger). A personal key in local mode has no server-side
  // check to refuse it, so the chat must. The composer reads it through
  // `submitBlocked`; `sendMessage` reads it too, because retry, the eval
  // handoff and widget follow-ups call it directly.
  const orgPolicyPending = hostedOrgModelConfig?.pending === true;
  const orgPolicyBlocksSend = orgPolicyBlocksChatSend({
    pending: orgPolicyPending,
    requireOrgKeys,
    selectedModel,
    availableModels,
  });
  // Read at call time: a caller can hold a `sendMessage` from an earlier
  // render (the eval handoff sends after the seeded thread hydrates).
  const orgPolicySendRef = useRef({
    blocked: orgPolicyBlocksSend,
    pending: orgPolicyPending,
    model: selectedModel,
    requireOrgKeys,
  });
  orgPolicySendRef.current = {
    blocked: orgPolicyBlocksSend,
    pending: orgPolicyPending,
    model: selectedModel,
    requireOrgKeys,
  };

  const tokenCountSelectionKey = useMemo(() => {
    if (!selectedModel?.id || !selectedModel?.provider) return "";
    const modelId = isMCPJamProvidedModelMenuItem(selectedModel)
      ? String(selectedModel.id)
      : `${selectedModel.provider}/${selectedModel.id}`;
    return `${selectedServersSignature}\u0001${modelId}`;
  }, [selectedModel, selectedServersSignature]);
  const lastObservedTokenCountSelectionKeyRef = useRef<string | null>(null);

  const setSelectedModel = useCallback(
    (model: ModelDefinition, options?: SetSelectedModelOptions) => {
      if (initialModelId) {
        return;
      }
      // Only menu picks update the remembered own-provider hand-off.
      if (options?.userInitiated && !isMCPJamProvidedModelMenuItem(model)) {
        saveLastOwnProviderModelId(String(model.id));
      }
      // Persist the full selection before its compatibility id/provider hint.
      const saved = loadSelectedModelSelections() ?? [];
      const existing = saved[0];
      const selection = options?.selection ??
        (existing && resolveCompareSelectionRow(existing, [model], hostedOrgModelConfig)
          ? existing : compareSelectionForRow(model, hostedOrgModelConfig));
      if (selection && options?.persist === false) {
        setRestoredChoice({ target: hostedTargetKeyValue, selection });
        setPickedTarget(hostedTargetKeyValue, false);
        return;
      }
      // An explicit pick on a named setup stays with that target. A setting
      // change (effort, temperature) alone keeps the displayed inherited row.
      setRestoredChoice(hostedEnvironmentId && options?.userInitiated && selection
        ? { target: hostedTargetKeyValue, selection } : null);
      if (selection) saveSelectedModelSelections(replaceLeadCompareSelection(saved, selection));
      if (options?.userInitiated || options?.selection) setPickedTarget(hostedTargetKeyValue);
      const modelId = selection?.modelId ?? String(model.id);
      const hint = { modelId, provider: model.provider };
      saveLeadModelProviderHint(hint);
      setLeadProviderHint(hint);
      setSelectedModelId(modelId);
    },
    [initialModelId, setSelectedModelId, hostedOrgModelConfig, hostedTargetKeyValue, hostedEnvironmentId, setPickedTarget],
  );

  const setSelectedModelIds = useCallback(
    (modelIds: string[]) => {
      // A pinned scenario owns its model and cannot update the global picker.
      if (initialModelId) {
        return;
      }
      persistSelectedModelIds(modelIds);
    },
    [initialModelId, persistSelectedModelIds],
  );

  const isMcpJamModel = useMemo(() => {
    return selectedModel ? isMCPJamProvidedModelMenuItem(selectedModel) : false;
  }, [selectedModel]);
  const selectedModelUsesOrgRuntime = useMemo(
    () => isOrgManagedModel(hostedOrgModelConfig, selectedModel),
    [hostedOrgModelConfig, selectedModel],
  );
  // Managed local and service turns share environment composition. The
  // process role, rather than the selected model or transport, owns execution.
  const hiddenEnvironmentActive = !!hostedHiddenEnvironment;
  // What this turn actually sends against: set only once the environment is
  // composed. Until then a hidden-environment chat holds sends (see
  // `hostedContextNotReady`) rather than racing a client turn out without
  // its plugins.
  const hiddenEnvironmentId = hiddenEnvironmentActive
    ? (hostedHiddenEnvironment?.environmentId ?? null)
    : null;
  const hiddenPluginServerIds = hiddenEnvironmentActive
    ? (hostedHiddenEnvironment?.pluginServerIds ?? EMPTY_SERVER_IDS)
    : EMPTY_SERVER_IDS;
  const hiddenEnvironmentRecover = hiddenEnvironmentActive
    ? hostedHiddenEnvironment?.recover
    : undefined;
  // Like an environment target, a hidden environment's turn resolves its
  // servers by Convex id.
  const hostedRequiresWebChatApi =
    explicitRequiresWebChatApi || hiddenEnvironmentActive;
  /**
   * Does THIS send explicitly ask to run Claude Code on this machine?
   *
   * The caller answered the host/surface half (`lib/local-harness-scope.ts`)
   * and the "did the user choose it" half. The surface facts this hook owns —
   * hosted mode, a scenario session, a surface already forced onto the web
   * route — are re-applied here so the two ends of the same predicate cannot
   * disagree; each is a case where a local turn is structurally impossible
   * rather than merely unauthorized.
   *
   * Notably NOT gated on having a grant. "Requested" and "can be satisfied"
   * are different questions, and collapsing them is how an explicit local
   * request became a silent cloud turn: the target was simply omitted and the
   * server obliged.
   */
  const localHarnessRequested =
    !HOSTED_MODE &&
    !hostedScenarioId &&
    localHarnessExecution?.requested === true;
  const isHostedTransport = HOSTED_MODE || hostedRequiresWebChatApi || Boolean(hostedProjectId);
  const directHarnessOwner = useMemo(() => isHostedTransport && isAuthenticated && hostedProjectId && isHarness(harnessId) && !hostedScenarioId
    ? { projectId: hostedProjectId, harnessId, chatSessionId } : null, [isHostedTransport, isAuthenticated, hostedProjectId, harnessId, hostedScenarioId, chatSessionId]);
  const {
    reason: stoppedTurnSendBlock, currentReason: stoppedTurnBlockRef, waitForOwner,
    confirmOtherChatsChecked, confirming: confirmingOtherChatsChecked,
  } = useStoppedTurnSendBlock(directHarnessOwner, isMemberActor, workOsUserId);
  // Managed setup uses stable server IDs on either ingress. Endpoint choice
  // remains a deployment decision below, independent of this request shape.
  const shouldUseOrgAwareChatApi = isHostedTransport;
  const requestChoice = useMemo(() => chatRequestSelection({
    intent: defaultTemperatureEdit === undefined ? effectiveSelectionIntent : "picked",
    selection: savedSelection,
    model: selectedModel,
    orgConfig: hostedOrgModelConfig,
    allowLocal: !HOSTED_MODE,
    harnessId,
    temperature: requestTemperature,
    effortLevels: reasoningEffortOptions(selectedModel,
      reasoningEffortRouteForRow(selectedModel, hostedOrgModelConfig), reasoningEffortHarness),
    effort: fixedReasoningEffort !== undefined ? fixedReasoningEffort :
      effortKey in effortByModel ? effortByModel[effortKey] ?? null : undefined,
  }), [defaultTemperatureEdit, effectiveSelectionIntent, savedSelection, selectedModel, hostedOrgModelConfig, harnessId,
    shouldUseOrgAwareChatApi, fixedReasoningEffort, effortKey, effortByModel,
    requestTemperature, reasoningEffortHarness]);
  const requestChoiceRef = useRef(requestChoice);
  requestChoiceRef.current = requestChoice;
  const requestEffort = requestChoice.kind === "picked" && requestChoice.selection.source !== "legacy"
    ? requestChoice.selection.settings?.reasoningEffort : reasoningEffort;
  const traceViewsSupported = HOSTED_MODE
    ? isMcpJamModel || selectedModelUsesOrgRuntime
    : true;

  // Last thing `chatFetch` saw. This is the ONLY place the Response object
  // still exists — the AI SDK turns a non-ok response into
  // `new Error(await response.text())` and the status, content type, and
  // request id are gone by the time `handleChatError` runs.
  const lastChatResponseRef = useRef<ChatResponseMeta | null>(null);
  // Whether the turn in flight was sent by an App (`ui/message`), so its
  // failure also lands in the Logs panel next to the App's other entries.
  const appMessageTurnRef = useRef(false);

  const chatFetch = useCallback(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      // Clear BEFORE awaiting, not just on the way out. If this turn's fetch
      // rejects outright — DNS failure, connection refused, offline — no
      // Response is ever produced and the ref would still hold the PREVIOUS
      // turn's values, so `handleChatError` would report a fresh network
      // failure under the last turn's status and, worse, under a request id
      // belonging to a different request.
      lastChatResponseRef.current = null;

      // Resolve the WorkOS / guest bearer at request time for every chat
      // route. authFetch attaches it only to allowlisted Convex-backed paths,
      // including both /api/web/chat-v2 and local /api/mcp/chat-v2.
      if (typeof init?.body === "string") init = { ...init, body: stripForwardingRequestBody(init.body) };
      const signal = init?.signal;
      let response = await authFetch(
        input,
        signal ? { ...init, onDispatch: () => markChatDispatch(signal) } : init,
      );

      // Scenario access recovery. A scenario turn re-resolves its authoritative
      // config server-side on every send, so an open tab can lose access
      // between one send and the next — a rebind, a mode round-trip, a
      // rotated guest identity. The refusal lands here PRE-STREAM (the route
      // fails closed during turn setup, before a single token reaches the
      // parser and while `useChat` is still awaiting this promise), which is
      // the one place a re-redeem + replay is invisible to the tester.
      //
      // DENIED is retried as well as STALE: /redeem re-mints the grant for an
      // `anyone_with_link` scenario, so most "denied" verdicts are recoverable
      // identity drift rather than a real refusal. Exactly ONE recovery per
      // send — the replay's own verdict is final.
      if (
        !response.ok &&
        isHostedTransport &&
        hostedScenarioId &&
        typeof init?.body === "string" &&
        hostedRefreshAccessSession
      ) {
        const accessError = await classifyScenarioAccessResponse(response);
        if (accessError) {
          const recovery = await hostedRefreshAccessSession();
          if (recovery.ok) {
            // Byte-identical replay except for the field that went stale.
            // `init.signal` rides along in the spread, so Stop still aborts.
            response = await authFetch(input, {
              ...init,
              body: patchBodyAccessVersion(init.body, recovery.accessVersion),
            });
            if (!response.ok) {
              const replayError =
                await classifyScenarioAccessResponse(response);
              if (replayError?.kind === "denied") {
                hostedOnAccessRevoked?.(replayError);
              }
            }
          } else if (recovery.reason === "denied") {
            hostedOnAccessRevoked?.(recovery.error);
          }
          // "transient" / "no_token" fall through deliberately: the original
          // error surfaces in the normal banner and the next send is a fresh
          // chatFetch that gets to recover again.
        }
      }

      // Hidden environment recovery. A plugin this chat's composition pins
      // was disabled, uninstalled or replaced after it was composed, and the
      // route refused the turn PRE-STREAM. Re-read the plugins, recompose,
      // and replay ONCE — onto the new composition, or as a plain client turn
      // when nothing is runnable any more. A second refusal, or a recovery
      // that cannot finish, is restated in plain words: the route's own
      // message names an environment the member never chose.
      if (
        !response.ok &&
        hiddenEnvironmentRecover &&
        hostedHostId &&
        typeof init?.body === "string" &&
        (await readRecoverableHiddenEnvironmentCode(response))
      ) {
        const refused = response;
        const recovery: HiddenEnvironmentRecovery =
          await hiddenEnvironmentRecover();
        const replayBody = recovery.ok
          ? retargetHiddenEnvironmentBody(
              init.body,
              recovery.environmentId === null
                ? { environmentId: null, hostId: hostedHostId }
                : {
                    environmentId: recovery.environmentId,
                    pluginServerIds: recovery.pluginServerIds,
                  },
            )
          : null;
        if (replayBody !== null) {
          response = await authFetch(input, { ...init, body: replayBody });
          if (await readRecoverableHiddenEnvironmentCode(response)) {
            response = plainHiddenEnvironmentFailure(response);
          }
        } else {
          response = plainHiddenEnvironmentFailure(refused);
        }
      }

      // Stash on every outcome, including ok: a stream that fails partway
      // through still wants the request id that opened it.
      lastChatResponseRef.current = readChatResponseMeta(response);

      if (!response.ok) {
        await notifyMCPJamLimitErrorFromResponse(
          response,
          hostedScenarioId ? "scenario" : undefined,
          { showsDeclinedCard: true },
        );
        if (isHostedTransport) {
          await ingestHostedRpcLogsFromResponse(response);
        }
      }
      return response;
    },
    [
      hostedRequiresWebChatApi,
      isHostedTransport,
      hostedScenarioId,
      hostedRefreshAccessSession,
      hostedOnAccessRevoked,
      hiddenEnvironmentRecover,
      hostedHostId,
    ],
  );

  const handleChatError = useCallback(
    (chatError: Error) => {
      turnAuthorizationRenewal.stop();
      harnessStartupRequestRef.current = null;
      setHarnessStartupPhase(null);
      // Every chat failure used to end here and go no further: this handler
      // passed the error only to `notifyMCPJamLimitError`, a rate-limit filter
      // that no-ops everything else. A hosted 502 produced zero client
      // telemetry — the failure a user reported was one we had no record of.
      reportChatFailure(chatError, lastChatResponseRef.current);
      logPluginChatFailure(chatError, appMessageTurnRef.current);

      // Try to recover the structured body from a JSON-shaped error message:
      // its limitKind honors the concurrency carve-out on the SSE error path,
      // and its details carry a stdio command approval. Best effort:
      // untouched if the message isn't JSON.
      let parsed: { limitKind?: unknown; details?: unknown } | undefined;
      const jsonStart = chatError.message.indexOf("{");
      if (jsonStart >= 0) {
        try {
          const value: unknown = JSON.parse(chatError.message.slice(jsonStart));
          if (value && typeof value === "object") parsed = value;
        } catch {
          // not JSON; ignore
        }
      }
      const limitKind =
        parsed?.limitKind === "total" || parsed?.limitKind === "concurrency"
          ? parsed.limitKind
          : undefined;
      const bannerCode = formatErrorMessage(chatError.message)?.code;
      // A User Testing tester is not the organization that pays.
      if (!hostedScenarioId) trackChatBannerRefusal(bannerCode);
      notifyMCPJamLimitError({
        message: chatError.message,
        limitKind,
        ...(hostedScenarioId ? { surface: "scenario" as const } : {}),
        // Follow the banner's own reading, so an error that only quotes a
        // decline still opens the dialog the banner won't replace.
        showsDeclinedCard: bannerCode === AUTO_TOPUP_DECLINED_CODE,
      });
      if (hostedProjectId) {
        void askStdioCommandApprovalForChatError(
          parsed?.details,
          hostedProjectId,
        );
      }
    },
    [hostedScenarioId, hostedProjectId],
  );

  // Create transport
  const pendingWidgetModelContextRef = useRef<
    WidgetModelContextEntry[] | undefined
  >(undefined);
  // The event the last admitted send in a session started from, or that a
  // restored session's latest turn records (`loadChatSession`). Unlike widget
  // context it is not drained: a continuation of that turn carries it too.
  const turnEventAtTurnRef = useRef<{ chatSessionId: string; event: EventAtTurn } | null>(null);
  // The App whose `ui/message` the last admitted send was, kept the same way.
  const turnAppMessageRef = useRef<{ chatSessionId: string; app: AppMessageAtTurn } | null>(null);
  // Convex server ids resolved by the hosted preflight (`hostedEnsureServerIds`)
  // in `sendMessage`, consumed once by the (synchronous) transport body so the
  // hosted send carries real ids for ad-hoc/App servers, not display names.
  // Carries the NAMES snapshot the ids were resolved from, so a selection
  // change during the async preflight can't pair stale ids with fresh names.
  const restoredApprovalSelectionRef = useRef<ApprovalServerSelection | null>(null);
  const resolvedHostedServersRef = useRef<{
    serverIds: string[];
    serverNames: string[];
  } | null>(null);
  // The last send's resolved servers, kept for that chat's continuations
  // (approvals, client-tool resumes). They have no preflight of their own and
  // can run before the newly saved ids reach `hostedSelectedServerIds`.
  const sentHostedServersRef = useRef<{
    projectId: string;
    chatSessionId: string;
    serverIds: string[];
    serverNames: string[];
  } | null>(null);
  // The auth/org scope the CURRENT turn started under, captured once at
  // submit (in the transport body builder) and read by the task-created
  // data-part handler. A task created by a turn belongs to the scope the turn
  // was submitted under — never to whatever scope happens to be active when a
  // late part arrives after a project switch.
  const turnTaskScopeRef = useRef<string | undefined>(undefined);
  const taskOwnerRequests = useRef(new TaskOwnerRequests());

  const sendIdentity = {
    install: convexClient.url,
    actor: workOsUser?.id ?? (isAuthenticated ? "guest" : "anonymous"),
    projectId: hostedProjectId,
    config: options.savedClientConfig,
    target: hostedTargetKeyValue,
    session: chatSessionId,
  };
  // Continuations (approvals, resumes) refuse a changed identity. Only a saved
  // client also pins its servers and model, so a reconnecting server or a
  // refreshed model list cannot strand an ordinary chat's pending approval.
  const savedClientSendGuard = useSavedClientSendGuard(
    stableStringifyJson(
      options.savedClientConfig
        ? { ...sendIdentity, selectedServers, requestChoice }
        : sendIdentity,
    ),
    chatSessionId,
  );
  // Preparing a send waits on server-id preflight; a selection or model change
  // in that window refuses the send.
  const sendPreparationGuard = useSavedClientSendGuard(
    stableStringifyJson({ ...sendIdentity, selectedServers, requestChoice }),
  );

  const transport = useMemo(() => {
    const shouldSendClientApiKey =
      !HOSTED_MODE && !selectedModelUsesOrgRuntime;
    let apiKey: string;
    if (
      selectedModel.provider === "custom" &&
      selectedModel.customProviderName
    ) {
      // For custom providers, the API key is embedded in the provider config
      const cp = getCustomProviderByName(selectedModel.customProviderName);
      apiKey = cp?.apiKey || "";
    } else {
      apiKey = getToken(selectedModel.provider as keyof ProviderTokens);
    }

    // NEITHER credential is snapshotted here. authFetch calls the very same
    // `getAuthHeaders()` at request time, and `buildAuthFetchInit` merges
    // `init.headers` LAST — so a copy taken when this memo ran would override
    // the fresh one. That is not theoretical: the local dev server mints a new
    // session token on every restart, and this memo (which no longer depends
    // on `authHeaders`) can outlive several of them, so the stale copy won the
    // merge and the route answered 401 "Invalid session token". authFetch's
    // own 401 session-recovery could not rescue it either — its retry rebuilds
    // from the same `init`, re-applying the same stale header.
    const mergedHeaders = {} as Record<string, string>;
    // Consent capability for the local computer engine — a header, never the
    // body, so it can't land in a persisted transcript. Only on a direct
    // (non-scenario) turn whose resolved engine is local; the server re-checks
    // !HOSTED_MODE + non-guest + non-scenario + verifies the token.
    //
    // Local builds only: a hosted build's /api/web/chat-v2 has no local
    // engine, so it gets nothing local (no stray consent header) and that
    // turn's bash resolves cloud, as it must.
    const sendLocalEngine =
      !HOSTED_MODE &&
      resolvedLocalEngine &&
      !hostedScenarioId &&
      Boolean(localConsentToken) &&
      authIsMemberRef.current;
    const sendLocalBrowser =
      !HOSTED_MODE && localBrowserRequested && !hostedScenarioId;
    if (sendLocalBrowser && browserConsentToken)
      mergedHeaders[BROWSER_CONSENT_HEADER] = browserConsentToken;
    if (sendLocalEngine && localConsentToken) {
      mergedHeaders[LOCAL_CONSENT_HEADER] = localConsentToken;
    }
    // The local-harness target is NOT resolved here. Its ids and its capability
    // are produced together from one fresh snapshot taken per send, in
    // `prepareSendMessagesRequest` below — this closure is built when the
    // transport is memoized, which is before Allow, before a sign-out and
    // before an expiry, and any of those makes a value captured here a lie by
    // the time it is sent.
    // Only the local-computer consent capability rides the transport, because
    // it is not a credential authFetch knows how to resolve.
    const transportHeaders =
      Object.keys(mergedHeaders).length > 0 ? mergedHeaders : undefined;

    const chatApi = HOSTED_MODE ? "/api/web/chat-v2" : "/api/mcp/chat-v2";

    // Hosted dashboard guests and signed-in users both require a project id.
    // Submit is blocked until hostedProjectId and selected server ids resolve.
    const buildHostedBody = () => {
      if (!hostedProjectId) {
        throw new Error("Hosted chat context is not ready: missing projectId.");
      }
      const isHostedDirectChat = !hostedScenarioId;
      // Prefer ids resolved by the `sendMessage` preflight (ad-hoc/App servers
      // persisted to real Convex ids); consume once. Fall back to the
      // pre-resolved selection for surfaces without a preflight (e.g. scenario).
      const preflight = resolvedHostedServersRef.current;
      resolvedHostedServersRef.current = null;
      if (preflight) {
        sentHostedServersRef.current = {
          ...preflight,
          projectId: hostedProjectId,
          chatSessionId,
        };
      }
      // A scenario's servers come from the scenario, not this selection.
      const directSelection = isHostedDirectChat && !hostedEnvironmentId;
      const selectionUnsaved =
        hostedSelectedServerIds.length !== selectedServers.length;
      // A continuation reuses its send's ids for the same chat and servers.
      const sent = sentHostedServersRef.current;
      const servers =
        preflight ??
        (directSelection &&
        selectionUnsaved &&
        sent?.projectId === hostedProjectId &&
        sent.chatSessionId === chatSessionId &&
        sent.serverNames.length === selectedServers.length &&
        sent.serverNames.every((name, index) => name === selectedServers[index])
          ? sent
          : null);
      if (directSelection && selectionUnsaved && !servers) {
        throw new Error("Save the selected servers before sending this message.");
      }
      const hostedServerBatch = buildResolvedServerBatchRequest({
        projectId: hostedProjectId,
        serverIds: servers?.serverIds ?? hostedSelectedServerIds,
        serverNames: servers?.serverNames ?? selectedServers,
        accessScope: "chat_v2",
        ...(hostedScenarioId ? { scenarioId: hostedScenarioId } : {}),
        ...(hostedScenarioId && Number.isFinite(hostedAccessVersion)
          ? { accessVersion: hostedAccessVersion }
          : {}),
      });
      const {
        serverIds: resolvedServerIds,
        serverNames: resolvedServerNames,
        ...hostedServerBatchPins
      } = hostedServerBatch;
      return {
        ...hostedServerBatchPins,
        selectedServerIds: resolvedServerIds,
        selectedServerNames: resolvedServerNames,
        chatSessionId,
        ...(isHostedDirectChat && pluginWorkspace
          ? {
              pluginWorkspace,
              pluginContextReferences: !deliverWidgetContext
                ? []
                : typeof options.pluginContextReferences === "function"
                  ? options.pluginContextReferences(pluginWorkspace.workspaceId)
                  : options.pluginContextReferences ?? [],
              ...pluginGlobalTurnFields(options.pluginGlobalContext?.(), deliverWidgetContext),
            }
          : {}),
        ...(isHostedDirectChat
          ? { browserScope: "conversation" as const }
          : {}),
        // Handshake: tells the server this bundle can render an elicitation
        // prompt. Catalog hosts already declare the capability, so without
        // this a stale bundle would leave the turn blocked for a full TTL on
        // any server that elicits. The server only registers its callback —
        // and therefore only advertises `elicitation` — when it sees this.
        hostedElicitationVersion: HOSTED_ELICITATION_VERSION,
        hostedHarnessInputVersion: HOSTED_HARNESS_INPUT_VERSION,
        ...(isHostedDirectChat && playgroundFormConsumer
          ? { hostedPlaygroundFormConsumerVersion: HOSTED_PLAYGROUND_FORM_CONSUMER_VERSION }
          : {}),
        // Handshake: tells the server this bundle can render a suspended MRTR
        // (`input_required`) round AND resume it (§12.5). The server only
        // registers the suspending collector — and therefore only takes the
        // durable continuation path — when it sees this, so a stale bundle is
        // never handed a `continuationId` it can do nothing with.
        hostedMrtrVersion: HOSTED_MRTR_VERSION,
        // Handshake: tells the server this bundle can track a task the turn
        // creates. Unlike the two above, a mismatch here is NOT fatal — the
        // server simply skips the bridge. The task already exists on the MCP
        // server, so refusing the turn would fail a call that succeeded.
        hostedTasksVersion: HOSTED_TASKS_VERSION,
        ...(isHostedDirectChat ? { directVisibility } : {}),
        // What this turn executes against. EXACTLY ONE of these two shapes ever
        // ships: `normalizeExecutionTarget` 400s on `hostId` + `executionTarget`
        // rather than picking a winner, because a body with both is a client bug
        // and silently honoring one is how a user ends up watching a turn run
        // against a configuration they didn't choose.
        //
        // Environment target: `environmentOverrides` rides along ONLY when the
        // caller explicitly overrode. `selectedServerIds` above still describes
        // the UI selection during migration, and the server deliberately ignores
        // it for an environment target — override intent is never inferred from
        // it.
        ...(hostedExecutionTarget
          ? {
              executionTarget: hostedExecutionTarget,
              ...(hostedEnvironmentId && hostedEnvironmentOverrides
                ? { environmentOverrides: hostedEnvironmentOverrides }
                : {}),
            }
          : hiddenEnvironmentId
            ? {
                // Hidden environment (a Playground chat's plugins): the
                // composed environment INSTEAD of `hostId`. Its server set is
                // always an explicit override — the chat's own resolved
                // servers plus its plugins' — because an override replaces
                // the environment's set, and the composition stores none.
                executionTarget: {
                  kind: "environment" as const,
                  environmentId: hiddenEnvironmentId,
                },
                environmentOverrides: {
                  serverIds: hiddenEnvironmentServerOverride(
                    resolvedServerIds,
                    hiddenPluginServerIds,
                  ),
                },
                // The project's skills reach this turn as they reach a client
                // turn, alongside the plugins' own.
                includeProjectSkills: true,
                autoContributedPluginServerIds: hiddenPluginServerIds.filter(
                  (id) => !resolvedServerIds.includes(id),
                ),
              }
            : // Host-bound direct preview: forward the saved host id so the server
              // re-resolves the host's authoritative runtime config (harness /
              // computer included). Only on the direct path — scenario sessions own
              // their host via scenarioId and the server ignores hostId when
              // scenarioId is set.
              isHostedDirectChat && hostedHostId
              ? { hostId: hostedHostId }
              : {}),
        ...(hostedScenarioId && hostedScenarioSurface
          ? { surface: hostedScenarioSurface }
          : {}),
      };
    };

    return new DefaultChatTransport({
      api: chatApi,
      fetch: chatFetch,
      body: () => {
        if (stoppedTurnBlockRef.current) throw new Error(stoppedTurnBlockRef.current);
        if (harnessStopBlockedRef.current) throw new Error("Confirm Stop before continuing this conversation.");
        savedClientSendGuard.assertCurrent();
        if (requestChoiceRef.current.kind === "blocked") throw new Error(requestChoiceRef.current.reason);
        // Capture the task scope this turn is SUBMITTED under, next to
        // `buildHostedBody` (which hard-requires the project id): hosted
        // turns scope created tasks by the turn's project, non-hosted turns
        // by the tracker's active scope. Captured here — never read live in
        // the data-part handler, whose closure is recreated on a project
        // switch and would stamp the NEW project on a late part.
        turnTaskScopeRef.current = shouldUseOrgAwareChatApi
          ? (hostedProjectId ?? undefined)
          : getTrackedTaskScope();
        // And the approval value this turn is SENT with, for the same reason.
        // The server declares each tool's `needsApproval` from the value in
        // THIS request; a client that later read the live setting would answer
        // a different question than the one the server answered. Flipping the
        // switch mid-stream then either runs a page tool the server is about
        // to request approval for, or defers one nothing will ever ask about
        // — and that second one stalls the turn.
        turnRequireToolApprovalRef.current = requireToolApprovalRef.current;
        turnAuthorizationRenewal.stop();
        harnessStartupRequestRef.current = crypto.randomUUID();
        setHarnessStartupPhase(null);
        const taskOwnerScope = getOwnedTaskScope();
        const ownerRequestId = taskOwnerRequests.current.capture(
          generateId(),
          taskOwnerScope,
        );
        const widgetModelContext = pendingWidgetModelContextRef.current;
        pendingWidgetModelContextRef.current = undefined;
        const rewind =
          rewindRef.current?.chatSessionId === chatSessionIdRef.current
            ? rewindRef.current.lineage
            : undefined;
        // MCP Events agent tools, for the servers whose catalog says they
        // declare Events right now.
        const eventTools = eventAgentToolsRef.current?.snapshot(
          eventToolServersRef.current,
        );
        return {
          harnessStartupRequestId: harnessStartupRequestRef.current,
          ...(ownerRequestId
            ? {
                hostedTaskOwnerVersion: HOSTED_TASK_OWNER_VERSION,
                hostedTaskOwnerRequestId: ownerRequestId,
                hostedTaskOwnerScope: taskOwnerScope,
              }
            : {}),
          model: selectedModel,
          ...(requestChoice.kind === "picked"
            ? { modelSelection: requestChoice.selection }
            : {}),
          ...(shouldSendClientApiKey ? { apiKey } : {}),
          // Always send the user's slider value. The server's `prepareChatV2`
          // already drops temperature for GPT-5 before the LLM call (its API
          // rejects the field), so what lands here is purely the user's
          // intended config — and ingestion's hostConfig dedupes on it. If we
          // stripped for GPT-5, every GPT-5 direct chat would dedupe to the
          // helper's 0.7 fallback regardless of the slider.
          // An effort and a temperature are mutually exclusive: the routes
          // refuse (or drop) a temperature under an effort, so send only one.
          ...(requestChoice.kind === "inherit"
            ? {}
            : requestEffort
              ? { reasoningEffort: requestEffort }
              : { temperature }),
          systemPrompt,
          ...(!HOSTED_MODE && hasLocalElicitationConsumer
            ? { localPlaygroundMrtrVersion: LOCAL_PLAYGROUND_MRTR_VERSION }
            : {}),
          ...(shouldUseOrgAwareChatApi
            ? buildHostedBody()
            : {
                selectedServers,
                chatSessionId,
                ...(!hostedScenarioId
                  ? { browserScope: "conversation" as const }
                  : {}),
                // `directVisibility` only applies to direct chat. The
                // /mcp/chat-v2 route gates it off when scenarioId is present
                // (owner-preview persists as `sourceType: "scenario"`), but
                // omitting it client-side keeps the body honest about the
                // session kind.
                ...(hostedScenarioId ? {} : { directVisibility }),
                // Host-bound direct preview: forward the saved host id so the
                // server re-resolves harness/computer authoritatively. Direct
                // path only — omitted when a scenario owns the host.
                //
                // NO `executionTarget` here, by design: this body is the
                // standalone turn, which has no project. Environment surfaces
                // always carry a project and use the managed body above; a
                // caller that gets it wrong runs a plain host turn rather than
                // silently claiming to be an environment run.
                ...(!hostedScenarioId && !hostedExecutionTarget && hostedHostId
                  ? { hostId: hostedHostId }
                  : {}),
                // Pass projectId for BYOK direct-chat history persistence
                ...(hostedProjectId ? { projectId: hostedProjectId } : {}),
                // Convex server Ids parallel to `selectedServers`. Only sent
                // when every name resolved to an Id — a partial mapping would
                // hash to a different hostConfig than intended. Without this,
                // the MCP route can't safely emit `hostConfig` because local
                // server *names* aren't valid Convex Ids and the backend
                // validator would reject the whole ingest call.
                ...(hostedSelectedServerIds.length === selectedServers.length
                  ? { selectedServerIds: hostedSelectedServerIds }
                  : {}),
                // Phase F: owner-preview / local scenario sessions persist as
                // `sourceType: "scenario"`. Without forwarding the resolved
                // scenario identity here, /mcp/chat-v2 derives sourceType
                // from absent fields and the chat is filed as a direct chat
                // instead of a scenario session.
                ...(hostedScenarioId ? { scenarioId: hostedScenarioId } : {}),
                ...(hostedScenarioId && Number.isFinite(hostedAccessVersion)
                  ? { accessVersion: hostedAccessVersion }
                  : {}),
                ...(hostedScenarioId && hostedScenarioSurface
                  ? { surface: hostedScenarioSurface }
                  : {}),
              }),
          // Local builds only, for both bodies. "This machine": run this host's
          // bash on the local computer engine; the consent capability rides the
          // header above, and the server ignores this without it. Absent ⇒ the
          // legacy cloud-family resolution.
          ...(!HOSTED_MODE
            ? {
                ...(personalBrowserEngine && !hostedScenarioId
                  ? {
                      browserEngine: sendLocalBrowser ? "local" : "cloud",
                    }
                  : {}),
                ...(sendLocalEngine ? { computerEngine: "local" } : {}),
                ...(selectedModel.provider === "ollama"
                  ? { ollamaBaseUrl: getOllamaBaseUrl() }
                  : {}),
                ...(selectedModel.provider === "azure"
                  ? { azureBaseUrl: getAzureBaseUrl() }
                  : {}),
              }
            : {}),
          requireToolApproval: requireToolApprovalRef.current,
          respectToolVisibility: respectToolVisibilityRef.current,
          runUnloadedToolCalls: runUnloadedToolCallsRef.current ?? resumedRunUnloadedToolCallsRef.current,
          ...(modelVisibleMcpToolResultsRef.current !== undefined
            ? {
                modelVisibleMcpToolResults:
                  modelVisibleMcpToolResultsRef.current,
              }
            : {}),
          ...(mcpToolResultImageRenderingRef.current !== undefined
            ? {
                mcpToolResultImageRendering:
                  mcpToolResultImageRenderingRef.current,
              }
            : {}),
          // Only send when the user explicitly set the host-level toggle.
          // Omitting the field tells the backend orchestrator to use its
          // auto policy (currently: off for hosted unless the env override
          // is set). Backend hashes undefined / true / false distinctly so
          // round-trips preserve the user's choice.
          ...(progressiveToolDiscoveryRef.current !== undefined
            ? { progressiveToolDiscovery: progressiveToolDiscoveryRef.current }
            : {}),
          // Phase 3: forward the chat tab's resolved host style so
          // direct chat traces persist with a real `claude`/`chatgpt`
          // hostStyle (no more legacy `'direct'`). Omitted body falls
          // back to the backend default of `'claude'`.
          ...(hostStyle ? { hostStyle } : {}),
          ...(shouldSendClientApiKey && customProviders.length > 0
            ? { customProviders }
            : {}),
          ...(resumedVersionRef.current?.sessionId ===
            chatSessionIdRef.current &&
          resumedVersionRef.current.version !== null
            ? { expectedVersion: resumedVersionRef.current.version }
            : {}),
          ...(rewind ? { rewind } : {}),
          ...(comparePaneRef.current ? { comparePane: true } : {}),
          ...(multiModelColumnRef.current
            ? { multiModel: multiModelColumnRef.current }
            : {}),
          // Preserve []: it explicitly disables the client's built-in tools.
          ...(builtInToolIdsRef.current !== undefined
            ? { builtInToolIds: builtInToolIdsRef.current }
            : {}),
          // SEP-1865 App-Provided Tools snapshot. Drained fresh at POST time
          // (no memoization) so any iframe that mounted between the previous
          // turn and this send contributes its tools. The registry caps size;
          // the server defends the boundary again in `validateAppToolEntries`.
          appTools: appToolsRegistryRef.current
            .getState()
            .snapshotForChatBody(appSessionScopeIdRef.current),
          // WebMCP page tools, when the caller opted this turn into the tools
          // of an open inspector session. Drained fresh at POST time for the
          // same reason as `appTools`: the page may have registered or dropped
          // tools since the last turn. `setAdvertisedPageTools` records what
          // this turn advertised so an alias in the response resolves back to
          // the tool it stood for.
          ...(usePageToolsRef.current
            ? { pageTools: snapshotPageToolsForTurn() }
            : {}),
          ...(eventTools ? { eventTools } : {}),
          ...(turnEventAtTurnRef.current?.chatSessionId ===
          chatSessionIdRef.current
            ? { eventAtTurn: turnEventAtTurnRef.current.event }
            : {}),
          ...(turnAppMessageRef.current?.chatSessionId ===
          chatSessionIdRef.current
            ? { appMessageAtTurn: turnAppMessageRef.current.app }
            : {}),
          // MCPJam UI tools are agent-surface-only; the only uiTools sender
          // is agent-chat-instances.ts (/api/web/mcpjam-agent).
          ...(deliverWidgetContext && widgetModelContext && widgetModelContext.length > 0
            ? { widgetModelContext }
            : {}),
        };
      },
      headers: transportHeaders,
      // Validate after asynchronous headers resolve, preserving SDK fields and
      // obtaining local consent from the live resolver at the request boundary.
      ...(localHarnessRequested || options.savedClientConfig
        ? {
            prepareSendMessagesRequest: (request: ChatSendRequestOptions<UIMessage>) => {
              savedClientSendGuard.assertCurrent();
              return localHarnessRequested
                ? prepareLocalHarnessSendRequest(request, localHarnessExecution?.resolveSendTarget() ?? null)
                : { body: withSdkSendFields(request), headers: normalizeSendHeaders(request.headers) };
            },
          }
        : {}),
    });
  }, [
    appSessionScopeIdRef,
    savedClientSendGuard,
    stoppedTurnBlockRef,
    options.savedClientConfig,
    selectedModel,
    requestChoice,
    requestEffort,
    getToken,
    getCustomProviderByName,
    customProviders,
    selectedModelUsesOrgRuntime,
    localHarnessRequested,
    localHarnessExecution,
    hostedRequiresWebChatApi,
    shouldUseOrgAwareChatApi,
    temperature,
    reasoningEffort,
    systemPrompt,
    selectedServers,
    directVisibility,
    playgroundFormConsumer,
    hostedProjectId,
    pluginWorkspace?.workspaceId,
    pluginWorkspace?.version,
    options.pluginContextReferences,
    options.pluginGlobalContext,
    deliverWidgetContext,
    chatSessionId,
    hostedSelectedServerIds,
    hostedScenarioId,
    hostedHostId,
    hostedExecutionTarget,
    hostedEnvironmentId,
    hostedEnvironmentOverrides,
    hiddenEnvironmentId,
    hiddenPluginServerIds,
    hostedAccessVersion,
    hostedScenarioSurface,
    getOllamaBaseUrl,
    getAzureBaseUrl,
    hostStyle,
    chatFetch,
    hasLocalElicitationConsumer,
    // Local computer engine: rebuild the transport when the resolved engine or
    // consent token changes, so the header/body reflect a grant or toggle on
    // the very next turn.
    resolvedLocalEngine,
    localConsentToken,
    localBrowserRequested,
    browserConsentToken,
    personalBrowserEngine,
    // requireToolApproval read from ref at request time
  ]);
  // `@ai-sdk/react` only recreates its internal Chat when the chat id changes.
  // Keep one stable transport object so server-selection changes affect the
  // next request without forcing a new thread.
  const latestTransportRef = useRef<ChatTransport<UIMessage>>(transport);
  latestTransportRef.current = transport;
  const requestLocationRef = useRef(options.requestLocation);
  requestLocationRef.current = options.requestLocation;
  const proxyTransport = useMemo<ChatTransport<UIMessage>>(
    () =>
      withWebMcpTraffic(
        orgPolicyChatTransport(
          () => latestTransportRef.current,
          () => orgPolicySendRef.current,
        ),
        startChatRequest,
        () => requestLocationRef.current,
      ),
    [],
  );

  // Held until the entire userless resume request settles. AI SDK evaluates
  // `sendAutomaticallyWhen` before `sendMessage` resolves, so this fence
  // prevents the generic tool-output rule from recursively submitting the
  // same one-shot continuation descriptor.
  const scopeStepUpResumeInFlightRef = useRef(false);
  const [signInReplayTick, setSignInReplayTick] = useState(0);

  const decideChatAutoResume = (messages: UIMessage[]): {
    resume: boolean;
    heldBack?: AutoResumeStopReason;
  } => {
    const options = { messages: withoutForwardingGateParts(messages) };
    if (
      stoppedTurnBlockRef.current ||
      harnessStopBlockedRef.current ||
      lastStepHasPendingApproval(options)
    ) {
      return { resume: false };
    }
    if (
      shouldAutoSendCompletedClientToolCalls(
        options,
        scopeStepUpResumeInFlightRef.current,
      )
    ) {
      const lastFinish = lastFinishRef.current;
      const reason = autoResumeStopReason({
        ...options,
        finishReason:
          lastFinish?.chatSessionId === chatSessionIdRef.current
            ? lastFinish.finishReason
            : undefined,
        maxSteps: DEFAULT_TURN_MAX_STEPS,
      });
      return reason ? { resume: false, heldBack: reason } : { resume: true };
    }
    return {
      resume: lastAssistantMessageIsCompleteWithApprovalResponses(options),
    };
  };

  // useChat hook
  const {
    messages,
    sendMessage: baseSendMessage,
    stop,
    clearError,
    status,
    error,
    setMessages: baseSetMessages,
    addToolApprovalResponse: sdkAddToolApprovalResponse,
    addToolOutput,
  } = useChat({
    id: chatSessionId,
    // Seed the new SDK store before its first render. An empty intermediate
    // transcript unmounts the App's anchor even when its lifetime is retained.
    messages:
      pendingSessionHydrationRef.current?.sessionId === chatSessionId &&
      pendingSessionHydrationRef.current.appSessionScopeId !== undefined
        ? pendingSessionHydrationRef.current.messages
        : undefined,
    // Buffered stream chunks can otherwise publish enough synchronous store
    // updates to exhaust React's update-depth limit before it drains effects.
    experimental_throttle: 50,
    transport: proxyTransport,
    onData: handleStreamDataPart,
    onError: (error) => {
      turnAuthorizationRenewal.stop();
      disposeLocalElicitationOwners(chatSessionId);
      mrtrResumeOutcomes.fail(error);
      inlineFormOutcomes.fail(error);
      handleChatError(error);
    },
    // Records whether the turn was aborted, for `consumeTurnAborted`. Runs in
    // the SDK's `finally` — after `setStatus({ status: "ready" })` but before
    // React renders that status — so a post-stream effect reading it on the
    // ready transition sees the final request's answer. Client-tool continuations
    // can start before that effect; receipts advance the cursor in onData.
    onFinish: ({ isAbort, isError, isDisconnect, message, finishReason }) => {
      turnAuthorizationRenewal.stop();
      turnAbortedRef.current = isAbort;
      mrtrResumeOutcomes.finish(isAbort);
      inlineFormOutcomes.finish(isAbort, message);
      disposeLocalElicitationOwners(chatSessionId);
      lastFinishRef.current = {
        chatSessionId: chatSessionIdRef.current,
        finishReason,
        interrupted: isAbort || isError || isDisconnect,
      };
      baseSetMessages((current) =>
        timestampMessageById(current, message.id, Date.now()),
      );
    },
    // SEP-1865 App-Provided Tools: AI SDK v6 IGNORES the return value of
    // `onToolCall`. Tool results must be supplied imperatively via
    // `addToolOutput(...)`. Server-tool calls bypass this handler (they
    // resolve via the server's `execute` function); client-fulfilled app and
    // page aliases land here.
    onToolCall: async ({ toolCall }) => {
      const toolName = (toolCall as { toolName: string }).toolName;

      // WebMCP page tools: the model asked for a tool a real web page
      // registered, and the browser session that owns that page lives in this
      // app. Claim it synchronously — the AI SDK delivers
      // tool-input-available before tool-approval-request, so a claim is the
      // only way to hold the call until the user's decision arrives.
      const pageToolCallId = (toolCall as { toolCallId: string }).toolCallId;
      const pageToolInput = (toolCall as { input: unknown }).input;
      if (
        deferPageToolCallForApproval({
          toolName,
          toolCallId: pageToolCallId,
          input: pageToolInput,
        })
      ) {
        // AND RUN IT, when nothing is going to ask. The server emits an
        // approval request only when the tool it built declared one, so with
        // the switch off there is no pill coming and a call left deferred
        // waits for a decision nobody will make — the turn stalls on a tool
        // that was never gated in the first place.
        //
        // The SAME predicate the server built the tool from, AND the same
        // value: `turnRequireToolApprovalRef` is what this turn was sent with,
        // not what the switch says now. A client that guessed differently
        // either strands the turn or runs something the user was meant to see
        // first, and flipping the switch mid-stream is enough to cause it.
        if (!pageToolCallNeedsApproval(turnRequireToolApprovalRef.current)) {
          void fulfillApprovedPageToolCall({
            toolCallId: pageToolCallId,
            alias: toolName,
            input: pageToolInput,
            addToolOutput,
          });
        }
        return;
      }

      // MCP Events agent tools: exact names, run by the Playground's events
      // runtime. A turn always gets an output, or the stream would wait.
      if (isEventAgentToolName(toolName)) {
        // A call that changes a watch waits for the approval pill when the
        // user turned on Require tool approval: the same predicate and the
        // same per-turn value the server built the tool from. The approval
        // response handler runs it.
        if (
          eventToolCallNeedsApproval(
            toolName,
            turnRequireToolApprovalRef.current,
          )
        ) {
          return;
        }
        const executor = eventAgentToolsRef.current;
        const output = executor
          ? await executor.execute(
              toolName,
              pageToolCallId,
              pageToolInput,
              eventToolServersRef.current,
            )
          : {
              content: [{ type: "text" as const, text: "MCP Events aren't available in this chat. Open the Events pane to use them." }],
              isError: true,
            };
        addToolOutput({
          tool: toolName,
          toolCallId: pageToolCallId,
          output,
        } as Parameters<typeof addToolOutput>[0]);
        return;
      }

      const entry = appToolsRegistryRef.current
        .getState()
        .resolve(toolName, appSessionScopeIdRef.current);
      if (!entry) {
        // Two cases:
        //   - server tool name: not an app alias, let the server's
        //     execute path handle it (return without touching state).
        //   - app alias with no live bridge: snapshot shipped this
        //     alias, then the iframe was torn down before the model's
        //     tool-call landed. Per SEP-1865 "Calling a tool from a
        //     closed app MUST return an error" — we must resolve the
        //     call here or the server loop pauses forever waiting for a
        //     client-fulfilled result that never comes.
        if (!APP_TOOL_ALIAS_REGEX.test(toolName)) return;
        addToolOutput({
          tool: toolName,
          toolCallId: (toolCall as { toolCallId: string }).toolCallId,
          output: {
            content: [
              {
                type: "text",
                text: "App is no longer available — the widget was closed before the tool call landed.",
              },
            ],
            isError: true,
          },
        } as Parameters<typeof addToolOutput>[0]);
        return;
      }
      const tc = toolCall as {
        toolName: string;
        toolCallId: string;
        input: unknown;
      };
      // Scroll the target iframe into view BEFORE dispatching so the user
      // can see the visual mutation the app makes in response. Skip when
      // the tab is backgrounded (scrollIntoView is wasted) or when the
      // iframe is already comfortably in viewport (avoid jitter on every
      // tool call in an already-focused chat). Best-effort: any failure
      // here must not block dispatch.
      //
      // Two non-obvious bits:
      // - `block: "start"` (not "nearest"). For iframes taller than the
      //   viewport, "nearest" treats a sliver of the bottom edge as "near
      //   enough" and refuses to scroll. "start" anchors the iframe top
      //   to the viewport top so the just-mutated content actually
      //   becomes prominent.
      // - `requestAnimationFrame` defers the scroll one paint so it
      //   runs AFTER the chat thread's auto-scroll-to-latest effect
      //   commits on the new tool-call row. Without the rAF, chat's
      //   auto-scroll fires last and silently overrides ours.
      try {
        if (!document.hidden) {
          const iframe = entry.instance.getIframeElement?.();
          if (iframe) {
            const rect = iframe.getBoundingClientRect();
            const viewportHeight =
              window.innerHeight || document.documentElement.clientHeight;
            const fullyInView =
              rect.top >= 0 && rect.bottom <= viewportHeight && rect.height > 0;
            if (!fullyInView) {
              requestAnimationFrame(() => {
                iframe.scrollIntoView({
                  behavior: "smooth",
                  block: "start",
                });
              });
            }
          }
        }
      } catch {
        // Non-fatal; proceed to dispatch.
      }
      // SEP-1865 in-flight teardown cancellation: register an
      // AbortController against this bridge's pending set BEFORE awaiting
      // `bridge.callTool`. If the iframe is torn down mid-await,
      // `unregisterInstance` aborts the controller and the race rejects,
      // letting the catch branch resolve the tool call with `isError`.
      // Without this, a server stream paused on this tool call would hang
      // forever waiting for a client-fulfilled result.
      const controller = new AbortController();
      const registry = appToolsRegistryRef.current.getState();
      registry.registerPendingCall(entry.instance.bridgeId, controller);
      const invocationSessionId = chatSessionIdRef.current;
      try {
        const raw = await dispatchAppToolCall(
          entry,
          tc.input && typeof tc.input === "object"
            ? (tc.input as Record<string, unknown>)
            : {},
          { signal: controller.signal }
        );
        const sanitized = scrubAppToolResultForModel(raw);
        recordAppToolInvocation(
          {
            chatSessionId: invocationSessionId,
            appSessionScopeId: entry.instance.chatSessionId,
            alias: tc.toolName,
            rawName: entry.rawName,
            appName: entry.instance.appName,
            serverId: entry.instance.serverId,
            parentToolCallId: entry.instance.parentToolCallId,
            bridgeId: entry.instance.bridgeId,
            input: tc.input,
            raw,
          },
          useTrafficLogStore.getState().addLog,
        );
        addToolOutput({
          tool: tc.toolName,
          toolCallId: tc.toolCallId,
          output: sanitized,
        } as Parameters<typeof addToolOutput>[0]);
      } catch (err) {
        addToolOutput({
          tool: tc.toolName,
          toolCallId: tc.toolCallId,
          output: {
            content: [
              {
                type: "text",
                text: `App tool failed: ${
                  err instanceof Error ? err.message : String(err)
                }`,
              },
            ],
            isError: true,
          },
        } as Parameters<typeof addToolOutput>[0]);
      } finally {
        registry.unregisterPendingCall(entry.instance.bridgeId, controller);
      }
    },
    // Resume only browser-fulfilled app/UI calls. Server-executed MCP calls
    // already have their result in this response; posting them again would
    // create a redundant turn and can reuse a one-shot scope continuation.
    // Preserve main's BUG-4 guard: a pending approval must never be answered
    // by an automatic follow-up. Bounded like the agent surface: never past a
    // cut-off reply or a spent step budget, or a turn the server can no
    // longer serve is re-posted indefinitely (`autoResumeStopReason`).
    sendAutomaticallyWhen: ({ messages }) => {
      const decision = decideChatAutoResume(messages);
      autoResumeHeldBackRef.current =
        decision.heldBack && chatSessionIdRef.current
          ? { chatSessionId: chatSessionIdRef.current, reason: decision.heldBack }
          : null;
      return decision.resume;
    },
  });
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  // UI/page tools are client-fulfilled. Their approval response must be
  // routed through the shared defer/fulfill handler; a raw AI SDK approval
  // response would leave a no-execute page tool without a result.
  const addToolApprovalResponse = useMemo(() => {
    // The SDK call the handler makes, so the wrapper can wait on it.
    let applied: Promise<void> | undefined;
    const respond = createUiAwareApprovalResponseHandler({
      getMessages: () => messagesRef.current,
      addToolApprovalResponse: (approval) => {
        applied = Promise.resolve(sdkAddToolApprovalResponse(approval));
      },
      addToolOutput,
    });
    return async (response: Parameters<typeof respond>[0]): Promise<boolean> => {
      if (stoppedTurnBlockRef.current) { toast.error(stoppedTurnBlockRef.current); return false; }
      if (isForwardingApprovalId(response.id)) {
        const result = await authFetch("/api/web/harness-forwarding/approval", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: response.id, approved: response.approved }) });
        if (!result.ok) { toast.error("This approval is no longer available. Try the turn again."); return false; }
        const acknowledged: unknown = await result.json();
        if (!acknowledged || typeof acknowledged !== "object" || !("ok" in acknowledged) || acknowledged.ok !== true) { toast.error("The approval could not be confirmed. Try again."); return false; }
        await sdkAddToolApprovalResponse(response);
        return true;
      }
      const selection = restoredApprovalSelectionRef.current;
      if (reasoningEffortHarness && isHostedTransport && hostedEnsureServerIds &&
          selection?.sessionId === chatSessionIdRef.current) {
        try {
          resolvedHostedServersRef.current = await prepareRestoredHarnessApproval({
            selection,
            targetKey: hostedTargetKeyRef.current,
            currentSessionId: () => chatSessionIdRef.current,
            currentTargetKey: () => hostedTargetKeyRef.current,
            resolve: hostedEnsureServerIds,
          });
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "Could not prepare the saved servers for this approval. Try approving again.");
          return false;
        }
      }
      // MCP Events agent tools are client-fulfilled: approving runs the call
      // here and supplies its output; denying lets the server settle it.
      const located = findPartByApprovalId(messagesRef.current, response.id);
      if (located && isEventAgentToolName(located.toolName)) {
        if (!response.approved) {
          await sdkAddToolApprovalResponse(response);
          return true;
        }
        const executor = eventAgentToolsRef.current;
        const output = executor
          ? await executor.execute(
              located.toolName,
              located.toolCallId,
              located.input,
              eventToolServersRef.current,
            )
          : {
              content: [{ type: "text" as const, text: "MCP Events aren't available in this chat. Open the Events pane to use them." }],
              isError: true,
            };
        addToolOutput({
          tool: located.toolName,
          toolCallId: located.toolCallId,
          output,
        } as Parameters<typeof addToolOutput>[0]);
        return true;
      }
      // Only a call still waiting on this approval takes it; the SDK settles
      // quietly for an id it no longer has, which would record a decision
      // nothing applied.
      if (located?.state !== "approval-requested") return false;
      applied = undefined;
      // An approved UI or page tool runs here and says whether it took the
      // call; anything else goes to the SDK.
      const fulfilled = respond(response);
      const sent = applied as Promise<void> | undefined;
      try {
        if (fulfilled && !(await fulfilled)) return false;
        await sent;
      } catch {
        toast.error("The approval couldn't be applied. Try again.");
        return false;
      }
      return true;
    };
  }, [sdkAddToolApprovalResponse, addToolOutput, reasoningEffortHarness, isHostedTransport, hostedEnsureServerIds, stoppedTurnBlockRef]);

  useEffect(() => {
    if (
      (status !== "ready" && status !== "error") ||
      scopeStepUpResumeInFlightRef.current
    )
      return;
    for (const [id, result] of completedRecoveryRef.current) {
      // A cancel sent with a message waits for that request to finish.
      if (result.settled === false) continue;
      completedRecoveryRef.current.delete(id);
      if (result.pending.chatSessionId !== chatSessionIdRef.current) continue;
      if (
        finishedRecoveryRef.current.has(id) ||
        hasChatToolResult(messages, result.pending.event.toolCallId)
      ) {
        if (!result.cancelled)
          clearChatAuthRecoveryFailure(result.pending.event.toolCallId);
        clearPendingChatScopeStepUp(id);
      } else {
        recordChatAuthRecoveryFailure(
          result.cancelled ? "cancel_failed" : "resume_incomplete",
          pendingRecoveryContext(result.pending),
        );
        if (result.cancelled) clearPendingChatScopeStepUp(id);
        else
          markPendingChatScopeStepUpCancelled(
            result.pending.serverName,
            CHAT_AUTH_RECOVERY_MESSAGE,
            id,
          );
      }
    }
  }, [messages, status, signInReplayTick]);

  useEffect(() => {
    const sessionId = chatSessionIdRef.current;
    if (
      !sessionId ||
      options.authRecoveryPaused || stoppedTurnSendBlock ||
      scopeStepUpResumeInFlightRef.current
    )
      return;
    const pending = listPendingChatScopeStepUps({
      chatSessionId: sessionId,
      projectId: hostedProjectId,
      phases: ["ready", "cancelled"],
    })[0];
    if (
      !pending ||
      (pending.phase !== "ready" && pending.phase !== "cancelled") ||
      pending.chatSessionId !== sessionId ||
      !hasChatToolCall(messagesRef.current, pending.event.toolCallId) ||
      (status !== "ready" && status !== "error")
    ) {
      return;
    }
    if (pending.phase === "ready") {
      if (pending.event.expiresAt <= Date.now()) {
        recordChatAuthRecoveryFailure("expired", {
          ...pendingRecoveryContext(pending),
          recoveryResult: "resume_refused",
        });
        markPendingChatScopeStepUpCancelled(
          pending.serverName,
          CHAT_AUTH_RECOVERY_MESSAGE,
          pending.event.continuationId,
        );
        return;
      }
      const server = resolveScopeStepUpServer(appState, {
        serverId: pending.event.serverId,
        serverName: pending.event.serverName,
        projectId: hostedProjectId,
      });
      if (!server || server.connectionStatus !== "connected") {
        const timeout = window.setTimeout(() => {
          recordChatAuthRecoveryFailure("server_missing", {
            ...pendingRecoveryContext(pending),
            recoveryResult: "connection_not_ready",
          });
          markPendingChatScopeStepUpCancelled(
            pending.serverName,
            CHAT_AUTH_RECOVERY_MESSAGE,
            pending.event.continuationId,
          );
        }, 30_000);
        return () => window.clearTimeout(timeout);
      }
    }
    // Local connections rebuild after a redirect. Do not consume the one
    // resume attempt while its original server is still reconnecting.
    if (
      pending.phase === "ready" &&
      !HOSTED_MODE &&
      appState &&
      appState.servers[pending.serverName]?.connectionStatus !== "connected"
    )
      return;
    // Set before the storage notification can schedule another render.
    scopeStepUpResumeInFlightRef.current = true;
    const claimed =
      pending.phase === "ready"
        ? claimPendingChatScopeStepUp(sessionId, pending.event.continuationId)
        : claimCancelledChatScopeStepUp(
            sessionId,
            pending.event.continuationId,
          );
    if (!claimed) {
      scopeStepUpResumeInFlightRef.current = false;
      return;
    }
    const wasCancelled = pending.phase === "cancelled";
    traceChatAuthRecovery(
      wasCancelled ? "cancel" : "resume",
      pendingRecoveryContext(claimed),
    );

    void baseSendMessage(undefined, {
      body: {
        ...(wasCancelled
          ? {
              scopeStepUpCancel: {
                continuationId: claimed.event.continuationId,
                toolCallId: claimed.event.toolCallId,
              },
            }
          : {
              scopeStepUpResume: {
                continuationId: claimed.event.continuationId,
                toolCallId: claimed.event.toolCallId,
                ...(claimed.event.kind === "auth_required"
                  ? { serverId: claimed.event.serverId }
                  : {}),
              },
            }),
      },
    })
      .then(() => {
        completedRecoveryRef.current.set(claimed.event.continuationId, {
          pending: claimed,
          cancelled: wasCancelled,
        });
      })
      .catch(() => {
        recordChatAuthRecoveryFailure(
          wasCancelled ? "cancel_failed" : "resume_failed",
          pendingRecoveryContext(claimed),
        );
        if (wasCancelled)
          clearPendingChatScopeStepUp(claimed.event.continuationId);
        else
          markPendingChatScopeStepUpCancelled(
            claimed.serverName,
            CHAT_AUTH_RECOVERY_MESSAGE,
            claimed.event.continuationId,
          );
        toast.error(
          wasCancelled
            ? "Authorization was cancelled, but the suspended tool call could not be updated."
            : "The authorized tool call could not be resumed safely. Check whether it ran before retrying manually.",
        );
      })
      .finally(() => {
        scopeStepUpResumeInFlightRef.current = false;
        setSignInReplayTick((tick) => tick + 1);
      });
  }, [
    appState,
    baseSendMessage,
    hostedProjectId,
    messages,
    status,
    signInReplayTick,
    pendingRecoveryRevision,
    options.authRecoveryPaused,
    stoppedTurnSendBlock,
  ]);

  // Back/reload must restore waiting cards, and expiry must not depend on a callback.
  useEffect(() => {
    const check = () => {
      const sessionId = chatSessionIdRef.current;
      for (const pending of listPendingChatScopeStepUps({
        chatSessionId: sessionId,
        projectId: hostedProjectId,
        phases: ["awaiting_click", "awaiting_oauth", "ready"],
      })) {
        if (!hasChatToolCall(messagesRef.current, pending.event.toolCallId))
          continue;
        if (pending.event.expiresAt <= Date.now()) {
          clearChatAuthChallengeCard(pending.event.toolCallId);
          recordChatAuthRecoveryFailure(
            "expired",
            {
              ...pendingRecoveryContext(pending),
              recoveryResult: "waiting_expired",
            },
            { report: false },
          );
          markPendingChatScopeStepUpCancelled(
            pending.serverName,
            CHAT_AUTH_RECOVERY_MESSAGE,
            pending.event.continuationId,
          );
        } else if (
          pending.phase !== "ready" &&
          isPendingChatAuthRequired(pending) &&
          !presentedSignInCardsRef.current.has(pending.event.toolCallId)
        ) {
          presentChatAuthRequiredEvent(pending.event);
        }
      }
    };
    check();
    const timer = window.setInterval(check, 1000);
    window.addEventListener("pageshow", check);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("focus", check);
    };
  }, [presentChatAuthRequiredEvent, pendingRecoveryRevision, hostedProjectId]);

  // A redirect/reload interrupted a claimed request: never replay it a second time.
  useEffect(() => {
    if (status !== "ready" || scopeStepUpResumeInFlightRef.current) return;
    for (const pending of listPendingChatScopeStepUps({
      chatSessionId: chatSessionIdRef.current,
      projectId: hostedProjectId,
      phases: ["resuming", "cancelling"],
    })) {
      if (completedRecoveryRef.current.has(pending.event.continuationId))
        continue;
      if (
        finishedRecoveryRef.current.has(pending.event.continuationId) ||
        hasChatToolResult(messages, pending.event.toolCallId)
      )
        clearPendingChatScopeStepUp(pending.event.continuationId);
      else if (hasChatToolCall(messages, pending.event.toolCallId)) {
        if (
          pending.phase === "resuming" &&
          pending.resumeAttempted === undefined
        ) {
          // Older builds used resuming for both retry and cancellation. It is
          // unsafe to guess which request already ran before the reload.
          recordChatAuthRecoveryFailure("resume_interrupted", {
            ...pendingRecoveryContext(pending),
            recoveryResult: "ambiguous_legacy_attempt",
          });
          clearPendingChatScopeStepUp(pending.event.continuationId);
        } else if (pending.phase === "cancelling" || pending.cancelAttempted) {
          recordChatAuthRecoveryFailure(
            "cancel_failed",
            pendingRecoveryContext(pending),
          );
          clearPendingChatScopeStepUp(pending.event.continuationId);
        } else {
          recordChatAuthRecoveryFailure(
            "resume_interrupted",
            pendingRecoveryContext(pending),
          );
          markPendingChatScopeStepUpCancelled(
            pending.serverName,
            CHAT_AUTH_RECOVERY_MESSAGE,
            pending.event.continuationId,
          );
        }
      }
    }
  }, [messages, status, pendingRecoveryRevision, hostedProjectId]);

  // The separate click record can identify a lost entry. Cancel only that call;
  // a local error remains visible even if the server cannot settle it.
  useEffect(() => {
    if (status !== "ready" || scopeStepUpResumeInFlightRef.current) return;
    const failure = recoveryFailures.find(
      (item) =>
        item.chatSessionId === chatSessionIdRef.current &&
        item.continuationId &&
        item.toolCallId &&
        item.reason === "missing_pending" &&
        item.recoveryResult !== "rebuilding_from_card" &&
        !attemptedFailureCancellationRef.current.has(item.continuationId) &&
        hasChatToolCall(messages, item.toolCallId) &&
        !hasChatToolResult(messages, item.toolCallId) &&
        !readPendingChatScopeStepUp({ continuationId: item.continuationId }),
    );
    if (!failure?.continuationId || !failure.toolCallId) return;
    attemptedFailureCancellationRef.current.add(failure.continuationId);
    if (!claimMissingCallCancellation(failure.continuationId)) return;
    scopeStepUpResumeInFlightRef.current = true;
    void baseSendMessage(undefined, {
      body: {
        scopeStepUpCancel: {
          continuationId: failure.continuationId,
          toolCallId: failure.toolCallId,
        },
      },
    })
      .catch(() => {
        recordChatAuthRecoveryFailure("cancel_failed", failure);
      })
      .finally(() => {
        clearPendingChatScopeStepUp(failure.continuationId!);
        scopeStepUpResumeInFlightRef.current = false;
        setSignInReplayTick((tick) => tick + 1);
      });
  }, [recoveryFailures, messages, status, baseSendMessage, signInReplayTick]);

  /**
   * Resume a suspended hosted MRTR operation (§12.5) by re-driving a chat turn
   * that carries the `mrtrResume` descriptor. The server claims the durable
   * continuation, drives one retry leg, splices the real tool result into the
   * suspended tool-call, and resumes the agent loop — a further round arrives
   * as another `data-mrtr-input-required` part on that same turn.
   *
   * This is deliberately NOT the direct `/api/web/mrtr/resume` route: that one
   * drives the leg in isolation and has nowhere to put the result, so a chat
   * resumed through it would complete server-side while the transcript kept an
   * unresolved tool-call forever.
   */
  const submitMrtrResume = useCallback(
    async (
      round: HostedMrtrRound,
      responses: Record<string, MrtrElicitationResponse>,
    ) => {
      // Refused before anything is sent, as `sendMessage` refuses, so no
      // answer is recorded for a resume the transport would turn away. A
      // throw keeps the round and its answers for a retry once a model is
      // allowed.
      const refuseIfPolicyBlocks = () => {
        const orgPolicy = orgPolicySendRef.current;
        if (!orgPolicy.blocked) return;
        const refusal = orgPolicySendRefusal(orgPolicy.model, orgPolicy.pending, orgPolicy.requireOrgKeys);
        toast.error(refusal);
        throw new Error(refusal);
      };
      refuseIfPolicyBlocks();
      const toolCallId =
        round.pluginModelOperation?.toolCallId ??
        findSuspendedReadToolCallId(messagesRef.current, round) ??
        findUnresolvedMrtrToolCallId(
          messagesRef.current,
          round.operationLabel,
          round.toolCallId,
        );
      if (!toolCallId) {
        // Nothing to splice the driven result into (history was reset/forked
        // under the dialog). Withdraw rather than send a resume the server
        // would consume against a tool-call that no longer exists.
        void cancelHostedMrtrContinuation({
          continuationId: round.continuationId,
          reason: "no unresolved tool call to resume",
        }).catch(() => {});
        toast.error(
          "This chat no longer has the tool call that needed input, so the operation was cancelled.",
        );
        return false;
      }
      // Fire the turn without awaiting the whole stream: the round is answered
      // the moment the request is dispatched, and holding the dialog's
      // `responding` flag for the turn's lifetime would freeze the NEXT round's
      // dialog behind a spinner. Stream failures surface through `onError`;
      // an owned answer's outcome waits for the turn through `applied`.
      if (round.pluginModelOperation) {
        let answer = ownedMrtrAnswers.current.get(round.key);
        if (!answer) { answer = createPrivateFormAnswer({ kind: "mrtr", id: round.continuationId, round: round.round }); ownedMrtrAnswers.current.set(round.key, answer); }
        {
          const responsesBlobId = await answer.prepare(responses);
          // The policy can change while the answer uploads.
          refuseIfPolicyBlocks();
          const body = buildOwnedMrtrChatResumeBody({
            operation: round.pluginModelOperation,
            serverId: round.serverId,
            continuationId: round.continuationId,
            round: round.round,
            responsesBlobId,
          });
          return {
            applied: mrtrResumeOutcomes.track(
              round.pluginModelOperation.toolCallId,
              () => baseSendMessage(undefined, { body }),
            ),
          };
        }
      }
      void baseSendMessage(undefined, {
        body: buildMrtrChatResumeBody({
          toolCallId,
          serverId: round.serverId,
          connectionId: round.connectionId,
          continuationId: round.continuationId,
          round: round.round,
          responses,
        }),
      }).catch((error) => {
        console.warn("[hosted-mrtr] resume turn failed", error);
      });
      return {};
    },
    [baseSendMessage, mrtrResumeOutcomes],
  );
  mrtrResumeSenderRef.current = submitMrtrResume;
  onMrtrRoundAnsweredRef.current = options.onMrtrRoundAnswered;

  // SEP-2350: hold chat-triggered scope step-ups for the duration of the turn.
  //
  // The redirect that re-authorization performs is a full-page navigation, and
  // the server writes the transcript only after this stream drains. Redirecting
  // the moment the `403 insufficient_scope` arrives therefore destroys the turn
  // that motivated it. Holding across the turn — and then briefly across
  // persistence — is what lets the user come back to a transcript that still
  // shows the failed tool call.
  const stopRef = useRef(stop);
  stopRef.current = stop;
  const statusRef = useRef(status);
  statusRef.current = status;
  const hostedProjectIdRef = useRef(hostedProjectId);
  hostedProjectIdRef.current = hostedProjectId;
  const browserProjectIdRef = useRef(
    hostedProjectId ?? appState?.activeProjectId,
  );
  browserProjectIdRef.current = hostedProjectId ?? appState?.activeProjectId;

  // Bounded wait for the turn to land server-side. There is no "persisted"
  // event on the wire, so this polls the same detail row the post-stream
  // refresh does. It always resolves: persistence is worth a moment's delay,
  // never worth withholding authorization over.
  const turnStartVersionRef = useRef<number | null>(null);
  const waitForTurnPersisted = useCallback(async () => {
    const sessionId = chatSessionIdRef.current;
    if (!sessionId) return;
    // Captured at turn start: by the time this runs the post-stream refresh may
    // already have advanced the local cursor, and comparing against that would
    // never register the bump we are waiting for.
    const baselineVersion = turnStartVersionRef.current;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      // This is only a best-effort confirmation after the chat response has
      // already drained. A stalled history endpoint must not postpone OAuth
      // until the 15-second emergency hold fires.
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 750);
      try {
        const detail = await getChatHistoryDetail(
          {
            chatSessionId: sessionId,
            projectId: hostedProjectIdRef.current ?? undefined,
          },
          { signal: controller.signal },
        );
        const version = detail?.session?.version;
        // A brand-new chat is persisted the moment the row exists; a resumed
        // thread needs the version to move past what we sent against.
        if (
          baselineVersion === null ||
          (typeof version === "number" && version > baselineVersion)
        ) {
          return;
        }
      } catch {
        // Keep trying; the loop bound is the real deadline.
      } finally {
        window.clearTimeout(timeoutId);
      }
    }
  }, []);
  const waitForTurnPersistedRef = useRef(waitForTurnPersisted);
  waitForTurnPersistedRef.current = waitForTurnPersisted;

  // Depend on the derived boolean, not `status`: the submitted → streaming
  // transition is mid-turn, and re-running on it would release the hold (and
  // fire the redirect) while the stream is still open.
  const isTurnActive = status === "submitted" || status === "streaming";
  useEffect(() => {
    if (!isTurnActive) return;
    turnStartVersionRef.current =
      resumedVersionRef.current?.sessionId === chatSessionIdRef.current
        ? resumedVersionRef.current.version
        : null;
    // The handle identifies THIS lane: compare mode runs one of these hooks per
    // lane, and the hold has to know which turns are still live.
    const hold = beginChatTurnScopeStepUpHold(() => stopRef.current());
    return () => {
      // A turn that errored has nothing left to persist — don't make the user
      // wait out a poll that cannot succeed.
      endChatTurnScopeStepUpHold(
        hold,
        statusRef.current === "error"
          ? undefined
          : waitForTurnPersistedRef.current,
      );
    };
  }, [isTurnActive]);

  const queueSessionHydration = useCallback(
    (hydration: PendingSessionHydration) => {
      clearPendingSessionHydration();

      // `undefined` means the caller doesn't have authoritative trace data
      // yet (e.g. the Convex query is still loading, or the paired backend
      // function is not deployed). In that case we preserve whatever live
      // trace state already exists rather than wiping it. An empty array
      // means "definitively zero persisted traces" and does empty the state.
      const hydratedTraceState =
        hydration.turnTraces !== undefined
          ? hydration.turnTraces.length > 0
            ? buildLiveTraceStateFromTurnTraces(hydration.turnTraces)
            : createEmptyLiveTraceState()
          : null;

      // If the chatSessionId is already the target value, setChatSessionId
      // would be a no-op and the useLayoutEffect that processes the pending
      // hydration would never fire.  Apply the hydration directly instead.
      if (hydration.sessionId === chatSessionIdRef.current) {
        // Same-session history hydration may return equivalent messages with
        // persisted IDs. Preserve matching live IDs so React updates widgets
        // in place instead of remounting iframes keyed by the parent message.
        baseSetMessages(
          preserveHydratedMessageIds(messagesRef.current, hydration.messages),
        );
        syncResumedVersion(hydration.resumedVersion);
        syncRestoredToolRenderOverrides(hydration.toolRenderOverrides ?? {});
        setPersistedSnapshotToolCallIds(
          hydration.persistedSnapshotToolCallIds ?? [],
        );
        if (hydratedTraceState !== null) {
          setLiveTraceState(hydratedTraceState);
        }
        setHydrationTick((t) => t + 1);
        return Promise.resolve();
      }

      pendingLiveTraceStateRef.current = hydratedTraceState;

      return new Promise<void>((resolve) => {
        pendingSessionHydrationRef.current = {
          ...hydration,
          resolve,
        };
        setChatSessionId(hydration.sessionId, hydration.appSessionScopeId);
      });
    },
    [
      clearPendingSessionHydration,
      baseSetMessages,
      setChatSessionId,
      syncResumedVersion,
    ],
  );

  const [traceTranscriptFromUi, setTraceTranscriptFromUi] = useState<
    ModelMessage[] | null
  >(null);

  useEffect(() => {
    inlineFormOutcomes.observe(messages);
    const persistent = messages.filter(
      (message) => !isTransientMessage(message),
    );
    if (persistent.length === 0) {
      setTraceTranscriptFromUi(null);
      return;
    }
    let cancelled = false;
    void convertToModelMessages(
      withoutForwardingGateParts(persistent).map(({ id: _omitId, ...rest }) => rest) as Parameters<
        typeof convertToModelMessages
      >[0],
      { ignoreIncompleteToolCalls: true },
    ).then((modelMessages) => {
      if (!cancelled) {
        setTraceTranscriptFromUi(modelMessages);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [inlineFormOutcomes, messages]);

  const [previewWallTick, setPreviewWallTick] = useState(0);

  useEffect(() => {
    const previewing =
      liveTraceState.activeTurnId && !liveTraceState.activeTurnHasSnapshot;
    const streaming = status === "streaming" || status === "submitted";
    if (!previewing || !streaming) {
      return;
    }
    const id = window.setInterval(
      () => setPreviewWallTick((previous) => previous + 1),
      400,
    );
    return () => clearInterval(id);
  }, [
    liveTraceState.activeTurnId,
    liveTraceState.activeTurnHasSnapshot,
    status,
  ]);

  const previewWallElapsedMs = useMemo(() => {
    if (!liveTraceState.activeTurnId || liveTraceState.activeTurnHasSnapshot) {
      return undefined;
    }
    const turn = liveTraceState.turns[liveTraceState.activeTurnId];
    const started = turn?.startedAtMs;
    if (typeof started !== "number" || !Number.isFinite(started)) {
      return undefined;
    }
    void previewWallTick;
    return Math.max(0, Date.now() - started);
  }, [
    liveTraceState.activeTurnId,
    liveTraceState.activeTurnHasSnapshot,
    liveTraceState.turns,
    previewWallTick,
  ]);

  const liveTraceEnvelope = useMemo(() => {
    if (!liveTraceEnvelopeBase) {
      return null;
    }
    const merged = mergePreviewSpansIntoLiveEnvelope(
      liveTraceEnvelopeBase,
      liveTraceState,
      previewWallElapsedMs,
      traceTranscriptFromUi,
    );
    // Rehydrated sessions arrive with `state.messages = []` (see
    // buildLiveTraceStateFromTurnTraces), so the envelope's messages stay
    // empty and the trace timeline can't resolve tool input/output. Fill
    // them in from the converted UI transcript whenever it has more
    // entries — same picker the preview path uses for live sessions.
    const transcript = pickTranscriptForLiveTracePreview({
      snapshotMessages: merged.messages,
      transcriptFromUi: traceTranscriptFromUi,
    });
    return transcript === merged.messages
      ? merged
      : { ...merged, messages: transcript };
  }, [
    liveTraceEnvelopeBase,
    liveTraceState,
    previewWallElapsedMs,
    traceTranscriptFromUi,
  ]);
  const hasLiveTimelineContent =
    livePreviewSpanCount > 0 || (liveTraceEnvelope?.spans?.length ?? 0) > 0;

  /**
   * Live SSE produces a `request_payload` event per turn; rehydrated stored
   * sessions never replay it, so the Raw view would have nothing to render.
   * When there's no live history but we have a converted transcript, synthesize
   * a single entry from current `systemPrompt` + currently-resolved tool
   * schemas + the rehydrated thread. This intentionally reflects what would
   * be sent if the user typed next — tool schemas may differ from when the
   * session originally ran, since they're fetched from currently-connected
   * servers.
   */
  const { requestPayloadHistory, generatedPreview } = useMemo(() => {
    const live = liveTraceState.requestPayloadHistory;
    if (live.length > 0) {
      return { requestPayloadHistory: live };
    }
    if (!traceTranscriptFromUi || traceTranscriptFromUi.length === 0) {
      return { requestPayloadHistory: live };
    }
    // Host-executed built-ins (today: the six `browser_*` tools) are advertised
    // by the SERVER from the host's config, so they never appear in the
    // client's server-derived schemas. See `withBuiltInToolDefinitions` for why
    // an MCP tool of the same name still wins here.
    // The page's own tools, from the turn that actually advertised them.
    //
    // PERSISTED, not re-read. Asking the live browser would answer for the page
    // it is on now, which is a confident answer to a question about the past —
    // and for a closed session there is no browser to ask at all. The rows
    // carry identity and origin but no schema, because the turn record stores a
    // digest rather than the schema itself; see `pageToolRowsFromRecords`.
    // THE NEWEST TURN'S ANSWER, including when that answer is "we do not know".
    //
    // Filtering before picking would walk back to an older turn whose record
    // happens to exist — and `undefined` here means the newest turn did not
    // record one, not that its tools were the previous turn's. Showing a
    // stale set for the current turn is a more confident wrong answer than
    // showing none.
    const lastTurnPageTools = [...Object.values(liveTraceState.turns)]
      .sort((left, right) => left.promptIndex - right.promptIndex)
      .at(-1)?.pageToolsAtTurn;
    const tools = withBuiltInToolDefinitions(
      {
        ...(lastTurnPageTools
          ? Object.fromEntries(
              pageToolRowsFromRecords(lastTurnPageTools).map((row) => [
                row.name,
                row,
              ]),
            )
          : {}),
        ...serializedTools,
      },
      options.builtInToolDefinitions,
    );
    const generatedPreview = {
      system: systemPrompt ?? "",
      tools,
      messages: traceTranscriptFromUi,
    };
    return {
      generatedPreview,
      requestPayloadHistory: [
        { turnId: "rehydrated", promptIndex: 0, stepIndex: 0, payload: generatedPreview },
      ],
    };
  }, [
    liveTraceState.requestPayloadHistory,
    liveTraceState.turns,
    traceTranscriptFromUi,
    systemPrompt,
    serializedTools,
    options.builtInToolDefinitions,
  ]);

  // Swap traces before paint on history switches and manual branches. A
  // conflict keeps the App lifetime and its revealed trace; returning to the
  // source conversation must still restore that source's own trace state.
  const traceAppSessionScopeRef = useRef(appSessionScopeId);
  useLayoutEffect(() => {
    const preserveAppTrace =
      traceAppSessionScopeRef.current === appSessionScopeId &&
      chatSessionId !== appSessionScopeId;
    traceAppSessionScopeRef.current = appSessionScopeId;
    const hydratedState = pendingLiveTraceStateRef.current;
    pendingLiveTraceStateRef.current = null;
    setLiveTraceState(
      (previous) =>
        hydratedState ??
        (preserveAppTrace ? previous : createEmptyLiveTraceState()),
    );
  }, [chatSessionId, appSessionScopeId]);

  useSharedChatWidgetCapture({
    // Scenario runtime sessions persist server-side on every platform, so
    // their widget capture follows the session kind, not the build.
    enabled: (HOSTED_MODE || hostedRequiresWebChatApi) && isAuthenticated,
    readyToPersist: status === "ready",
    chatSessionId,
    hostedScenarioId,
    hostedAccessVersion,
    persistedSnapshotToolCallIds,
    messages,
    onStaleHostedAccess: requestRefreshAccessVersion,
  });
  // Under the snapshot's gate; a scenario chat's backend refuses App activity.
  useAppActivityCapture({
    enabled:
      (HOSTED_MODE || hostedRequiresWebChatApi) &&
      isAuthenticated &&
      !hostedScenarioId,
    ready: status !== "submitted" && status !== "streaming",
    chatSessionId,
    messages,
    persistedSnapshotToolCallIds,
  });

  const discardRejectedTurn = useCallback(
    (priorMessages: UIMessage[]) => {
      baseSetMessages(priorMessages);
      clearError();
    },
    [baseSetMessages, clearError],
  );

  const setMessages = useCallback<
    React.Dispatch<React.SetStateAction<UIMessage[]>>
  >(
    (updater) => {
      baseSetMessages((previousMessages) => {
        const nextMessages =
          typeof updater === "function" ? updater(previousMessages) : updater;
        const shouldSkipForkDetection = skipNextForkDetectionRef.current;
        skipNextForkDetectionRef.current = false;

        if (
          !shouldSkipForkDetection &&
          shouldForkChatSession(previousMessages, nextMessages)
        ) {
          const nextSessionId = generateId();
          clearPendingSessionHydration();
          pendingSessionHydrationRef.current = {
            sessionId: nextSessionId,
            messages: nextMessages,
            resumedVersion: null,
            persistedSnapshotToolCallIds: [],
          };
          queueMicrotask(() => {
            if (
              pendingSessionHydrationRef.current?.sessionId === nextSessionId
            ) {
              setChatSessionId(nextSessionId);
            }
          });
        }

        return nextMessages;
      });
    },
    [baseSetMessages, setChatSessionId],
  );

  useLayoutEffect(() => {
    const pendingHydration = pendingSessionHydrationRef.current;
    if (!pendingHydration || pendingHydration.sessionId !== chatSessionId) {
      return;
    }

    pendingSessionHydrationRef.current = null;

    baseSetMessages(pendingHydration.messages);
    syncResumedVersion(pendingHydration.resumedVersion);
    syncRestoredToolRenderOverrides(pendingHydration.toolRenderOverrides ?? {});
    setPersistedSnapshotToolCallIds(
      pendingHydration.persistedSnapshotToolCallIds ?? [],
    );
    // Force a React state update so that useSyncExternalStore re-reads the
    // messages snapshot that was just written to the Chat store above.
    // Without this, the external-store change made by baseSetMessages may
    // not trigger a re-render when syncResumedVersion is a no-op (same
    // version value as before).
    setHydrationTick((t) => t + 1);
    pendingHydration.resolve?.();
  }, [
    baseSetMessages,
    chatSessionId,
    syncResumedVersion,
    syncRestoredToolRenderOverrides,
  ]);

  // The SDK status reaches React after admission. Hold a synchronous lease so
  // manual and event sends cannot both enter that gap in the same conversation.
  const activeSendSessions = useRef(new Set<string>());
  const [, notifySendReleased] = useState(0);
  const releaseActiveSend = useCallback((sessionId: string) => {
    if (
      activeSendSessions.current.delete(sessionId) &&
      chatSessionIdRef.current === sessionId
    )
      notifySendReleased((revision) => revision + 1);
  }, []);
  const canStartTurn = useCallback(() =>
    !scopeStepUpResumeInFlightRef.current &&
    !activeSendSessions.current.has(chatSessionIdRef.current) &&
    statusRef.current !== "submitted" && statusRef.current !== "streaming",
  []);

  // Wrapped sendMessage that accepts FileUIPart[]
  const sendMessage = useCallback(
    (options: {
      text: string;
      files?: Array<{
        type: "file";
        mediaType: string;
        filename?: string;
        url: string;
      }>;
      metadata?: Record<string, unknown>;
      pluginMessage?: PluginMessageIntent;
      isCurrent?: () => boolean;
      prependMessages?: UIMessage[];
      pluginMentions?: PluginMentionSelection[];
      extraParts?: UIMessage["parts"];
      widgetModelContext?: WidgetModelContextEntry[];
      eventAtTurn?: EventAtTurn;
      appMessageAtTurn?: AppMessageAtTurn;
    }) => {
      if (stoppedTurnBlockRef.current) {
        toast.error(stoppedTurnBlockRef.current);
        return Promise.resolve(false);
      }
      if (harnessStopBlockedRef.current) throw new Error("Confirm Stop before continuing this conversation.");
      const {
        text,
        files,
        metadata,
        widgetModelContext,
        pluginMessage,
        isCurrent,
        prependMessages,
        pluginMentions,
        extraParts,
        eventAtTurn,
        appMessageAtTurn,
      } = options;

      // SEP-2350 turn boundary: a new user turn spins up a fresh per-turn MCP
      // client (`web-chat-turn.ts` disconnects the prior one), and each new
      // client RESTARTS its numeric JSON-RPC ids from scratch. Any `tools/call`
      // id still pending from a prior turn — e.g. one whose only reply was an
      // `insufficient_scope` error with no per-id error response logged — is now
      // stale, and a later turn's SUCCESSFUL `initialize`/`tools/list` could
      // reuse that id and wrongly reset the bounded step-up budget. Drop them
      // here so correlation only ever matches ids minted within the same turn.
      // (Only genuinely NEW user turns flow through this wrapper; in-turn
      // continuations — tool-approval responses, tool outputs — reuse the same
      // client and go through `addToolApprovalResponse`/`addToolOutput`.)
      if (!canStartTurn() || (isCurrent && !isCurrent())) return Promise.resolve(false);
      if (hiddenEnvironmentActive && hostedHiddenEnvironment?.blockingError) {
        toast.error(hostedHiddenEnvironment.blockingError);
        return Promise.resolve(false);
      }
      // The organization's AI key policy leaves no model to send to. Refused
      // here, not only in the composer, so no caller can send around it.
      const orgPolicy = orgPolicySendRef.current;
      if (orgPolicy.blocked) {
        toast.error(orgPolicySendRefusal(orgPolicy.model, orgPolicy.pending, orgPolicy.requireOrgKeys));
        return Promise.resolve(false);
      }
      if (requestChoiceRef.current.kind === "blocked") {
        toast.error(requestChoiceRef.current.reason);
        return Promise.resolve(false);
      }
      savedClientSendGuard.begin();
      const sendIsCurrent = sendPreparationGuard.begin();
      chatToolCallRequestIdsRef.current.clear();
      // Resolves `true` once `baseSendMessage` has actually been invoked, and
      // `false` on every fail-closed path below. The preflight bails by
      // RETURNING (after surfacing its own toast), not by rejecting, so a caller
      // that merely awaits this promise cannot tell "sent" from "swallowed" —
      // `rewindToMessage` needs that distinction to avoid announcing a branch
      // whose turn never ran. Callers that fire-and-forget are unaffected.
      return (async (): Promise<boolean> => {
        // Hosted preflight: resolve selected runtime server NAMES → persisted
        // Convex ids (persisting ad-hoc/App servers) BEFORE the synchronous
        // transport body builds, so the hosted send never carries a display
        // name. On managed turns, and only when the surface provided
        // a resolver (Playground). On failure, fail the send CLOSED with a
        // visible toast (callers fire-and-forget, so don't reject).
        const usesWebEngine = shouldUseOrgAwareChatApi;
        // Snapshot the selection ONCE: the resolved ids must ride with the
        // names they were resolved from, even if the user edits the selection
        // while the preflight is in flight.
        const serverNamesSnapshot = selectedServers;
        // Snapshot the session this message was composed against. `useChat` is
        // wired to `proxyTransport`, which delegates at REQUEST time to
        // `latestTransportRef.current` — reassigned every render — so the POST
        // body carries whatever `chatSessionId` is live when it fires, not the
        // one this send was bound to. That indirection is what makes
        // `rewindToMessage`'s branch work; it also means a session change
        // during the preflight below would post this turn under an unrelated
        // session and ingest it into that transcript.
        const sessionAtSend = chatSessionIdRef.current;
        let preparedServers: {
          serverIds: string[];
          serverNames: string[];
        } | null = null;
        const browserProjectAtSend = browserProjectIdRef.current;
        // NEVER for an environment target. The environment's servers already
        // carry authoritative Convex ids and are re-resolved server-side; some
        // of them are plugin-contributed and deliberately absent from
        // `servers:getProjectServers`, so resolving them BY NAME would either
        // fail outright or persist a shadow copy that bypasses plugin lifecycle
        // semantics. Environment servers travel by id or not at all.
        if (
          usesWebEngine &&
          !hostedEnvironmentId &&
          hostedEnsureServerIds &&
          serverNamesSnapshot.length > 0
        ) {
          const targetAtSend = hostedTargetKeyRef.current;
          try {
            const resolved = await hostedEnsureServerIds(serverNamesSnapshot);
            // The user changed what this Playground runs against (host → an
            // environment, or a different host) while the preflight was in
            // flight. The transport that would now carry this message belongs
            // to the NEW target, so sending would run a message composed for
            // one bundle against another. Fail closed and let the user resend.
            if (hostedTargetKeyRef.current !== targetAtSend) {
              toast.error(
                "The chat target changed while this message was being prepared. Send it again to run it against the current selection.",
              );
              return false;
            }
            // Same class of guard, on the session rather than the target: the
            // thread moved (new chat, a history thread, or a rewind branch)
            // while this message was being prepared, so the POST would land in
            // a transcript this message was never composed for. Fail closed.
            if (chatSessionIdRef.current !== sessionAtSend) {
              toast.error(
                "The chat changed while this message was being prepared. Send it again to run it in the current thread.",
              );
              return false;
            }
            preparedServers = {
              serverIds: resolved.map((r) => r.serverId),
              serverNames: serverNamesSnapshot,
            };
          } catch (error) {
            toast.error(
              error instanceof Error
                ? error.message
                : "Couldn't prepare the selected servers for this run.",
            );
            return false; // fail closed — do not send with unresolved servers
          }
        }
        // A scenario's servers come from the scenario, not this selection.
        if (usesWebEngine && !hostedScenarioId && !hostedEnvironmentId && !hostedEnsureServerIds &&
            hostedSelectedServerIds.length !== serverNamesSnapshot.length) {
          toast.error("Save the selected servers before sending this message.");
          return false;
        }
        try {
          await releaseBrowserForChat(browserProjectAtSend, sessionAtSend);
          if (
            chatSessionIdRef.current !== sessionAtSend ||
            browserProjectIdRef.current !== browserProjectAtSend
          ) {
            throw new Error(
              "The chat changed while returning browser control. Send your message again.",
            );
          }
        } catch (error) {
          toast.error(
            error instanceof Error
              ? error.message
              : "Couldn't return browser control.",
          );
          return false;
        }
        let admitted = false;
        try {
          const stoppedTurnBlock = stoppedTurnBlockRef.current;
          if (stoppedTurnBlock || !canStartTurn() || !sendIsCurrent() || (isCurrent && !isCurrent())) {
            if (stoppedTurnBlock) toast.error(stoppedTurnBlock);
            return false;
          }
          // History for this request, written only once the send is admitted.
          // The session, target, and preparation checks above already ran.
          // Appending grows the thread, so this does not fork the session.
          if (prependMessages?.length) {
            setMessages((prev) => [...prev, ...prependMessages]);
          }
          savedClientSendGuard.assertCurrent();
          const timestampedMetadata = withMessageTimestampMetadata(
            metadata,
            Date.now(),
          );
          const extra = {
            metadata: timestampedMetadata,
          } as { metadata: unknown };
          // A message sent while a sign-in card is unanswered (or its
          // redirect never came back) cancels that suspended call in the same
          // request, so the model sees it was not run instead of the turn
          // failing on an unresolved tool call.
          const pendingSignIn = listPendingChatScopeStepUps({
            chatSessionId: sessionAtSend,
            projectId: hostedProjectId,
            phases: ["awaiting_click", "awaiting_oauth"],
          })[0];
          const cancelSignIn =
            pendingSignIn &&
            isPendingChatAuthRequired(pendingSignIn) &&
            pendingSignIn.chatSessionId === sessionAtSend &&
            (pendingSignIn.phase === "awaiting_click" ||
              pendingSignIn.phase === "awaiting_oauth")
              ? {
                  continuationId: pendingSignIn.event.continuationId,
                  toolCallId: pendingSignIn.event.toolCallId,
                }
              : undefined;
          const cancelClaim =
            cancelSignIn &&
            claimWaitingChatScopeStepUpForCancel(
              sessionAtSend,
              cancelSignIn.continuationId,
            );
          if (cancelSignIn) {
            // An unclaimed marker is dropped so nothing sends this cancel twice.
            if (!cancelClaim)
              clearPendingChatScopeStepUp(cancelSignIn.continuationId);
            else
              completedRecoveryRef.current.set(cancelSignIn.continuationId, {
                pending: cancelClaim,
                cancelled: true,
                settled: false,
              });
            clearChatAuthChallengeCard(cancelSignIn.toolCallId);
          }
          const requestOptions = cancelSignIn
            ? { body: { scopeStepUpCancel: cancelSignIn } }
            : undefined;
          // Set only once admitted: a send refused while it was prepared (a
          // cancel, a thread change) must not clear or replace the next one's.
          pendingWidgetModelContextRef.current =
            widgetModelContext && widgetModelContext.length > 0
              ? widgetModelContext
              : undefined;
          if (preparedServers)
            resolvedHostedServersRef.current = preparedServers;
          appMessageTurnRef.current = pluginMessage !== undefined;
          turnEventAtTurnRef.current = eventAtTurn
            ? { chatSessionId: sessionAtSend, event: eventAtTurn }
            : null;
          // A value the backend would refuse is left out, never sent: the
          // record is for export, and the chat must not fail on it.
          const app = readAppMessageAtTurn(appMessageAtTurn);
          turnAppMessageRef.current = app
            ? { chatSessionId: sessionAtSend, app }
            : null;
          activeSendSessions.current.add(sessionAtSend);
          admitted = true;
          let sent: Promise<void>;
          if (pluginMessage) {
            sent = baseSendMessage(
              { parts: pluginMessageParts(pluginMessage.params), ...extra },
              { body: { ...requestOptions?.body, pluginMessage } },
            );
          } else if (pluginMentions?.length || extraParts?.length) {
            sent = baseSendMessage(
              {
                parts: [
                  ...buildMentionContextMessages(pluginMentions ?? []).flatMap(
                    (message) => message.parts,
                  ),
                  ...(extraParts ?? []),
                  { type: "text", text },
                  ...(files ?? []),
                ],
                ...extra,
              },
              requestOptions,
            );
          } else if (files && files.length > 0) {
            // AI SDK accepts FileUIPart[] with data URLs
            sent = baseSendMessage({ text, files, ...extra }, requestOptions);
          } else {
            sent = baseSendMessage({ text, ...extra }, requestOptions);
          }
          const release = () => releaseActiveSend(sessionAtSend);
          void Promise.resolve(sent).then(release, release);
          if (cancelClaim) {
            // The settle effect then clears the marker once the server's
            // finished part or the call's result arrived, and otherwise
            // reports the cancel as failed.
            const settle = () => {
              completedRecoveryRef.current.set(
                cancelClaim.event.continuationId,
                { pending: cancelClaim, cancelled: true },
              );
              setSignInReplayTick((tick) => tick + 1);
            };
            void Promise.resolve(sent).then(settle, settle);
          }
        } catch (error) {
          if (admitted) releaseActiveSend(sessionAtSend);
          pendingWidgetModelContextRef.current = undefined;
          resolvedHostedServersRef.current = null;
          throw error;
        }
        return true;
      })();
    },
    [
      hostedHiddenEnvironment?.blockingError,
      hiddenEnvironmentActive,
      baseSendMessage,
      canStartTurn,
      releaseActiveSend,
      setMessages,
      savedClientSendGuard,
      stoppedTurnBlockRef,
      sendPreparationGuard,
      hostedEnsureServerIds,
      hostedSelectedServerIds,
      hostedEnvironmentId,
      hostedScenarioId,
      selectedServers,
      shouldUseOrgAwareChatApi,
    ],
  );

  // `sendMessage` is NOT a stable function, and callers that cross an `await`
  // must not hold onto it. `useChat` recreates its internal `Chat` whenever its
  // `id` changes, and the `sendMessage` it returns is a per-instance arrow
  // property bound to THAT instance's private message state. `baseSendMessage`
  // is therefore a new identity after every session change, which propagates
  // into this wrapper (it lists `baseSendMessage` in its deps).
  //
  // `rewindToMessage` awaits a session change and then sends. A closure-captured
  // `sendMessage` would send on the PRE-branch instance: the POST body would
  // carry the branch's `chatSessionId` (the transport proxy reads a ref) while
  // `messages` came from the original, untruncated store — and the response
  // would stream into a `Chat` nothing is rendering. Read it through this ref
  // instead, like `messagesRef`/`statusRef`/`chatSessionIdRef`.
  //
  // Assigned during render (not in an effect) so it is already fresh by the
  // time any layout effect — including the one that resolves session
  // hydration — runs.
  const sendMessageRef = useRef(sendMessage);
  sendMessageRef.current = sendMessage;

  // Reset chat
  const resetChat = useCallback(() => {
    skipNextForkDetectionRef.current = true;
    clearPendingSessionHydration();
    resumedRunUnloadedToolCallsRef.current = undefined;
    resumedModelVisibleMcpToolResultsRef.current = undefined;
    resumedMcpToolResultImageRenderingRef.current = undefined;
    rewindRef.current = null;
    setChatSessionId(generateId());
    setMessages([]);
    setPersistedSnapshotToolCallIds([]);
    setPendingElicitations([]);
    setUrlElicitationRequired([]);
    // A durable MRTR continuation survives its turn, so it is NOT cleared on
    // stream end like an elicitation — but a reset abandons the transcript its
    // result would splice into, so the rail is dropped here.
    useHostedMrtrStore.getState().clear();
    syncResumedVersion(null);
    syncRestoredToolRenderOverrides({});
    // A restored chat's effort belongs to that chat: a new one falls back to
    // the remembered pick instead of carrying it until reload.
    if (restoredEffortKeysRef.current.size > 0) {
      const restoredKeys = restoredEffortKeysRef.current;
      restoredEffortKeysRef.current = new Set();
      setEffortByModel((prev) => {
        const next = { ...prev };
        for (const key of restoredKeys) {
          next[key] = loadRememberedReasoningEffort(key);
        }
        return next;
      });
    }
    onResetRef.current?.("reset");
  }, [
    clearPendingSessionHydration,
    setChatSessionId,
    setMessages,
    syncResumedVersion,
    syncRestoredToolRenderOverrides,
  ]);

  // ── Tester-surface transcript resume (BB-51) ──────────────────────────────
  //
  // Apply the row read during the first render. `queueSessionHydration` takes
  // its same-session branch — `chatSessionId` was INITIALIZED from this very
  // record — so the messages land without minting a second session, and the
  // restored thread is the one the next turn appends to.
  const hasAppliedRestoredTranscriptRef = useRef(false);
  useEffect(() => {
    if (hasAppliedRestoredTranscriptRef.current) return;
    hasAppliedRestoredTranscriptRef.current = true;
    const restored = restoredScenarioTranscript;
    if (!restored) return;
    void queueSessionHydration({
      sessionId: restored.chatSessionId,
      messages: restored.messages,
      // Null, not a stored number: the tab that wrote those turns is gone, so
      // there is no version this one can be optimistic about. The first ingest
      // after a resume therefore carries no `expectedVersion` and cannot 409.
      resumedVersion: null,
      persistedSnapshotToolCallIds: [],
    });
  }, [queueSessionHydration, restoredScenarioTranscript]);

  // The scenario the transcript on screen belongs to. A tester can open a
  // SECOND tester link in the same tab: `session` is replaced in place, so
  // `hostedContext.scenarioId` flips from A to B under a mounted chat that is
  // still holding A's messages.
  // True once this mount has HELD messages for the attached scenario, which is
  // what separates "the tester reset the chat" from "the restore has not landed
  // yet". Reset by the switch effect below, so a scenario change starts clean.
  const hasHeldMessagesThisMountRef = useRef(false);
  const attachedTranscriptScenarioRef = useRef(resumableScenarioId);
  // Set while a scenario switch is settling. Persistence is OFF in that window,
  // and it has to be: the messages on screen still belong to the PREVIOUS
  // scenario, so a write would file one tester's conversation under another's
  // key — and the empty pass that follows the reset would then delete the row
  // the new scenario is supposed to resume from.
  const awaitingScenarioTranscriptResetRef = useRef(false);
  useEffect(() => {
    if (attachedTranscriptScenarioRef.current === resumableScenarioId) return;
    attachedTranscriptScenarioRef.current = resumableScenarioId;
    hasHeldMessagesThisMountRef.current = false;
    awaitingScenarioTranscriptResetRef.current = true;
  }, [resumableScenarioId]);

  // Save after every SETTLED turn, never mid-stream, so a resumed transcript
  // only ever holds turns the tester watched finish — the same turns the owner
  // sees persisted server-side.
  useEffect(() => {
    if (!resumableScenarioId) return;
    if (status === "submitted" || status === "streaming") return;
    // Mid-switch. The scope change also reaches the auth-bootstrap effect,
    // whose reset empties the transcript; THAT is the signal the messages on
    // screen are no longer the previous scenario's, and the point at which the
    // new one may restore its own row and resume being saved.
    if (awaitingScenarioTranscriptResetRef.current) {
      if (messages.length > 0) return;
      awaitingScenarioTranscriptResetRef.current = false;
      const restored = readScenarioChatTranscript(resumableScenarioId);
      if (restored) {
        void queueSessionHydration({
          sessionId: restored.chatSessionId,
          messages: restored.messages,
          resumedVersion: null,
          persistedSnapshotToolCallIds: [],
        });
      }
      return;
    }
    if (messages.length > 0) {
      hasHeldMessagesThisMountRef.current = true;
      writeScenarioChatTranscript(resumableScenarioId, {
        chatSessionId,
        messages,
      });
      return;
    }
    // An empty transcript is only news once this mount has HAD messages — the
    // tester reset the chat. On the first render it means the restore has not
    // been applied yet, and clearing there would delete the very row this
    // mount is about to resume from.
    if (hasHeldMessagesThisMountRef.current) {
      clearScenarioChatTranscript(resumableScenarioId);
    }
  }, [
    resumableScenarioId,
    status,
    messages,
    chatSessionId,
    queueSessionHydration,
  ]);

  const startChatWithMessages = useCallback(
    (
      messages: UIMessage[],
      options?: {
        resetReason?: ChatSessionResetReason;
        appSessionScopeId?: string;
        toolRenderOverrides?: Record<string, ToolRenderOverride>;
      },
    ) => {
      skipNextForkDetectionRef.current = true;
      resumedRunUnloadedToolCallsRef.current = undefined;
      resumedModelVisibleMcpToolResultsRef.current = undefined;
      resumedMcpToolResultImageRenderingRef.current = undefined;
      rewindRef.current = null;
      // Resolve to the minted session id (not just a void hydration signal) so
      // callers can chain work that must run AFTER the seeded messages are
      // applied (e.g. the eval handoff sending a widget's `ui/message`
      // follow-up so the model replies to the seeded conversation) AND, per
      // `rewindToMessage`, so a caller can confirm ITS OWN id — not some
      // superseding session change — is the one that actually went live.
      // Existing callers that ignore the return value are unaffected.
      // An approval belongs to its original session; copied history cannot authorize a tool.
      const seed = messages.flatMap((message) => {
        const parts = message.parts.filter((part) => !(isToolUIPart(part) &&
          part.state === "approval-responded" && part.approval.approved));
        if (parts.length === message.parts.length) return [message];
        return parts.length ? [{ ...message, parts }] : [];
      });
      const nextSessionId = generateId();
      const previousSessionHadBrowser =
        useActiveChatSessionStore.getState().browserSessionId ===
        chatSessionIdRef.current;
      const branchMessages = previousSessionHadBrowser
        ? [
            {
              id: `browser-fork-note-${nextSessionId}`,
              role: "system" as const,
              parts: [
                {
                  type: "text" as const,
                  text: "Browser state was not copied to this thread.",
                },
              ],
              metadata: { source: "browser-fork-note" },
            },
            ...seed,
          ]
        : seed;
      const hydrationPromise = queueSessionHydration({
        sessionId: nextSessionId,
        appSessionScopeId: options?.appSessionScopeId,
        messages: branchMessages,
        resumedVersion: null,
        toolRenderOverrides: options?.toolRenderOverrides,
        persistedSnapshotToolCallIds: [],
      });
      onResetRef.current?.(options?.resetReason ?? "fork");
      return hydrationPromise.then(() => nextSessionId);
    },
    [queueSessionHydration],
  );

  /**
   * Rewind to a past user message and re-run the turn from edited text.
   *
   * BRANCHES instead of overwriting. Every turn ships the COMPLETE history to a
   * row keyed by `chatSessionId` (`server/utils/web-chat-turn.ts:845-849`,
   * `server/utils/chat-ingestion.ts:403`), so rewinding in place would replace
   * the original transcript with the truncated one — the messages would be gone
   * from the backend, not just from this tab.
   *
   * `startChatWithMessages` does the work: it mints a fresh `chatSessionId`
   * seeded with the prefix and resets `resumedVersion` to null, which drops
   * `expectedVersion` from the branch's first ingest and makes a 409 on that
   * write impossible.
   *
   * Deliberately does NOT pass `messageId` to the AI SDK. That mutates the Chat
   * store directly, so the wrapped `setMessages` never runs and no branch is
   * ever created.
   *
   * The `await` is load-bearing: the transport `body()` reads `chatSessionId`
   * from render scope, so sending before hydration lands would write this
   * turn to the ORIGINAL row.
   *
   * That await resolving is NOT proof the new id ever committed, though: a
   * superseded hydration (`clearPendingSessionHydration`, triggered by a
   * `loadChatSession`/`resetChat`/fork-detecting `setMessages` that lands
   * first) resolves the same promise — but the live id it leaves behind can
   * be either the ORIGINAL id (nothing else committed either) or some THIRD
   * id (the interloper's own session change won the race). Neither is safe
   * to send into: the first re-creates the original data-loss bug, the second
   * silently contaminates a session that has nothing to do with this branch.
   * `startChatWithMessages` now resolves to the id IT minted, so the
   * post-await check below can require an EXACT match against the live id —
   * not just "it changed from what it was" — and refuse either failure mode.
   *
   * Return value:
   * - `{ previousChatSessionId }` — the branch is live AND the edited turn was
   *   actually dispatched on it. Callers may report success and offer a way
   *   back to `previousChatSessionId`.
   * - `null` — nothing to report. Either no branch was created (refused
   *   mid-stream, target message gone, or a concurrent session switch won the
   *   race) or a branch was created but the send could NOT be dispatched — the
   *   `sendMessage` preflight failed closed, having already surfaced its own
   *   error toast. Callers must stay silent and must not touch bookkeeping.
   */
  type BranchSendOptions = Omit<{
      messageId: string;
      text: string;
      files?: Array<{
        type: "file";
        mediaType: string;
        filename?: string;
        url: string;
      }>;
      metadata?: Record<string, unknown>;
      /**
       * Runs immediately before the branch is minted, and ONLY then — every
       * refusal above this point returns without calling it.
       *
       * Callers detach from the resumed thread here (baseline, pending
       * selection, `resumedVersion`, the conversation URL). That has to happen
       * before the branch's turn starts, or the post-stream conflict check
       * captures a baseline naming the ORIGINAL thread. But doing it in the
       * caller *before* `rewindToMessage` meant a refusal left the session id
       * unchanged with its optimistic-concurrency guard already torn down: the
       * next ordinary send then rewrote the original's row carrying no
       * `expectedVersion`, silently clobbering turns another tab or device had
       * added. Deferring to this hook keeps the teardown and the branch
       * atomic — refuse early and the thread is untouched.
       */
      onBeforeBranch?: () => void;
    }, "messageId">;
  // Mints a branch holding `prefix`, records where it came from, and sends the
  // new message into it. Shared by message edits and multi-model columns.
  const forkAndSend = useCallback(
    async (
      prefix: UIMessage[],
      lineageMessageId: string,
      reason: ChatRewind["reason"],
      options: BranchSendOptions &
        Parameters<UseChatSessionReturn["branchFromThread"]>[0],
      /** Restored Apps data for tool calls the branch copies. */
      toolRenderOverrides?: Record<string, ToolRenderOverride>,
    ): Promise<{ previousChatSessionId: string } | null> => {
      if (stoppedTurnBlockRef.current) return null;
      const previousChatSessionId = chatSessionIdRef.current;

      // Past every refusal that leaves the thread untouched — safe to detach.
      options.onBeforeBranch?.();

      const branchSessionId = await startChatWithMessages(prefix, {
        resetReason: "fork",
        toolRenderOverrides,
      });

      // An awaited resolve is not proof of commit: clearPendingSessionHydration
      // resolves a SUPERSEDED hydration too. If anything switched sessions in
      // that window, the live id is either still the original or some third
      // session an interloper installed — sending into either corrupts a row
      // that has nothing to do with this branch. Refuse instead.
      if (!(await waitForOwner.current()) || chatSessionIdRef.current !== branchSessionId) {
        return null;
      }

      rewindRef.current = {
        chatSessionId: branchSessionId,
        lineage: {
          parentChatSessionId: previousChatSessionId,
          rewoundFromMessageId: lineageMessageId,
          reason,
        },
      };

      // Read through the ref, NOT the closure: the `sendMessage` captured
      // before the await belongs to the pre-branch `Chat` instance and would
      // send the original untruncated history. See `sendMessageRef`.
      // Awaited, not fire-and-forget. `sendMessage` runs its own async preflight
      // (hosted server-id resolution) that can fail CLOSED — it surfaces its own
      // toast and returns without ever calling `baseSendMessage` — and by then
      // the branch has already been minted. Returning success before that
      // settles gave the user "New branch created" plus a server-resolution
      // error, sitting on a truncated prefix whose turn never ran and with the
      // original detached: exactly the orphan branch the pre-mint readiness
      // checks exist to prevent.
      //
      // Note the fail-closed paths RESOLVE rather than reject, so awaiting alone
      // proves nothing — hence the boolean. The try/catch covers the remaining
      // case where the underlying send throws, which would otherwise escape as
      // an unhandled rejection.
      const restoreUnsentContext = captureContextRestore(
        options.onDispatchRefused,
      );
      let dispatched = false;
      try {
        dispatched = await sendMessageRef.current({
          text: options.text,
          files: options.files,
          metadata: options.metadata,
          pluginMentions: options.pluginMentions,
          extraParts: options.extraParts,
          widgetModelContext: options.widgetModelContext,
          eventAtTurn: options.eventAtTurn,
          appMessageAtTurn: options.appMessageAtTurn,
          isCurrent: options.isCurrent,
        });
      } catch {
        restoreUnsentContext();
        return null;
      }
      if (!dispatched) {
        restoreUnsentContext();
        return null;
      }

      return { previousChatSessionId };
    },
    [
      startChatWithMessages,
      captureContextRestore,
      stoppedTurnBlockRef,
      waitForOwner,
    ],
  );

  const rewindToMessage = useCallback(
    async (options: {
      messageId: string;
      text: string;
      files?: Array<{
        type: "file";
        mediaType: string;
        filename?: string;
        url: string;
      }>;
      metadata?: Record<string, unknown>;
      /**
       * Runs immediately before the branch is minted, and ONLY then — every
       * refusal above this point returns without calling it.
       *
       * Callers detach from the resumed thread here (baseline, pending
       * selection, `resumedVersion`, the conversation URL). That has to happen
       * before the branch's turn starts, or the post-stream conflict check
       * captures a baseline naming the ORIGINAL thread. But doing it in the
       * caller *before* `rewindToMessage` meant a refusal left the session id
       * unchanged with its optimistic-concurrency guard already torn down: the
       * next ordinary send then rewrote the original's row carrying no
       * `expectedVersion`, silently clobbering turns another tab or device had
       * added. Deferring to this hook keeps the teardown and the branch
       * atomic — refuse early and the thread is untouched.
       */
      onBeforeBranch?: () => void;
    }): Promise<{ previousChatSessionId: string } | null> => {
      // Refuse only mid-flight. A failed turn ("error") is deliberately
      // allowed through — rewinding is the natural way to recover from one,
      // and the prefix excludes the broken tail by construction.
      if (
        statusRef.current === "submitted" ||
        statusRef.current === "streaming"
      ) {
        return null;
      }

      const targetIndex = messagesRef.current.findIndex(
        (message) => message.id === options.messageId,
      );
      if (targetIndex < 0) {
        return null;
      }
      return forkAndSend(
        messagesRef.current.slice(0, targetIndex),
        options.messageId,
        "message_edit",
        options,
      );
    },
    [forkAndSend],
  );

  /**
   * Continues a column opened alone from a multi-model session as a new chat:
   * the whole transcript is copied into a branch so the session itself stays
   * as it was. The lineage names the last message kept.
   */
  const branchFromThread = useCallback(
    async (
      options: Parameters<UseChatSessionReturn["branchFromThread"]>[0],
    ): Promise<{ previousChatSessionId: string } | null> => {
      if (
        statusRef.current === "submitted" ||
        statusRef.current === "streaming"
      ) {
        return null;
      }
      const transcript = messagesRef.current;
      const last = transcript[transcript.length - 1];
      if (!last) return null;
      // The branch copies the whole transcript, so its Apps keep the raw
      // results and widget snapshots the column restored.
      return forkAndSend(
        [...transcript, ...(options.prependMessages ?? [])],
        last.id,
        "multi_model_column",
        options,
        restoredToolRenderOverridesRef.current,
      );
    },
    [forkAndSend],
  );

  /**
   * Detach from a resumed history thread by forking the current transcript onto
   * a freshly minted `chatSessionId`, and CONFIRM the fork actually went live.
   *
   * Surfaces detach when a thread they resumed can no longer be safely written
   * to (it was deleted, or another writer moved it on). The whole point is that
   * subsequent sends must land on a NEW row — but the callers used to
   * fire-and-forget `startChatWithMessages` and never check, which is the same
   * superseded-hydration trap `rewindToMessage` documents at length: awaiting
   * that promise proves the hydration settled, not that OUR id is the one that
   * committed. `clearPendingSessionHydration` resolves a superseded hydration
   * identically, leaving the live id as either the ORIGINAL (nothing else
   * committed) or a THIRD id (an interloping session change won the race).
   *
   * In production the first case is what actually happened: post-detach turns
   * kept writing to the OLD `chatSessionId`, which is how they reached the
   * ingest replay heuristic on the old row and got dropped. So the exact-match
   * check here is the load-bearing part — "the id changed" is not good enough.
   *
   * Deliberately does NOT retry a superseded fork. Re-minting looks like cheap
   * insurance, but `queueSessionHydration` clears whatever hydration is pending
   * — so a second attempt cancels the very session change that superseded the
   * first. In practice that is a `loadChatSession` still resolving its
   * transcript blob: the user clicked a thread, and the retry would yank them
   * back out of it. Failing closed is both safer and honest, and the caller's
   * next send is still protected — `resumedVersion` is untouched below, so a
   * send on the old row carries its `expectedVersion` and conflicts rather than
   * clobbering.
   *
   * `resumedVersion` is deliberately NOT cleared by this function. On success
   * the fork's own hydration nulls it (that is what makes the branch's first
   * ingest carry no `expectedVersion`); on failure the superseding session's
   * value must stay untouched, because the live thread is now someone else's
   * and tearing down ITS optimistic-concurrency guard would let the next send
   * clobber whatever another tab wrote — precisely the hazard
   * `rewindToMessage`'s `onBeforeBranch` contract exists to prevent.
   *
   * Returns the minted id on success, or `null` when the fork could not be
   * confirmed. `null` means the caller is still pointed at a thread it must not
   * write to, so callers must report failure rather than the reassuring
   * "continuing in a new thread" copy.
   */
  const detachToLocalFork = useCallback(
    async (
      messages: UIMessage[],
      options?: {
        preserveAppSession?: boolean;
        toolRenderOverrides?: Record<string, ToolRenderOverride>;
      },
    ): Promise<{ chatSessionId: string } | null> => {
      if (stoppedTurnBlockRef.current) return null;
      const forkSessionId = await startChatWithMessages(messages, {
        resetReason: options?.preserveAppSession ? "conflict-fork" : "fork",
        appSessionScopeId: options?.preserveAppSession
          ? appSessionScopeIdRef.current
          : undefined,
        toolRenderOverrides: options?.toolRenderOverrides,
      });
      // Exact match, not "it changed": the live id after a superseded hydration
      // can be the ORIGINAL (nothing else committed) or a THIRD id (an
      // interloper's session won). Only our own id proves the fork went live.
      return chatSessionIdRef.current === forkSessionId
        ? { chatSessionId: forkSessionId }
        : null;
    },
    [appSessionScopeIdRef, startChatWithMessages, stoppedTurnBlockRef],
  );

  const loadChatSession = useCallback(
    async (
      session: {
        chatSessionId: string;
        messagesBlobUrl: string | null;
        resumeConfig?: {
          systemPrompt?: string;
          temperature?: number;
          reasoningEffort?: string;
          requireToolApproval?: boolean;
          respectToolVisibility?: boolean;
          runUnloadedToolCalls?: boolean;
          modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
          mcpToolResultImageRendering?: McpToolResultImageRenderingPolicy;
          selectedServers?: string[];
        };
        version: number;
        widgetSnapshots?: PersistedWidgetSnapshot[];
        turnTraces?: Array<{
          turnId: string;
          promptIndex: number;
          startedAt: number;
          endedAt: number;
          finishReason?: string;
          usage?: LiveChatTraceUsage;
          spansBlobUrl?: string | null;
          requestPayloadsBlobUrl?: string | null;
          modelId?: string;
        }>;
      },
      options?: {
        shouldRestoreResumeConfig?: () => boolean;
        shouldApply?: () => boolean;
        restoredModel?: ModelDefinition;
        restoredSelection?: RequestedModelSelection | null;
      },
    ) => {
      // The resume pointer is only a destination hint. Read the existing
      // authenticated logical-session binding before selecting its location.
      if (!HOSTED_MODE && hostedContext?.projectId && personalBrowserEngine) {
        try {
          const response = await authFetch(
            "/api/mcp/computers/browser-location",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                projectId: hostedContext.projectId,
                conversationId: session.chatSessionId,
              }),
            },
          );
          if (response.ok) {
            const location = await response.json();
            if (
              (!options?.shouldApply || options.shouldApply()) &&
              (location.engine === "local" || location.engine === "cloud")
            )
              useActiveChatSessionStore.getState().setBrowserLocation({
                projectId: hostedContext.projectId,
                sessionId: session.chatSessionId,
                engine: location.engine,
              });
          }
        } catch {
          /* A failed lookup grants nothing; the turn/open boundary still refuses a mismatch. */
        }
      }
      let uiMessages: UIMessage[] = [];
      // Raw tool results for reopened Apps. A local chat saves no widget
      // snapshot, so without these an App gets the model's copy of its result.
      let rawResultOverrides: Record<string, ToolRenderOverride> = {};

      if (session.messagesBlobUrl) {
        // Goes through the dedup cache so a hover-prefetched blob is reused
        // by the click path. Throws on non-OK responses internally.
        const transcript = (await getCachedBlobJson(
          session.messagesBlobUrl,
        )) as unknown[];
        uiMessages = transcriptToUIMessages(transcript);
        rawResultOverrides = buildRawToolResultOverrides(transcript);
      }

      // Build toolRenderOverrides from widget snapshots if available. A
      // snapshot wins over the raw result for the same tool call.
      let overrides: Record<string, ToolRenderOverride> = rawResultOverrides;
      const hydratedWidgetSnapshots = await resolveHydratedWidgetSnapshots(
        session.widgetSnapshots,
      );
      const persistedSnapshotToolCallIds =
        hydratedWidgetSnapshots?.map((snapshot) => snapshot.toolCallId) ?? [];
      if (hydratedWidgetSnapshots && hydratedWidgetSnapshots.length > 0) {
        const traceSnapshots = snapshotsToTraceWidgetSnapshots(
          hydratedWidgetSnapshots,
        );
        // In-flow session revisit: prefer the live MCP Apps fetch over the
        // cached snapshot HTML so the widget re-renders against the active
        // host's current CSP / bridge state. The cached path is kept for
        // OpenAI Apps and degenerate mcp-apps snapshots that can't live-fetch.
        const snapshotOverrides = buildToolRenderOverridesFromSnapshots(
          traceSnapshots,
          { preferLiveWhenPossible: true },
        );
        overrides = { ...rawResultOverrides };
        for (const [toolCallId, snapshotOverride] of Object.entries(
          snapshotOverrides,
        )) {
          // A snapshot whose saved output could not be fetched keeps its
          // settings but still gives the App the raw result.
          overrides[toolCallId] =
            snapshotOverride.toolOutput === undefined &&
            rawResultOverrides[toolCallId]
              ? {
                  ...snapshotOverride,
                  toolOutput: rawResultOverrides[toolCallId].toolOutput,
                }
              : snapshotOverride;
        }
      }

      const hydratedTurnTraces = await resolveHydratedTurnTraces(
        session.turnTraces,
      );
      if (hydratedTurnTraces !== undefined) {
        uiMessages = hydrateMessageTimestamps(uiMessages, hydratedTurnTraces);
      }

      if (options?.shouldApply && !options.shouldApply()) {
        return;
      }

      if (options?.shouldRestoreResumeConfig?.() ?? true) {
        if (session.resumeConfig?.systemPrompt !== undefined) {
          setSystemPrompt(session.resumeConfig.systemPrompt);
        }
        const selectionSettings = options?.restoredSelection?.source !== "legacy"
          ? options?.restoredSelection?.settings : undefined;
        setTemperatureOverride(selectionSettings?.temperature ?? session.resumeConfig?.temperature);
        {
          // The chat pinned its effort: a reopened chat keeps it (for the
          // model the session restores; a level it does not offer is not sent).
          // One that pinned none runs at the model's default, not at whatever
          // effort was last remembered for that model. Tracked so a new chat
          // does not inherit it (see `resetChat`).
          const pinned = selectionSettings?.reasoningEffort ?? session.resumeConfig?.reasoningEffort;
          const restoredEffort =
            typeof pinned === "string" &&
            (MODEL_REASONING_EFFORTS as readonly string[]).includes(pinned)
              ? (pinned as ModelReasoningEffort)
              : undefined;
          const restoredRow = options?.restoredModel ?? selectedModel;
          const restoredKey = reasoningEffortMemoryKey(restoredRow);
          restoredEffortKeysRef.current.add(restoredKey);
          seedReasoningEffort(restoredRow, restoredEffort);
        }
        if (session.resumeConfig?.requireToolApproval !== undefined) {
          setRequireToolApproval(session.resumeConfig.requireToolApproval);
        }
        if (session.resumeConfig?.respectToolVisibility !== undefined) {
          setRespectToolVisibility(session.resumeConfig.respectToolVisibility);
        }
        resumedRunUnloadedToolCallsRef.current = session.resumeConfig?.runUnloadedToolCalls;
        resumedModelVisibleMcpToolResultsRef.current =
          session.resumeConfig?.modelVisibleMcpToolResults;
        resumedMcpToolResultImageRenderingRef.current =
          session.resumeConfig?.mcpToolResultImageRendering;
      }

      if (options?.shouldApply && !options.shouldApply()) {
        return;
      }

      restoredApprovalSelectionRef.current = Array.isArray(session.resumeConfig?.selectedServers)
        ? { sessionId: session.chatSessionId, serverNames: [...session.resumeConfig.selectedServers] }
        : null;
      // A continuation of the restored latest turn (after a tool approval, say)
      // carries that turn's event, never one this tab sent before the restore.
      const latestTurn = hydratedTurnTraces?.reduce<HydratedTurnTrace | undefined>(
        (latest, trace) => (!latest || trace.promptIndex >= latest.promptIndex ? trace : latest),
        undefined,
      );
      turnEventAtTurnRef.current = latestTurn?.eventAtTurn
        ? { chatSessionId: session.chatSessionId, event: latestTurn.eventAtTurn }
        : null;
      skipNextForkDetectionRef.current = true;
      rewindRef.current = null;
      const sameRow = chatSessionIdRef.current === session.chatSessionId;
      for (const override of Object.values(overrides)) override.restoredChat = true;
      await queueSessionHydration({
        sessionId: session.chatSessionId,
        messages: uiMessages,
        resumedVersion: session.version,
        toolRenderOverrides: overrides,
        persistedSnapshotToolCallIds,
        turnTraces: hydratedTurnTraces,
      });
      if (
        chatSessionIdRef.current === session.chatSessionId &&
        (!options?.shouldApply || options.shouldApply())
      ) {
        const hydration = {
          persistedSnapshotToolCallIds,
          appSessionScopeId: appSessionScopeIdRef.current,
          messages: uiMessages,
          toolRenderOverrides: overrides,
        };
        onResetRef.current?.("hydrate", sameRow ? hydration : undefined);
      }
    },
    [
      appSessionScopeIdRef,
      queueSessionHydration,
      setSystemPrompt,
      seedReasoningEffort,
      selectedModel,
      hostedContext?.projectId,
      personalBrowserEngine,
    ],
  );

  // When controlled, mirror `executionConfig` fields into local state; when
  // a field is undefined, reset to the hook default rather than retaining
  // the prior host's value (e.g. ChatTabV2 callers pass `executionConfig`
  // computed from `activeHost`, which is transiently undefined during
  // project/host bootstrap). When uncontrolled (Playground), skip — the
  // caller drives these via imperative setters and would otherwise race
  // the sync.
  const executionSystemPrompt = executionConfig?.systemPrompt;
  const executionTemperature = executionConfig?.temperature;
  const executionRequireToolApproval = executionConfig?.requireToolApproval;
  const executionRespectToolVisibility = executionConfig?.respectToolVisibility;
  useEffect(() => {
    if (!isExecutionConfigControlled) return;
    setSystemPrompt(executionSystemPrompt ?? "");
  }, [isExecutionConfigControlled, executionSystemPrompt, setSystemPrompt]);

  useEffect(() => {
    if (!isExecutionConfigControlled) return;
    setTemperatureOverride(executionTemperature);
  }, [isExecutionConfigControlled, executionTemperature]);

  useEffect(() => {
    if (!isExecutionConfigControlled) return;
    setRequireToolApproval(executionRequireToolApproval ?? false);
  }, [isExecutionConfigControlled, executionRequireToolApproval]);

  useEffect(() => {
    if (!isExecutionConfigControlled) return;
    // Default to the spec-default `true` when the host config doesn't set
    // the field (legacy rows). Matches `emptyHostConfigInputV2`.
    setRespectToolVisibility(executionRespectToolVisibility ?? true);
  }, [isExecutionConfigControlled, executionRespectToolVisibility]);

  // Only auth and scope rerun this effect. The id, not the user object, since
  // AuthKit hands back a new object for the same member on refresh; and the
  // reset helpers through a ref, since opening a conversation swaps the chat
  // and with it their identities. Each rerun briefly clears the bootstrap and
  // unmounts what it gates, Sessions included.
  const bootstrapResetRef = useRef({
    clearPendingSessionHydration,
    setMessages,
    syncResumedVersion,
    syncRestoredToolRenderOverrides,
  });
  bootstrapResetRef.current = {
    clearPendingSessionHydration,
    setMessages,
    syncResumedVersion,
    syncRestoredToolRenderOverrides,
  };
  // Auth headers setup - reset chat after auth changes to ensure transport has correct headers
  useEffect(() => {
    let active = true;
    setIsSessionBootstrapComplete(false);
    (async () => {
      let resolved = false;
      let resolvedAuthHeaders: Record<string, string> | undefined;

      try {
        const token = await getAccessToken?.();
        if (!active) return;
        if (token) {
          resolvedAuthHeaders = { Authorization: `Bearer ${token}` };
          authIsMemberRef.current = true;
          setAuthHeaders(resolvedAuthHeaders);
          resolved = true;
        }
      } catch {
        // getAccessToken threw (e.g. LoginRequiredError) — not authenticated
      }
      // Anything past the WorkOS-token path is a guest (or unauthenticated).
      if (!resolved) authIsMemberRef.current = false;

      // In non-hosted mode, attach a guest bearer so local chat persistence and
      // history lookups use the same Convex identity as the active thread.
      // In hosted mode, only fall back to guest auth for explicit guest
      // surfaces. A regular hosted project should never silently downgrade.
      if (!resolved && active && !HOSTED_MODE) {
        const guestToken = await getGuestBearerToken();
        if (!active) return;
        if (guestToken) {
          resolvedAuthHeaders = { Authorization: `Bearer ${guestToken}` };
          setAuthHeaders(resolvedAuthHeaders);
          resolved = true;
        } else {
          resolvedAuthHeaders = undefined;
          setAuthHeaders(undefined);
        }
      } else if (!resolved && active && HOSTED_MODE && isHostedGuest) {
        const guestToken = await getGuestBearerToken();
        if (!active) return;
        if (guestToken) {
          resolvedAuthHeaders = { Authorization: `Bearer ${guestToken}` };
          setAuthHeaders(resolvedAuthHeaders);
          resolved = true;
        } else {
          resolvedAuthHeaders = undefined;
          setAuthHeaders(undefined);
        }
      } else if (!resolved && active) {
        resolvedAuthHeaders = undefined;
        setAuthHeaders(undefined);
      }

      // Only reset chat state when the resolved auth headers actually changed.
      // The first bootstrap pass always transitions undefined → resolved, but
      // there is no prior session to invalidate (chatSessionId is freshly
      // generated, messages are empty, no hydration has run). Resetting here
      // would race with state injected during the async resolution — for
      // example CLI `tools call --ui` commands that arrive while the guest
      // bearer fetch is still in flight, whose injected messages would be
      // wiped by setMessages([]).
      if (active) {
        const previousAuthHeaders = lastResolvedAuthHeadersRef.current;
        const previousHostedScope = lastResolvedHostedScopeRef.current;
        const currentHostedScope: HostedSessionScope = {
          projectId: hostedProjectId,
          targetKey: hostedTargetKeyValue,
        };
        const hasResolvedBefore = hasResolvedAuthHeadersRef.current;
        const resolvedMemberId =
          resolvedAuthHeaders && authIsMemberRef.current
            ? workOsUserId
            : undefined;
        // Token rotation updates transport headers, but must not discard the
        // same member's transcript or detach its pending authorization call.
        const authHeadersChanged =
          hasResolvedBefore &&
          (!sameChatAuthSession(previousAuthHeaders, resolvedAuthHeaders) ||
            lastResolvedMemberIdRef.current !== resolvedMemberId);
        const hostedScopeChanged =
          hasResolvedBefore &&
          !areHostedSessionScopesEqual(previousHostedScope, currentHostedScope);
        // A scenario switch that beat the FIRST auth resolution (BB-51). The
        // "no prior session to invalidate" reasoning above does not hold in
        // that case: a restored tester transcript is applied by the hydration
        // effect without waiting for auth, so scenario A's messages CAN be on
        // screen while `hasResolvedBefore` is still false — the in-flight first
        // pass was cancelled by the switch and never set the flag. Without this,
        // no reset ever arrives, the persistence effect stays parked on its
        // `awaiting` branch waiting for an empty transcript, and scenario B
        // neither resumes nor saves for the rest of the tab's life.
        const scenarioSwitchNeedsReset =
          awaitingScenarioTranscriptResetRef.current;

        if (
          authHeadersChanged ||
          hostedScopeChanged ||
          scenarioSwitchNeedsReset
        ) {
          invalidateChatHistoryPrefetch();
          skipNextForkDetectionRef.current = true;
          const reset = bootstrapResetRef.current;
          reset.clearPendingSessionHydration();
          setChatSessionId(generateId());
          reset.setMessages([]);
          setPersistedSnapshotToolCallIds([]);
          reset.syncResumedVersion(null);
          reset.syncRestoredToolRenderOverrides({});
          onResetRef.current?.("auth-bootstrap");
        }

        hasResolvedAuthHeadersRef.current = true;
        lastResolvedMemberIdRef.current = resolvedMemberId;
        lastResolvedAuthHeadersRef.current = resolvedAuthHeaders;
        lastResolvedHostedScopeRef.current = currentHostedScope;
        setIsSessionBootstrapComplete(true);
      }
    })();
    return () => {
      active = false;
    };
    // `hostedAccessVersion` is intentionally excluded. The effect resets
    // `isSessionBootstrapComplete` to `false` synchronously on every run;
    // including a value that bumps on every silent re-redeem (the
    // `scenario_access_stale` recovery path) would flip the flag false →
    // true on each refresh, briefly unmounting downstream consumers gated
    // on it (ChatTabV2). Auth-header resolution doesn't depend on the
    // version, and the scope-equality check inside the effect no longer
    // reads it either, so the effect body is exhaustive-deps-clean
    // without it.
    //
    // `hostedEnvironmentId` IS a dependency: the effect is the only path that
    // acts on a scope change, so without it selecting a different environment
    // would resolve the next turn against the new bundle while appending to the
    // previous one's transcript. (`hostedHostId` is a long-standing omission
    // here — adding it is a behavior change for host switching and is out of
    // scope for Phase 2; the target key covers it the moment it lands.)
  }, [
    getAccessToken,
    setChatSessionId,
    hostedScenarioId,
    hostedEnvironmentId,
    hostedTargetKeyValue,
    hostedProjectId,
    isAuthenticated,
    isHostedGuest,
    workOsUserId,
  ]);

  // Fetch tools metadata
  useEffect(() => {
    const fetchToolsMetadata = async () => {
      if (selectedServers.length === 0) {
        lastObservedTokenCountSelectionKeyRef.current = null;
        setToolsMetadata((previous) =>
          Object.keys(previous).length > 0 ? {} : previous,
        );
        setToolServerMap((previous) =>
          Object.keys(previous).length > 0 ? {} : previous,
        );
        setSerializedTools((previous) =>
          Object.keys(previous).length > 0 ? {} : previous,
        );
        setMcpToolsTokenCount((previous) =>
          previous !== null ? null : previous,
        );
        setMcpToolsTokenCountErrors((previous) =>
          previous !== null ? null : previous,
        );
        setMcpToolsTokenCountLoading((previous) =>
          previous ? false : previous,
        );
        return;
      }

      const shouldCountTokens =
        tokenCountSelectionKey !== "" && messages.length === 0;
      const selectionChanged =
        lastObservedTokenCountSelectionKeyRef.current !== null &&
        lastObservedTokenCountSelectionKeyRef.current !==
          tokenCountSelectionKey;
      lastObservedTokenCountSelectionKeyRef.current = tokenCountSelectionKey;
      const modelIdForTokens = shouldCountTokens
        ? isMCPJamProvidedModelMenuItem(selectedModel)
          ? String(selectedModel.id)
          : `${selectedModel.provider}/${selectedModel.id}`
        : undefined;

      if (selectionChanged && !shouldCountTokens) {
        setMcpToolsTokenCount(null);
        setMcpToolsTokenCountErrors(null);
      }
      setMcpToolsTokenCountLoading(shouldCountTokens);

      try {
        const {
          metadata,
          toolServerMap,
          serializedTools,
          tokenCounts,
          tokenCountErrors,
        } = await getToolsMetadata(selectedServers, modelIdForTokens);
        setToolsMetadata(metadata);
        setToolServerMap(toolServerMap);
        setSerializedTools(serializedTools);
        if (shouldCountTokens) {
          setMcpToolsTokenCount(
            tokenCounts && Object.keys(tokenCounts).length > 0
              ? tokenCounts
              : null,
          );
          setMcpToolsTokenCountErrors(
            tokenCountErrors && Object.keys(tokenCountErrors).length > 0
              ? tokenCountErrors
              : null,
          );
        }
      } catch (error) {
        if (!(hostedScenarioId && isAuthDeniedError(error))) {
          console.warn(
            "[useChatSession] Failed to fetch tools metadata:",
            error,
          );
        }
        setToolsMetadata({});
        setToolServerMap({});
        setSerializedTools({});
        if (shouldCountTokens) {
          setMcpToolsTokenCount(null);
          setMcpToolsTokenCountErrors(null);
        }
      } finally {
        setMcpToolsTokenCountLoading(false);
      }
    };

    fetchToolsMetadata();
  }, [
    selectedServersSignature,
    // The selection key tracks identity; rebuilt catalog rows must not refetch.
    tokenCountSelectionKey,
    hostedScenarioId,
    apiContextRevision,
  ]);

  // System prompt token count
  useEffect(() => {
    const fetchSystemPromptTokenCount = async () => {
      if (!systemPrompt || !selectedModel?.id || !selectedModel?.provider) {
        setSystemPromptTokenCount(null);
        setSystemPromptTokenCountLoading(false);
        return;
      }

      setSystemPromptTokenCountLoading(true);
      try {
        const modelId = isMCPJamProvidedModelMenuItem(selectedModel)
          ? String(selectedModel.id)
          : `${selectedModel.provider}/${selectedModel.id}`;
        const count = await countTextTokens(systemPrompt, modelId);
        setSystemPromptTokenCount(count > 0 ? count : null);
      } catch (error) {
        if (!(hostedScenarioId && isAuthDeniedError(error))) {
          console.warn(
            "[useChatSession] Failed to count system prompt tokens:",
            error,
          );
        }
        setSystemPromptTokenCount(null);
      } finally {
        setSystemPromptTokenCountLoading(false);
      }
    };

    fetchSystemPromptTokenCount();
  }, [systemPrompt, selectedModel, hostedScenarioId]);

  const previousSelectedServersRef = useRef<string[]>(selectedServers);
  useEffect(() => {
    const previousNames = previousSelectedServersRef.current;
    const currentNames = selectedServers;
    const hasChanged =
      previousNames.length !== currentNames.length ||
      previousNames.some((name, index) => name !== currentNames[index]);

    if (hasChanged) {
      onResetRef.current?.("servers-changed");
    }

    previousSelectedServersRef.current = currentNames;
  }, [selectedServers]);

  // Token usage calculation
  const tokenUsage = useMemo<TokenUsage>(() => {
    let lastInputTokens = 0;
    let totalOutputTokens = 0;

    for (const message of messages) {
      if (message.role === "assistant" && message.metadata) {
        const metadata = message.metadata as
          | {
              inputTokens?: number;
              outputTokens?: number;
            }
          | undefined;

        if (metadata) {
          lastInputTokens = metadata.inputTokens ?? 0;
          totalOutputTokens += metadata.outputTokens ?? 0;
        }
      }
    }

    return {
      inputTokens: lastInputTokens,
      outputTokens: totalOutputTokens,
      totalTokens: lastInputTokens + totalOutputTokens,
    };
  }, [messages]);

  // Computed state for UI
  // Compute share/scenario guest access from React state instead of the global
  // apiContext.
  // In hosted mode: always require auth (guest JWT or WorkOS — handled by authFetch).
  // In non-hosted mode: auth is needed for org-managed BYOK and sign-in-only MCPJam models.
  const requiresAuthForChat = HOSTED_MODE
    ? true
    : selectedModelUsesOrgRuntime ||
      (isMcpJamModel &&
        // Prefer the live catalog's guestAllowed flag (always true now that
        // guests are un-gated); fall back to the static snapshot for
        // offline/cold-start classification.
        !(
          selectedModel?.guestAllowed ??
          isMCPJamGuestAllowedModel(String(selectedModel?.id ?? ""))
        ));
  const isAuthReady =
    !requiresAuthForChat || guestMode || (isAuthenticated && !!authHeaders);
  // Guest users don't need WorkOS auth — authFetch handles guest bearer tokens
  const disableForAuthentication =
    !isAuthenticated && requiresAuthForChat && !guestMode;
  const authHeadersNotReady =
    requiresAuthForChat && isAuthenticated && !authHeaders;
  const orgOrHostedContextRequired =
    HOSTED_MODE || hostedRequiresWebChatApi || selectedModelUsesOrgRuntime;
  // A managed turn needs a Convex id per selected server on either route; a
  // standalone local turn addresses its servers by name.
  const selectedServerIdsRequired = isHostedTransport;
  // When the surface provides a send-time resolver (`ensureServerIds`), the
  // preflight resolves ad-hoc/App server names → Convex ids at send, so a
  // pre-resolved id per selected server is NOT required up front — requiring
  // it would keep submit blocked forever for servers the preflight exists to
  // persist (they only get ids once a send runs).
  // An ENVIRONMENT target is server-connected: the backend resolves and
  // connects the server set itself from one atomic read, so there is no browser
  // connection state to wait on and no name→id preflight to run. Gating submit
  // on `hostedSelectedServerIds` here would block environments whose servers are
  // plugin-contributed — those are intentionally hidden from
  // `servers:getProjectServers`, so they can never appear in the browser's
  // name-keyed catalog and the gate would never open.
  const hostedContextNotReady =
    (orgOrHostedContextRequired &&
      (!hostedProjectId ||
        (!hostedEnvironmentId &&
          selectedServerIdsRequired &&
          selectedServers.length > 0 &&
          !hostedEnsureServerIds &&
          hostedSelectedServerIds.length !== selectedServers.length))) ||
    // A hidden environment still being composed: a send now would go out as a
    // client turn without the chat's plugins.
    (hiddenEnvironmentActive &&
      hiddenEnvironmentId === null &&
      !hostedHiddenEnvironment?.blockingError);
  const isStreaming = status === "streaming" || status === "submitted";

  const ownedElicitations = useOwnedChatElicitations({
    enabled:
      isAuthenticated && (HOSTED_MODE || hostedRequiresWebChatApi),
    projectId: hostedProjectId ?? undefined,
    chatSessionId,
  });

  const respondToElicitation = useCallback(
    async (answer: {
      rendezvousId: string;
      action: HostedElicitationAction;
      content?: Record<string, unknown>;
    }) => {
      setElicitationResponding(true);
      try {
        const result = await respondToChatElicitation(convexClient, answer);
        // Close on a losing race too (already expired / answered elsewhere):
        // the row is terminal either way, so keeping the dialog open would
        // only invite a second doomed submit.
        setPendingElicitations((queue) =>
          queue.filter((e) => e.rendezvousId !== answer.rendezvousId),
        );
        if (!result.ok) {
          toast.info(
            result.reason === "expired"
              ? "That request timed out, so it was cancelled."
              : "That request was already resolved.",
          );
        }
        return result.ok;
      } catch (error) {
        console.warn("[elicitation] respond failed", error);
        toast.error("Couldn't send your response. The request will time out.");
        return false;
      } finally {
        setElicitationResponding(false);
      }
    },
    [convexClient],
  );

  const dismissUrlElicitationRequired = useCallback((toolCallId?: string) => {
    setUrlElicitationRequired((current) =>
      current.filter((e) => e.toolCallId !== toolCallId),
    );
  }, []);

  /**
   * Abort: the user withdrew the turn, so any suspended MRTR round still on
   * the rail is withdrawn with it. (Stream END is deliberately NOT a trigger —
   * a suspended operation's stream always ends while its round is pending.)
   */
  const { canStopApproval, stopApproval, stopActiveTurn, stopping: stoppingHarness, stopFailed } = useHarnessApprovalStop({
    owner: directHarnessOwner,
    localConsentRevoked: localHarnessExecution?.consentRevoked === true,
    consentRevokedError: formatErrorMessage(error)?.code === LOCAL_FOLDER_CONSENT_REVOKED,
    dispatchBlocked: harnessStopBlockedRef,
    messages,
    setMessages,
  });
  const stopChat = useCallback(() => {
    if (status === "ready" && canStopApproval) {
      void stopApproval();
      return;
    }
    const requestId = harnessStartupRequestRef.current;
    if (requestId && (status === "submitted" || status === "streaming")) {
      void stopActiveTurn(requestId);
      if (directHarnessOwner && workOsUserId) {
        const { projectId, chatSessionId } = directHarnessOwner;
        void recoverStoppedTurn({ subject: workOsUserId, projectId, chatSessionId }, requestId)
          .catch((error: unknown) => reportCaught(error, { source: "interrupted_chat_persistence" }));
      }
    }
    turnAuthorizationRenewal.stop();
      harnessStartupRequestRef.current = null;
    setHarnessStartupPhase(null);
    savedClientSendGuard.cancel();
    sendPreparationGuard.cancel();
    const store = useHostedMrtrStore.getState();
    for (const round of store.rounds) void store.cancel(round.key);
    stop();
  }, [stop, savedClientSendGuard, sendPreparationGuard, status, canStopApproval, stopApproval, stopActiveTurn, directHarnessOwner, recoverStoppedTurn, workOsUserId]);

  const readAppMessageReplyState = (): AppMessageReplyState => {
    // Auth recovery claims its turn in an effect, before the SDK can
    // publish "submitted". Read its lock when dispatch checks readiness.
    if (scopeStepUpResumeInFlightRef.current) return "busy";

    const lastFinish = lastFinishRef.current;
    const finishedHere = lastFinish?.chatSessionId === chatSessionId;
    if (
      status === "error" ||
      (!isStreaming && finishedHere && lastFinish.interrupted)
    ) {
      return "interrupted";
    }
    // The SDK can publish "ready" between linked tool requests.
    return isStreaming ||
      activeSendSessions.current.has(chatSessionId) ||
      canStopApproval ||
      lastStepHasPendingApproval({ messages }) ||
      (finishedHere &&
        (decideChatAutoResume(messages).resume ||
          lastStepClientToolCalls(messages).some(
            (part) => part.state === "input-available",
          )))
      ? "busy"
      : "ready";
  };

  const submitBlocked =
    Boolean(stoppedTurnSendBlock) || stoppingHarness || stopFailed ||
    disableForAuthentication ||
    isAuthLoading ||
    authHeadersNotReady ||
    hostedContextNotReady ||
    requestChoice.kind === "blocked" ||
    isNoRunnableHarnessModel(selectedModel) ||
    // The organization's AI key policy leaves no model to send to.
    orgPolicyBlocksSend;
  const inputDisabled = submitBlocked;

  // Only once the response has settled, and only for the session it was
  // recorded on — the ref outlives a switch to another conversation.
  const heldBack = autoResumeHeldBackRef.current;
  const autoResumeNotice =
    status === "ready" && heldBack && heldBack.chatSessionId === chatSessionId
      ? describeAutoResumeStop(heldBack.reason)
      : null;

  useEffect(() => {
    if (status !== "submitted" && status !== "streaming") {
      setHarnessStartupPhase(null);
      turnAuthorizationRenewal.stop();
      harnessStartupRequestRef.current = null;
      // The server cancels pending elicitations when their stream ends.
      setPendingElicitations((queue) => (queue.length > 0 ? [] : queue));
    }
  }, [status]);
  useEffect(() => {
    setActiveChatSessionId(chatSessionId);
    setHarnessStartupPhase(null);
    turnAuthorizationRenewal.stop();
    harnessStartupRequestRef.current = null;
    return () => {
      setActiveChatSessionId(null);
      disposeLocalElicitationOwners(chatSessionId);
    };
  }, [
    chatSessionId,
    disposeLocalElicitationOwners,
    setActiveChatSessionId,
  ]);

  // What the Send would run against (`buildHostedBody`), for a hosted chat on
  // a client or an environment. A plugin chat's hidden environment is left out.
  const harnessBoxPreparation: HarnessBoxPreparationRequest | null =
    HOSTED_MODE && isAuthenticated && hostedProjectId && !hostedScenarioId &&
    isHarness(harnessId) &&
    messages.length === 0 && !options.comparePane && !hiddenEnvironmentActive &&
    (hostedExecutionTarget || hostedHostId)
      ? {
          chatSessionId,
          body: {
            projectId: hostedProjectId,
            chatSessionId,
            selectedServerIds: hostedSelectedServerIds,
            model: selectedModel,
            ...(requestChoice.kind === "picked"
              ? { modelSelection: requestChoice.selection }
              : {}),
            ...(hostedExecutionTarget
              ? {
                  executionTarget: hostedExecutionTarget,
                  ...(hostedEnvironmentId && hostedEnvironmentOverrides
                    ? { environmentOverrides: hostedEnvironmentOverrides }
                    : {}),
                }
              : { hostId: hostedHostId }),
          },
        }
      : null;

  return {
    harnessBoxPreparation,
    harnessStartupPhase: status === "submitted" || status === "streaming" ? harnessStartupPhase : null,
    // Chat state
    messages,
    setMessages,
    rewindToMessage,
    branchFromThread,
    sendMessage,
    stop: stopChat,
    canStopApproval,
    readAppMessageReplyState,
    status,
    error,
    autoResumeNotice,
    appSessionScopeId,
    chatSessionId,

    // Model state
    selectedModel,
    setSelectedModel,
    isSelectedModelResolved,
    isUsingOpenCodeDefault,
    selectedModelIds,
    setSelectedModelIds,
    multiModelEnabled,
    setMultiModelEnabled,
    availableModels,
    modelHarnessScope,
    // The authorized catalog before this session's harness filter, so another
    // client's Compare column can apply its own (`resolvePlaygroundClientColumn`).
    catalogModels: composedModels,
    isMcpJamModel,
    outOfCreditsReason,

    // Auth state
    isAuthenticated,
    isAuthLoading,
    authHeaders,
    isAuthReady,
    // A target change is unready in the first render, before the auth effect
    // can reset its state. History restoration must not hydrate in that gap.
    isSessionBootstrapComplete:
      isSessionBootstrapComplete &&
      areHostedSessionScopesEqual(lastResolvedHostedScopeRef.current, {
        projectId: hostedProjectId,
        targetKey: hostedTargetKeyValue,
      }),

    // Config
    systemPrompt,
    setSystemPrompt,
    temperature,
    setTemperature,
    reasoningEffort,
    reasoningEffortLevels,
    setReasoningEffort,
    seedReasoningEffort,
    reasoningEffortLevelsFor,
    setReasoningEffortForModel,
    hasPickedModel: pickedTarget === hostedTargetKeyValue,

    // Tools metadata
    toolsMetadata,
    toolServerMap,

    // Token counts
    tokenUsage,
    mcpToolsTokenCount,
    mcpToolsTokenCountLoading,
    mcpToolsTokenCountErrors,
    systemPromptTokenCount,
    systemPromptTokenCountLoading,

    // Tool approval
    requireToolApproval,
    setRequireToolApproval,
    addToolApprovalResponse,

    // Actions
    discardRejectedTurn,
    resetChat,
    startChatWithMessages,
    detachToLocalFork,
    recoverStoppedChat,
    loadChatSession,
    syncResumedVersion,
    consumePersistReceipt,
    consumeTurnAborted,

    // Resumed thread version
    resumedVersion,

    // Restored widget render overrides
    restoredToolRenderOverrides,

    // Live trace state
    liveTraceEnvelope,
    claudeRaw: options.claudeRawScope !== undefined ? {
      entries: liveTraceState.requestPayloadHistory,
      turns: liveTraceState.turnOrder.map(turnId => {
        const claude = liveTraceState.turns[turnId]?.claude;
        return { turnId, inventory: claude && claude.scope === claudeScope ? claude.inventory : undefined };
      }),
      generatedPreview,
    } : undefined,
    requestPayloadHistory,
    hasTraceSnapshot,
    hasLiveTimelineContent,
    traceViewsSupported,

    // Elicitation (hosted): a server is blocking a tool call on this user.
    pendingElicitations: mergeChatElicitations(
      pendingElicitations,
      ownedElicitations,
    ),
    respondToElicitation,
    elicitationResponding,
    urlElicitationRequired,
    dismissUrlElicitationRequired,

    // Computed state
    isStreaming,
    disableForAuthentication,
    stoppedTurnSendBlock,
    confirmOtherChatsChecked,
    confirmingOtherChatsChecked,
    submitBlocked,
    submitBlockReason: submitBlocked
      ? stoppedTurnSendBlock ||
        (disableForAuthentication
          ? "Sign in to send messages in this chat."
          : stoppingHarness || stopFailed
            ? "Check that the previous reply stopped before sending another message."
            : orgPolicyPending || isAuthLoading || authHeadersNotReady || hostedContextNotReady
              ? "Wait for this chat to finish loading."
              : orgPolicyBlocksSend
                ? "Choose a model your organization allows."
                : "Choose a model this client can use.")
      : undefined,
    inputDisabled,
    hiddenEnvironmentActive,
  };
}
