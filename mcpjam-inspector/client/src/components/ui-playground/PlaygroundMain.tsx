import { usePublishEventAgent } from "@/components/playground/events/event-agent-bridge";
import { getFreeHistoryAccessState } from "@/components/billing/HistoryAccessNotice";
import { SurfaceLimitNotice } from "@/components/billing/SurfaceLimitNotice";
import { buildOrganizationPath, navigateApp } from "@/lib/app-navigation";
import {
  HISTORY_ACCESS_EXPIRED_LINK_COPY,
  HISTORY_ACCESS_LIMITED_ERROR_CODE,
} from "@/lib/billing-entitlements";
import type { EventAtTurn } from "@/shared/event-at-turn";
import type { AppMessageAtTurn } from "@/shared/app-message-at-turn";
import { useEventSwitch } from "@/components/playground/events/event-return";
import { usePlaygroundEventAgentTools } from "@/components/playground/events/PlaygroundEventsProvider";
import { chatOffersEventAgentTools } from "@/components/playground/events/agent-tools-gate";
import { capturesModelDispatch, HARNESS_DESCRIPTORS } from "@/shared/harness-descriptors";
import { retainInjectedAppOverrides } from "./retain-injected-app-overrides";
import type { ChatSessionHydration } from "@/hooks/use-chat-session";
import { usePublishActiveChatSession } from "@/hooks/use-publish-active-chat-session";
import {
  hasComparisonAuthRecoveryRequest,
  markComparisonColumnSettled,
  readComparisonAuthRecovery,
  registerComparisonLayout,
  clearComparisonAuthRecovery,
  type ComparisonAuthRecovery,
} from "@/lib/comparison-auth-recovery";
import { useMultiModelSessions } from "@/hooks/use-multi-model-sessions";
import { useRecoveryColumnReads } from "@/hooks/use-recovery-column-reads";
import { useRetainedCompareClients } from "@/hooks/use-retained-compare-clients";
import { useThreadSend } from "@/hooks/use-history-target";
import { useLocalAutoApproveConsent } from "@/hooks/useLocalAutoApproveConsent";
import { PluginOnboardingHandoff } from "@/components/host-workspace/plugin-onboarding-handoff";
import { WorkspaceFileActionsProvider } from "@/components/host-workspace/file-actions";
import type { RunPluginOnboarding } from "@/components/host-workspace/use-plugin-onboarding";
import {
  createPluginOnboardingRun,
  createPluginOnboardingSend,
  type SendPluginOnboarding,
} from "./playground-onboarding";
import { useComposerMentions } from "@/components/host-workspace/use-composer-mentions";
import {
  usePluginIconsById,
  pluginDisplayNamesById,
} from "@/components/host-workspace/plugin-icon-directory";
import { useProjectPlugins } from "@/hooks/usePluginImportApi";
import { usePlaygroundHiddenEnvironment } from "@/hooks/use-playground-hidden-environment";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import type { ActivePluginServer } from "@/hooks/useActivePlugins";
import { buildExtensionServers } from "./playground-plugins";
import { buildComparePaneTarget } from "@/lib/compare-pane-target";
import {
  connectedTesterServerNames,
  oauthRequiredFromChatError,
  withSingleServerName,
  type TesterChatRules,
} from "@/components/hosted/tester-chat";
import { buildAssistantPromptIndex } from "@/components/chat-v2/turn-ordinals";
import { useScenarioHostStyle } from "@/contexts/scenario-client-style-context";
import { skippedPluginsForNotice } from "@/lib/plugins/hidden-environment";
import {
  showPluginNotice,
  type PluginNoticeData,
} from "@/lib/plugins/plugin-notice-display";
import { usePluginMessage } from "@/hooks/use-plugin-message";
import type { AppMessageSender } from "@/lib/app-message-dispatch";
import { useSingleFlight } from "@/hooks/use-single-flight";
import { useAppMessageDraft } from "@/components/host-workspace/use-app-message-draft";
import { useChatThreadTransition } from "@/hooks/use-chat-thread-transition";
import {
  PLUGIN_MESSAGE_PREPARATION_MS,
  type PluginMessageIntent,
} from "@/shared/plugin-message";
import {
  ChatPluginFormHosts,
  OwnedPluginFormHost,
} from "@/components/elicitation/OwnedPluginFormHost";
import { TakeoverFormSlot } from "@/components/elicitation/TakeoverFormSlot";
import { cancelComposerForms } from "@/components/elicitation/composer-form-store";
import { shouldUseOwnedExtensionModelRoute } from "@/components/host-workspace/model-route";
import {
  displayBehaviorForHost,
  entrypointWithoutFullscreenForHost,
  pluginExtensionsForHost,
  pluginExtensionProfileForHost,
  type PluginExtensionsHostConfig,
} from "@/lib/client-config-v2-plugin-extensions";
import { usePluginExtensionsAccess } from "@/hooks/usePluginExtensionsAccess";
import {
  OwnedModelAppPortsProvider,
  useOwnedModelAppWorkspace,
} from "@/components/host-workspace/OwnedModelApp";
import { ClientWorkspace } from "@/components/client-workspace/ClientWorkspace";
import { ClientPageDevtoolsProvider } from "@/components/client-workspace/client-page-devtools";
import type { PlaygroundToolsHandle } from "@/components/playground-tools/playground-tools-handle";
import { useThreadAppWorkspace } from "@/components/host-workspace/ThreadAppPanel";
import {
  dismissRail,
  revealRail,
  useExtensionChatRelease,
  useExtensionOwners,
  useExtensionRegistration,
  usePublishPluginIcons,
  useExtensionSlot,
  useExtensionStore,
  useExtensionWorkspaceState,
  type ExtensionPorts,
} from "@/components/host-workspace/ExtensionWorkspaceProvider";
import { useElementViewportRect } from "@/components/host-workspace/use-element-rect";
import {
  WidgetFullscreenPlacementContext,
  type WidgetFullscreenPlacement,
} from "@mcpjam/widget-react";
import {
  chatOwnerScope,
  archivedChatAppScope,
  chatOwnerWorkspace,
  globalOwnerWorkspace,
  type ExtensionOwnerIdentity,
} from "@/components/host-workspace/extension-owners";
import { openChatDeepLink } from "@/components/host-workspace/chat-deep-links";
import { ChatDeepLinkProvider } from "@/components/chat-v2/thread/chat-links";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { asLocalHarnessClientId, ensureLocalHarnessReady, LocalFolderConsentRevokedError, type LocalHarnessConsentExpectations } from "@/lib/local-harness-consent";
import { LOCAL_FOLDER_CONSENT_REVOKED } from "@/shared/local-harness-consent-terms";
import { useBrowserWorkspaceStore } from "@/stores/browser-workspace-store";
import { resolveRestoredModel } from "@/lib/model-selection";
import {
  findModelForStoredChoice,
  modelRowKey,
} from "@/components/chat-v2/shared/model-selection";
import {
  comparisonKey,
  type ModelReasoningEffort,
} from "@mcpjam/sdk/browser";
import { useCompareSelections } from "@/hooks/use-compare-selections";
import { useModelPickerEfforts } from "@/hooks/use-model-picker-efforts";
import {
  compareSelectionForRow,
  mergePickedRows,
  replaceLeadCompareSelection,
  resolveCompareCards,
  resolveCompareSelectionRow,
  setCompareCardEffort,
  MAX_COMPARE_SELECTIONS,
  type CompareCard,
} from "@/lib/compare-cards";
import {
  selectionReasoningEffort,
  withReasoningEffort,
} from "@/lib/reasoning-effort-selection";
import { useBrowserEngine } from "@/hooks/useBrowserEngine";
import { useBrowserToolIds } from "@/hooks/useBrowserToolIds";
/**
 * PlaygroundMain
 *
 * Main center panel for the UI Playground that combines:
 * - Deterministic tool execution (injected as messages)
 * - LLM-driven chat continuation
 * - Widget rendering via Thread component
 *
 * Uses the shared useChatSession hook for chat infrastructure.
 * Device/display mode handling is delegated to the Thread component
 * which manages PiP/fullscreen at the widget level.
 */
import { useConversationTargetRestoration } from "@/hooks/use-conversation-target-restoration";
import { playgroundSelection, usePlaygroundClientSession } from "@/hooks/use-playground-client-session";
import { useAppStepRecording, useDecisionRecording } from "@/hooks/use-decision-recording";

import {
  FormEvent,
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import type { CSSProperties, ReactNode } from "react";
import { Braces, Loader2, RotateCcw } from "lucide-react";
import {
  ElicitationRequestDialog,
  UrlElicitationRequiredDialog,
} from "@/components/elicitation/ElicitationRequestDialog";
import { CompareElicitationLane, CompareElicitationQueue } from "./compare-elicitation-queue";
import { PlaygroundLocalElicitation } from "./PlaygroundLocalElicitation";
import { HostedMrtrHost } from "@/components/elicitation/HostedMrtrHost";
import { MrtrElicitationHost } from "@/components/elicitation/MrtrElicitationHost";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@mcpjam/design-system/alert-dialog";
import { useInspectorAuth } from "@/hooks/use-inspector-auth";
import { getApiAuthorizationHeader } from "@/lib/apis/web/api-authorization";
import type { UIMessage } from "ai";
import { toast } from "sonner";
import { usePlaygroundWebClientGate } from "./use-playground-web-client-gate";
import { ModelDefinition } from "@/shared/types";
import { cn } from "@/lib/utils";
import { getProviderLogo } from "@/lib/provider-registry";
import {
  extractLimitBytesFromDetails,
  extractRejectedChatTurn,
  isRequestBodyTooLargeError,
} from "@/lib/chat-request-too-large";
import { Thread } from "@/components/chat-v2/thread";
import { useAppSessionReopenKey } from "@/components/chat-v2/thread/app-session-scope";
import { ChatInput } from "@/components/chat-v2/chat-input";
import { collectInputHistory } from "@/components/chat-v2/chat-input/input-history";
import { StickToBottom } from "use-stick-to-bottom";
import { ScrollToBottomButton } from "@/components/chat-v2/shared/scroll-to-bottom-button";
import {
  formatErrorMessage,
  buildMcpPromptMessages,
  buildSkillContextMessages,
  DEFAULT_CHAT_COMPOSER_PLACEHOLDER,
  MINIMAL_CHAT_COMPOSER_PLACEHOLDER,
  cloneUiMessages,
  extractUserMessageText,
  UPSTREAM_ERROR_PAGE_CODE,
} from "@/components/chat-v2/shared/chat-helpers";
import { pickCompareTipSource } from "./repeat-prompt-match";
import {
  MultiModelStarterPromptsBlock,
  MultiModelStartersEmptyLayout,
} from "@/components/chat-v2/multi-model-starters-empty";
import { TopupGatedErrorBox as ErrorBox } from "@/components/billing/TopupGatedErrorBox";
import { ToolRenameNotice } from "@/components/chat-v2/tool-rename-notice";
import { ConfirmChatResetDialog } from "@/components/chat-v2/chat-input/dialogs/confirm-chat-reset-dialog";
import {
  DETACH_FORK_FAILED_MESSAGE,
  type ChatSessionResetReason,
  useChatSession,
} from "@/hooks/use-chat-session";
import {
  RESUMED_THREAD_CONFLICT_MESSAGE,
  RESUMED_THREAD_UNSAVED_MESSAGE,
  useResumedThreadPersistence,
} from "@/hooks/use-resumed-thread-persistence";
import { Button } from "@mcpjam/design-system/button";
import { OTHER_CHAT_UNKNOWN_TURN_NOTICE, UNKNOWN_TURN_NOTICE } from "@/hooks/use-harness-approval-stop";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import { createDeterministicToolMessages } from "./playground-helpers";
// Only compare's lane-data helper: its layout and cards come from devtools.
import { clientCompareLane } from "./playground-compare-layout";
import type { MCPPromptResult } from "@/components/chat-v2/chat-input/prompts/mcp-prompts-popover";
import type { SkillResult } from "@/components/chat-v2/chat-input/skills/skill-types";
import {
  type FileAttachment,
  attachmentsToFileUIParts,
  createFileAttachment,
  revokeFileAttachmentUrls,
} from "@/components/chat-v2/chat-input/attachments/file-utils";
import { keepUnsent, keepUnsentText } from "@/components/chat-v2/composer-sent";
import {
  useUIPlaygroundStore,
  type DeviceType,
  type DisplayMode,
} from "@/stores/ui-playground-store";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";
import {
  getScenarioChatBackground,
  getScenarioHostFamily,
  getScenarioHostLogo,
  type ScenarioHostStyle,
} from "@/lib/scenario-client-style";
import { DEFAULT_HOST_STYLE, type ChatUiOverride } from "@/lib/client-styles";
import { detectUiTypeFromTool } from "@/lib/mcp-ui/mcp-apps-utils";
import { PRESET_DEVICE_CONFIGS } from "@/components/shared/ClientContextHeader";
import { track } from "@/lib/analytics";
import { useTrafficLogStore } from "@/stores/traffic-log-store";
import { useActiveChatSessionStore } from "@/stores/active-chat-session-store";
import { useSignOutStore } from "@/stores/sign-out-store";
import { MCPJamFreeModelsPrompt } from "@/components/chat-v2/mcpjam-free-models-prompt";
import { FullscreenChatOverlay } from "@/components/chat-v2/fullscreen-chat-overlay";
import { useSharedAppState } from "@/state/app-state-context";
import { Settings2 } from "lucide-react";
import { ToolRenderOverride } from "@/components/chat-v2/thread/tool-render-overrides";
import { useConvex, useConvexAuth, useQuery } from "convex/react";
import { useOrgModelsHandoff } from "@/hooks/use-org-models-handoff";
import {
  OrgAiRefusalHandoffProvider,
  orgAiRefusalHandoff,
} from "@/contexts/org-ai-refusal-context";
import {
  useHost,
  useHostList,
  type HostListItem,
} from "@/hooks/useClients";
import { gateMcpToolResultImageRenderingByModelVisibility } from "@/lib/client-config-v2";
import { usePreviewedHostId } from "@/hooks/use-previewed-client-id";
import { useComputerEngine } from "@/hooks/useComputerEngine";
import { localHarnessSetupBlocksSend, useLocalHarnessController } from "@/hooks/useLocalHarnessTarget";
import {
  LocalHarnessTrustDialog,
  LocalHarnessAutoApproveDialog,
} from "@/components/harness/LocalHarnessTrustDialog";
import {
  LocalHarnessComposerNotice,
  LocalHarnessReadyNotice,
} from "@/components/harness/LocalHarnessComposerNotice";
import type { ExecutionTargetChipData } from "@/components/chat-v2/chat-input/execution-target-chip";
import {
  isAnotherUsersReopenedThread,
  isLocalHarnessScope,
} from "@/lib/local-harness-scope";
import { HOSTED_MODE } from "@/lib/config";
import { usePlaygroundEnvironment } from "@/hooks/use-playground-environment";
import { usePlaygroundLocalElicitationQueue } from "@/hooks/use-playground-local-elicitation";
import { useIsMemberActor } from "@/hooks/use-is-member-actor";
import { useProjectEnvironmentsVisible } from "@/hooks/useProjectEnvironmentsEnabled";
import { useWebmcpInspectorStore } from "@/stores/webmcp-inspector-store";
import { PlaygroundEnvironmentSection } from "@/components/playground/PlaygroundEnvironmentSection";
import { ConversationTargetNotice } from "@/components/playground/ConversationTargetNotice";
import {
  describeConversationTargetDisclosure,
  readConversationExecutionTarget,
  readHiddenEnvironmentConversationTarget,
  type ComposerExecutionTarget,
  type ConversationExecutionTarget,
} from "@/lib/conversation-execution-target";
import { harnessTargetOfHost } from "@/lib/harness-model-locks";
import { useComputersEnabled } from "@/hooks/useComputersEnabled";
import { useBrowserTools } from "@/hooks/useBrowserTools";
import { useComputerAttachmentUpload } from "@/hooks/useComputerAttachmentUpload";
import {
  buildComputerAttachmentNote,
  isComputerAttachmentUploadActive,
} from "@/lib/computer-attachments";
import {
  getBillingErrorMessage,
  isComputerStartLimitError,
} from "@/lib/billing-entitlements";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import { isRetryableOrgKeysRefusal } from "@/lib/org-keys-refusal";
import { CONTINUATION_CHANGED_CODE } from "@/lib/continuation-changed";
import { useAgentToolPromptBridge } from "@/stores/agent-tool-prompt-bridge";
import { useComparePanes } from "@/hooks/use-compare-panes";
import { useCompareEnvironmentPanes } from "@/hooks/use-compare-environment-panes";
import { useCompareEnvironmentHandoff } from "@/hooks/use-compare-environment-handoff";
import { resolveEnvironmentPaneColumn } from "@/lib/compare-environment-columns";
import { useComparePaneStore } from "@/stores/compare-pane-store";
import { usePlaygroundHostSlots } from "@/hooks/use-playground-host-slots";
import { usePlaygroundBrowserToolSlots } from "@/hooks/use-playground-browser-tool-slots";
import { clientDisplayName } from "@/lib/client-display-name";
import {
  chipClientLimit,
  paneHostId,
  paneTargetKey,
  promoteLeadPane,
  singleChatPanes,
  type ComparePaneTarget,
} from "@/lib/compare-panes";
import { useComparePaneSkillsSection } from "./compare-pane-skills";
import { useComparePaneControls } from "./use-compare-pane-controls";
import { useComparePaneDisplayStore } from "@/stores/compare-pane-display-store";
import { resolveComparePaneTheme } from "@/lib/compare-pane-theme";
import { usePlaygroundClientInitialization } from "./use-playground-client-initialization";
import { useMissingLeadFallback } from "./use-missing-lead-fallback";
import { playgroundClientInitNotice } from "./playground-client-init-notice";
import { needsSignIn, signInModelNotice } from "./sign-in-model-notice";
import { useProjectServers } from "@/hooks/useViews";
import { useServerActionsOptional } from "@/state/server-actions-context";
import { shouldQueryProjectId, useProjectMembers } from "@/hooks/useProjects";
import { buildProjectOwnerProfileByUserId } from "@/components/chat-v2/history/project-thread-owner-avatar";
import { buildSenderAvatarResolver } from "@/components/chat-v2/shared/sender-avatar";
import { useHostedOrgModelConfig } from "@/hooks/use-hosted-org-model-config";
import { orgRequiresOwnKeys } from "@/shared/org-ai-key-policy";
import { isOrgKeysDisallowedRow } from "@/components/chat-v2/shared/available-models";
import { resolvePlaygroundClientColumn } from "@/lib/playground-client-columns";
import { effectiveHarnessId, type LocalHarnessId } from "@/shared/harness-descriptors";
import { harnessDisplayName } from "@/shared/harness-model-support";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";
import { useHostContextStore } from "@/stores/client-context-store";
import {
  extractEffectiveHostDisplayMode,
  extractHostTheme,
  type ProjectHostContextDraft,
} from "@/lib/client-config";
import {
  POST_CONNECT_GUIDE_COPY,
  PostConnectGuide,
} from "@/components/ui-playground/PostConnectGuide";
import {
  ScenarioChatUiOverrideProvider,
  ScenarioHostStyleProvider,
  ScenarioHostThemeProvider,
} from "@/contexts/scenario-client-style-context";
import { ScenarioHostCapabilitiesOverrideProvider } from "@/contexts/scenario-client-capabilities-override-context";
import { useComposerOnboarding } from "@/hooks/use-composer-onboarding";
import { useHarnessBoxPreparation } from "@/hooks/use-harness-box-preparation";
import { useNativeHarnessHandoff } from "./use-native-harness-handoff";
import { useModelSelectorLayoutLock } from "@/hooks/use-model-selector-layout-lock";
import {
  getAppDraftInteractivity,
  getChatComposerInteractivity,
  useChatStopControls,
} from "@/hooks/use-chat-stop-controls";
import { HandDrawnSendHint } from "./HandDrawnSendHint";
import { PlaygroundCenterHeaderBar } from "@/components/playground/PlaygroundCenterHeaderBar";
import type { PlaygroundServerSelectorProps } from "@/components/ActiveServerSelector";
import {
  buildPreludeTraceEnvelope,
  hostStyleSupportsModelVisibleMcpToolImages,
  type PreludeTraceExecution,
} from "@/components/ui-playground/live-trace-prelude";
import {
  createCompareBroadcast,
  compareBroadcastRecipient,
  type CompareBroadcastDelivery,
} from "./compare-broadcast";
import { type BroadcastChatTurnRequest } from "@/components/chat-v2/multi-model-chat-card";
import { type MultiModelCardSummary } from "@/components/chat-v2/model-compare-card-header";
import type { PlaygroundDeterministicExecutionRequest } from "@/components/ui-playground/multi-model-playground-card";
import type { CompareLaneLocalConsentScope } from "./compare-lane-local-consent";
import type { EnsureServersReadyResult } from "@/hooks/use-app-state";
import type { EvalChatHandoff } from "@/lib/eval-chat-handoff";
import { claudeRawViewer, matchesClaudeHistory } from "./claude-raw-access";
import { shouldRunPreview } from "./preview-autorun";
import { usePlaygroundAutoRun } from "./use-compare-auto-run";
import {
  chatHistoryAction,
  getChatHistoryState,
  type ChatHistorySession,
  type ChatHistoryDetailSession,
  type ChatHistoryWidgetSnapshot,
  type ChatHistoryTurnTrace,
} from "@/lib/apis/web/chat-history-api";
import {
  presendStateIsCurrent,
  withPresendSyncTimeout,
} from "@/lib/chat-history-presend";
import { resolveRestorableServerNames } from "@/components/chat-v2/history/session-restore";
import {
  getCachedChatHistoryDetail,
  getLinkedChatHistoryDetail,
  prefetchChatHistorySession,
} from "@/components/chat-v2/history/chat-history-prefetch";
import {
  usePlaygroundConversationUrl,
  type ConversationRestoreOutcome,
} from "@/components/ui-playground/use-playground-conversation-url";
import { usePlaygroundChatHistoryBridgeStore } from "@/components/playground/playground-chat-history-bridge";
import {
  resolveSelectablePlaygroundModel,
  usePlaygroundAgentControlsBridgeStore,
} from "@/components/playground/playground-agent-controls-bridge";
import { WebApiError } from "@/lib/apis/web/base";
import { useDirectChatSessionSubscription } from "@/hooks/use-direct-chat-session-subscription";
import { WidgetSurfaceProvider } from "@/contexts/widget-surface-context";
import { ChatAppDisplayBehaviorProvider } from "@/contexts/chat-app-display-behavior-context";
import { combineRecorders, type RecorderProps } from "@/components/chat-v2/thread/recorder-types";
import {
  isToolPart,
  isDynamicTool,
  getToolInfo,
} from "@/components/chat-v2/thread/thread-helpers";
import { useWidgetModelContextQueue } from "@/hooks/use-widget-model-context-queue";
import { useHostedModelCatalog } from "@/hooks/use-hosted-model-catalog";
import { artifactStableKey } from "@/lib/artifact-urls";
import { OUT_OF_CREDITS_MODEL_REASON } from "@/components/chat-v2/shared/available-models";

// On post-stream reconcile, the Convex-side detail row may not yet reflect the
// version bump from the turn that just finished. Retry a couple of times.

const NO_PLUGIN_SERVERS: ActivePluginServer[] = [];

function buildHistoryContentSignature(
  session: ChatHistoryDetailSession,
  widgetSnapshots?: ChatHistoryWidgetSnapshot[],
) {
  const snapshotSignature = (widgetSnapshots ?? [])
    .map((snapshot) =>
      [
        snapshot._id,
        snapshot.toolCallId,
        snapshot.resourceUri ?? "",
        // Artifact links are re-minted with new expiries; the object they
        // point at is what says whether the content changed.
        artifactStableKey(snapshot.widgetHtmlUrl ?? ""),
        artifactStableKey(snapshot.toolOutputUrl ?? ""),
      ].join(":"),
    )
    .sort()
    .join("|");
  return [
    session._id,
    session.chatSessionId,
    artifactStableKey(session.messagesBlobUrl ?? ""),
    snapshotSignature,
  ].join("::");
}

/** Custom device config - dimensions come from store */
const CUSTOM_DEVICE_BASE = {
  label: "Custom",
  icon: Settings2,
};

type ThreadThemeMode = "light" | "dark";

interface PlaygroundCompareThemeScopeProps {
  children: ReactNode;
  hostStyle: ScenarioHostStyle;
  hostCapabilitiesOverride: Record<string, unknown> | undefined;
  chatUiOverride: ChatUiOverride | undefined;
  effectiveThreadTheme: ThreadThemeMode;
  hostShellStyle: CSSProperties;
}

/**
 * A study already provides the capability override from its session. Wrapping
 * again with the visitor's Playground preference, even `undefined`, replaces
 * that value. Ordinary Playground chats keep the preference provider.
 */
function PlaygroundCapabilitiesScope({
  inheritOuter,
  value,
  children,
}: {
  inheritOuter: boolean;
  value: Record<string, unknown> | undefined;
  children: ReactNode;
}) {
  if (inheritOuter) return children;
  return (
    <ScenarioHostCapabilitiesOverrideProvider value={value}>
      {children}
    </ScenarioHostCapabilitiesOverrideProvider>
  );
}

function PlaygroundCompareThemeScope({
  children,
  hostStyle,
  hostCapabilitiesOverride,
  chatUiOverride,
  effectiveThreadTheme,
  hostShellStyle,
  inheritCapabilities,
}: PlaygroundCompareThemeScopeProps & { inheritCapabilities?: boolean }) {
  const themePreset = usePreferencesStore((s) => s.themePreset);
  return (
    <ScenarioHostStyleProvider value={hostStyle}>
      <PlaygroundCapabilitiesScope
        inheritOuter={inheritCapabilities === true}
        value={hostCapabilitiesOverride}
      >
        <ScenarioChatUiOverrideProvider value={chatUiOverride}>
          <ScenarioHostThemeProvider value={effectiveThreadTheme}>
            <div
              className={cn(
                "scenario-host-shell app-theme-scope flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground",
                effectiveThreadTheme === "dark" && "dark",
              )}
              data-testid="playground-compare-shell"
              data-host-style={hostStyle}
              data-theme-preset={themePreset}
              data-thread-theme={effectiveThreadTheme}
              style={hostShellStyle}
            >
              {children}
            </div>
          </ScenarioHostThemeProvider>
        </ScenarioChatUiOverrideProvider>
      </PlaygroundCapabilitiesScope>
    </ScenarioHostStyleProvider>
  );
}

interface PlaygroundMainProps {
  activeProjectId?: string | null;
  playgroundFormConsumer?: boolean;
  serverName: string;
  ensureServersReady?: (
    serverNames: string[],
  ) => Promise<EnsureServersReadyResult>;
  onSaveHostContext?: (
    projectId: string,
    hostContext: ProjectHostContextDraft,
  ) => Promise<void>;
  enableMultiModelChat?: boolean;
  onWidgetStateChange?: (toolCallId: string, state: unknown) => void;
  playgroundServerSelectorProps?: PlaygroundServerSelectorProps;
  // Execution state for "Invoking" indicator
  isExecuting?: boolean;
  executingToolName?: string | null;
  invokingMessage?: string | null;
  // Deterministic execution
  pendingExecution: {
    toolName: string;
    params: Record<string, unknown>;
    result: unknown;
    modelOutput?: unknown;
    toolMeta: Record<string, unknown> | undefined;
    state?: "output-available" | "output-error";
    errorText?: string;
    renderOverride?: ToolRenderOverride;
    toolCallId?: string;
    replaceExisting?: boolean;
  } | null;
  onExecutionInjected: (toolCallId?: string) => void;
  toolRenderOverrides?: Record<string, ToolRenderOverride>;
  // Device emulation
  deviceType?: DeviceType;
  onDeviceTypeChange?: (type: DeviceType) => void;
  displayMode?: DisplayMode;
  onDisplayModeChange?: (mode: DisplayMode) => void;
  // Locale (BCP 47)
  locale?: string;
  onLocaleChange?: (locale: string) => void;
  // Timezone (IANA) per SEP-1865
  timeZone?: string;
  onTimeZoneChange?: (timeZone: string) => void;
  // View-mode controls
  disableChatInput?: boolean;
  hideInlineEdit?: boolean;
  /** Suppresses the per-user-message edit/branch affordance. */
  hideMessageEdit?: boolean;
  disabledInputPlaceholder?: string;
  // Onboarding
  initialInput?: string;
  /** When true with `initialInput`, reveals the string with a typewriter effect (App Builder NUX). */
  initialInputTypewriter?: boolean;
  /** When true, Send / Enter are blocked until the playground server is connected. */
  blockSubmitUntilServerConnected?: boolean;
  pulseSubmit?: boolean;
  /** Legacy #1689 NUX branch, pinned `false` in production — see below. */
  showPostConnectGuide?: boolean;
  /**
   * Swaps the welcome hero's heading for the post-connect guide copy, so the
   * first-run user sees the MCPJam logo and the Excalidraw nudge at once.
   * Unlike `showPostConnectGuide` this keeps the rest of the composer NUX
   * (typewriter, send hint, model/host selectors) intact.
   */
  showPostConnectGuideCopy?: boolean;
  onFirstMessageSent?: () => void;
  /**
   * When set, Playground consumes the handoff once `isSessionBootstrapComplete`
   * flips true: applies executionConfig (model, system prompt, temperature,
   * tool-approval), seeds the thread, and calls `onEvalChatHandoffConsumed`.
   * Mirrors the ChatTabV2 behavior so eval "Continue in chat" lands here.
   */
  evalChatHandoff?: EvalChatHandoff | null;
  onEvalChatHandoffConsumed?: (id: string) => void;
  /**
   * Suppress the "This is your playground for MCP" welcome hero in the empty
   * state (the composer still shows). Used by the embedded eval preview, where
   * that onboarding copy doesn't belong.
   */
  hideWelcomeHero?: boolean;
  /**
   * Hide the playground client-context chrome (Compare, locale, host caps, …)
   * in the center header. Used by the embedded eval preview — those controls
   * belong in Playground, not while authoring a case. Trace / Chat / Raw tabs
   * may still show when supported.
   */
  hideCenterHeaderChrome?: boolean;
  /** Horizontal padding for a composer embedded in a panel with its own header. */
  composerGutter?: string;
  /**
   * When set, auto-send this prompt once on mount (after session bootstrap +
   * server readiness), fired a single time while the thread is still empty.
   * Used by the eval preview to "run on open" when the case renders a widget.
   */
  autoRunInput?: string;
  /** Fires once this mount commits to the `autoRunInput` send. */
  onAutoRunStarted?: () => void;
  /** Fires once the `autoRunInput` prompt is actually sent. */
  onAutoRunSent?: () => void;
  /**
   * Increment to re-run the case in the live preview from outside (eval Quick
   * Run). Each new value resets the thread and re-sends the case prompt
   * (`initialInput`) fresh, once the session is ready.
   */
  runPreviewRequest?: number;
  /**
   * Fires whenever the live chat's messages change. Used by the eval preview to
   * capture the conversation (prompts + observed tool calls) back into the case
   * spec. Pass a STABLE callback (useCallback) — it's an effect dependency.
   */
  onMessagesChange?: (messages: UIMessage[], chatSessionId: string) => void;
  /**
   * Fires when the live chat's streaming state changes. The eval preview uses
   * the true→false edge to detect that a Quick Run finished. Pass a STABLE
   * callback (useCallback) — it's an effect dependency.
   */
  onStreamingChange?: (streaming: boolean) => void;
  /**
   * Silences the post-stream "this chat changed elsewhere" detach toast. The
   * eval preview is an ephemeral sandbox whose own Quick Run / widget replay
   * mutates the session, so that alarm is self-inflicted noise there.
   */
  suppressHistoryConflictToast?: boolean;
  /**
   * Tier-3 recorder (eval preview only). Forwarded to the single-pane Thread so
   * the armed widget records interaction steps. `resolvePromptIndex` is injected
   * here from the live messages (toolCallId → owning user-turn ordinal).
   */
  recorder?: RecorderProps;
  /**
   * Mirror the active conversation into `?conversation=<chatSessionId>` and
   * reopen it on load. Opt-in because only the routed Playground owns the URL —
   * the eval preview embeds this same surface in a docked panel, where writing
   * the page's query string would be a side effect on someone else's route.
   */
  syncConversationToUrl?: boolean;
  /**
   * User-testing study. When set, this chat is the tester's: guest access,
   * the study's model and servers, and no Playground chrome. Absent on the
   * Playground itself and on the eval preview.
   */
  tester?: TesterChatRules;
  /** The surface's Playground tools; without it the chat shows none. */
  devtools?: PlaygroundToolsHandle;
  /**
   * One chat even when the project saved a comparison lineup. Record in the
   * steps editor reads one transcript, and only this chat carries its recorder.
   */
  singleChat?: boolean;
}

type PlaygroundTraceViewMode = "chat" | "timeline" | "raw";

// Invoking indicator component (ChatGPT-style "Invoking [toolName]")
function InvokingIndicator({
  toolName,
  customMessage,
}: {
  toolName: string;
  customMessage?: string | null;
}) {
  return (
    <div className="max-w-4xl mx-auto px-4 py-3">
      <div className="flex items-center gap-2 text-sm text-foreground">
        <Braces className="h-4 w-4 text-muted-foreground flex-shrink-0" />
        {customMessage ? (
          <span>{customMessage}</span>
        ) : (
          <>
            <span>Invoking</span>
            <code className="text-primary font-mono">{toolName}</code>
          </>
        )}
        <Loader2 className="h-3 w-3 animate-spin text-muted-foreground ml-auto" />
      </div>
    </div>
  );
}

type CompareMode = "none" | "model" | "host";

export function PlaygroundMain({
  activeProjectId = null,
  playgroundFormConsumer = false,
  serverName,
  ensureServersReady,
  onSaveHostContext,
  enableMultiModelChat = false,
  onWidgetStateChange,
  playgroundServerSelectorProps,
  isExecuting,
  executingToolName,
  invokingMessage,
  pendingExecution,
  onExecutionInjected,
  toolRenderOverrides: externalToolRenderOverrides = {},
  // Device/locale/timezone props are now managed via the store by ClientContextHeader
  // These are kept for backward compatibility but are no longer used
  deviceType: _deviceType = "mobile",
  onDeviceTypeChange: _onDeviceTypeChange,
  displayMode: displayModeProp = "inline",
  onDisplayModeChange,
  locale: _locale = "en-US",
  onLocaleChange: _onLocaleChange,
  timeZone: _timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ||
    "UTC",
  onTimeZoneChange: _onTimeZoneChange,
  disableChatInput = false,
  hideInlineEdit = false,
  hideMessageEdit = false,
  disabledInputPlaceholder = "Input disabled in Views",
  initialInput,
  initialInputTypewriter = false,
  blockSubmitUntilServerConnected = false,
  pulseSubmit = false,
  showPostConnectGuide = false,
  showPostConnectGuideCopy = false,
  onFirstMessageSent,
  evalChatHandoff = null,
  onEvalChatHandoffConsumed,
  hideWelcomeHero = false,
  hideCenterHeaderChrome = false,
  composerGutter,
  autoRunInput,
  onAutoRunStarted,
  onAutoRunSent,
  runPreviewRequest,
  onMessagesChange,
  onStreamingChange,
  suppressHistoryConflictToast,
  recorder,
  syncConversationToUrl = false,
  tester,
  devtools,
  singleChat = false,
}: PlaygroundMainProps) {
  // The Playground's own tools come only from the surface's devtools handle.
  const compareViews = devtools?.view("compare");
  const PlaygroundCompareLayout = compareViews?.PlaygroundCompareLayout;
  const MultiModelPlaygroundCard = compareViews?.MultiModelPlaygroundCard;
  const traceViews = devtools?.view("trace-views");
  const SingleModelTraceDiagnosticsBody =
    traceViews?.SingleModelTraceDiagnosticsBody;
  const MultiModelEmptyTraceDiagnosticsPanel =
    traceViews?.MultiModelEmptyTraceDiagnosticsPanel;
  const testCaseViews = devtools?.view("save-as-test-case");
  const RepeatPromptTip = testCaseViews?.RepeatPromptTip;
  const SaveAsTestCaseAction = testCaseViews?.SaveAsTestCaseAction;
  const { signUp, user: compareAuthUser } = useInspectorAuth();
  const clearLogs = useTrafficLogStore((s) => s.clear);

  // Chat-history coordination — Playground equivalent of ChatTabV2's history
  // machinery, scoped down to what the docked rail actually needs.
  const [activeHistorySessionId, setActiveHistorySessionId] = useState<
    string | null
  >(null);
  // Stable thread-owner userId captured at history-load time so sender-avatar
  // resolution doesn't flash the current user's avatar in the window before
  // the reactive Convex subscription lands. Cleared on detach/reset/new-chat.
  const [loadedThreadOwnerUserId, setLoadedThreadOwnerUserId] = useState<
    string | null
  >(null);
  // True only when the user is viewing an OLD history session they explicitly
  // selected (or that was restored on bootstrap). `activeHistorySessionId`
  // alone is too coarse: it also gets auto-assigned to the LIVE current chat
  // after the first stream completes via `refreshCurrentHistorySession`,
  // which would otherwise collapse the multi-host / multi-model grid on
  // every send. Compare gates key off this flag so the layout only steps
  // aside for genuine replay.
  const [viewingHistoryReplay, setViewingHistoryReplay] = useState(false);
  /**
   * The execution target the OPEN persisted conversation actually recorded,
   * kept beside the conversation it came from.
   *
   * The host and environment controls are ambient per-project browser state,
   * so a restored conversation renders under the viewer's current selection.
   * That is only a problem when it goes UNSAID — this is what lets the composer
   * say it (see `ConversationTargetNotice`) and what gates a reply until the
   * user has deliberately accepted the target it will actually run on.
   *
   * `acknowledged` is per conversation and survives a reactive refresh of the
   * same one; it is dropped wholesale when the conversation is (New Chat,
   * detach, a rewind branch) because the next one is a different question.
   */
  const [restoredConversation, setRestoredConversation] = useState<{
    chatSessionId: string;
    target: ConversationExecutionTarget;
    acknowledged: boolean;
  } | null>(null);
  const [loadingHistorySessionId, setLoadingHistorySessionId] = useState<
    string | null
  >(null);
  const [pendingDirectVisibility, setPendingDirectVisibility] = useState<
    "private" | "project"
  >("private");
  // Shared (project-visible) sessions are collaborative artifacts. Treat
  // multi-model and multi-host compare as experiment-mode controls that
  // would mutate the shared session state for every collaborator, and
  // hide them. The single-model + single-host path stays usable.
  const isSharedSession = pendingDirectVisibility === "project";
  // ChatTabV2 holds this at 0 today; bumping after each completed turn is a
  // follow-up. The rail re-fetches on initial mount + whenever signal changes.
  const historyRefreshSignal = 0;
  const historySelectionRequestIdRef = useRef(0);
  const activeHistorySessionIdRef = useRef<string | null>(null);
  const reactiveHistoryLoadRequestIdRef = useRef(0);
  // Model from a restored conversation that the catalog didn't know yet. Kept
  // WITH its session id: the catalog can arrive after the user has moved to a
  // different thread, and applying it then would retag their new thread with
  // the old one's model.
  const pendingRestoredModelRef = useRef<{
    chatSessionId: string;
    modelId: string;
    modelSource?: string;
  } | null>(null);
  // Set by `usePlaygroundConversationUrl` below; called from the chat hook's
  // `onReset` above it, which is why this is a ref rather than the callback.
  const clearConversationUrlRef = useRef<() => void>(() => {});
  const appliedHistoryContentSignatureRef = useRef<string | null>(null);
  // Assigned during render from `needsConversationTargetAck` below; read by the
  // send paths, which are declared above it.
  const conversationSendBlockedRef = useRef(false);
  const resumedThreadSendBaselineRef = useRef<{
    sessionId: string;
    version: number;
  } | null>(null);

  useEffect(() => {
    activeHistorySessionIdRef.current = activeHistorySessionId;
    reactiveHistoryLoadRequestIdRef.current += 1;
    if (!activeHistorySessionId) {
      appliedHistoryContentSignatureRef.current = null;
    }
  }, [activeHistorySessionId]);

  /** Invalidate reactive history loads immediately (refs otherwise lag behind state until useEffect). */
  const invalidatePendingReactiveHistoryLoad = useCallback(() => {
    activeHistorySessionIdRef.current = null;
    reactiveHistoryLoadRequestIdRef.current += 1;
  }, []);

  const [mcpPromptResults, setMcpPromptResults] = useState<MCPPromptResult[]>(
    [],
  );
  const [fileAttachments, setFileAttachments] = useState<FileAttachment[]>([]);
  const [skillResults, setSkillResults] = useState<SkillResult[]>([]);
  const [
    modelContextQueue,
    setModelContextQueue,
    handleModelContextUpdate,
    restoreModelContext,
    retainModelContextForMessages,
  ] = useWidgetModelContextQueue();
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [traceViewMode, setTraceViewMode] =
    useState<PlaygroundTraceViewMode>("chat");
  const [isWidgetFullscreen, setIsWidgetFullscreen] = useState(false);
  const [isFullscreenChatOpen, setIsFullscreenChatOpen] = useState(false);
  const [isTakeoverChatOpen, setIsTakeoverChatOpen] = useState(false);
  const [isPreparingServerForSend, setIsPreparingServerForSend] =
    useState(false);
  const injectedAppScopeRef = useRef<string | null>(null);
  const [injectedToolRenderOverrides, setInjectedToolRenderOverrides] =
    useState<Record<string, ToolRenderOverride>>({});
  const [preludeTraceExecutions, setPreludeTraceExecutions] = useState<
    PreludeTraceExecution[]
  >([]);
  const [broadcastRequest, setBroadcastRequest] =
    useState<CompareBroadcastDelivery | null>(null);
  const broadcastSequence = useRef(0);
  const [deterministicExecutionRequest, setDeterministicExecutionRequest] =
    useState<PlaygroundDeterministicExecutionRequest | null>(null);
  const [stopBroadcastRequestId, setStopBroadcastRequestId] = useState(0);
  const [multiModelSessionGeneration, setMultiModelSessionGeneration] =
    useState(0);
  // Phase 3 (multi-host plan): per-column state is keyed by `compareId` — a
  // mode-neutral column identifier. In model mode `compareId === String(model.id)`
  // (unchanged from today); in host mode (Phase 4) it'll be the hostId, so two
  // columns running the same default model can't collide.
  const [compareSummaries, setCompareSummaries] = useState<
    Record<string, MultiModelCardSummary>
  >({});
  const [compareHasMessages, setCompareHasMessages] = useState<
    Record<string, boolean>
  >({});
  const [multiCompareEnterVersion, setMultiCompareEnterVersion] = useState(0);
  const [multiCompareEnterMessages, setMultiCompareEnterMessages] = useState<
    UIMessage[]
  >([]);
  const [compareAddColumnSeeds, setCompareAddColumnSeeds] = useState<
    Record<string, { version: number; messages: UIMessage[] }>
  >({});
  const compareTranscriptsRef = useRef<Record<string, UIMessage[]>>({});
  /**
   * Prompts sent from the composer WHILE IN COMPARE MODE, oldest first.
   *
   * Compare sends never reach root `messages`: they are broadcast to each
   * card's own session, whose transcript lives in `compareTranscriptsRef`
   * (a ref, so cards re-render without the parent) and is only replayed into
   * the single-pane thread when compare ends. So the conversation — this
   * feature's whole history source — has a hole in it for exactly the mode
   * people iterate hardest in.
   *
   * State, not a ref, because the composer's history has to re-derive when it
   * grows. Cleared in `clearMultiModelUiState`, which runs at the same
   * transitions that hand the lead transcript back to the thread, so the two
   * sources never both hold the same prompt.
   */
  const [compareSentPrompts, setCompareSentPrompts] = useState<string[]>([]);
  // Three-state compare mode tracked across renders so transition effects
  // can tell "off → multi-host" from "multi-model → multi-host" (the
  // latter needs cross-mode transcript handoff). Refs are mode-neutral
  // after Phase 3, so harvest/seed reads the same `compareTranscriptsRef`
  // shape regardless of which mode held it.
  const prevCompareModeRef = useRef<CompareMode>("none");
  const lastCompareLeadIdRef = useRef<string | null>(null);
  const prevCompareIdsRef = useRef<Set<string>>(new Set());
  const multiAddColumnSeqRef = useRef(0);
  // A card that replaces another (its effort changed, so its
  // `comparisonKey` did) or joins beside one of the same model (another
  // effort, picked in the model menu) is seeded from that card's transcript
  // rather than the lead's: new key → source key.
  const compareSeedSourceRef = useRef<Record<string, string>>({});
  // Device config from store (managed by ClientContextHeader)
  const storeDeviceType = useUIPlaygroundStore((s) => s.deviceType);
  const paneDisplays = useComparePaneDisplayStore((s) => s.byPane);
  const customViewport = useUIPlaygroundStore((s) => s.customViewport);
  const hostContext = useHostContextStore((s) => s.draftHostContext);
  const patchHostContext = useHostContextStore((s) => s.patchHostContext);

  // Device config for frame sizing. "fill" (the default) takes the whole
  // panel — no host renders chat inside a fixed-size frame, so emulation
  // presets are opt-in.
  const deviceConfig = useMemo<{
    width: number | string;
    height: number | string;
  }>(() => {
    if (storeDeviceType === "fill") {
      return { width: "100%", height: "100%" };
    }
    if (storeDeviceType === "custom") {
      return {
        ...CUSTOM_DEVICE_BASE,
        width: customViewport.width,
        height: customViewport.height,
      };
    }
    return PRESET_DEVICE_CONFIGS[storeDeviceType];
  }, [storeDeviceType, customViewport]);

  const appState = useSharedAppState();
  const servers = appState.servers;
  const activeProject = appState.projects[appState.activeProjectId];
  const convexProjectId = activeProject?.sharedProjectId ?? null;
  const [comparisonRecovery, setComparisonRecovery] = useState(() =>
    readComparisonAuthRecovery(convexProjectId ?? "local"),
  );
  const [comparisonServersRestored, setComparisonServersRestored] =
    useState(false);
  const playgroundLocalElicitation = usePlaygroundLocalElicitationQueue();
  const {
    isAuthenticated: isConvexAuthenticated,
    isLoading: isConvexAuthLoading,
  } = useConvexAuth();
  // Multi-server: `playgroundServerSelectorProps.selectedMultipleServers` is
  // the source of truth for which servers the chat session sees in the
  // Playground tab. Views and other read-only surfaces don't pass this and
  // fall through to the single `serverName` prop below.
  const multiSelectedServerNames = useMemo(() => {
    const propsMulti = playgroundServerSelectorProps?.selectedMultipleServers;
    if (Array.isArray(propsMulti) && propsMulti.length > 0) {
      return propsMulti.filter(
        (name) => servers[name]?.connectionStatus === "connected",
      );
    }
    return [];
  }, [playgroundServerSelectorProps, servers]);

  const selectedServers = useMemo(() => {
    // A study names its own servers. The Playground's recovered comparison
    // set and the signed-in project catalog are a different chat.
    if (tester) return connectedTesterServerNames(tester);
    // Reconnecting other saved servers must not rename the recovered tools
    // or change the context of the suspended calls.
    if (comparisonRecovery && !comparisonServersRestored)
      return comparisonRecovery.selectedServers;
    if (multiSelectedServerNames.length > 0) {
      return multiSelectedServerNames;
    }
    return serverName && servers[serverName]?.connectionStatus === "connected"
      ? [serverName]
      : [];
  }, [
    comparisonRecovery,
    comparisonServersRestored,
    multiSelectedServerNames,
    serverName,
    servers,
    tester,
  ]);

  const serverConnected = Boolean(
    serverName && servers[serverName]?.connectionStatus === "connected",
  );

  const handlePlaygroundServerToggle = useCallback(
    (name: string) => {
      // Playground is always multi-server: toggle membership in the set so
      // users can have several servers active at once. The LLM sees the union
      // of tools, and the docked tools pane aggregates across them.
      playgroundServerSelectorProps?.onMultiServerToggle?.(name);
    },
    [playgroundServerSelectorProps],
  );

  // Hosted mode context (projectId, serverIds, OAuth tokens)

  // Resolved Local⇄Cloud engine for this project's personal computer. Passed
  // into useChatSession so a direct turn runs this host's bash on the local
  // machine when the user has selected + consented to "This machine". The
  // config fetch lives here (the surface that uses it), not in the central
  // chat hook. Hosted mode / no local engine ⇒ cloud, and the turn sends
  // nothing extra.
  const playgroundComputerEngine = useComputerEngine(convexProjectId);
  const playgroundBrowserEngine = useBrowserEngine(convexProjectId);
  const personalBrowserEngineOption = useMemo(
    () => ({
      engine: playgroundBrowserEngine.engine,
      consentToken: playgroundBrowserEngine.localAvailable
        ? playgroundBrowserEngine.consent.token
        : null,
    }),
    [
      playgroundBrowserEngine.engine,
      playgroundBrowserEngine.localAvailable,
      playgroundBrowserEngine.consent.token,
    ],
  );
  // The resolved engine passed to every chat session on this tab — the root
  // and each comparison column — so "This machine" runs bash consistently
  // across model/host comparison, not just the primary session.
  const personalComputerEngineOption = useMemo(
    () => ({
      engine: playgroundComputerEngine.engine,
      consentToken: playgroundComputerEngine.consent.token,
    }),
    [playgroundComputerEngine.engine, playgroundComputerEngine.consent.token],
  );

  // COMP-14: when the previewed host attaches a personal computer, composer
  // attachments are ALSO uploaded into the sandbox (reserve → mint → upload,
  // the same primitives the Shell uses) and the outgoing message carries a
  // system-visible note with the sandbox paths so the model's bash tool can
  // reach them. Signed-in only — guests keep today's inline-only attachments
  // (the backend rejects guest computer reservations for host-bound previews).
  // The `computer` gate itself lives below, once the previewed host resolves.
  const computersEnabled = useComputersEnabled();
  const computerAttachmentUpload = useComputerAttachmentUpload({
    projectId: convexProjectId,
    isAuthenticated: isConvexAuthenticated,
  });
  const projectOrganizationId = activeProject?.organizationId ?? null;
  const isScenarioSession = Boolean(tester?.hostedContext.scenarioId);
  const hostedOrgModelConfig = useHostedOrgModelConfig({
    projectId: tester?.hostedContext.projectId ?? convexProjectId,
    organizationId: tester?.hostedContext.scenarioId
      ? null
      : projectOrganizationId,
    // Share-link guests are not project members. The study's model comes from
    // `tester.executionConfig`, and this query would throw and blank the page.
    disabled: Boolean(tester?.hostedContext.scenarioId),
  });
  const manageOrgProviders = useOrgModelsHandoff(projectOrganizationId);
  const refusalHandoff = useMemo(
    () =>
      orgAiRefusalHandoff({
        visitor: Boolean(tester?.hostedContext.scenarioId),
        onManageOrgProviders: manageOrgProviders,
      }),
    [manageOrgProviders, tester?.hostedContext.scenarioId],
  );
  const {
    serversById,
    serversByName,
    isLoading: serversLoading,
    isBootstrapping: serversBootstrapping,
  } = useProjectServers({
    isAuthenticated: isConvexAuthenticated,
    // While sign-in loads, the skipped query would otherwise look settled.
    authLoading: isConvexAuthLoading,
    projectId: convexProjectId,
  });
  // Optional: present app-wide, absent in isolated embeds. Drives the hosted
  // harness preflight (resolve/persist selected server names → Convex ids).
  const playgroundServerActions = useServerActionsOptional();
  const hostedSelectedServerIds = useMemo(() => {
    if (tester?.hostedContext.selectedServerIds) {
      return tester.hostedContext.selectedServerIds;
    }
    return selectedServers
      .map((name) => serversByName.get(name))
      .filter((serverId): serverId is string => !!serverId);
  }, [
    selectedServers,
    serversByName,
    tester?.hostedContext.selectedServerIds,
  ]);

  // Mirror the previewed host's chat-execution fields (system prompt,
  // temperature, tool approval, selected servers) into the chat session
  // whenever the resolved (hostId, configId) tuple changes. Imperative
  // setters — not `executionConfig` — so the user can tweak any field
  // in-session without being locked out, and a later host switch
  // re-snapshots from the host config (discarding tweaks).
  //
  // `applyHostConfigToPlayground` (via PlaygroundPreviewedClientSync)
  // covers chip-level fields (hostStyle, capabilities, hostContext, CSP,
  // chatUiOverride, and the model id via localStorage). The fields
  // re-seeded here live inside `useChatSession`'s own state, so they
  // need imperative setters.
  // Match the HostsTab / useAppState scope: prefer the shared project
  // id (what Connect's `HostsTab` and `HostCanvasSelector` write),
  // falling back to `activeProjectId` for CLI / no-cloud-sync flows where
  // `convexProjectId` is null. Reading only from `activeProjectId` here
  // silently disabled the reseed in authed projects because the writer
  // wrote under a different storage scope.
  const [previewedHostId, setPreviewedHostId] = usePreviewedHostId(
    convexProjectId ?? activeProjectId,
  );
  // Same storage scope as `useComparePanes` / `usePreviewedHostId` below.
  // Hoisted above `useChatSession` because the environment target has to be in
  // the hosted context before the first transport body is built.
  const multiHostProjectId = tester
    ? convexProjectId
    : (convexProjectId ?? activeProjectId ?? null);
  // The Compare panes, pane 0 on the lead: `useComparePanes` reads the lead
  // from the per-project `usePreviewedHostId`.
  //
  // This is the SINGLE source of truth for picker + grid. The chat-input
  // `ClientSelector` (`clientSelector` below) is a controlled component —
  // it does NOT call `useComparePanes` itself. Two sibling hooks
  // wouldn't stay in sync because `compare-panes.ts` doesn't
  // dispatch same-tab events on `saveComparePanes` (deliberate, per
  // the Phase-1 multi-select regression fix); lifting state to this
  // common parent is the correct fix instead of adding event traffic.
  const {
    panes: comparePanes,
    restorePanes,
    setPaneOverrides,
    setPanePick,
    setPaneTarget,
    selectedHostIds,
    setSelectedHostIds,
    multiHostEnabled,
    setMultiHostEnabled,
  } = useComparePanes(multiHostProjectId);
  // Project Environments (Phase 2). Flag-gated and fail-closed inside the hook;
  // outside environment mode every field below is inert and the Playground
  // behaves exactly as it does today.
  const paneMember = useIsMemberActor();
  const environmentsEnabled = useProjectEnvironmentsVisible(paneMember);
  const playgroundEnvironment = usePlaygroundEnvironment(multiHostProjectId, environmentsEnabled);
  // Each Compare pane says what it runs, so while Compare shows, the page's
  // environment rests; single chat and a reopened conversation still run it.
  // A `singleChat` page never shows Compare, whatever panes are saved.
  const isEnvironmentMode =
    playgroundEnvironment.isEnvironmentMode &&
    (singleChat || isSharedSession || viewingHistoryReplay || comparePanes.length < 2);
  // Whether this turn may use the tools of the page open in the WebMCP tab.
  // Derived from session liveness: a closed status leaves the last tool
  // snapshot in place, and advertising a dead browser's tools to a model is
  // worse than showing none.
  const webmcpPageToolsEnabled = useWebmcpInspectorStore((state) =>
    state.pageToolsLive(),
  );
  const { host: previewedHost, isLoading: previewedHostLoading } = useHost({
    isAuthenticated: isConvexAuthenticated,
    hostId: previewedHostId,
  });
  // `shouldQueryProjectId`, not a bare truthiness check — the same guard the
  // rest of the Convex-reading hooks use. `convexProjectId` is a shared project
  // id today, but a local/placeholder id reaching `v.id("projects")` throws
  // before the handler and cannot be caught downstream.
  const projectDefaultHostConfig = useQuery(
    "hostConfigsV2:getProjectDefault" as never,
    isConvexAuthenticated && shouldQueryProjectId(convexProjectId)
      ? ({ projectId: convexProjectId } as never)
      : "skip",
  ) as HostConfigDtoV2 | null | undefined;
  // Match the Tools and Browser rails: no explicit selection means the
  // project default. An explicit host still loading must not inherit another
  // host's capabilities, and an explicit empty list must stay empty.
  const effectiveBuiltInToolIds = useBrowserToolIds(
    previewedHostId ? previewedHost?.config : projectDefaultHostConfig,
    playgroundBrowserEngine.engine,
    { projectId: convexProjectId, hostId: previewedHostId },
  );
  // A newly selected host is unknown for one render while its config loads.
  // Fail closed in that gap: it may resolve to Codex or Claude Code, whose
  // opaque harness sessions cannot be safely rewound. Ordinary model hosts get
  // editing back as soon as their config resolves.
  const previewedHostConfigUnresolved =
    previewedHostId !== null && previewedHost?.hostId !== previewedHostId;
  // The agent browser's tool definitions, for the Raw request preview. The
  // Tools rail resolves the same thing for its own list; both are reads of one
  // static per-session cache, and sharing a single hook instance across two
  // distant trees would mean threading it through the whole playground.
  const playgroundBrowserTools = useBrowserTools({
    projectId: convexProjectId,
    hostId: previewedHostId,
  });
  const effectiveMcpToolResultImageRendering = useMemo(
    () =>
      gateMcpToolResultImageRenderingByModelVisibility(
        // The top-level chat option wins over executionConfig. A study has to
        // supply its own policy here, or the visitor's previewed host replaces it.
        tester
          ? tester.executionConfig.mcpToolResultImageRendering
          : previewedHost?.config?.mcpToolResultImageRendering,
        tester
          ? tester.executionConfig.modelVisibleMcpToolResults
          : previewedHost?.config?.modelVisibleMcpToolResults,
      ),
    [
      tester,
      previewedHost?.config?.mcpToolResultImageRendering,
      previewedHost?.config?.modelVisibleMcpToolResults,
    ],
  );
  const previewedHarnessId = previewedHost
    ? (harnessTargetOfHost(previewedHost)?.harnessId ?? null)
    : null;

  // Hoisted above the local-harness controller below, which needs the acting
  // user: an approval captured by one human does not describe what would
  // happen for another. Unconditional and cheap (it skips when signed out), so
  // reading it earlier changes nothing about who asks for it.
  const currentUserForSender = useQuery(
    "users:getCurrentUser" as any,
    isConvexAuthenticated ? ({} as any) : "skip",
  ) as { _id?: string; isAnonymous?: boolean } | null | undefined;
  // Guests hold a Convex identity too, so only a loaded, non-anonymous user
  // counts as a signed-in member.
  const isSignedInMember =
    isConvexAuthenticated && currentUserForSender != null && currentUserForSender.isAnonymous !== true;

  // ── Local Claude Code execution ──────────────────────────────────────────
  //
  // Owned HERE, beside `useComputerEngine`, and passed down as an option — the
  // same shape and the same reason: the central chat hook must not run an
  // availability fetch, an install poll and a consent lifecycle, because every
  // chat surface in the app mounts it.
  //
  // The scope predicate is the shared one, so the chip, this gate and the
  // transport cannot drift into disagreeing about whether a send is even the
  // kind of send local execution applies to. `previewedHarnessId` is what the
  // composer is PREVIEWING; the transport re-derives from the host that
  // actually sends.
  // Only another member's reopened chat is somebody else's turn; see
  // `isAnotherUsersReopenedThread`.
  const replayingAnotherUsersThread = isAnotherUsersReopenedThread({
    viewingHistory: viewingHistoryReplay,
    ownerUserId: loadedThreadOwnerUserId,
    currentUserId: currentUserForSender?._id,
  });
  const localHarnessInScope = isLocalHarnessScope({
    harnessId: previewedHarnessId,
    hostedMode: HOSTED_MODE,
    environmentId: isEnvironmentMode
      ? (playgroundEnvironment.environmentId ?? null)
      : null,
    requiresWebChatApi: isEnvironmentMode,
    // A shared transcript and another member's reopened one are both
    // somebody else's turn. Neither is the attended member session a
    // filesystem grant is bound to, so neither may offer local execution.
    sharedRun: isSharedSession || replayingAnotherUsersThread,
  });
  // Identifies WHAT an approval was captured against, so switching host or
  // surface invalidates it rather than carrying a click across.
  const localHarnessScopeKey = `${previewedHostId ?? "no-host"}:${
    previewedHarnessId ?? "no-harness"
  }`;
  // Distinguish a pending member lookup from a signed-out session.
  const localHarnessUserKey = isConvexAuthenticated
    ? (currentUserForSender?._id ?? undefined)
    : null;
  const localHarness = useLocalHarnessController({
    projectId: convexProjectId,
    userKey: localHarnessUserKey,
    inScope: localHarnessInScope,
    scopeKey: localHarnessScopeKey,
    // The previewed host's harness: each local harness has its own runtime,
    // rollout, authorization and stored choice.
    harnessId: previewedHarnessId,
  });
  const localHarnessRequested =
    localHarnessInScope && localHarness.requestedTarget === "local-native";
  const localFolderConsentRevoked =
    localHarnessInScope && localHarness.availability?.consentRevoked === true;
  const initialLocalHarnessSetup =
    localHarness.availability?.setupAvailable === true &&
    localHarness.availability.preferredVenue !== "local";
  const localHarnessResolveSendTarget = localHarness.resolveSendTarget;
  const localHarnessExecutionOption = useMemo(
    () => ({
      requested: localHarnessRequested,
      consentRevoked: localFolderConsentRevoked,
      resolveSendTarget: localHarnessResolveSendTarget,
    }),
    [localHarnessRequested, localFolderConsentRevoked, localHarnessResolveSendTarget],
  );
  // A client chat composes its plugins unless an explicit environment owns them.
  // Plugins reach a turn only through an environment, so a chat in a project
  // with a runnable plugin runs as a hidden ad-hoc environment composed for
  // its client (see `lib/plugins/hidden-environment.ts`); every other chat
  // stays a plain client turn. A chosen environment owns its pinned plugins.
  // Agent plugins load on every client — the client's plugin-extensions
  // switch is not read here.
  const hiddenEnvironment = usePlaygroundHiddenEnvironment({
    projectId: convexProjectId,
    eligible: !isEnvironmentMode,
    hostId: previewedHostId,
    harnessId: (previewedHost?.config?.agentLoop ?? previewedHost?.config?.harness),
    hostResolved: !previewedHostConfigUnresolved,
    computerAttached: !!previewedHost?.config?.computer,
  });

  // ONE dialog for the whole surface. Six composers each owning their own
  // would be six dialogs racing one approval, and a compare view would open
  // several at once.
  const [localHarnessDialog, setLocalHarnessDialog] = useState<{
    trigger: "first_send" | "chip" | "setup";
  } | null>(null);
  // Set after a COLD install finishes, so the composer can say what to do next
  // rather than leaving the user to guess whether anything happened.
  const [localHarnessJustReady, setLocalHarnessJustReady] = useState(false);
  const [localHarnessPreparing, setLocalHarnessPreparing] = useState(false);
  const localHarnessPreparingRef = useRef(false);
  const localHarnessWasInstallingRef = useRef(false);
  const localHarnessPhase = localHarness.phase;
  useEffect(() => {
    if (localHarnessPhase === "installing") {
      localHarnessWasInstallingRef.current = true;
      return;
    }
    if (!localHarnessWasInstallingRef.current) return;
    localHarnessWasInstallingRef.current = false;
    // Only after an install this surface watched: a runtime that was already
    // there needs no announcement.
    if (
      localHarnessPhase === "needs-consent" ||
      localHarnessPhase === "ready"
    ) {
      setLocalHarnessJustReady(true);
    }
  }, [localHarnessPhase]);
  // A send in flight that is waiting for a WARM authorization to land. Held in
  // a ref because the dialog's callback runs across an await and must not read
  // a stale render's copy.
  const localHarnessPendingSendRef = useRef<null | (() => void)>(null);
  const localHarnessCancelSendRef = useRef<null | (() => void)>(null);
  const localHarnessDialogOpenRef = useRef(false);
  localHarnessDialogOpenRef.current = localHarnessDialog !== null;
  // Read at SEND time by a callback defined above this line, so it has to be a
  // ref rather than a closed-over render value.
  const localHarnessRef = useRef(localHarness);
  localHarnessRef.current = localHarness;

  // COMP-14 gate: composer attachments go into the sandbox only when the
  // previewed host actually attaches a computer (honesty rule — no computer, no
  // sandbox upload; attachments stay inline-only exactly as before) AND the
  // resolved engine is cloud — the upload targets the CLOUD box, so on "This
  // machine" it would wake a sandbox the local bash tool can't see. Never for a
  // harness host: its files ride inline and the server lands them on the box
  // the turn actually runs on.
  const computerAttachmentsActive = isComputerAttachmentUploadActive({
    // A study has no Playground computer. This upload uses the visitor's
    // project, so a study attachment stays an inline file part.
    computersEnabled: !tester && computersEnabled === true,
    isAuthenticated: isConvexAuthenticated,
    hostHasComputer: !!previewedHost?.config?.computer,
    hostHasHarness: !!(previewedHost?.config?.agentLoop ?? previewedHost?.config?.harness),
    engine: playgroundComputerEngine.engine,
  });

  // Use shared chat session hook
  const composerOnResetRef = useRef<() => void>(() => {});
  const preferenceHostStyle = usePreferencesStore((s) => s.hostStyle);
  const scenarioHostStyle = useScenarioHostStyle();
  // A study paints its own host. The Playground keeps the preference.
  const hostStyle =
    tester && scenarioHostStyle ? scenarioHostStyle : preferenceHostStyle;
  const hostStyleFamily = getScenarioHostFamily(hostStyle) ?? "claude";
  const extensionsFlag =
    useFeatureFlagEnabled("plugin-extensions-enabled") === true;
  // A missing backend query reads as "off" instead of throwing (H8).
  const extensionsAccess = usePluginExtensionsAccess({
    flag: extensionsFlag,
    isAuthenticated: isConvexAuthenticated,
    projectId: convexProjectId,
  });
  // Per-client "OpenAI plugin extensions" setting (C1): on by default only
  // for the ChatGPT, Codex and Claude styles, never by visual family.
  const pluginExtensions = useMemo(
    () =>
      pluginExtensionsForHost({
        hostStyle,
        harness: previewedHost?.config?.harness,
        agentLoop: previewedHost?.config?.agentLoop,
        mcpProfile: previewedHost?.config?.mcpProfile,
      }),
    [hostStyle, previewedHost?.config?.agentLoop, previewedHost?.config?.harness, previewedHost?.config?.mcpProfile],
  );
  const pluginExtensionsEnabled = pluginExtensions.enabled;
  // The agent subscribes to MCP Events from the conversation when the chat's
  // client receives events by a mode it can use here (ChatGPT's behaviour).
  const eventAgentToolExecutor = usePlaygroundEventAgentTools();
  const eventAgentTools = chatOffersEventAgentTools({
    config: previewedHost?.config ?? null,
    configUnresolved: previewedHostConfigUnresolved,
    study: !!tester,
    hosted: HOSTED_MODE,
  })
    ? (eventAgentToolExecutor ?? undefined)
    : undefined;
  // ChatGPT's or Claude's rules for this client's Apps: how they choose a
  // display mode, and where an entry App that can't go fullscreen opens.
  const pluginExtensionHost = {
    hostStyle,
    harness: previewedHost?.config?.harness,
    mcpProfile: previewedHost?.config?.mcpProfile,
  };
  const displayBehavior = displayBehaviorForHost(pluginExtensionHost);
  const entrypointWithoutFullscreen =
    entrypointWithoutFullscreenForHost(pluginExtensionHost);
  // Who owns extension state for this client. Null turns every extension off.
  const extensionIdentity = useMemo<ExtensionOwnerIdentity | null>(
    () =>
      extensionsFlag &&
      extensionsAccess?.enabled === true &&
      currentUserForSender?._id &&
      convexProjectId &&
      previewedHostId &&
      pluginExtensionsEnabled
        ? {
            actorId: currentUserForSender._id,
            projectId: convexProjectId,
            hostId: previewedHostId,
          }
        : null,
    [
      extensionsFlag,
      extensionsAccess?.enabled,
      currentUserForSender?._id,
      convexProjectId,
      previewedHostId,
      pluginExtensionsEnabled,
    ],
  );
  const extensionWorkspaceForSession = useCallback(
    (sessionId: string) =>
      extensionIdentity
        ? chatOwnerWorkspace(extensionIdentity, sessionId)
        : undefined,
    [extensionIdentity],
  );
  const extensionContextRefs = useRef<{
    workspaceId: string;
    tokens: string[];
    global?: {
      workspace: import("@/shared/plugin-workspace").PluginWorkspaceDescriptor;
      references: string[];
    };
  } | null>(null);
  const currentExtensionContext = useCallback(
    (workspaceId: string) =>
      extensionContextRefs.current?.workspaceId === workspaceId
        ? extensionContextRefs.current.tokens
        : [],
    [],
  );
  // Global Apps bind to whichever chat sends the turn.
  const currentGlobalExtensionContext = useCallback(
    () => extensionContextRefs.current?.global,
    [],
  );
  const pluginMessageDispatchRef = useRef<AppMessageSender>(async () => false);
  const dispatchPluginMessage = useCallback<AppMessageSender>(
    (...args) => pluginMessageDispatchRef.current(...args),
    [],
  );
  const { activeMembers: senderActiveMembers } = useProjectMembers({
    isAuthenticated: isConvexAuthenticated,
    projectId: convexProjectId ?? null,
  });
  const rawActorId = isSignedInMember && !isConvexAuthLoading
    ? currentUserForSender?._id : undefined;
  const claudeRawScope = !tester && capturesModelDispatch(previewedHarnessId)
    ? claudeRawViewer({
        actorId: rawActorId,
        projectId: convexProjectId,
        rowId: activeHistorySessionId,
        hostId: previewedHostId,
        role: senderActiveMembers.find(member =>
          member.userId === rawActorId && member.projectId === convexProjectId &&
          member.hasAccess && member.revokedAt == null
        )?.role,
        visibility: pendingDirectVisibility,
      })
    : undefined;
  const {
    messages,
    setMessages,
    sendMessage,
    stop,
    canStopApproval,
    error,
    chatSessionId,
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
    catalogModels,
    isAuthLoading,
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
    hasPickedModel,
    toolsMetadata,
    toolServerMap,
    tokenUsage,
    mcpToolsTokenCount,
    mcpToolsTokenCountLoading,
    mcpToolsTokenCountErrors,
    discardRejectedTurn,
    resetChat,
    startChatWithMessages,
    appSessionScopeId,
    detachToLocalFork,
    consumePersistReceipt,
    consumeTurnAborted,
    readAppMessageReplyState,
    liveTraceEnvelope,
    requestPayloadHistory,
    claudeRaw,
    hasTraceSnapshot,
    hasLiveTimelineContent,
    traceViewsSupported,
    isStreaming,
    disableForAuthentication,
    stoppedTurnSendBlock,
    confirmOtherChatsChecked,
    confirmingOtherChatsChecked,
    submitBlocked: baseSubmitBlocked,
    requireToolApproval,
    setRequireToolApproval,
    addToolApprovalResponse,
    isSessionBootstrapComplete,
    recoverStoppedChat,
    loadChatSession,
    rewindToMessage,
    branchFromThread,
    syncResumedVersion,
    resumedVersion,
    restoredToolRenderOverrides,
    status,
    authHeaders,
    pendingElicitations,
    respondToElicitation,
    elicitationResponding,
    urlElicitationRequired,
    dismissUrlElicitationRequired,
    hiddenEnvironmentActive,
    outOfCreditsReason,
    harnessStartupPhase,
    harnessBoxPreparation,
  } = useChatSession({
    requestLocation: "ui_playground",
    playgroundFormConsumer,
    claudeRawScope,
    onLocalElicitationEvent: playgroundLocalElicitation.handleEvent,
    // Read when called: the adapter is created further down this component.
    onMrtrRoundAnswered: (round, responses, origin) =>
      playgroundSession.recordQuestionRound(round, responses, origin),
    pluginWorkspace: extensionWorkspaceForSession,
    pluginContextReferences: currentExtensionContext,
    pluginGlobalContext: currentGlobalExtensionContext,
    selectedServers,
    // A study runs the host's config. The visitor's effort chip would be ignored.
    reasoningEffortEnabled: !tester?.hostedContext.scenarioId,
    // A harness turn offers only what its adapter verified (none today).
    reasoningEffortHarness: (previewedHost?.config?.agentLoop ?? previewedHost?.config?.harness),
    // Opt-in from the Tools panel's Page tools section. Off unless the user
    // ticked it for the page they currently have open in the WebMCP tab.
    usePageTools:
      webmcpPageToolsEnabled &&
      (tester
        ? tester.executionConfig.webmcp
        : previewedHost?.config?.mcpProfile?.webmcp) !== false,
    ...(eventAgentTools ? { eventAgentTools } : {}),
    directVisibility: pendingDirectVisibility,
    hostedOrgModelConfig,
    inheritedEnvironmentModel: isEnvironmentMode ? playgroundEnvironment.preview?.host : undefined,
    selectionIntent: tester?.hostedContext.scenarioId
      ? "inherit"
      : isEnvironmentMode || previewedHostId
        ? "inherit"
        : "picked",
    // A study must not write the visitor's model pick into the Playground's storage.
    rememberPickedTarget: !tester,
    hostedContext: tester
      ? {
          ...tester.hostedContext,
          projectId: tester.hostedContext.projectId,
          selectedServerIds:
            tester.hostedContext.selectedServerIds ?? hostedSelectedServerIds,
        }
      : {
          ...(shouldUseOwnedExtensionModelRoute({
            flag: extensionsFlag,
            admitted: extensionsAccess?.enabled === true,
            extensionsEnabled: pluginExtensionsEnabled,
            harness: previewedHost?.config?.harness,
            agentLoop: previewedHost?.config?.agentLoop,
            hostId: previewedHostId,
            actorId: currentUserForSender?._id,
          })
            ? { requiresWebChatApi: true }
            : {}),
          projectId: convexProjectId,
          selectedServerIds: hostedSelectedServerIds,
          ...buildComparePaneTarget({
            target: isEnvironmentMode ? playgroundEnvironment.executionTarget : undefined,
            hostId: previewedHostId,
            overrides: playgroundEnvironment.environmentOverrides,
            ensureServerIds: playgroundServerActions?.ensureHostedServerIdsForNames,
            composition: hiddenEnvironment,
          }),
        },
    // Present only for a study. Including the key with `undefined` would put the
    // Playground into controlled mode and lock fields the author is free to edit.
    ...(tester
      ? { executionConfig: tester.executionConfig, minimalMode: true as const }
      : {}),
    // Source the host-level toggle from the previewed host's resolved
    // DTO so flipping it in the host's Agent → Behavior tab takes
    // effect on the very next send without remounting the playground.
    progressiveToolDiscovery: previewedHost?.config?.progressiveToolDiscovery,
    runUnloadedToolCalls: previewedHost?.config?.runUnloadedToolCalls,
    respectToolVisibility: previewedHost?.config?.respectToolVisibility,
    // The hook prefers this option over executionConfig. A study's policy is
    // on its execution config, so the visitor's saved host must not replace it.
    modelVisibleMcpToolResults: tester
      ? undefined
      : previewedHost?.config?.modelVisibleMcpToolResults,
    mcpToolResultImageRendering: effectiveMcpToolResultImageRendering,
    // Same live-source pattern: built-in tool attachments flow from the
    // effective host's hostConfig. The server re-resolves via the shared
    // execution-context helper, so this also flows through scenario sessions
    // (where the persisted host config wins via the runtime-config fetch).
    builtInToolIds: effectiveBuiltInToolIds,
    // For the RAW view of a reopened session only. Live turns stream the real
    // advertised set; a rehydrated one has nothing to show, and the browser is
    // the capability most likely to be a host's ONLY one — so without this Raw
    // reads `"tools": {}` beside a conversation that drove a browser.
    builtInToolDefinitions: playgroundBrowserTools.tools,
    personalComputerEngine: personalComputerEngineOption,
    personalBrowserEngine: personalBrowserEngineOption,
    localHarnessExecution: localHarnessExecutionOption,
    // A harness client's picker offers only models that harness can run, and
    // falls back to the client's own model rather than the emulated default.
    harnessModelTarget: previewedHarnessId
      ? { harnessId: previewedHarnessId }
      : null,
    preferredModelId: tester ? null : (previewedHost?.config?.modelId ?? null),
    onReset: (
      reason?: ChatSessionResetReason,
      hydration?: ChatSessionHydration,
    ) => {
      if (reason === "hydrate" && hydration) {
        retainModelContextForMessages(hydration.messages);
      } else if (reason !== "conflict-fork") {
        setModelContextQueue([]);
      }
      if (reason !== "conflict-fork") setPreludeTraceExecutions([]);
      if (
        reason === "hydrate" &&
        hydration &&
        injectedAppScopeRef.current === hydration.appSessionScopeId
      ) {
        setInjectedToolRenderOverrides((previous) =>
          retainInjectedAppOverrides(
            previous,
            hydration.messages,
            hydration.toolRenderOverrides,
            hydration.persistedSnapshotToolCallIds,
          ),
        );
      } else if (reason !== "conflict-fork") {
        injectedAppScopeRef.current = null;
        setInjectedToolRenderOverrides({});
      }
      if (reason === "servers-changed") {
        return;
      }
      // Only an explicit New Chat drops the conversation from the URL. The
      // other reasons that empty the transcript — `auth-bootstrap` above all —
      // are re-mints of the SAME conversation, and clearing on those would
      // strip the id right before the restore effect goes looking for it.
      if (reason === "reset") {
        pendingRestoredModelRef.current = null;
        clearConversationUrlRef.current();
      }
      composerOnResetRef.current();
    },
  });

  const formattedChatError = useMemo(() => formatErrorMessage(error), [error]);
  const consentRevokedError =
    localHarnessInScope && formattedChatError?.code === LOCAL_FOLDER_CONSENT_REVOKED;
  const refreshLocalHarness = localHarness.refresh;

  const onOAuthRequired = tester?.onOAuthRequired;
  const reportedOAuthErrorRef = useRef<unknown>(null);
  useEffect(() => {
    if (!onOAuthRequired || !error) return;
    // `selectedServers` is a new array when a server connects. Reporting the
    // same chat error again would reopen the study's authorize step.
    if (reportedOAuthErrorRef.current === error) return;
    const parsed = oauthRequiredFromChatError(error);
    if (!parsed.required) return;
    reportedOAuthErrorRef.current = error;
    onOAuthRequired(withSingleServerName(parsed.details, selectedServers));
  }, [error, onOAuthRequired, selectedServers]);

  const activeInjectedToolRenderOverrides = useMemo(
    () =>
      injectedAppScopeRef.current === appSessionScopeId
        ? injectedToolRenderOverrides
        : {},
    [appSessionScopeId, injectedToolRenderOverrides],
  );

  // The Browser tab lives in the sibling right rail. Publish the current
  // conversation only while this Playground center is mounted; the rail then
  // binds the watched browser to the same durable owner. Clearing is guarded
  // so an overlapping PlaygroundMain cannot erase a newer active session.
  const restoredSessionHasBrowser = useActiveChatSessionStore(
    (state) =>
      state.restoredSession?.sessionId === chatSessionId &&
      !!state.restoredSession.browser,
  );
  const apiSessionViewOnly = useActiveChatSessionStore(
    (state) =>
      state.restoredSession?.sessionId === chatSessionId &&
      state.restoredSession.origin === "api",
  );

  // Set playground active flag for widget renderers to read
  const setPlaygroundActive = useUIPlaygroundStore(
    (s) => s.setPlaygroundActive,
  );
  useEffect(() => {
    setPlaygroundActive(true);
    return () => setPlaygroundActive(false);
  }, [setPlaygroundActive]);

  // Re-seed chat-session fields from the previewed host on host change.
  // Dedup-key on `(hostId, configId)` so a stable Convex echo doesn't
  // stomp the user's in-session tweaks every render. Re-firing on configId
  // means saving from the host editor (with the playground open) snaps the
  // composer to the saved values too.
  const onSelectMultipleServers =
    playgroundServerSelectorProps?.onSelectMultipleServers;
  const previewedHostConfigId = previewedHost?.config.id;
  const lastSeededHostRef = useRef<{ hostId: string; configId: string; environment: boolean } | null>(
    null,
  );
  // Whether the last host switch seeded an effort (so a switch to a host
  // with none knows to clear it).
  const hostSeededEffortRef = useRef(false);
  // Declared early so the previewed-host reseed effect can early-return
  // while an eval-chat handoff is still pending. The handoff-consume
  // effect that flips this ref runs later in the file.
  const appliedEvalChatHandoffIdRef = useRef<string | null>(null);
  const liveChatSessionIdRef = useRef(chatSessionId);
  liveChatSessionIdRef.current = chatSessionId;
  const [readyEvalChatHandoffId, setReadyEvalChatHandoffId] = useState<
    string | null
  >(null);
  const isEvalChatHandoffPending =
    !!evalChatHandoff && readyEvalChatHandoffId !== evalChatHandoff.id;
  useEffect(() => {
    if (!previewedHostId || !previewedHost) {
      // Clear the dedupe ref so a later return to the same (hostId, configId)
      // — after a transient host-unavailable phase or project switch — still
      // reseeds the composer instead of short-circuiting on a stale ref.
      lastSeededHostRef.current = null;
      return;
    }
    // Don't reseed `selectedMultipleServers` from the previewed host while
    // an eval-chat handoff is pending: `handleContinueEvalInChat` has
    // already written `handoff.serverNames` into the multi-set, and the
    // handoff-consume effect (below) doesn't touch the server selection.
    // Without this guard the eval thread opens with the previewed host's
    // server set instead of the eval's.
    //
    // We ALSO mark `lastSeededHostRef` as committed for this (hostId,
    // configId) — otherwise after the handoff is consumed and the parent
    // clears `evalChatHandoff`, this effect re-runs (deps like
    // `serversById` can hydrate later) and the reseed block fires,
    // overwriting `handoff.serverNames` on the previewed host's required
    // set. The eval's selection conceptually IS the seed for the
    // current host this mount; if the user later switches hosts, the
    // (hostId, configId) tuple changes and the reseed fires normally
    // for the new host.
    if (
      evalChatHandoff &&
      appliedEvalChatHandoffIdRef.current !== evalChatHandoff.id
    ) {
      lastSeededHostRef.current = {
        hostId: previewedHostId,
        configId: previewedHost.config.id,
        environment: isEnvironmentMode,
      };
      return;
    }
    const configId = previewedHost.config.id;
    const last = lastSeededHostRef.current;
    if (last && last.hostId === previewedHostId && last.configId === configId && last.environment === isEnvironmentMode) {
      return;
    }

    const cfg = previewedHost.config;

    // Map host's required + optional server ids to project server names.
    // Servers the host references but the project no longer has are
    // dropped — selectedMultipleServers must contain valid names.
    //
    // Guard the dedupe-ref commit on this resolution: if the host references
    // servers but `serversById` hasn't hydrated yet (empty map on first pass),
    // bail without marking the (hostId, configId) seeded so a later render
    // with a populated map can finish the seed.
    const ids = [...(cfg.serverIds ?? []), ...(cfg.optionalServerIds ?? [])];
    if (ids.length > 0 && serversById.size === 0) return;

    // The first seed of this mount (a page reload, or coming back to a host
    // after it was unavailable) leaves the compare panes alone: pane 1 is a
    // model and effort the user saved, and a reload must not swap it for the
    // host's. The single chat keeps a model the user picked for this host the
    // same way. Only a host SWITCH (or an edit of the host's config) moves
    // the host's model in.
    const isFirstSeedThisMount = last === null;
    lastSeededHostRef.current = { hostId: previewedHostId, configId, environment: isEnvironmentMode };

    // A study's prompt, temperature, and approval come from its execution
    // config. This seed is the visitor's saved Playground host, and writing
    // it here replaces the study on the next send.
    if (!tester) {
      setSystemPrompt(cfg.systemPrompt);
      setTemperature(cfg.temperature);
      setRequireToolApproval(cfg.requireToolApproval);
    }

    if (onSelectMultipleServers) {
      const seen = new Set<string>();
      const names: string[] = [];
      for (const id of ids) {
        const name = serversById.get(id);
        if (name && !seen.has(name)) {
          seen.add(name);
          names.push(name);
        }
      }
      onSelectMultipleServers(names);
    }

    // Resolve the host's modelId against the picker's available list and
    // call setSelectedModel so the composer re-renders. The localStorage
    // path in applyHostConfigToPlayground covers cross-tab + cold-start;
    // this covers in-tab host switches without waiting for the storage
    // event round-trip.
    const desiredModelId = isEnvironmentMode ? undefined : cfg.modelId?.trim();
    if (desiredModelId) {
      // Selection-aware, as the host Agent tab resolves it: a saved canonical
      // id (`openai/gpt-5`) for a bare BYOK row must land on THAT row, not on
      // the hosted row of the same id (which would bill MCPJam's key).
      const match = findModelForStoredChoice(
        { modelId: desiredModelId, selection: cfg.modelSelection },
        availableModels,
        undefined,
      );
      if (match && !(isFirstSeedThisMount && hasPickedModel)) {
        setSelectedModel(match, { selection: cfg.modelSelection });
        // A selected host's saved effort is the default for its own model
        // (a later pick on the chip wins and is remembered per model).
        // A host with none clears what the previous host seeded (High must
        // not stick across a switch to a host that saved nothing).
        const hostEffort = selectionReasoningEffort(cfg.modelSelection);
        const clearsSeededEffort =
          hostEffort === undefined && hostSeededEffortRef.current;
        if (hostEffort || hostSeededEffortRef.current) {
          seedReasoningEffort(match, hostEffort);
        }
        hostSeededEffortRef.current = hostEffort !== undefined;
        // Compare line-up (v2): the host's model takes the lead card, count
        // preserved. It is `match`'s own selection — so a BYOK host saved at
        // High stays on the user's key — at the host's effort; with none,
        // the lead card keeps a level the USER chose for this row, but not
        // one the previous host seeded.
        const cards = compareCardsRef.current;
        const leadSelection = cfg.modelSelection ?? compareSelectionForRow(
          match,
          hostedOrgModelConfig,
        );
        if (cards && leadSelection && !isFirstSeedThisMount) {
          const currentLead = cards[0];
          const leadEffort =
            hostEffort ??
            (!clearsSeededEffort &&
            currentLead &&
            modelRowKey(currentLead.model) === modelRowKey(match)
              ? currentLead.reasoningEffort
              : undefined);
          const lead =
            leadSelection.source !== "legacy"
              ? withReasoningEffort(leadSelection, leadEffort)
              : leadSelection;
          // Rewrite the SAVED line-up, not the resolved cards: a card whose
          // row has not loaded yet (an org connection that arrives after the
          // host) is not in `cards`, and writing only those back would drop
          // it from storage for good.
          setCompareSelections(
            replaceLeadCompareSelection(
              compareSelectionsRef.current ??
                cards.map((card) => card.selection),
              lead,
            ),
          );
        }
      }
    }
    // availableModels intentionally omitted: re-seeding when the model
    // catalog changes (e.g. a BYOK key gets added) would clobber user
    // tweaks. The (hostId, configId) tuple is the seed trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    previewedHostId,
    previewedHostConfigId,
    previewedHost,
    tester,
    isEnvironmentMode,
    serversById,
    onSelectMultipleServers,
    setSystemPrompt,
    setTemperature,
    setRequireToolApproval,
    setSelectedModel,
    seedReasoningEffort,
    hasPickedModel,
  ]);

  // Currently selected protocol — derived from the selected tool's metadata
  // so the CSP-mode chip in ClientContextHeader matches the active widget
  // family without a redundant store field.
  const selectedToolName = useUIPlaygroundStore((s) => s.selectedTool);
  const playgroundTools = useUIPlaygroundStore((s) => s.tools);
  const selectedProtocol = useMemo(() => {
    if (!selectedToolName) return null;
    const tool = playgroundTools[selectedToolName];
    if (!tool) return null;
    return detectUiTypeFromTool(tool);
  }, [selectedToolName, playgroundTools]);

  // Host chat background: actual chat area colors from each host's UI
  // (separate from the 76 MCP spec widget design tokens)
  const hostCapabilitiesOverride = usePreferencesStore(
    (s) => s.hostCapabilitiesOverride,
  );
  const chatUiOverride = usePreferencesStore((s) => s.chatUiOverride);
  const globalThemeMode = usePreferencesStore(
    (s) => s.themeMode,
  ) as ThreadThemeMode;
  const themePreset = usePreferencesStore((s) => s.themePreset);
  const effectiveThreadTheme = extractHostTheme(hostContext) ?? globalThemeMode;
  const appReopenKey = useAppSessionReopenKey(chatSessionId, appSessionScopeId);
  // Reopening the source starts a new inline workspace at the same address:
  // the reopen key only makes this a new object.
  const extensionScope = useMemo(() => {
    void appReopenKey;
    return extensionIdentity && !multiModelEnabled
      ? chatOwnerScope(extensionIdentity, appSessionScopeId)
      : null;
  }, [extensionIdentity, appSessionScopeId, multiModelEnabled, appReopenKey]);
  // The servers a hidden environment's plugins add to this chat's turns. Empty
  // unless the chat actually carries them (see `hiddenEnvironmentActive`), so
  // nothing claims a plugin ran on a turn that ran without it.
  const hiddenPluginServers = hiddenEnvironmentActive
    ? hiddenEnvironment.pluginServers
    : NO_PLUGIN_SERVERS;
  // Plugin-owned servers show their plugin's icons (composer icon, logo).
  // One subscription to the project's plugins; discovery names each
  // server's plugin, and the hidden environment's plugin servers carry them
  // directly.
  const projectPlugins = useProjectPlugins(
    extensionScope?.projectId ??
      (hiddenPluginServers.length > 0 ? convexProjectId : null),
  );
  const pluginIconsById = usePluginIconsById(projectPlugins);
  const pluginNamesById = useMemo(
    () => pluginDisplayNamesById(projectPlugins),
    [projectPlugins],
  );
  // A chat that carries its plugins through a hidden environment shows their
  // servers beside the selected ones: they run on every turn, so the Apps
  // menu, sidebar Apps, settings and onboarding have to see them too.
  const extensionServers = useMemo(
    () =>
      buildExtensionServers({
        isEnvironmentMode,
        environmentServers: playgroundEnvironment.servers,
        selectedServers,
        serversByName,
        servers,
        pluginServers: hiddenPluginServers,
        pluginIconsById,
      }),
    [
      isEnvironmentMode,
      playgroundEnvironment.servers,
      selectedServers,
      serversByName,
      servers,
      hiddenPluginServers,
      pluginIconsById,
    ],
  );
  // Compare columns each run a plain client turn, without the chat's plugins,
  // so their Apps see only the selected servers.
  const compareExtensionServers = useMemo(
    () =>
      hiddenPluginServers.length === 0
        ? extensionServers
        : buildExtensionServers({
            isEnvironmentMode,
            environmentServers: playgroundEnvironment.servers,
            selectedServers,
            serversByName,
            servers,
            pluginServers: NO_PLUGIN_SERVERS,
          }),
    [
      hiddenPluginServers.length,
      extensionServers,
      isEnvironmentMode,
      playgroundEnvironment.servers,
      selectedServers,
      serversByName,
      servers,
    ],
  );
  // Compare lanes (Phase 7): each lane is its own client with its own owner,
  // when that client has plugin extensions on.
  const compareLaneBinding = useCallback(
    (
      hostId: string | null | undefined,
      hostConfig: PluginExtensionsHostConfig | null | undefined,
      servers: typeof compareExtensionServers = compareExtensionServers,
    ) => {
      if (
        !extensionsFlag ||
        extensionsAccess?.enabled !== true ||
        !currentUserForSender?._id ||
        !convexProjectId ||
        !hostId
      )
        return null;
      const resolved = hostConfig
        ? pluginExtensionsForHost(hostConfig)
        : pluginExtensions;
      if (!resolved.enabled) return null;
      return {
        identity: {
          actorId: currentUserForSender._id,
          projectId: convexProjectId,
          hostId,
        },
        servers,
        capabilities: resolved.capabilities,
        displayBehavior: hostConfig
          ? displayBehaviorForHost(hostConfig)
          : displayBehavior,
        profile: pluginExtensionProfileForHost(hostConfig),
      };
    },
    [
      extensionsFlag,
      extensionsAccess?.enabled,
      currentUserForSender?._id,
      convexProjectId,
      pluginExtensions,
      displayBehavior,
      compareExtensionServers,
    ],
  );
  const onboardingOwnerKey = JSON.stringify([
    currentUserForSender?._id,
    convexProjectId,
    previewedHostId,
    extensionsFlag,
    extensionsAccess?.enabled,
  ]);
  const onboardingLiveRef = useRef({
    ownerKey: onboardingOwnerKey,
    scope: extensionScope,
    servers: extensionServers,
  });
  onboardingLiveRef.current = {
    ownerKey: onboardingOwnerKey,
    scope: extensionScope,
    servers: extensionServers,
  };
  const runPluginOnboardingRef = useRef<RunPluginOnboarding>(async () => {
    throw new Error("Onboarding is unavailable");
  });
  const sendPluginOnboardingRef = useRef<SendPluginOnboarding>(async () => {
    throw new Error("Onboarding is unavailable");
  });
  // Assigned once the new-chat transition below exists.
  const beginNewChatRef = useRef<ExtensionPorts["beginNewChat"]>(
    async () => null,
  );
  // In the Playground, extension state lives in ExtensionWorkspaceProvider
  // (around the whole panel group) and this center only registers its scope.
  // Embedded chats without the provider keep their own inline workspace.
  const extensionPorts = useMemo(
    () => ({
      sendMessage: dispatchPluginMessage,
      runOnboarding: ((...args) =>
        runPluginOnboardingRef.current(...args)) as RunPluginOnboarding,
      beginNewChat: (isCurrent: () => boolean) =>
        beginNewChatRef.current(isCurrent),
    }),
    [dispatchPluginMessage],
  );
  const isSigningOut = useSignOutStore((state) => state.isSigningOut);
  // Who is looking is momentarily UNKNOWN, not different: the session is
  // refreshing or the user record is re-subscribing, while everything else
  // that turns extensions on still holds. The owners keep their Apps through
  // that gap; a sign-out, another user/project/client, or the master switch
  // still closes them.
  const extensionIdentityPending =
    !extensionIdentity &&
    !isSigningOut &&
    extensionsFlag &&
    pluginExtensionsEnabled &&
    !multiModelEnabled &&
    !!convexProjectId &&
    !!previewedHostId &&
    (extensionsAccess.status === "skipped" ||
      extensionsAccess.status === "loading" ||
      (extensionsAccess.enabled === true && !currentUserForSender?._id));
  const hasExtensionProvider = useExtensionRegistration(
    extensionScope && extensionIdentity
      ? {
          identity: extensionIdentity,
          chatId: appSessionScopeId,
          sessionId: chatSessionId,
          servers: extensionServers,
          ...(hiddenEnvironmentActive && hiddenEnvironment.environmentId && hiddenPluginServers.length
            ? { includedPluginTools: { environmentId: hiddenEnvironment.environmentId, serverIds: hiddenPluginServers.map((server) => server.serverId), includeAppOnly: previewedHost?.config?.respectToolVisibility === false } }
            : {}),
          // The client's per-extension toggles (C1). One switched off removes
          // only that capability; running Apps keep running.
          capabilities: pluginExtensions.capabilities,
          displayBehavior,
          entrypointWithoutFullscreen,
          profile: pluginExtensionProfileForHost(previewedHost?.config),
          // A save re-checks open Apps; it never reloads them by itself.
          hostRevision: previewedHost?.config?.id,
        }
      : extensionIdentityPending
        ? { identity: null, chatId: appSessionScopeId, servers: [], hold: true }
        : null,
    extensionPorts,
  );
  const inlineThreadApps = useThreadAppWorkspace(
    hasExtensionProvider ? null : extensionScope,
    extensionServers,
    {
      sendMessage: dispatchPluginMessage,
      runOnboarding: (...args) => runPluginOnboardingRef.current(...args),
      capabilities: pluginExtensions.capabilities,
      displayBehavior,
      launchProfile: pluginExtensionProfileForHost(previewedHost?.config),
      hostRevision: previewedHost?.config?.id,
    },
  );
  const extensionOwners = useExtensionOwners();
  const setGlobalTakeoverSlot = useExtensionSlot("takeover");
  const setInlineAppSlot = useExtensionSlot("inline");
  // A chat with an entry App opened inline shows the thread layout, with the
  // App at its top and the footer composer, though it has no messages yet.
  const showsInlineApp =
    useExtensionWorkspaceState(
      (state) =>
        !!state.chats[appSessionScopeId]?.apps.some((row) => row.inline),
    ) === true;
  const releaseExtensionChat = useExtensionChatRelease();
  // A global App takes the client area over; closing it returns to the chat.
  const globalTakeoverOpen =
    useExtensionWorkspaceState(
      (state) =>
        !!state.global?.active &&
        state.global.apps.some((row) => row.key === state.global!.active),
    ) === true;
  // The chat owner for THIS chat; a stale owner from the previous chat is
  // never used while the provider catches up.
  const chatOwnerApps = hasExtensionProvider
    ? extensionScope &&
      extensionOwners.chat?.scope?.pluginWorkspace.workspaceId ===
        extensionScope.pluginWorkspace.workspaceId
      ? extensionOwners.chat
      : null
    : inlineThreadApps;
  const globalOwnerApps =
    hasExtensionProvider && extensionScope ? extensionOwners.global : null;
  const retainedGlobalScope = extensionOwners.global?.scope;
  const globalFormScope = hasExtensionProvider && !isSigningOut &&
    (extensionIdentity || extensionIdentityPending) && retainedGlobalScope &&
    retainedGlobalScope.projectId === convexProjectId &&
    retainedGlobalScope.hostId === previewedHostId &&
    (!extensionIdentity || retainedGlobalScope.pluginWorkspace.workspaceId ===
      globalOwnerWorkspace(extensionIdentity).workspaceId)
      ? retainedGlobalScope : null;
  const threadApps = {
    fileActions: chatOwnerApps?.fileActions ?? null,
    approveMention: (
      challenge: { name: string; params: Record<string, unknown> },
      signal: AbortSignal,
    ) =>
      chatOwnerApps
        ? chatOwnerApps.approveMention(challenge, signal)
        : Promise.resolve(false),
    contextReferences: chatOwnerApps?.contextReferences ?? [],
    globalContextReferences: globalOwnerApps?.contextReferences ?? [],
    contextAttachments: [
      ...(chatOwnerApps?.contextAttachments ?? []),
      ...(globalOwnerApps?.contextAttachments ?? []),
    ],
    prepareMessage: async (
      intent: PluginMessageIntent,
      isCurrent: () => boolean,
    ) =>
      (await chatOwnerApps?.prepareMessage(intent, isCurrent)) ??
      (await globalOwnerApps?.prepareMessage(intent, isCurrent)) ??
      null,
    // With the provider, Apps are tabs in the right rail (thread, file and
    // quick-action) or take the client area over (global); only embedded
    // chats keep the inline split.
    navigation: hasExtensionProvider ? null : inlineThreadApps.navigation,
    panel: hasExtensionProvider ? undefined : inlineThreadApps.panel,
    open: hasExtensionProvider ? false : inlineThreadApps.open,
  };
  const ownedModelWorkspace = useOwnedModelAppWorkspace(
    dispatchPluginMessage,
    extensionScope
      ? {
          key: JSON.stringify([
            currentUserForSender?._id,
            extensionScope.projectId,
            extensionScope.hostId,
            extensionScope.pluginWorkspace.workspaceId,
            appReopenKey,
          ]),
          projectId: extensionScope.projectId,
          hostId: extensionScope.hostId,
          workspaceId: extensionScope.pluginWorkspace.workspaceId,
        }
      : null,
    // Not part of the workspace identity: switching Model context off must
    // not tear down running model Apps, only stop the next turn and the
    // composer from carrying their (now refused) context references.
    pluginExtensions.capabilities.modelContext,
    displayBehavior,
    pluginExtensionProfileForHost(previewedHost?.config),
  );
  usePublishPluginIcons(pluginIconsById, pluginNamesById);
  const composerMentions = useComposerMentions(
    pluginExtensions.capabilities.mentions ? extensionScope : null,
    extensionServers,
    threadApps.approveMention,
    pluginIconsById,
  );
  // Plugin deep links written in chat open the matching global App, through
  // the same admitted navigation an App uses (`ui/open-link`).
  const globalOwnerRef = useRef(globalOwnerApps);
  globalOwnerRef.current = globalOwnerApps;
  const chatDeepLinks = useMemo(
    () =>
      hasExtensionProvider && extensionScope
        ? {
            open: (url: string) =>
              void openChatDeepLink(globalOwnerRef.current, url, (message) =>
                toast.error(message),
              ),
          }
        : null,
    [hasExtensionProvider, extensionScope],
  );
  extensionContextRefs.current = extensionScope
    ? {
        workspaceId: extensionScope.pluginWorkspace.workspaceId,
        tokens: [
          ...threadApps.contextReferences,
          ...ownedModelWorkspace.references,
        ],
        global:
          extensionIdentity && globalOwnerApps
            ? {
                workspace: globalOwnerWorkspace(extensionIdentity),
                references: threadApps.globalContextReferences,
              }
            : undefined,
      }
    : null;
  const hostBackgroundColor =
    getScenarioChatBackground(hostStyle, effectiveThreadTheme) ??
    DEFAULT_HOST_STYLE.chatUi.resolveChatBackground(effectiveThreadTheme);
  const displayMode =
    extractEffectiveHostDisplayMode(hostContext) ?? displayModeProp;

  const handleDisplayModeChange = useCallback(
    (mode: DisplayMode) => {
      patchHostContext({ displayMode: mode });
      onDisplayModeChange?.(mode);
    },
    [patchHostContext, onDisplayModeChange],
  );

  // Check if thread is empty
  const isThreadEmpty = !messages.some(
    (msg) => msg.role === "user" || msg.role === "assistant",
  );
  const multiModelAvailableModels = useMemo(
    () => new Map(availableModels.map((model) => [String(model.id), model])),
    [availableModels],
  );
  // v1 line-up (model ids): what compare renders until the one-time
  // migration to the v2 selection list has run.
  const v1SelectedModels = useMemo(() => {
    const persistedModels = selectedModelIds
      .map((modelId) => multiModelAvailableModels.get(modelId))
      .filter((model): model is ModelDefinition => !!model && !model.disabled);

    if (persistedModels.length > 0) {
      return persistedModels.slice(0, MAX_COMPARE_SELECTIONS);
    }

    return selectedModel ? [selectedModel] : [];
  }, [multiModelAvailableModels, selectedModel, selectedModelIds]);
  // v2 line-up: saved selections, one card per `comparisonKey` (two cards of
  // one model at Low and High are two cards), each with its own effort.
  const canSyncModelPreference = isSelectedModelResolved && !isUsingOpenCodeDefault;
  const { selections: compareSelections, setSelections: setCompareSelections } =
    useCompareSelections({
      availableModels,
      orgConfig: hostedOrgModelConfig,
      v1ModelIds: selectedModelIds,
      ready: canSyncModelPreference,
    });
  const compareEffortHarness = (previewedHost?.config?.agentLoop ?? previewedHost?.config?.harness);
  const compareCards = useMemo<CompareCard[] | null>(() => {
    if (!compareSelections) return null;
    const cards = resolveCompareCards(
      compareSelections,
      availableModels,
      hostedOrgModelConfig,
      compareEffortHarness,
    );
    if (cards.length > 0 || !selectedModel) return cards;
    // Nothing saved resolves: compare starts from the lead, as v1 did.
    const lead = compareSelectionForRow(selectedModel, hostedOrgModelConfig);
    if (!lead) return null;
    const leadCards = resolveCompareCards(
      [lead],
      [selectedModel],
      hostedOrgModelConfig,
      compareEffortHarness,
    );
    return leadCards.length > 0 ? leadCards : null;
  }, [
    availableModels,
    compareEffortHarness,
    compareSelections,
    hostedOrgModelConfig,
    selectedModel,
  ]);
  // A single-model pick collapses the compare line-up to that model, in
  // both stores (the v1 id list and, once migrated, the v2 selections).
  const collapseCompareSelectionsTo = useCallback(
    (model: ModelDefinition) => {
      if (!compareSelections) return;
      const selection = compareCards?.find((card) => modelRowKey(card.model) === modelRowKey(model))?.selection ??
        compareSelectionForRow(model, hostedOrgModelConfig);
      setCompareSelections(selection ? [selection] : []);
    },
    [compareCards, compareSelections, hostedOrgModelConfig, setCompareSelections],
  );

  const compareCardsRef = useRef(compareCards);
  compareCardsRef.current = compareCards;
  const compareSelectionsRef = useRef(compareSelections);
  compareSelectionsRef.current = compareSelections;
  // What the grid renders in model mode: the v2 cards, else one card per v1
  // model (keyed by its id, no per-card effort — exactly the v1 behaviour).
  const modelCompareCards = useMemo<
    { key: string; model: ModelDefinition; label: string; card?: CompareCard }[]
  >(
    () =>
      compareCards
        ? compareCards.map((card) => ({
            key: card.key,
            model: card.model,
            label: card.label,
            card,
          }))
        : v1SelectedModels.map((model) => ({
            key: String(model.id),
            model,
            label: model.name,
          })),
    [compareCards, v1SelectedModels],
  );
  // The distinct rows in the line-up (the picker's checked models and the
  // v1 id mirror); two efforts of one model are one row.
  const resolvedSelectedModels = useMemo(() => {
    const seen = new Set<string>();
    const rows: ModelDefinition[] = [];
    for (const entry of modelCompareCards) {
      const rowKey = modelRowKey(entry.model);
      if (seen.has(rowKey)) continue;
      seen.add(rowKey);
      rows.push(entry.model);
    }
    return rows;
  }, [modelCompareCards]);
  // `!isEnvironmentMode`: like multi-HOST below, model comparison is mutually
  // exclusive with environment mode in v1. Each comparison card runs its own
  // request against `hostId`, so leaving it enabled would silently execute the
  // cards against the host instead of the environment. Withdrawing the
  // affordance also drives the "reset a stale persisted multiModelEnabled"
  // effect below, so it cannot be re-enabled behind the environment's back.
  const canEnableMultiModel =
    !tester &&
    enableMultiModelChat &&
    availableModels.length > 1 &&
    !isSharedSession &&
    !isEnvironmentMode;


  // An environment's chat presents the environment's host as the PREVIEWED
  // host (model chip, harness built-ins, host chrome). It is not sent as a
  // `hostId` on the wire; `executionTarget` is the single statement about
  // what executes, and the server re-resolves this host from the environment.
  const environmentHostId = playgroundEnvironment.preview?.host.hostId ?? null;
  useEffect(() => {
    if (!isEnvironmentMode) return;
    if (environmentHostId && previewedHostId !== environmentHostId) {
      setPreviewedHostId(environmentHostId);
    }
  }, [
    isEnvironmentMode,
    environmentHostId,
    previewedHostId,
    setPreviewedHostId,
  ]);

  const { hosts: hostList, isLoading: hostListLoading } = useHostList({
    isAuthenticated: isConvexAuthenticated,
    projectId: multiHostProjectId,
  });
  const { restoreTarget, restoringTarget } = useConversationTargetRestoration({
    projectId: multiHostProjectId,
    composer:
      isEnvironmentMode && playgroundEnvironment.environmentId
        ? {
            kind: "environment",
            environmentId: playgroundEnvironment.environmentId,
          }
        : { kind: "host", hostId: previewedHostId },
    settled:
      isSessionBootstrapComplete &&
      !previewedHostLoading &&
      (!isEnvironmentMode ||
        (!playgroundEnvironment.isResolutionPending &&
          !playgroundEnvironment.isPreviewLoading &&
          (!environmentHostId || environmentHostId === previewedHostId))),
    hostsLoading: hostListLoading,
    hostIds: hostList.map((host) => host.hostId),
    environmentsEnabled,
    selectHost: setPreviewedHostId,
    selectEnvironment: playgroundEnvironment.selectEnvironment,
    clearEnvironment: playgroundEnvironment.clearEnvironment,
  });
  // A recorded ad-hoc session intentionally has no named host. Do not let the
  // new-project default picker replace that explicit choice while reopening it.
  const restoringAdhoc =
    restoringTarget?.kind === "adhoc" ||
    (restoredConversation?.target.kind === "adhoc" &&
      (restoredConversation.chatSessionId === chatSessionId ||
        loadingHistorySessionId !== null));
  const restoringAdhocRef = useRef(restoringAdhoc);
  restoringAdhocRef.current = restoringAdhoc;
  // Mirrors `multiHostProjectId` so a client-initialization response can tell
  // whether its project is still open. A layout effect, so the ref is current
  // before any in-flight response's continuation can observe it.
  const activeMultiHostProjectIdRef = useRef(multiHostProjectId);
  const playgroundSession = usePlaygroundClientSession();
  const decisionRecording = useDecisionRecording(isSignedInMember);
  // An eval preview brings its own recorder, unless it asks for the person's
  // steps to be saved too; a study's tester doesn't own the chat.
  const appStepRecording = useAppStepRecording(
    isSignedInMember && (!recorder || recorder.savePersonSteps === true) && !tester,
  );
  const decisionSelection = playgroundSelection(chatSessionId, multiHostProjectId, previewedHostId);
  useLayoutEffect(() => {
    activeMultiHostProjectIdRef.current = multiHostProjectId;
    playgroundSession.update({
      sessionId: chatSessionId, projectId: multiHostProjectId, profileId: previewedHostId,
      profile: previewedHost?.config, messages, status, pendingElicitations,
      respondToElicitation, addToolApprovalResponse, toolServerMap, decisionRecorder: decisionRecording,
      appStepRecorder: appStepRecording,
      refusesApprovals: () => localFolderConsentRevoked || Boolean(stoppedTurnSendBlock) || conversationSendBlockedRef.current,
    });
  }, [addToolApprovalResponse, appStepRecording, chatSessionId, decisionRecording, localFolderConsentRevoked, messages, multiHostProjectId, pendingElicitations,
    playgroundSession, previewedHost?.config, previewedHostId, respondToElicitation, status, stoppedTurnSendBlock, toolServerMap]);
  const resolveFallbackHostId = useCallback(
    (hosts: HostListItem[]): string | null => {
      const mcpjamHost = hosts.find((host) => host.name === "MCPJam");
      if (mcpjamHost) return mcpjamHost.hostId;
      const [firstHost] = [...hosts].sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      return firstHost?.hostId ?? null;
    },
    [],
  );
  const clientInit = usePlaygroundClientInitialization({
    isAuthenticated: isConvexAuthenticated,
    projectId: multiHostProjectId,
    hostList,
    hostListLoading,
    restoringAdhoc,
    live: {
      activeProjectIdRef: activeMultiHostProjectIdRef,
      restoringAdhocRef,
      setPreviewedHostId,
      setSelectedHostIds,
    },
  });
  useMissingLeadFallback({
    enabled: isConvexAuthenticated && !hostListLoading && !restoringAdhoc,
    projectId: multiHostProjectId,
    hosts: hostList,
    previewedHostId,
    setPreviewedHostId,
    resolveFallbackHostId,
  });
  // Fixed 3-slot `useHost` calls (the multi-host cap is 3). Each slot
  // short-circuits on null id so passing fewer ids is free. See
  // `usePlaygroundHostSlots` for the rules-of-hooks reasoning.
  const compareEnvironments = useCompareEnvironmentPanes({
    projectId: multiHostProjectId,
    panes: comparePanes,
    hosts: hostList,
  });
  // An environment pane loads its environment's client.
  const hostSlots = usePlaygroundHostSlots(
    isConvexAuthenticated,
    comparePanes.map(
      (pane) =>
        paneHostId(pane) ??
        compareEnvironments.byPane.get(pane.paneId)?.preview?.host.hostId,
    ),
  );
  const canEnableMultiHost = hostList.length > 1 && !isSharedSession;

  // The "is the user actually comparing right now" signal for render-
  // gating and mutual-exclusion, computed fresh every render from
  // `selectedHostIds` (reliably persisted — see
  // `usePlaygroundClientInitialization` and `useComparePanes`) rather than
  // trusted from the separately-persisted
  // `multiHostEnabled` flag. Removing the "Multiple clients" toggle
  // (PUR-11) means there's no longer any legitimate way to have 2+ hosts
  // checked with comparison intentionally off, so `multiHostEnabled` no
  // longer needs to be an imperatively-synchronized source of truth for
  // this — which matters because keeping a stateful flag in sync across
  // async seeding, Convex host-list catch-up lag, and navigate-away/back
  // is exactly the kind of thing that's easy to get subtly wrong (an
  // earlier version of this seed tracked "pending enable" per project in
  // a ref, which worked for the common case but could still strand a
  // project in single-pane if the user navigated away and back before its
  // host list caught up, since the ref doesn't survive a remount).
  // Deriving this fresh from already-correct persisted data has no state
  // to fall out of sync in the first place, including across a remount.
  // A study is one chat. Saved Playground panes would otherwise render a
  // comparison whose panes do not carry the study's session.
  const isComparingHosts =
    !tester && !singleChat && !isSharedSession && comparePanes.length > 1;
  // Whether this page load came back from a comparison's sign-in. Read once:
  // a Connect click on this page adds the request before it redirects.
  const [comparisonRecoveryRequested, setComparisonRecoveryRequested] =
    useState(hasComparisonAuthRecoveryRequest);
  const comparisonRecoveryMissing =
    comparisonRecoveryRequested && !comparisonRecovery;
  const comparisonRecoveryGroupId = comparisonRecovery?.id ?? chatSessionId;
  const comparisonLayoutRestoredRef = useRef(false);
  useEffect(() => {
    if (!comparisonRecovery || comparisonLayoutRestoredRef.current) return;
    if (comparisonRecovery.projectId !== (convexProjectId ?? "local")) return;
    comparisonLayoutRestoredRef.current = true;
    setMultiModelEnabled(comparisonRecovery.multiModelEnabled);
    if (comparisonRecovery.modelSelections)
      setCompareSelections(comparisonRecovery.modelSelections);
    if (comparisonRecovery.version === 2 && comparisonRecovery.panes.length > 0)
      restorePanes(comparisonRecovery.panes);
    else setSelectedHostIds(comparisonRecovery.hostIds);
  }, [
    comparisonRecovery,
    convexProjectId,
    restorePanes,
    setMultiModelEnabled,
    setCompareSelections,
    setSelectedHostIds,
  ]);
  const isMultiHostMode = isComparingHosts && !viewingHistoryReplay;
  const leadHost = hostSlots[0].host;
  const { status: hostedCatalogStatus } = useHostedModelCatalog();
  // Just after a page load (the sign-in redirect is one) a pane's saved model
  // can be missing only because these have not loaded yet.
  const compareModelsSettling =
    isAuthLoading ||
    !isSessionBootstrapComplete ||
    hostedCatalogStatus === "loading";
  const currentClientResolutions = useMemo(
    () =>
      !isMultiHostMode
        ? []
        : comparePanes.map((pane, index) => {
            const input = {
              paneId: pane.paneId,
              slot: hostSlots[index],
              hosts: hostList,
              // Unfiltered: each column applies its own harness.
              models: catalogModels,
              orgConfig: hostedOrgModelConfig,
              pickedSelection: pane.pickedSelection,
            };
            const environment = compareEnvironments.byPane.get(pane.paneId);
            return environment
              ? resolveEnvironmentPaneColumn({ ...input, index, environment })
              : resolvePlaygroundClientColumn({
                  ...input,
                  hostId: paneHostId(pane) ?? "",
                  modelsSettling: compareModelsSettling,
                });
          }),
    [
      isMultiHostMode,
      comparePanes,
      compareEnvironments.byPane,
      hostList,
      catalogModels,
      hostedOrgModelConfig,
      compareModelsSettling,
      hostSlots[0].host,
      hostSlots[0].isLoading,
      hostSlots[1].host,
      hostSlots[1].isLoading,
      hostSlots[2].host,
      hostSlots[2].isLoading,
    ],
  );
  const clientResolutions = useRetainedCompareClients({
    scope: multiHostProjectId && (compareAuthUser?.id || currentUserForSender?._id)
      ? JSON.stringify([compareAuthUser?.id ?? currentUserForSender?._id, multiHostProjectId, multiModelSessionGeneration]) : null,
    resolutions: currentClientResolutions, slots: hostSlots,
    running: new Set(Object.entries(compareSummaries).filter(([, value]) => value.status === "running").map(([id]) => id)),
    paused: !isConvexAuthenticated || !isSessionBootstrapComplete,
    canConfirmMissing: isConvexAuthenticated && isSessionBootstrapComplete,
  });
  useEffect(
    () =>
      registerComparisonLayout(comparisonRecoveryGroupId, {
        projectId: convexProjectId ?? "local",
        multiModelEnabled,
        modelSelections: compareSelections,
        hostIds: selectedHostIds,
        panes: isComparingHosts ? [...comparePanes] : [],
        unavailablePaneIds: clientResolutions.flatMap((r) =>
          r.status === "unavailable" ? [r.compareId] : [],
        ),
        selectedServers,
      }),
    [
      comparisonRecoveryGroupId,
      clientResolutions,
      isComparingHosts,
      comparePanes,
      convexProjectId,
      multiModelEnabled,
      compareSelections,
      selectedHostIds,
      selectedServers,
    ],
  );

  const multiHostColumns = clientResolutions.flatMap((result) =>
    result.status === "ready" ? [result.column] : [],
  );
  const skillsSection = useComparePaneSkillsSection(paneMember ? convexProjectId : null, environmentsEnabled);
  const { confirmSwitch: confirmEventSwitch, reset: resetEventReturns, keep: keepPaneEvents } = useEventSwitch();
  const switchingEventClient = useRef<{ row: string; hostId: string; chat: string } | null>(null);
  // A pane on a new target starts a new conversation.
  const handlePaneTarget = useCallback(
    (paneId: string, target: ComparePaneTarget) => {
      const { clients, environments } = compareEnvironments.targets;
      const options = target.kind === "host" ? clients : environments;
      const to = options.find((item) => paneTargetKey(item.target) === paneTargetKey(target))?.label;
      confirmEventSwitch(paneId, target, to ?? "another client", () => {
        delete compareTranscriptsRef.current[
          `host:${activeProjectId}:${multiModelSessionGeneration}:${paneId}`
        ];
        setPaneTarget(paneId, target);
      });
    },
    [activeProjectId, multiModelSessionGeneration, setPaneTarget, confirmEventSwitch, compareEnvironments.targets],
  );
  const connectedServerNames = useMemo(
    () =>
      Object.keys(servers).filter(
        (name) => servers[name]?.connectionStatus === "connected",
      ),
    [servers],
  );
  // When viewing a history session the transcript lives on the single chat
  // session; compare layout would override that render. Matches ChatTabV2.
  // Multi-host wins over multi-model when both flags accidentally race
  // (mutually exclusive at the toggle layer below, but defense in depth).
  const isMultiModelMode =
    canEnableMultiModel &&
    multiModelEnabled &&
    !viewingHistoryReplay &&
    !isMultiHostMode;
  // Editing a card's effort changes its comparison key. Only an explicit
  // edit carries the conversation forward. Adding another card starts fresh.
  const [eventChatIds, setEventChatIds] = useState<Record<string, string>>({});
  const modelEventChatId = useCallback((key: string) =>
    JSON.stringify(["model", multiModelSessionGeneration, eventChatIds[key] ?? key]),
    [eventChatIds, multiModelSessionGeneration],
  );
  const modelPanes = useMemo(
    () => isMultiModelMode ? modelCompareCards.map(({ key, label, model }) => ({
      paneId: `model:${key}`,
      label,
      logoSrc: getProviderLogo(model.provider, globalThemeMode) ?? undefined,
      hostId: previewedHostId ?? null,
      environmentId: null,
      serverNames: null,
      events: {
        conversationId: modelEventChatId(key),
        client: previewedHost?.config ?? null,
        servers: selectedServers,
        unavailable: previewedHostConfigUnresolved,
      },
    })) : undefined,
    [isMultiModelMode, modelCompareCards, modelEventChatId, globalThemeMode, previewedHostId,
      previewedHost?.config, selectedServers, previewedHostConfigUnresolved],
  );
  const paneControls = useComparePaneControls({
    replaying: viewingHistoryReplay,
    modelPanes,
    sections: skillsSection,
    active: isMultiHostMode,
    panes: comparePanes,
    resolutions: clientResolutions,
    sharedServers: selectedServers,
    connectedServers: connectedServerNames,
    serverIdByName: serversByName,
    orgConfig: hostedOrgModelConfig,
    restorePanes,
    setPaneOverrides,
    setPanePick,
    setPaneTarget: handlePaneTarget,
    targets: compareEnvironments.targets,
    paneEnvironments: compareEnvironments.byPane,
  });
  // A client pane with its own servers shows their Apps, not the chat's.
  const paneLaneServers = useMemo(
    () =>
      new Map(
        comparePanes.flatMap((pane) => {
          const names = paneControls.paneServers(pane.paneId)?.names;
          if (!names) return [];
          const laneServers = buildExtensionServers({
            isEnvironmentMode: false,
            environmentServers: [],
            selectedServers: names,
            serversByName,
            servers,
            pluginServers: NO_PLUGIN_SERVERS,
          });
          return [[pane.paneId, laneServers] as const];
        }),
      ),
    [comparePanes, paneControls.paneServers, serversByName, servers],
  );
  // The id alone: the panes themselves are republished on every render.
  const selectedComparePaneId = useComparePaneStore(
    (state) => state.selectedPaneId ?? state.panes[0]?.paneId ?? null,
  );
  const clientTranscriptKey = (id: string) =>
    `host:${activeProjectId}:${multiModelSessionGeneration}:${id}`;
  const compareHandoff = useCompareEnvironmentHandoff({
    onKeepHost: (paneId, hostId) => {
      if (!isMultiHostMode || !keepPaneEvents(paneId, hostId)) return;
      const transcript = compareTranscriptsRef.current[clientTranscriptKey(paneId)];
      void startChatWithMessages(cloneUiMessages(transcript ?? []));
    },
    panes: comparePanes,
    restorePanes,
    setSelectedHostIds,
    pageEnvironmentId: playgroundEnvironment.isEnvironmentMode
      ? playgroundEnvironment.environmentId
      : null,
    selectEnvironment: playgroundEnvironment.selectEnvironment,
    clearEnvironment: playgroundEnvironment.clearEnvironment,
    environmentTargets: compareEnvironments.targets.environments,
  });
  const retainedClientsPaused = clientResolutions.some((client) => client.status === "ready" && !!client.pausedReason);
  const unavailableClients = clientResolutions.filter(
    (result) => result.status !== "ready",
  );
  // A restored host column whose host no longer exists renders no card, so
  // nothing else settles it. Only a definite answer counts: signed in, the
  // list loaded, and the slot's query done without a host.
  const absentRestoredHostIds =
    comparisonRecovery && isConvexAuthenticated && !hostListLoading
      ? clientResolutions.flatMap((resolution, index) =>
          resolution.status === "unavailable" &&
          !hostSlots[index].host &&
          !hostSlots[index].isLoading
            ? [resolution.compareId]
            : [],
        )
      : [];
  // A string, so the effect runs when the set changes, not on every render.
  const absentRestoredHostKey = absentRestoredHostIds.join("\n");
  useEffect(() => {
    if (!absentRestoredHostKey) return;
    for (const compareId of absentRestoredHostKey.split("\n"))
      markComparisonColumnSettled(convexProjectId ?? "local", {
        kind: "host",
        compareId,
      });
  }, [absentRestoredHostKey, convexProjectId]);

  // A compare card on a saved model the organization's AI key policy no
  // longer allows never sends (its picker warns on the trigger): a personal
  // key in local mode has no server-side check to refuse it.
  const submitBlocked =
    baseSubmitBlocked ||
    (isMultiHostMode && (unavailableClients.length > 0 || retainedClientsPaused)) ||
    (isMultiModelMode &&
      modelCompareCards.some((entry) => isOrgKeysDisallowedRow(entry.model)));
  // Unified "the compare grid is live" flag. Submit/stop/deterministic-
  // execution/state-pruning all branch on this — anything that used to
  // gate on `isMultiModelMode` and writes to (or reads from) the
  // compare cards needs to fire for the host-axis grid too. Keep the
  // mode-specific flags around for code that still needs to know
  // WHICH compare grid is up (e.g. the per-column derivation memos).
  const isCompareMode = isMultiModelMode || isMultiHostMode;
  usePublishActiveChatSession(
    chatSessionId,
    appSessionScopeId,
    isCompareMode,
    apiSessionViewOnly,
  );
  const { isMultiModelLayoutMode, onModelSelectorOpenChange } =
    useModelSelectorLayoutLock(isCompareMode);

  // ── What the chat says about its plugins ─────────────────────────────────
  //
  // One plain line per chat, plus a right-rail Logs entry (see
  // `plugin-notice-display.ts`), from the client's own read of the plugins:
  // which installed plugins its turns skip and why, that it couldn't be set
  // up to run them, or why this message ran without them. Said when a
  // message is SENT in the chat — never just for opening one.
  const pluginNotices = useMemo((): PluginNoticeData[] => {
    const notices: PluginNoticeData[] = [];
    const skipped = skippedPluginsForNotice(hiddenEnvironment.plugins);
    if (skipped.length > 0) notices.push({ kind: "skipped", plugins: skipped });
    if (hiddenEnvironment.failed) notices.push({ kind: "unavailable" });
    return notices;
  }, [
    hiddenEnvironment.plugins,
    hiddenEnvironment.failed,
  ]);
  // A send is the chat's status entering "submitted". Opening a chat, or a
  // restored transcript landing in it, changes the messages but never the
  // status, so neither says anything.
  const pluginNoticeStatusRef = useRef(status);
  useEffect(() => {
    const previous = pluginNoticeStatusRef.current;
    pluginNoticeStatusRef.current = status;
    if (status !== "submitted" || previous === "submitted") return;
    for (const notice of pluginNotices) showPluginNotice(chatSessionId, notice);
  }, [status, chatSessionId, pluginNotices]);

  useEffect(() => {
    if (isMultiModelMode && modelCompareCards[0]) {
      lastCompareLeadIdRef.current = modelCompareCards[0].key;
    }
  }, [isMultiModelMode, modelCompareCards]);

  // Send recipients are independent of which lane is visible.
  const compareLanes = isMultiHostMode
    ? multiHostColumns.map((column) => ({
        id: `host:${column.compareId}`,
      }))
    : modelCompareCards.map((entry) => ({
        id: `model:${entry.key}`,
      }));
  const compareReadiness = useRef(
    new Map<string, { ready: boolean; error?: string }>(),
  );
  const [compareReadyCount, setCompareReadyCount] = useState(0);
  const reportCompareReadiness = useCallback(
    (id: string, ready: boolean, error?: string) => {
      const key = `${multiModelSessionGeneration}:${id}`;
      const wasReady = compareReadiness.current.get(key)?.ready === true;
      compareReadiness.current.set(key, { ready, error });
      if (ready && !wasReady) setCompareReadyCount((count) => count + 1);
    },
    [multiModelSessionGeneration],
  );
  const compareLanesReady = useCallback(
    () =>
      !retainedClientsPaused &&
      compareLanes.length > 0 &&
      compareLanes.every(
        ({ id }) =>
          compareReadiness.current.get(`${multiModelSessionGeneration}:${id}`)
            ?.ready === true,
      ),
    [retainedClientsPaused, compareLanes, multiModelSessionGeneration],
  );
  const ensureCompareReady = () => {
    if (compareLanesReady()) return true;
    const states = compareLanes.map(({ id }) =>
      compareReadiness.current.get(`${multiModelSessionGeneration}:${id}`),
    );
    toast.error(
      states.find((state) => state?.error)?.error ??
        "Wait for all comparison clients to finish setup.",
    );
    return false;
  };

  const selectComparePane = useComparePaneStore((state) => state.selectPane);
  const selectedCompareLaneId = isMultiHostMode && selectedComparePaneId
    ? `host:${selectedComparePaneId}`
    : selectedComparePaneId;

  // What each column's host actually attaches, resolved by the SAME hook the
  // single pane uses (`effectiveBuiltInToolIds` above). The grid used to
  // inline its own copy of that logic, which read neither the member's saved
  // Browser setting nor its loading state — see
  // `usePlaygroundBrowserToolSlots`.
  const columnBrowsers = usePlaygroundBrowserToolSlots(multiHostColumns, comparePanes, convexProjectId);

  // ── The same question, asked once per COLUMN ─────────────────────────────
  // Only matching lanes inherit the previewed harness's explicit target.
  // Other local harnesses keep their default venue and resolve their own consent.
  const localHarnessByColumn = useMemo(() => {
    const byColumn = new Map<string, {
      execution: typeof localHarnessExecutionOption;
      secondaryConsent?: CompareLaneLocalConsentScope;
      autoApproveHarness: LocalHarnessId | null;
    }>();
    for (const column of multiHostColumns) {
      const columnHarness = effectiveHarnessId(column.hostConfig);
      const columnInScope =
        isLocalHarnessScope({
          // This column's own host and environment, not the page's.
          harnessId: columnHarness,
          hostedMode: HOSTED_MODE,
          environmentId: column.environmentId ?? null,
          requiresWebChatApi: !!column.environmentId,
          sharedRun: isSharedSession || replayingAnotherUsersThread,
        });
      const inheritsPreview = columnInScope && columnHarness === previewedHarnessId;
      byColumn.set(column.compareId, {
        execution: {
          requested: inheritsPreview && localHarness.requestedTarget === "local-native",
          consentRevoked: inheritsPreview && localFolderConsentRevoked,
          resolveSendTarget: localHarnessResolveSendTarget,
        },
        secondaryConsent: columnInScope && !inheritsPreview && columnHarness
          ? { harnessId: columnHarness, userKey: localHarnessUserKey }
          : undefined,
        autoApproveHarness: columnInScope && column.executionConfig.requireToolApproval !== true
          ? asLocalHarnessClientId(columnHarness)
          : null,
      });
    }
    return byColumn;
  }, [
    multiHostColumns,
    isSharedSession,
    replayingAnotherUsersThread,
    localHarness.requestedTarget,
    localFolderConsentRevoked,
    localHarnessResolveSendTarget,
    localHarnessUserKey,
    previewedHarnessId,
  ]);

  const [settledCompareTurns, setSettledCompareTurns] = useState<
    Record<string, { chatSessionId: string; messages: UIMessage[] }>
  >({});
  const handleCompareTurnSettled = useCallback(
    (compareId: string, laneSessionId: string, laneMessages: UIMessage[]) =>
      setSettledCompareTurns((prev) => {
        const next = { ...prev };
        if (laneMessages.length === 0) delete next[compareId];
        else next[compareId] = { chatSessionId: laneSessionId, messages: laneMessages };
        return next;
      }),
    [],
  );

  const handleMultiModelTranscriptSync = useCallback(
    (compareId: string, transcript: UIMessage[]) => {
      compareTranscriptsRef.current[compareId] = cloneUiMessages(transcript);
    },
    [],
  );

  const handleClientTranscriptSync = useCallback(
    (id: string, transcript: UIMessage[]) => {
      compareTranscriptsRef.current[`host:${activeProjectId}:${multiModelSessionGeneration}:${id}`] =
        cloneUiMessages(transcript);
    },
    [activeProjectId, multiModelSessionGeneration],
  );

  const clearMultiModelUiState = useCallback(() => {
    // The lead transcript is replayed into the thread by the same transitions
    // that call this, so the thread becomes the single source again.
    setCompareSentPrompts([]);
    setBroadcastRequest(null);
    setDeterministicExecutionRequest(null);
    setStopBroadcastRequestId(0);
    setCompareSummaries({});
    setSettledCompareTurns({});
    setCompareHasMessages({});
    setCompareAddColumnSeeds({});
    prevCompareIdsRef.current = new Set();
  }, []);

  // Only model comparison explicitly branches the single-pane conversation.
  const currentCompareMode: CompareMode = isMultiHostMode
    ? "host"
    : isMultiModelMode
      ? "model"
      : "none";
  useLayoutEffect(() => {
    const prev = prevCompareModeRef.current;
    if (prev === currentCompareMode) return;

    const harvestLeadTranscript = (): UIMessage[] | null => {
      const leadId = lastCompareLeadIdRef.current;
      if (!leadId) return null;
      const transcript = compareTranscriptsRef.current[leadId];
      const hasConversation =
        transcript?.some((m) => m.role === "user" || m.role === "assistant") ??
        false;
      return hasConversation && transcript ? cloneUiMessages(transcript) : null;
    };

    if (currentCompareMode === "model") {
      setMultiCompareEnterVersion((v) => v + 1);
      setMultiCompareEnterMessages(cloneUiMessages(messages));
    } else if (prev === "model" && currentCompareMode === "none") {
      const harvested = harvestLeadTranscript();
      if (harvested) startChatWithMessages(harvested);
    }
    clearMultiModelUiState();

    prevCompareModeRef.current = currentCompareMode;
  }, [
    currentCompareMode,
    messages,
    startChatWithMessages,
    clearMultiModelUiState,
  ]);

  useEffect(() => {
    if (!isMultiModelMode) {
      prevCompareIdsRef.current = new Set();
      return;
    }
    const current = new Set(modelCompareCards.map((card) => card.key));
    const prev = prevCompareIdsRef.current;
    const added = [...current].filter((id) => !prev.has(id));
    const leadId = modelCompareCards[0]?.key ?? null;
    if (prev.size > 0 && added.length > 0 && leadId) {
      multiAddColumnSeqRef.current += 1;
      const v = multiAddColumnSeqRef.current;
      const sources = compareSeedSourceRef.current;
      const seeds = added.map((id) => {
        const sourceId = sources[id];
        const src =
          (sourceId !== undefined
            ? compareTranscriptsRef.current[sourceId]
            : undefined) ??
          compareTranscriptsRef.current[leadId] ??
          [];
        return [id, src] as const;
      });
      setCompareAddColumnSeeds((s) => {
        const next = { ...s };
        for (const [id, src] of seeds) {
          next[id] = { version: v, messages: cloneUiMessages(src) };
        }
        return next;
      });
    }
    for (const id of added) delete compareSeedSourceRef.current[id];
    prevCompareIdsRef.current = current;
  }, [isMultiModelMode, modelCompareCards]);

  const effectiveHasMessages = isMultiModelLayoutMode
    ? Object.values(compareHasMessages).some(Boolean) ||
      Boolean(comparisonRecovery?.columns.some((column) => column.hasMessages))
    : !isThreadEmpty;
  const preludeTraceEnvelope = useMemo(
    () =>
      buildPreludeTraceEnvelope(preludeTraceExecutions, {
        ...hostStyleSupportsModelVisibleMcpToolImages(hostStyle),
      }),
    [hostStyle, preludeTraceExecutions],
  );
  const effectiveLiveTraceEnvelope =
    hasTraceSnapshot || isStreaming
      ? liveTraceEnvelope
      : (preludeTraceEnvelope ?? liveTraceEnvelope);
  // Match ChatTabV2 `showTopTraceViewTabs`: keep Trace/Chat/Raw while multi-model is
  // empty; hide the top bar once compare columns are active (per-card trace tabs take over).
  const showTraceViewTabs =
    !tester &&
    traceViewsSupported &&
    (!isMultiModelLayoutMode || !effectiveHasMessages);
  const activeTraceViewMode: PlaygroundTraceViewMode = showTraceViewTabs
    ? traceViewMode
    : "chat";
  const showLiveTraceDiagnostics = activeTraceViewMode !== "chat";
  const showMultiModelTraceEmptyPanel =
    isMultiModelMode &&
    !effectiveHasMessages &&
    showLiveTraceDiagnostics &&
    !showPostConnectGuide;
  const multiModelTracePanelModel =
    selectedModel ?? resolvedSelectedModels[0] ?? null;
  const cancelQueuedAppMessage = useRef<() => void>(() => {});
  const stopChatAndCancelAppMessage = useCallback(() => {
    cancelQueuedAppMessage.current();
    stop();
  }, [stop]);
  const { isStreamingActive, stopActiveChat: stopChatTurn } =
    useChatStopControls({
      isCompareMode,
      isStreaming,
      canStopApproval,
      multiModelSummaries: compareSummaries,
      setStopBroadcastRequestId,
      stop: stopChatAndCancelAppMessage,
    });
  // Stopping a run cancels this chat's pending extension forms once (D6).
  // Streaming merely ending does not: MRTR rounds outlive their turn.
  const extensionFormWorkspaceRef = useRef<string | null>(null);
  extensionFormWorkspaceRef.current =
    extensionScope?.pluginWorkspace.workspaceId ?? null;
  const stopActiveChat = useCallback(() => {
    const workspaceId = extensionFormWorkspaceRef.current;
    if (workspaceId) cancelComposerForms(workspaceId);
    stopChatTurn();
  }, [stopChatTurn]);

  // Composer onboarding: typewriter effect, guided input, submit gating, NUX CTA
  const composer = useComposerOnboarding({
    initialInput,
    initialInputTypewriter,
    blockSubmitUntilServerConnected,
    pulseSubmit,
    showPostConnectGuide,
    serverConnected,
    isThreadEmpty: !effectiveHasMessages,
  });
  composerOnResetRef.current = composer.onSessionReset;
  // A new hosted harness chat's computer is set up while its first message is typed.
  // Compare sends on the cards' conversations, not the hidden root session.
  useHarnessBoxPreparation(
    isCompareMode ? null : harnessBoxPreparation,
    composer.input,
  );
  // Project Environments (Phase 2). Selecting an environment activates the new
  // `executionTarget` synchronously, but the things that must agree with it do
  // not land in the same tick: the chat scope re-keys on the new target, and
  // the environment's host only becomes the previewed host once the preview
  // resolves. A turn submitted inside that window carries the NEW environment
  // id with the PREVIOUS host's model, system prompt and approval setting, and
  // the scope reset that follows can drop the in-flight message. Block SENDS
  // (not typing) until the transition has settled.
  //
  // `isPreviewLoading` is load-bearing separately from `isResolutionPending`
  // and the host comparison, and covers the case neither can see: a live EDIT
  // of the SELECTED environment. That refetch deliberately KEEPS the previous
  // body on screen (live-config semantics), so mid-flight `preview` is the
  // STALE one — `isResolutionPending` is false because a preview exists, and
  // `environmentHostId` still reads the OLD host, which the previewed host
  // already matches. If the edit repointed the environment at a different
  // host, every clause would read "settled" while the next turn resolves
  // server-side against the new host.
  const isEnvironmentTargetPending =
    isEnvironmentMode &&
    (playgroundEnvironment.isResolutionPending ||
      playgroundEnvironment.isPreviewLoading ||
      !isSessionBootstrapComplete ||
      (!!environmentHostId && previewedHostId !== environmentHostId));
  /**
   * When a requested local turn cannot run AT ALL, and Send should say so.
   *
   * Deliberately narrow. Missing consent and a missing folder are NOT here:
   * both `submitDisabled` paths — Enter and the button — refuse before
   * `onSubmit` ever runs (`chat-input.tsx`), so disabling for them would make
   * first-send setup unreachable, which is the one thing this flow cannot
   * afford. Those states open the dialog instead.
   *
   * What IS here is work in flight (nothing to do but wait) and a machine that
   * cannot run this at all. The composer notice carries the explanation, so
   * the disabled Send is never unexplained.
   */
  const localHarnessBlocksSend =
    localFolderConsentRevoked ||
    (localHarnessRequested &&
      (localHarness.availability?.status === "ownership-unprovable" ||
        localHarness.phase === "installing" ||
        localHarness.phase === "authorizing" ||
        localHarness.phase === "unavailable"));
  // Out of credits, a send on a locked MCPJam model could only be refused, so
  // every send path (composer, starter prompts, fullscreen, edits) is off and
  // Send says why. A compare grid drops locked models itself.
  const sendOutOfCreditsReason =
    !isCompareMode &&
    selectedModel?.disabledReason === OUT_OF_CREDITS_MODEL_REASON
      ? (outOfCreditsReason ?? OUT_OF_CREDITS_MODEL_REASON)
      : null;
  const autoConnectEnabled = usePreferencesStore((s) => s.autoConnectServersEnabled);
  const waitingForAutoConnectedServers =
    autoConnectEnabled &&
    isConvexAuthenticated &&
    !!convexProjectId &&
    playgroundServerSelectorProps?.isMultiSelectEnabled &&
    !effectiveHasMessages &&
    !isEnvironmentMode &&
    !tester &&
    !(comparisonRecovery && !comparisonServersRestored) &&
    Object.values(servers).some(
      (server) => server.connectionStatus === "connecting",
    );
  const submitDisabledReason =
    sendOutOfCreditsReason ??
    (waitingForAutoConnectedServers ? "Connecting MCP servers…" : undefined);

  // Reuse the non-streaming blocks when admitting a queued message.
  // Live dispatch still checks streaming without blocking on its own preparation.
  const studyComposerBlocked = tester?.composerBlocked === true;
  const pluginActionInteractivity = getChatComposerInteractivity({
    isStreamingActive: false,
    composerDisabled:
      apiSessionViewOnly ||
      disableChatInput ||
      submitBlocked ||
      studyComposerBlocked,
    submitDisabled:
      disableChatInput ||
      submitBlocked ||
      studyComposerBlocked ||
      composer.submitGatedByServer ||
      waitingForAutoConnectedServers ||
      isEnvironmentTargetPending ||
      loadingHistorySessionId !== null ||
      restoringTarget !== null ||
      localHarnessBlocksSend ||
      sendOutOfCreditsReason !== null,
  });
  const { composerDisabled, sendBlocked } = getChatComposerInteractivity({
    isStreamingActive: isStreamingActive || isPreparingServerForSend,
    composerDisabled:
      apiSessionViewOnly ||
      disableChatInput ||
      submitBlocked ||
      studyComposerBlocked ||
      isPreparingServerForSend,
    submitDisabled:
      disableChatInput ||
      submitBlocked ||
      studyComposerBlocked ||
      composer.submitGatedByServer ||
      waitingForAutoConnectedServers ||
      isPreparingServerForSend ||
      isEnvironmentTargetPending ||
      loadingHistorySessionId !== null ||
      restoringTarget !== null ||
      localHarnessBlocksSend ||
      sendOutOfCreditsReason !== null,
  });

  // Mirror of the `canEnableMultiModel` cleanup below: when the multi-host
  // gate flips false (host count drops, or the session becomes shared) and
  // the persisted `multiHostEnabled` is still true, reset it. Without this,
  // a user who had compare on in a private session would silently re-enter
  // compare the next time `canEnableMultiHost` flips back to true.
  useEffect(() => {
    if (!canEnableMultiHost && multiHostEnabled) {
      setMultiHostEnabled(false);
    }
  }, [canEnableMultiHost, multiHostEnabled, setMultiHostEnabled]);

  useEffect(() => {
    // Mirrors the gate in ChatTabV2's copy of this effect. Both branches below
    // end in `setSelectedModelIds`, which persists the lead model id
    // (`use-persisted-model.ts:150-159`) under a key every chat surface reads
    // back. While the persisted selection has not resolved against
    // `availableModels` — the window where an org-managed provider config is
    // still in flight — `selectedModel` is only a derived fallback, and
    // writing it destroys the user's own-provider pick. See BACK2-628.
    if (!canSyncModelPreference) {
      return;
    }
    // A host whose config has not arrived may be a harness client whose model
    // list is narrower; the fallback shown meanwhile is not a choice to save.
    if (previewedHostConfigUnresolved) {
      return;
    }

    if (!canEnableMultiModel && multiModelEnabled) {
      setMultiModelEnabled(false);
      setSelectedModelIds(selectedModel ? [String(selectedModel.id)] : []);
      return;
    }
    const sanitizedIds = resolvedSelectedModels.map((model) =>
      String(model.id),
    );
    // What the ids SHOULD be: the line-up in compare, else the single chat's
    // own model. Compared against that same value, so the write settles:
    // comparing against the line-up while writing the single model looped
    // forever whenever the two differed (a reload keeps the line-up while the
    // single chat re-seeds from the client).
    const nextIds =
      sanitizedIds.length > 0 && multiModelEnabled
        ? sanitizedIds
        : selectedModel
          ? [String(selectedModel.id)]
          : [];
    const persistedIds = selectedModelIds.slice(0, 3);
    const idsChanged =
      nextIds.length !== persistedIds.length ||
      nextIds.some((modelId, index) => modelId !== persistedIds[index]);

    if (idsChanged) {
      setSelectedModelIds(nextIds);
    }
  }, [
    canEnableMultiModel,
    canSyncModelPreference,
    multiModelEnabled,
    previewedHostConfigUnresolved,
    resolvedSelectedModels,
    selectedModel,
    selectedModelIds,
    setMultiModelEnabled,
    setSelectedModelIds,
  ]);

  // Eval "Continue in chat" handoff. Mirrors ChatTabV2:1283-1340 so that the
  // handoff seeds a chat in Playground with the eval's model + messages.
  // `appliedEvalChatHandoffIdRef` is declared earlier so the previewed-host
  // reseed effect can gate on the handoff being pending.
  useEffect(() => {
    if (!evalChatHandoff) return;
    if (!isSessionBootstrapComplete) return;
    if (appliedEvalChatHandoffIdRef.current === evalChatHandoff.id) return;

    const { executionConfig: handoffExec } = evalChatHandoff;
    let matchingModel = null;
    if (handoffExec.modelId) {
      matchingModel = availableModels.find(
        (model) => String(model.id) === handoffExec.modelId,
      );
      // Wait for the model list to load — `availableModels.length === 0`
      // means the catalog hasn't arrived yet; re-run when it does.
      if (!matchingModel && availableModels.length === 0) return;
    }

    if (matchingModel) {
      setMultiModelEnabled(false);
      setSelectedModelIds([String(matchingModel.id)]);
      collapseCompareSelectionsTo(matchingModel);
      setSelectedModel(matchingModel);
    } else if (selectedModel) {
      setMultiModelEnabled(false);
      setSelectedModelIds([String(selectedModel.id)]);
      collapseCompareSelectionsTo(selectedModel);
    }

    const handoffHydration = startChatWithMessages(evalChatHandoff.messages);
    appliedEvalChatHandoffIdRef.current = evalChatHandoff.id;

    if (typeof handoffExec.systemPrompt === "string") {
      setSystemPrompt(handoffExec.systemPrompt);
    }
    if (typeof handoffExec.temperature === "number") {
      setTemperature(handoffExec.temperature);
    }
    if (typeof handoffExec.requireToolApproval === "boolean") {
      setRequireToolApproval(handoffExec.requireToolApproval);
    }

    // Only clear the composer when the handoff actually seeds a conversation
    // (the "Continue in chat" flow). The eval live preview hands off an
    // EMPTY-message config-only handoff with the case prompt prefilled via
    // `initialInput`; clearing here would wipe that prefill.
    if (evalChatHandoff.messages.length > 0) {
      composer.setInput("");
    }
    // Session hydration resets the transcript asynchronously. Sending before
    // it finishes can erase the recording prompt and leave an empty chat.
    // Publish readiness through state so auto-run uses the hydrated session
    // and the case settings from a fresh render.
    const handoffId = evalChatHandoff.id;
    void Promise.resolve(handoffHydration).then(
      (hydratedSessionId) => {
        if (
          appliedEvalChatHandoffIdRef.current !== handoffId ||
          hydratedSessionId !== liveChatSessionIdRef.current
        ) {
          return;
        }
        setReadyEvalChatHandoffId(handoffId);
        onEvalChatHandoffConsumed?.(handoffId);
      },
      (error) => {
        if (appliedEvalChatHandoffIdRef.current !== handoffId) return;
        appliedEvalChatHandoffIdRef.current = null;
        console.error("[PlaygroundMain] Failed to load eval chat", error);
        toast.error(
          "Couldn't start the recording chat. Close it and try again.",
        );
      },
    );
  }, [
    availableModels,
    collapseCompareSelectionsTo,
    composer,
    evalChatHandoff,
    isSessionBootstrapComplete,
    onEvalChatHandoffConsumed,
    selectedModel,
    setMultiModelEnabled,
    setRequireToolApproval,
    setSelectedModel,
    setSelectedModelIds,
    setSystemPrompt,
    setTemperature,
    startChatWithMessages,
  ]);

  // ------------------------------------------------------------------------
  // Chat history coordination (docked `chatHistory` pane bridge)
  //
  // Ported from ChatTabV2:466-996 with the following intentional differences:
  // - Draft-discard uses an inline `AlertDialog` (`discardDraftDialogOpen`)
  //   instead of ChatTabV2's `DiscardDraftDialog` component.
  // - `widgetStateQueue` is not part of `hasUnsavedDraft` (Playground doesn't
  //   queue widget-state updates the way ChatTabV2 does).
  // - Multi-server restoration: Playground is single-server in v1; if a saved
  //   session selected N servers, we pick the first that maps to a connected
  //   server and call `playgroundServerSelectorProps?.onServerChange(name)`.
  //   If none match we leave the current server selection alone.
  // - `historyRefreshSignal` stays at 0 like ChatTabV2 today; bumping after
  //   completed turns is a follow-up.
  // ------------------------------------------------------------------------

  const appMessageDraft = useAppMessageDraft(
    JSON.stringify([
      currentUserForSender?._id,
      convexProjectId,
      previewedHostId,
      chatSessionId,
    ]),
    { setInput: composer.setInput, setFileAttachments },
  );
  const hasUnsavedDraft =
    appMessageDraft.items.length > 0 ||
    composer.input.trim().length > 0 ||
    mcpPromptResults.length > 0 ||
    skillResults.length > 0 ||
    fileAttachments.length > 0;

  const hasUnsavedDraftRef = useRef(hasUnsavedDraft);
  useEffect(() => {
    hasUnsavedDraftRef.current = hasUnsavedDraft;
  }, [hasUnsavedDraft]);

  // Ref so `detachHistorySession` can read the latest messages without
  // listing `messages` in its deps — `messages` churns every streaming
  // token and would otherwise re-create the callback per token, cascading
  // through the bridge into ChatHistoryRail and its rows.
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const [discardDraftDialogOpen, setDiscardDraftDialogOpen] = useState(false);
  const discardDraftResolveRef = useRef<((allow: boolean) => void) | null>(
    null,
  );
  const discardDraftSettledRef = useRef(false);
  const discardDraftReleaseRef = useRef<(() => void) | null>(null);

  const settleDiscardDraft = useCallback((confirmed: boolean) => {
    if (discardDraftSettledRef.current) {
      return;
    }
    discardDraftSettledRef.current = true;
    const resolve = discardDraftResolveRef.current;
    discardDraftResolveRef.current = null;
    resolve?.(confirmed);
    // Released after `resolve`: its caller clears the composer in a
    // microtask, before any App message can arrive.
    discardDraftReleaseRef.current?.();
    discardDraftReleaseRef.current = null;
    setDiscardDraftDialogOpen(false);
  }, []);

  const ensureDiscardDraftConfirmed = useCallback((): Promise<boolean> => {
    if (!hasUnsavedDraftRef.current) {
      return Promise.resolve(true);
    }
    // One question at a time: a second caller would orphan the first answer.
    if (discardDraftResolveRef.current) return Promise.resolve(false);
    return new Promise((resolve) => {
      discardDraftSettledRef.current = false;
      discardDraftResolveRef.current = resolve;
      // "Discard" clears the composer, so an App draft is refused while the
      // person decides rather than acknowledged and then cleared.
      discardDraftReleaseRef.current = appMessageDraft.hold();
      setDiscardDraftDialogOpen(true);
    });
  }, [appMessageDraft.hold]);

  const clearComposerDraft = useCallback(() => {
    composer.setInput("");
    setMcpPromptResults([]);
    setSkillResults([]);
    revokeFileAttachmentUrls(fileAttachments);
    setFileAttachments([]);
    setModelContextQueue([]);
    appMessageDraft.clear();
  }, [composer, fileAttachments, appMessageDraft.clear]);

  const composerSend = useSingleFlight();
  const {
    isCurrentTarget: isCurrentHistoryTarget,
    begin: beginThreadSend,
    leave: leaveThreadSend,
  } = useThreadSend(
    chatSessionId,
    convexProjectId,
    historySelectionRequestIdRef,
    composerSend.cancel,
  );
  // A chat change the user did not choose (`stay`) keeps a dropped prompt; a
  // conflict fork (`preserveAppSession`) keeps the App's single pane.
  const cancelPendingHistorySelection = useCallback(
    ({ stay = false, preserveAppSession = false } = {}) => {
      if (!stay) leaveThreadSend();
      historySelectionRequestIdRef.current += 1;
      invalidatePendingReactiveHistoryLoad();
      setLoadingHistorySessionId(null);
      setActiveHistorySessionId(null);
      setLoadedThreadOwnerUserId(null);
      if (!preserveAppSession) setViewingHistoryReplay(false);
      // No persisted conversation is open any more, so there is nothing left to
      // disclose about one — and leaving the flag set would gate sends on a
      // fresh chat the user just started.
      setRestoredConversation(null);
    },
    [invalidatePendingReactiveHistoryLoad, leaveThreadSend],
  );

  // Reopens a multi-model session through the sign-in recovery path: the
  // layout effect applies the lineup and each remounted column loads its chat.
  const restoreMultiModelSession = useCallback(
    (record: ComparisonAuthRecovery) => {
      cancelPendingHistorySelection();
      clearMultiModelUiState();
      compareTranscriptsRef.current = {};
      comparisonLayoutRestoredRef.current = false;
      comparisonServersRestoredRef.current = false;
      comparisonSelectionShownRef.current = false;
      setComparisonServersRestored(false);
      setComparisonRecovery(record);
      setMultiModelSessionGeneration((previous) => previous + 1);
    },
    [cancelPendingHistorySelection, clearMultiModelUiState],
  );

  const markHistorySessionRead = useCallback(async (sessionId: string) => {
    try {
      await chatHistoryAction("mark-read", sessionId);
    } catch {
      // Best-effort: unread state should not block chat usage.
    }
  }, []);

  // ── As-run configuration honesty ──────────────────────────────────────────
  //
  // Scoped to the LIVE session id: the moment the chat forks or resets (New
  // Chat, a rewind branch, the auth-bootstrap wipe) the ids diverge and the
  // disclosure stands down on its own, without a second clear path to keep in
  // step with `restoredConversation`.
  const activeRestoredConversation =
    restoredConversation && restoredConversation.chatSessionId === chatSessionId
      ? restoredConversation
      : null;
  // Where a reply typed right now would actually run. Environment mode and
  // host mode are mutually exclusive on the wire, so this is one statement.
  const composerExecutionTarget: ComposerExecutionTarget =
    isEnvironmentMode && playgroundEnvironment.environmentId
      ? {
          kind: "environment",
          environmentId: playgroundEnvironment.environmentId,
        }
      : { kind: "host", hostId: previewedHostId ?? null };
  const conversationTargetDisclosure = describeConversationTargetDisclosure({
    recorded: activeRestoredConversation?.target ?? null,
    composer: composerExecutionTarget,
  });
  const needsConversationTargetAck =
    conversationTargetDisclosure.kind !== "none" &&
    !(activeRestoredConversation?.acknowledged ?? false);
  // Read at SEND time by callbacks defined above this line, so it has to be a
  // ref rather than a dependency — the send paths must not be re-created (and
  // re-armed) on every host or environment change.
  conversationSendBlockedRef.current =
    apiSessionViewOnly ||
    needsConversationTargetAck ||
    loadingHistorySessionId !== null ||
    restoringTarget !== null ||
    // The composer reads this through `sendBlocked`. Widget follow-ups, edits,
    // and App messages read the ref, so the study block has to be here too.
    studyComposerBlocked;
  const acknowledgeConversationTarget = useCallback(() => {
    setRestoredConversation((previous) =>
      previous ? { ...previous, acknowledged: true } : previous,
    );
  }, []);

  // What an opened conversation's recorded target READS AS, by chat id, once
  // a hidden environment the composer made has been read as its client (see
  // `readHiddenEnvironmentConversationTarget`). Filled before the target is
  // restored, so both the restore and the disclosure use the same answer.
  const readRecordedTargetsRef = useRef(
    new Map<string, ConversationExecutionTarget>(),
  );
  const convexClient = useConvex();
  const readRecordedTarget = useCallback(
    async (
      detail: ChatHistoryDetailSession,
    ): Promise<ConversationExecutionTarget> => {
      const recorded = readConversationExecutionTarget(detail);
      const projectId = convexProjectId;
      const target = await readHiddenEnvironmentConversationTarget(recorded, {
        environmentsEnabled,
        loadEnvironment: async (environmentId) =>
          projectId && shouldQueryProjectId(projectId)
            ? ((await convexClient.query(
                "projectEnvironments:getEnvironment" as never,
                { projectId, environmentId } as never,
              )) as ProjectEnvironmentView | null)
            : null,
      });
      const known = readRecordedTargetsRef.current;
      if (known.size > 200) known.clear();
      known.set(detail.chatSessionId, target);
      return target;
    },
    [convexClient, convexProjectId, environmentsEnabled],
  );

  /**
   * Record what an EXPLICITLY opened conversation says about where it ran.
   *
   * Called from the two open paths only — the rail click and the
   * `?conversation=` restore — and deliberately NOT from `loadHistorySession`,
   * which the reactive Convex refresh also drives for the LIVE chat once
   * `refreshCurrentHistorySession` adopts its session id. Deriving there would
   * make the composer disclose a mismatch against a conversation the user is
   * sitting in and just sent on.
   */
  const adoptRestoredConversationTarget = useCallback(
    (detail: ChatHistoryDetailSession) => {
      setRestoredConversation((previous) => ({
        chatSessionId: detail.chatSessionId,
        target:
          readRecordedTargetsRef.current.get(detail.chatSessionId) ??
          readConversationExecutionTarget(detail),
        // Reopening the SAME conversation keeps the acknowledgement; a
        // different one is a different question.
        acknowledged:
          previous?.chatSessionId === detail.chatSessionId &&
          previous.acknowledged,
      }));
    },
    [],
  );

  const restoreHistoryServerSelection = useCallback(
    (savedServerNames: string[] | undefined) => {
      if (!Array.isArray(savedServerNames) || savedServerNames.length === 0) {
        return;
      }
      const desired = resolveRestorableServerNames(
        savedServerNames,
        serversById,
        Object.keys(servers),
      );
      if (desired.length === 0) return;

      // Multi-server: reconcile the current selection to exactly match the
      // restored set — add the missing, remove the extras. Without the remove
      // step, restoring a session would leave behind any servers the user had
      // active at restore time, contaminating tool context.
      const onMultiServerToggle =
        playgroundServerSelectorProps?.onMultiServerToggle;
      const currentlyActive =
        playgroundServerSelectorProps?.selectedMultipleServers ?? [];
      const isMulti =
        playgroundServerSelectorProps?.isMultiSelectEnabled === true;

      if (isMulti && onMultiServerToggle) {
        const desiredSet = new Set(desired);
        const activeSet = new Set(currentlyActive);
        for (const name of currentlyActive) {
          if (!desiredSet.has(name)) {
            onMultiServerToggle(name);
          }
        }
        for (const name of desired) {
          if (!activeSet.has(name)) {
            onMultiServerToggle(name);
          }
        }
        return;
      }

      // Single-server fallback: pick the first connected match.
      const onServerChange = playgroundServerSelectorProps?.onServerChange;
      if (!onServerChange) return;
      const firstMatch = desired.find(
        (name) => servers[name]?.connectionStatus === "connected",
      );
      const target = firstMatch ?? desired[0];
      if (target && target !== serverName) {
        onServerChange(target);
      }
    },
    [playgroundServerSelectorProps, serverName, servers, serversById],
  );

  const comparisonSelectionShownRef = useRef(false);
  useEffect(() => {
    if (!comparisonRecovery || comparisonServersRestored) return;
    const same = (names: readonly string[], expected: readonly string[]) =>
      names.length === expected.length &&
      expected.every((name) => names.includes(name));
    const saved = comparisonRecovery.selectedServers;
    const live =
      multiSelectedServerNames.length > 0
        ? multiSelectedServerNames
        : serverName && servers[serverName]?.connectionStatus === "connected"
          ? [serverName]
          : [];
    const restorable = resolveRestorableServerNames(
      saved,
      serversById,
      Object.keys(servers),
    );
    // A saved server that was removed or renamed cannot come back, so the
    // ones that still exist are the whole restore.
    if (
      same(live, saved) ||
      (restorable.length > 0 && same(live, restorable))
    ) {
      setComparisonServersRestored(true);
      return;
    }
    // Once the selector shows the saved servers, a different choice is the
    // user's own. It wins even while a saved server never reconnects.
    const multi = playgroundServerSelectorProps?.selectedMultipleServers;
    const chosen =
      Array.isArray(multi) && multi.length > 0
        ? multi
        : serverName
          ? [serverName]
          : [];
    if (restorable.length > 0 && same(chosen, restorable)) {
      comparisonSelectionShownRef.current = true;
    } else if (comparisonSelectionShownRef.current) {
      setComparisonServersRestored(true);
    }
  }, [
    comparisonRecovery,
    comparisonServersRestored,
    multiSelectedServerNames,
    playgroundServerSelectorProps,
    serverName,
    servers,
    serversById,
  ]);

  const comparisonServersRestoredRef = useRef(false);
  useEffect(() => {
    if (
      !comparisonRecovery ||
      comparisonServersRestoredRef.current ||
      Object.keys(servers).length === 0
    )
      return;
    comparisonServersRestoredRef.current = true;
    restoreHistoryServerSelection(comparisonRecovery.selectedServers);
  }, [comparisonRecovery, servers, restoreHistoryServerSelection]);

  const loadHistorySession = useCallback(
    async (
      detail: ChatHistoryDetailSession,
      widgetSnapshots?: ChatHistoryWidgetSnapshot[],
      options?: {
        restoreExecutionTarget?: boolean;
        shouldRestoreComposerState?: () => boolean;
        shouldApply?: () => boolean;
        turnTraces?: ChatHistoryTurnTrace[];
      },
    ) => {
      if (options?.restoreExecutionTarget && detail.origin !== "api") {
        const recordedTarget = await readRecordedTarget(detail);
        if (options.shouldApply && !options.shouldApply()) return false;
        adoptRestoredConversationTarget(detail);
        const apply = await restoreTarget(
          recordedTarget,
          options.shouldApply ?? (() => true),
        );
        if (!apply) return false;
      }
      // Resolve history before seeding its saved effort.
      const restoredModel =
        ((options?.shouldRestoreComposerState?.() ?? true) && detail.modelId
          ? detail.modelSelection
            ? resolveCompareSelectionRow(detail.modelSelection, availableModels, hostedOrgModelConfig)
            : resolveRestoredModel(
              availableModels,
              detail.modelId,
              detail.modelSource,
            )
          : null) ?? undefined;
      await loadChatSession(
        {
          chatSessionId: detail.chatSessionId,
          messagesBlobUrl: detail.messagesBlobUrl,
          resumeConfig: detail.resumeConfig,
          version: detail.version,
          widgetSnapshots,
          turnTraces: options?.turnTraces,
        },
        {
          shouldRestoreResumeConfig: options?.shouldRestoreComposerState,
          shouldApply: options?.shouldApply,
          restoredModel,
          restoredSelection: detail.modelSelection,
        },
      );
      if (options?.shouldApply && !options.shouldApply()) {
        return;
      }
      useActiveChatSessionStore.getState().setRestoredSession({
        sessionId: detail.chatSessionId,
        origin: detail.origin,
        browser: detail.browser,
      });
      if (detail.browser && detail.projectId)
        useActiveChatSessionStore.getState().setBrowserLocation({
          projectId: detail.projectId,
          sessionId: detail.chatSessionId,
          engine: detail.browser.engine === "local" ? "local" : "cloud",
        });
      if ((options?.shouldRestoreComposerState?.() ?? true) && (restoredModel || detail.modelSelection)) {
        setSelectedModel(restoredModel ?? selectedModel, { selection: detail.modelSelection, persist: false });
      }
      setActiveHistorySessionId(detail._id);
      setLoadedThreadOwnerUserId(detail.userId ?? null);
      setPendingDirectVisibility(detail.directVisibility);
      appliedHistoryContentSignatureRef.current = buildHistoryContentSignature(
        detail,
        widgetSnapshots,
      );
      syncResumedVersion(detail.version, detail.chatSessionId);
      void markHistorySessionRead(detail._id);
      return true;
    },
    [
      availableModels,
      hostedOrgModelConfig,
      selectedModel,
      loadChatSession,
      adoptRestoredConversationTarget,
      readRecordedTarget,
      restoreTarget,
      markHistorySessionRead,
      setSelectedModel,
      syncResumedVersion,
    ],
  );

  const {
    session: reactiveHistorySession,
    widgetSnapshots: reactiveHistoryWidgetSnapshots,
  } = useDirectChatSessionSubscription({
    sessionId: activeHistorySessionId,
    projectId: convexProjectId,
    enabled: isConvexAuthenticated && !!activeHistorySessionId && !isStreaming,
  });

  const showLiveClaude = !apiSessionViewOnly && !loadingHistorySessionId &&
    (isStreaming || !activeHistorySessionId);
  const claudeHistoryId =
    claudeRawScope && !apiSessionViewOnly && !loadingHistorySessionId &&
    !isStreaming && activeHistorySessionId && reactiveHistorySession &&
    matchesClaudeHistory(reactiveHistorySession, {
        actorId: rawActorId,
        projectId: convexProjectId,
        visibility: pendingDirectVisibility,
        sessionId: activeHistorySessionId,
        chatSessionId,
      }) ? activeHistorySessionId : null;

  // Shared-session sender attribution: only active for project-visible
  // threads. Members load via Convex for authenticated users with a
  // projectId; private sessions skip the avatar entirely.
  const senderProfileByUserId = useMemo(
    () => buildProjectOwnerProfileByUserId(senderActiveMembers),
    [senderActiveMembers],
  );
  const senderFallbackUserId =
    reactiveHistorySession?.userId ??
    loadedThreadOwnerUserId ??
    currentUserForSender?._id ??
    null;
  const showSenderAvatars = pendingDirectVisibility === "project";
  const resolveSenderAvatar = useMemo(
    () =>
      buildSenderAvatarResolver({
        profileByUserId: senderProfileByUserId,
        fallbackOwnerUserId: senderFallbackUserId,
      }),
    [senderProfileByUserId, senderFallbackUserId],
  );
  // Stamp current user onto live outgoing prompts in shared sessions so the
  // transcript can attribute them before persistence round-trips.
  const outgoingSenderMetadata = useMemo<
    Record<string, unknown> | undefined
  >(() => {
    if (!showSenderAvatars) return undefined;
    const id = currentUserForSender?._id;
    if (!id) return undefined;
    return { senderUserId: id };
  }, [showSenderAvatars, currentUserForSender?._id]);

  const suppressHistoryConflictToastRef = useRef(suppressHistoryConflictToast);
  suppressHistoryConflictToastRef.current = suppressHistoryConflictToast;

  const detachHistorySession = useCallback(
    (
      toastMessage: string,
      opts?: { silent?: boolean; preserveAppSession?: boolean },
    ) => {
      resumedThreadSendBaselineRef.current = null;
      cancelPendingHistorySelection({
        stay: true,
        preserveAppSession: opts?.preserveAppSession,
      });
      // The fork re-mints the session id with an empty transcript, so with no
      // active thread the URL restore effect would reopen
      // `?conversation=<old id>` over it. Clear the param first, as
      // `onBeforeBranch` does.
      clearConversationUrlRef.current();
      setPendingDirectVisibility("private");
      // A conflict fork is this user's own private conversation, not a replay
      // of the source's owner, so it keeps local execution ("This machine").
      setLoadedThreadOwnerUserId(
        opts?.preserveAppSession ? (currentUserForSender?._id ?? null) : null,
      );

      // The eval preview is an ephemeral sandbox: its own Quick Run / replay
      // mutates the session (e.g. a replayed "Add to cart" click fires a tool
      // call), so a "changed elsewhere" alarm there is self-inflicted noise. The
      // detach still happens; we just skip the user-facing toast.
      const notify = (message: string) => {
        if (!opts?.silent) {
          toast.error(message);
        }
      };

      // Gated on the ROOT transcript, which is what gets forked below —
      // `effectiveHasMessages` is compare-aware and reads the columns in
      // compare layout, so the two can disagree. The dangerous direction is a
      // root that holds messages while the columns do not: the fork would be
      // skipped and the guard dropped on a transcript that can still be written
      // back to the old row. (The old code gated on the compare-aware value.)
      if (isThreadEmpty) {
        // Nothing to fork — with no transcript there is no snapshot that could
        // be written back over the old row, so dropping the guard is enough.
        syncResumedVersion(null);
        notify(toastMessage);
        return;
      }

      // Verified rather than fire-and-forget: the reassuring toast may only be
      // shown once the fork is confirmed live. `resumedVersion` is cleared by
      // the fork's own hydration, so it survives a fork that never commits.
      void detachToLocalFork(cloneUiMessages(messagesRef.current), {
        preserveAppSession: opts?.preserveAppSession,
        toolRenderOverrides: {
          ...restoredToolRenderOverrides,
          ...(opts?.preserveAppSession
            ? activeInjectedToolRenderOverrides
            : {}),
        },
      })
        .then((fork) => {
          notify(fork ? toastMessage : DETACH_FORK_FAILED_MESSAGE);
        })
        .catch((error) => {
          // `void` silences the linter, not the rejection. Routed through
          // `notify` so the eval preview's suppression still applies.
          console.error(
            "[PlaygroundMain] Failed to fork the detached thread",
            error,
          );
          notify(DETACH_FORK_FAILED_MESSAGE);
        });
    },
    [
      cancelPendingHistorySelection,
      currentUserForSender?._id,
      isThreadEmpty,
      activeInjectedToolRenderOverrides,
      restoredToolRenderOverrides,
      detachToLocalFork,
      syncResumedVersion,
    ],
  );

  useEffect(() => {
    if (!activeHistorySessionId || isStreaming) {
      return;
    }

    if (loadingHistorySessionId === activeHistorySessionId) {
      return;
    }

    if (reactiveHistorySession === undefined) {
      return;
    }

    if (reactiveHistorySession === null) {
      detachHistorySession(
        "This chat is no longer available. Continuing locally in a new thread.",
      );
      return;
    }

    if (reactiveHistoryWidgetSnapshots === undefined) {
      return;
    }

    if (
      resumedVersion !== null &&
      reactiveHistorySession.version <= resumedVersion
    ) {
      return;
    }

    const contentSignature = buildHistoryContentSignature(
      reactiveHistorySession,
      reactiveHistoryWidgetSnapshots,
    );
    if (appliedHistoryContentSignatureRef.current === contentSignature) {
      setPendingDirectVisibility(reactiveHistorySession.directVisibility);
      syncResumedVersion(
        reactiveHistorySession.version,
        reactiveHistorySession.chatSessionId,
      );
      return;
    }

    const requestId = reactiveHistoryLoadRequestIdRef.current + 1;
    reactiveHistoryLoadRequestIdRef.current = requestId;

    void loadHistorySession(
      reactiveHistorySession,
      reactiveHistoryWidgetSnapshots,
      {
        shouldRestoreComposerState: () =>
          !hasUnsavedDraftRef.current &&
          activeHistorySessionIdRef.current === reactiveHistorySession._id,
        shouldApply: () =>
          reactiveHistoryLoadRequestIdRef.current === requestId &&
          activeHistorySessionIdRef.current === reactiveHistorySession._id,
        turnTraces: undefined,
      },
    ).catch((error) => {
      console.error(
        "[PlaygroundMain] Failed to apply reactive chat history",
        error,
      );
    });
  }, [
    activeHistorySessionId,
    detachHistorySession,
    isStreaming,
    loadingHistorySessionId,
    loadHistorySession,
    reactiveHistorySession,
    reactiveHistoryWidgetSnapshots,
    resumedVersion,
  ]);

  const currentHistoryTargetRef = useRef({
    chatSessionId,
    appSessionScopeId,
    extensionIdentity,
    projectId: convexProjectId,
  });
  currentHistoryTargetRef.current = {
    chatSessionId,
    appSessionScopeId,
    extensionIdentity,
    projectId: convexProjectId,
  };

  const refreshCurrentHistorySession = useCallback(
    async ({ retries = 0, markRead = false, isCurrent = () => true } = {}) => {
      if (!activeHistorySessionId && !chatSessionId) return null;
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
          const detail = await getChatHistoryState({
            chatSessionId,
            projectId: convexProjectId ?? undefined,
          });
          // A previous thread's request (or its still-rendered row id) must
          // never attach its persistence cursor to the newly opened chat.
          if (
            !isCurrent() ||
            !isCurrentHistoryTarget({ chatSessionId, projectId: convexProjectId }) ||
            detail.session.chatSessionId !== chatSessionId
          )
            return null;
          setActiveHistorySessionId(detail.session._id);
          setLoadedThreadOwnerUserId(detail.session.userId ?? null);
          setPendingDirectVisibility(detail.session.directVisibility);
          syncResumedVersion(
            detail.session.version,
            detail.session.chatSessionId,
          );
          if (markRead) {
            void markHistorySessionRead(detail.session._id);
          }
          return detail.session;
        } catch (error) {
          if (attempt < retries) {
            await new Promise((resolve) => window.setTimeout(resolve, 250));
            continue;
          }
          // 403/404 means the row is gone or no longer ours — treat as
          // "session unavailable" so callers can detach rather than reporting
          // a transient error.
          if (
            error instanceof WebApiError &&
            (error.status === 403 || error.status === 404)
          ) {
            return null;
          }
          // Anything else — a network blip, a 5xx — is RETHROWN rather than
          // flattened to null, matching ChatTabV2's twin of this helper. `null`
          // is the caller's signal that the thread is gone, and callers act on
          // it by detaching; collapsing a transient failure into that signal
          // would tear users off perfectly valid conversations during a brief
          // history-API outage. Every caller already distinguishes the two: the
          // pre-send sync reports the error and refuses the send, the
          // share/unshare handler logs and leaves the thread alone, and the
          // post-stream rail refresh catches and ignores.
          throw error;
        }
      }
      return null;
    },
    [
      activeHistorySessionId,
      chatSessionId,
      convexProjectId,
      isCurrentHistoryTarget,
      markHistorySessionRead,
      syncResumedVersion,
    ],
  );
  /**
   * Sync the resumed thread's cursor before a send, so the turn carries a
   * current `expectedVersion` rather than one that went stale while the user
   * sat idle. ChatTabV2 has always done this; the Playground had no pre-send
   * sync at all, which mattered little while hosted turns ignored
   * `expectedVersion` and matters now that they honor it — a stale baseline
   * becomes a real 409 and a forced new thread.
   *
   * Returns false when the send must not proceed: the sync failed (the user is
   * told, and a blind send could clobber another writer), or the thread is gone
   * and the surface has detached from it.
   */
  const ensureThreadReadyForSend = useCallback(async (live?: () => boolean) => {
    if (!activeHistorySessionId) return true;
    if (
      presendStateIsCurrent({
        activeHistorySessionId,
        chatSessionId,
        live: reactiveHistorySession,
        resumedVersion,
        visibility: pendingDirectVisibility,
      })
    ) {
      return true;
    }

    // Every sender but plugin messages checked its thread just before this.
    const isCurrent = live ?? beginThreadSend().isCurrent;
    let detail: Awaited<ReturnType<typeof refreshCurrentHistorySession>> = null;
    try {
      detail = await withPresendSyncTimeout(
        refreshCurrentHistorySession({ isCurrent }),
      );
    } catch (error) {
      if (!isCurrent()) return false;
      console.error(
        "[PlaygroundMain] Failed to sync chat history before send",
        error,
      );
      toast.error("Failed to sync chat history. Try again.");
      return false;
    }
    if (detail) return true;
    // Another thread opened while the read was in flight: this send belonged
    // to the one that closed, so drop it rather than detach the open thread.
    if (!isCurrent()) return false;

    detachHistorySession(
      "This chat is no longer available. Your draft stayed local, and the next send will start a new thread.",
    );
    return false;
  }, [
    activeHistorySessionId,
    beginThreadSend,
    chatSessionId,
    detachHistorySession,
    pendingDirectVisibility,
    reactiveHistorySession,
    refreshCurrentHistorySession,
    resumedVersion,
  ]);

  const multiModelSessions = useMultiModelSessions({
    groupId: comparisonRecoveryGroupId,
    projectId: convexProjectId ?? "local",
    selectedServers,
    serverCatalog: {
      serversById,
      serversByName,
      loaded: !serversLoading && !serversBootstrapping,
      signedIn: isConvexAuthenticated,
    },
    compareActive: isCompareMode,
    generation: multiModelSessionGeneration,
    liveColumnKeys: compareLanes.map((lane) => lane.id),
    configuredColumnKeys: isMultiHostMode
      ? clientResolutions.map(
          (client) =>
            `host:${client.status === "ready" ? client.column.compareId : client.compareId}`,
        )
      : // The saved lineup, not the cards: a card drops out while its model
        // is unavailable, and that is not a removal.
        compareSelections
        ? compareSelections.map((selection) => `model:${comparisonKey(selection)}`)
        : compareLanes.map((lane) => lane.id),
    applyRestore: restoreMultiModelSession,
    branchFromThread,
    detachForBranch: () => {
      resumedThreadSendBaselineRef.current = null;
      cancelPendingHistorySelection({ stay: true });
      syncResumedVersion(null);
      pendingRestoredModelRef.current = null;
      clearConversationUrlRef.current();
    },
    showSingleChat: (column) => {
      setMultiModelEnabled(false);
      // One pane, so no client or environment grid covers the branch.
      restorePanes(singleChatPanes(comparePanes, column.hostId));
    },
    unavailableHostIds: unavailableClients.map((client) => client.compareId),
    modelsReady: availableModels.length > 0,
    openColumnAlone: (column) => void handleSelectThread(column),
    branchBlockedBy: previewedHarnessId
      ? harnessDisplayName(previewedHarnessId)
      : null,
  });
  const {
    sendInColumn,
    clearOpenedColumn,
    trackStarted: trackMultiModelStarted,
    openFromHistory: openMultiModelSessionFromHistory,
  } = multiModelSessions;
  // While a column is open alone, every send starts a new chat from it, so
  // the saved column keeps the turns its session ran.
  const sendOrBranch = useCallback(
    // A branch copies `prependMessages` in after the transcript; an ordinary
    // send writes them itself after its admission check.
    (input: Parameters<typeof sendMessage>[0] & { left: () => boolean }) => {
      const { left, ...message } = input;
      if (!sendInColumn) return sendMessage(message);
      const context = message.widgetModelContext ?? [];
      // The branch leaves the thread on purpose, so it reads only whether the
      // caller left or cancelled.
      const thread = beginThreadSend(() => restoreModelContext(context));
      return sendInColumn({
        ...message,
        isCurrent: () => !left() && !conversationSendBlockedRef.current,
        onDispatchRefused: thread.refuse,
      });
    },
    [sendInColumn, restoreModelContext, sendMessage, beginThreadSend],
  );
  const recoveryReads = useRecoveryColumnReads(comparisonRecovery);
  // What a compare column needs to restore its chat and to save its place.
  const multiModelColumnProps = (columnKey: string) => ({
    playgroundFormConsumer,
    comparisonRecovery: recoveryReads.recoveryFor(columnKey),
    onRecoveryColumnRead: recoveryReads.markRead,
    multiModelPosition: multiModelSessions.positionFor(columnKey),
  });
  const handleSelectThread = useCallback(
    async (
      session: ChatHistorySession,
      siblings?: readonly ChatHistorySession[],
    ) => {
      if (isStreaming) return;
      if (session._id !== activeHistorySessionId) leaveThreadSend();
      if (!(await ensureDiscardDraftConfirmed())) return;
      if (hasUnsavedDraftRef.current) {
        clearComposerDraft();
      }
      const selectionRequestId = historySelectionRequestIdRef.current + 1;
      historySelectionRequestIdRef.current = selectionRequestId;
      const isCurrentSelection = () =>
        historySelectionRequestIdRef.current === selectionRequestId;
      // Holds sends while a session may be reopening; a restore clears it.
      setLoadingHistorySessionId(session._id);
      const opened = await openMultiModelSessionFromHistory(
        session,
        siblings,
        isCurrentSelection,
      );
      if (opened === "restored") {
        setPendingDirectVisibility(session.directVisibility);
      }
      // A project switch or sign-in change leaves no newer selection to clear it.
      if (opened === "stale" && isCurrentSelection()) {
        setLoadingHistorySessionId(null);
      }
      if (opened) return;
      setActiveHistorySessionId(session._id);
      setViewingHistoryReplay(true);
      setLoadingHistorySessionId(session._id);

      try {
        // Hit the dedup cache: if the user hovered first, this is the same
        // promise the prefetch kicked off and will resolve immediately.
        const detail = await getCachedChatHistoryDetail({
          sessionId: session._id,
          chatSessionId: session.chatSessionId,
          projectId: convexProjectId ?? undefined,
        });

        if (historySelectionRequestIdRef.current !== selectionRequestId) {
          return;
        }

        const applied = await loadHistorySession(
          detail.session,
          detail.widgetSnapshots,
          {
            restoreExecutionTarget: true,
            turnTraces: detail.turnTraces,
            shouldApply: () =>
              historySelectionRequestIdRef.current === selectionRequestId,
          },
        );

        if (
          !applied ||
          historySelectionRequestIdRef.current !== selectionRequestId
        ) {
          return;
        }
        restoreHistoryServerSelection(
          detail.session.resumeConfig?.selectedServers,
        );
        adoptRestoredConversationTarget(detail.session);
      } catch (err) {
        if (historySelectionRequestIdRef.current === selectionRequestId) {
          setActiveHistorySessionId(null);
          setViewingHistoryReplay(false);
          clearOpenedColumn();
        }
        console.error("[PlaygroundMain] Failed to load chat session", err);
        toast.error("Failed to load chat history.");
      } finally {
        if (historySelectionRequestIdRef.current === selectionRequestId) {
          setLoadingHistorySessionId(null);
        }
      }
    },
    [
      activeHistorySessionId,
      clearOpenedColumn,
      adoptRestoredConversationTarget,
      clearComposerDraft,
      convexProjectId,
      ensureDiscardDraftConfirmed,
      isStreaming,
      leaveThreadSend,
      loadHistorySession,
      restoreHistoryServerSelection,
      openMultiModelSessionFromHistory,
    ],
  );

  // Reopen the conversation named in the URL. Same machinery as picking the
  // thread from the rail (`handleSelectThread`), minus the discard-draft
  // confirm — this only ever runs against an empty transcript.
  const restoreConversationFromUrl = useCallback(
    async (conversationId: string): Promise<ConversationRestoreOutcome> => {
      const selectionRequestId = historySelectionRequestIdRef.current + 1;
      historySelectionRequestIdRef.current = selectionRequestId;
      leaveThreadSend();
      // Same as picking the thread from the rail: the restored transcript
      // lives on the single chat session, so the compare grid must stand down
      // rather than render over it.
      setViewingHistoryReplay(true);
      setLoadingHistorySessionId(conversationId);
      let restored = false;

      try {
        const detail = await getLinkedChatHistoryDetail(
          { chatSessionId: conversationId, projectId: convexProjectId ?? undefined },
          recoverStoppedChat,
        );

        if (historySelectionRequestIdRef.current !== selectionRequestId) {
          return "failed";
        }

        const applied = await loadHistorySession(
          detail.session,
          detail.widgetSnapshots,
          {
            restoreExecutionTarget: true,
            turnTraces: detail.turnTraces,
            shouldApply: () =>
              historySelectionRequestIdRef.current === selectionRequestId,
          },
        );

        if (
          !applied ||
          historySelectionRequestIdRef.current !== selectionRequestId
        ) {
          return "failed";
        }
        restoreHistoryServerSelection(
          detail.session.resumeConfig?.selectedServers,
        );
        // A saved column reopened by its link branches on send, as from Sessions.
        void openMultiModelSessionFromHistory(detail.session, undefined, () => true);
        adoptRestoredConversationTarget(detail.session);
        // `loadHistorySession` skips the model when the catalog hasn't loaded
        // yet; remember it so the effect below can apply it on arrival.
        pendingRestoredModelRef.current = !detail.session.modelSelection && detail.session.modelId
          ? {
              chatSessionId: detail.session.chatSessionId,
              modelId: detail.session.modelId,
              modelSource: detail.session.modelSource,
            }
          : null;
        if (
          new URLSearchParams(window.location.search).get("browser") === "open"
        ) {
          if (detail.session.browser)
            useBrowserWorkspaceStore
              .getState()
              .openBrowser(detail.session.chatSessionId);
          const url = new URL(window.location.href);
          url.searchParams.delete("browser");
          window.history.replaceState(window.history.state, "", url);
        }
        restored = true;
        return "restored";
      } catch (error) {
        // 404: deleted, archived away, or never existed. 403: someone else's.
        // Either way this id will never restore — say so, so the caller drops
        // it from the URL instead of retrying on every scope change.
        if (
          error instanceof WebApiError &&
          (error.status === 403 || error.status === 404)
        ) {
          if (error.status === 403) {
            if (error.code === HISTORY_ACCESS_LIMITED_ERROR_CODE) {
              const { organizationId } = getFreeHistoryAccessState();
              track("plan_limit_history_expired_link_shown", {
                location: "playground",
                organization_id: organizationId,
                surface: "playground",
              });
              toast.error(HISTORY_ACCESS_EXPIRED_LINK_COPY, {
                action: organizationId
                  ? {
                      label: "Upgrade",
                      onClick: () => {
                        track("plan_limit_history_upgrade_clicked", {
                          location: "playground",
                          organization_id: organizationId,
                          surface: "playground",
                          variant: "expired_link",
                          context: "expired_link",
                        });
                        navigateApp(
                          buildOrganizationPath(organizationId, "plans"),
                        );
                      },
                    }
                  : undefined,
              });
            } else {
              toast.error("You no longer have access to that chat.");
            }
          }
          return "unavailable";
        }
        console.error(
          "[PlaygroundMain] Failed to restore conversation from URL",
          error,
        );
        return "failed";
      } finally {
        if (historySelectionRequestIdRef.current === selectionRequestId)
          setLoadingHistorySessionId(null);
        // Nothing restored means nothing to replay — release the compare
        // suppression so the user's own layout isn't stuck off.
        if (
          !restored &&
          historySelectionRequestIdRef.current === selectionRequestId
        ) {
          setViewingHistoryReplay(false);
        }
      }
    },
    [
      adoptRestoredConversationTarget,
      convexProjectId,
      leaveThreadSend,
      loadHistorySession,
      openMultiModelSessionFromHistory,
      recoverStoppedChat,
      restoreHistoryServerSelection,
    ],
  );

  const { isRestoringConversation, clearConversation } =
    usePlaygroundConversationUrl({
      enabled: syncConversationToUrl,
      chatSessionId,
      hasMessages: !isThreadEmpty,
      isSessionBootstrapComplete,
      isStreaming,
      projectId: convexProjectId,
      isMultiModelLayoutMode,
      isEvalHandoffPending: isEvalChatHandoffPending,
      activeHistorySessionId,
      restoreConversation: restoreConversationFromUrl,
    });
  clearConversationUrlRef.current = clearConversation;

  // The model catalog can arrive after the transcript. Apply the restored
  // model once — and only while the restored conversation is still the one on
  // screen, so a thread the user opened in the meantime keeps its own model.
  useEffect(() => {
    const pending = pendingRestoredModelRef.current;
    if (!pending) return;
    if (pending.chatSessionId !== chatSessionId) {
      pendingRestoredModelRef.current = null;
      return;
    }
    const matchingModel = resolveRestoredModel(
      availableModels,
      pending.modelId,
      pending.modelSource,
    );
    if (!matchingModel) return;
    pendingRestoredModelRef.current = null;
    if (String(selectedModel?.id ?? "") === pending.modelId) return;
    setSelectedModel(matchingModel);
  }, [availableModels, chatSessionId, selectedModel, setSelectedModel]);

  const resetMultiModelSessions = useCallback(() => {
    resetEventReturns();
    clearComparisonAuthRecovery();
    setComparisonRecovery(null);
    setComparisonRecoveryRequested(false);
    clearMultiModelUiState();
    compareTranscriptsRef.current = {};
    setMultiModelSessionGeneration((previous) => previous + 1);
  }, [clearMultiModelUiState, resetEventReturns]);

  const handleNewChat = useCallback(
    async (options?: { shared?: boolean; isCurrent?: () => boolean }) => {
      if (isStreaming) return false;
      leaveThreadSend();
      if (!(await ensureDiscardDraftConfirmed())) return false;
      // An App's new-chat action can lapse while the person decides; a reset
      // for it then would discard their draft for nothing.
      if (options?.isCurrent && !options.isCurrent()) return false;
      if (hasUnsavedDraftRef.current) {
        clearComposerDraft();
      }
      resumedThreadSendBaselineRef.current = null;
      cancelPendingHistorySelection();
      syncResumedVersion(null);
      resetChat();
      // The source App is disposed by reset; its fullscreen overlay cannot own
      // the new conversation’s composer.
      setIsWidgetFullscreen(false);
      // Compare lanes hold their own useChatSession state; resetting the
      // root single-model session alone leaves the visible lane transcripts
      // intact and the user sees nothing happen.
      resetMultiModelSessions();
      clearOpenedColumn();
      setLoadedThreadOwnerUserId(null);
      setPendingDirectVisibility(options?.shared ? "project" : "private");
      return true;
    },
    [
      clearOpenedColumn,
      cancelPendingHistorySelection,
      clearComposerDraft,
      ensureDiscardDraftConfirmed,
      isStreaming,
      leaveThreadSend,
      resetChat,
      resetMultiModelSessions,
      syncResumedVersion,
    ],
  );

  const extensionThreadTransition = useChatThreadTransition({
    threadId: chatSessionId,
    destinationReady:
      !isEnvironmentTargetPending &&
      loadingHistorySessionId === null &&
      restoringTarget === null,
    ownerScope: JSON.stringify([
      currentUserForSender?._id,
      convexProjectId,
      previewedHostId,
    ]),
    begin: (isCurrent) => handleNewChat({ isCurrent }),
  });
  beginNewChatRef.current = extensionThreadTransition.begin;

  // Archive-all clears the composer only once its archive request returns,
  // so App drafts wait for it as they wait for the discard dialog.
  const archiveAllReleaseRef = useRef<(() => void) | null>(null);
  const confirmArchiveAllReset = useCallback(async () => {
    if (!(await ensureDiscardDraftConfirmed())) return false;
    archiveAllReleaseRef.current?.();
    archiveAllReleaseRef.current = appMessageDraft.hold();
    return true;
  }, [ensureDiscardDraftConfirmed, appMessageDraft.hold]);
  const settleArchiveAll = useCallback(() => {
    archiveAllReleaseRef.current?.();
    archiveAllReleaseRef.current = null;
  }, []);

  const handleArchiveAllComplete = useCallback(
    (hadActiveHistorySelection: boolean) => {
      if (!hadActiveHistorySelection) return;
      if (hasUnsavedDraftRef.current) {
        clearComposerDraft();
      }
      resumedThreadSendBaselineRef.current = null;
      cancelPendingHistorySelection();
      syncResumedVersion(null);
      resetChat();
      resetMultiModelSessions();
      clearOpenedColumn();
      setLoadedThreadOwnerUserId(null);
      setPendingDirectVisibility("private");
    },
    [
      clearOpenedColumn,
      cancelPendingHistorySelection,
      clearComposerDraft,
      resetChat,
      resetMultiModelSessions,
      syncResumedVersion,
    ],
  );

  const handleHistorySessionAction = useCallback(
    async ({
      action,
      session,
    }: {
      action:
        | "rename"
        | "archive"
        | "unarchive"
        | "share"
        | "unshare"
        | "pin"
        | "unpin";
      session: ChatHistorySession;
    }) => {
      // An archived chat's Apps close once it is no longer the shown chat,
      // and its pending extension forms are cancelled once (D6).
      if (action === "archive") {
        // The user may have reopened the source while the archive was pending.
        const visible = currentHistoryTargetRef.current;
        let scope: string | null = session.chatSessionId;
        if (visible.extensionIdentity === extensionIdentity) {
          releaseExtensionChat(session.chatSessionId);
          scope = archivedChatAppScope(
            session.chatSessionId,
            visible.chatSessionId,
            visible.appSessionScopeId,
          );
        }
        if (extensionIdentity && scope)
          cancelComposerForms(
            chatOwnerWorkspace(extensionIdentity, scope).workspaceId,
          );
      }
      if (
        (action === "share" || action === "unshare") &&
        session._id === activeHistorySessionId
      ) {
        try {
          const target = { chatSessionId, projectId: convexProjectId };
          const detail = await refreshCurrentHistorySession();
          // No row is "no longer shared" only while that thread is still the
          // open one; a read that outlived it says nothing about the new one.
          if (!detail && isCurrentHistoryTarget(target)) {
            detachHistorySession(
              "This chat is no longer shared with you. Continuing locally in a new thread.",
            );
          }
        } catch (error) {
          console.error(
            "[PlaygroundMain] Failed to refresh unshared chat",
            error,
          );
        }
      }
    },
    [
      activeHistorySessionId,
      chatSessionId,
      convexProjectId,
      detachHistorySession,
      isCurrentHistoryTarget,
      refreshCurrentHistorySession,
      releaseExtensionChat,
      extensionIdentity,
    ],
  );

  // Hover prefetch — fires on row pointer-enter. Warms the detail + blob
  // caches so the click path resolves against an in-flight or completed
  // promise instead of starting fresh round-trips.
  const handlePrefetchThread = useCallback(
    (session: ChatHistorySession) => {
      prefetchChatHistorySession({
        sessionId: session._id,
        chatSessionId: session.chatSessionId,
        projectId: convexProjectId ?? undefined,
      });
    },
    [convexProjectId],
  );

  // Publish the chat-history bridge so the docked Playground pane (outside
  // this subtree) can render `ChatHistoryRail`. Clear on unmount so a stale
  // pane doesn't see a torn-down session after the Playground unmounts.
  const setBridge = usePlaygroundChatHistoryBridgeStore((s) => s.setBridge);
  useEffect(() => {
    setBridge({
      activeSessionId: activeHistorySessionId,
      hostStyle,
      isAuthenticated: isConvexAuthenticated,
      // Use the multi-model-aware streaming flag so the rail disables New Chat
      // / row selection while any broadcast lane is still streaming.
      isStreaming: isStreamingActive,
      projectId: convexProjectId,
      enabled: isSessionBootstrapComplete,
      refreshSignal: historyRefreshSignal,
      onSelectThread: handleSelectThread,
      onPrefetchThread: handlePrefetchThread,
      onNewChat: handleNewChat,
      // Without this the rail's "Archive all" path would call resetChat
      // through onArchiveAllComplete and blow away the user's unsaved draft.
      beforeResetChatAfterArchiveAll: confirmArchiveAllReset,
      onArchiveAllComplete: handleArchiveAllComplete,
      onArchiveAllSettled: settleArchiveAll,
      onSessionAction: handleHistorySessionAction,
    });
    return () => setBridge(null);
  }, [
    activeHistorySessionId,
    convexProjectId,
    confirmArchiveAllReset,
    settleArchiveAll,
    handleArchiveAllComplete,
    handleHistorySessionAction,
    handleNewChat,
    handlePrefetchThread,
    handleSelectThread,
    historyRefreshSignal,
    hostStyle,
    isConvexAuthenticated,
    isSessionBootstrapComplete,
    isStreamingActive,
    setBridge,
  ]);

  useResumedThreadPersistence({
    sendBaselineRef: resumedThreadSendBaselineRef,
    enabled: true,
    status,
    activeHistorySessionId,
    resumedVersion,
    consumePersistReceipt,
    consumeTurnAborted,
    reactiveSessionVersion: reactiveHistorySession?.version,
    syncResumedVersion,
    markHistorySessionRead: (sessionId) => {
      void markHistorySessionRead(sessionId);
    },
    refreshAfterStream: () => {
      void refreshCurrentHistorySession({ markRead: true }).catch((error) => {
        console.error("[PlaygroundMain] Failed to refresh chat history", error);
      });
    },
    onConflict: () => {
      detachHistorySession(RESUMED_THREAD_CONFLICT_MESSAGE, {
        silent: suppressHistoryConflictToastRef.current,
        preserveAppSession: true,
      });
    },
    onUnsaved: () => {
      // The eval preview mutates its own session by design, so its
      // self-inflicted noise stays suppressed here too.
      if (!suppressHistoryConflictToastRef.current) {
        toast.error(RESUMED_THREAD_UNSAVED_MESSAGE);
      }
    },
  });

  // Delay the spinner so a hover-prefetched (instant) load doesn't flash an
  // overlay for one frame. After ~120 ms the load is "slow enough" to warrant
  // visible feedback.
  const [showLoadingOverlay, setShowLoadingOverlay] = useState(false);
  useLayoutEffect(() => {
    useActiveChatSessionStore
      .getState()
      .setRestorationPending(
        !!loadingHistorySessionId ||
          isRestoringConversation ||
          restoringTarget !== null,
      );
    return () =>
      useActiveChatSessionStore.getState().setRestorationPending(false);
  }, [loadingHistorySessionId, isRestoringConversation, restoringTarget]);
  useEffect(() => {
    // A URL restore is the same "fetching a transcript" wait, and it happens on
    // a cold load — without it the user stares at an empty composer until the
    // messages land.
    if (!loadingHistorySessionId && !isRestoringConversation) {
      setShowLoadingOverlay(false);
      return;
    }
    const timerId = window.setTimeout(() => setShowLoadingOverlay(true), 120);
    return () => window.clearTimeout(timerId);
  }, [isRestoringConversation, loadingHistorySessionId]);

  // `compareSummaries` / `compareHasMessages` are keyed by `compareId`,
  // which is a modelId in multi-model mode and a hostId in multi-host
  // mode. Pre-fix the prune set was model-ids only, so changing the
  // chat-input model in host compare would evict every host-keyed
  // entry — the grid would hide despite the cards still holding live
  // transcripts. Include both axes in the active set.
  //
  // Depend on a derived STRING KEY of the live compareIds, not the
  // array refs themselves: `multiHostColumns` recomputes every render
  // (`resolvedSelectedHosts` is fed by `usePlaygroundHostSlots`, which
  // returns a fresh tuple per call). With the arrays in `useEffect`'s
  // deps the effect re-ran every render, `setCompareSummaries({})`
  // wrote a new ref, that triggered another render, and so on
  // — "Maximum update depth exceeded". Primitives are compared by
  // value so the key is stable across renders when the id set hasn't
  // changed.
  const activeCompareIdsKey = useMemo(() => {
    const parts: string[] = [];
    for (const card of modelCompareCards) {
      parts.push(`m:${card.key}`);
    }
    for (const column of multiHostColumns) {
      parts.push(`h:${column.compareId}`);
    }
    parts.sort();
    return parts.join("|");
  }, [modelCompareCards, multiHostColumns]);

  useEffect(() => {
    const activeIds = new Set<string>();
    for (const card of modelCompareCards) {
      activeIds.add(card.key);
    }
    for (const column of multiHostColumns) {
      activeIds.add(column.compareId);
    }

    setCompareSummaries((previous) => {
      const filtered = Object.fromEntries(
        Object.entries(previous).filter(([compareId]) =>
          activeIds.has(compareId),
        ),
      );
      // Bail when the filter would be a no-op so we don't write a new
      // reference into state for an unchanged value.
      return Object.keys(filtered).length === Object.keys(previous).length
        ? previous
        : filtered;
    });
    setCompareHasMessages((previous) => {
      const filtered = Object.fromEntries(
        Object.entries(previous).filter(([compareId]) =>
          activeIds.has(compareId),
        ),
      );
      return Object.keys(filtered).length === Object.keys(previous).length
        ? previous
        : filtered;
    });
    // The set itself is read from `modelCompareCards` and
    // `multiHostColumns` (latest values via closure). The dep is a
    // stable string key — see the comment above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCompareIdsKey]);

  if (!traceViewsSupported && traceViewMode !== "chat") {
    setTraceViewMode("chat");
  }

  const detachSwitchedClient = useEffectEvent(() => {
    // A client switch can mint an empty chat while the previous history row
    // is still selected. Its pre-send check would discard the first event.
    const previous = switchingEventClient.current;
    switchingEventClient.current = null;
    if (previous && previous.hostId === previewedHostId &&
        previous.row === activeHistorySessionId && previous.chat !== chatSessionId &&
        isThreadEmpty && !viewingHistoryReplay) {
      detachHistorySession("", { silent: true });
    }
  });

  useEffect(() => {
    setTraceViewMode("chat");
    setPreludeTraceExecutions([]);
  }, [appSessionScopeId, appReopenKey]);

  useEffect(() => {
    detachSwitchedClient();
  }, [chatSessionId]);

  // Keyboard shortcut for clear chat (Cmd/Ctrl+Shift+K)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "k"
      ) {
        e.preventDefault();
        if (effectiveHasMessages) {
          setShowClearConfirm(true);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [effectiveHasMessages]);

  // Handle deterministic execution injection
  useEffect(() => {
    if (!pendingExecution) return;
    // Both compare modes fan out via `deterministicExecutionRequest`;
    // the hidden-root path is only for single-pane. Pre-fix, host
    // compare wrote to the hidden root session instead of the visible
    // cards.
    if (isCompareMode) {
      const requestId = Date.now();
      const toolCallId =
        pendingExecution.toolCallId ?? `playground-tool-${requestId}`;
      setDeterministicExecutionRequest({
        id: requestId,
        toolName: pendingExecution.toolName,
        params: pendingExecution.params,
        result: pendingExecution.result,
        modelOutput: pendingExecution.modelOutput,
        toolMeta: pendingExecution.toolMeta,
        state: pendingExecution.state,
        errorText: pendingExecution.errorText,
        renderOverride: pendingExecution.renderOverride,
        toolCallId,
        replaceExisting: pendingExecution.replaceExisting,
      });
      onExecutionInjected(toolCallId);
      return;
    }

    const { toolName, params, result, toolMeta } = pendingExecution;
    const deterministicOptions = {
      ...(pendingExecution.state === "output-error"
        ? {
            state: "output-error" as const,
            errorText: pendingExecution.errorText,
            toolCallId: pendingExecution.toolCallId,
          }
        : pendingExecution.toolCallId
          ? {
              toolCallId: pendingExecution.toolCallId,
              modelOutput: pendingExecution.modelOutput,
            }
          : pendingExecution.modelOutput
            ? { modelOutput: pendingExecution.modelOutput }
            : {}),
      mcpToolResultImageRendering: effectiveMcpToolResultImageRendering,
    };
    const { messages: newMessages, toolCallId } =
      createDeterministicToolMessages(
        toolName,
        params,
        result,
        toolMeta,
        deterministicOptions,
      );

    if (pendingExecution.renderOverride) {
      // Read through the ref: a scope change must not re-inject this execution.
      injectedAppScopeRef.current =
        currentHistoryTargetRef.current.appSessionScopeId;
      setInjectedToolRenderOverrides((prev) => ({
        ...prev,
        [toolCallId]: pendingExecution.renderOverride!,
      }));
    }

    const upsertById = (
      current: typeof newMessages,
      nextMessage: (typeof newMessages)[number],
    ) => {
      const idx = current.findIndex((m) => m.id === nextMessage.id);
      if (idx === -1) return [...current, nextMessage];
      const copy = [...current];
      copy[idx] = nextMessage;
      return copy;
    };

    if (pendingExecution.replaceExisting && pendingExecution.toolCallId) {
      setMessages((prev) => {
        let next = [...prev];
        for (const msg of newMessages) {
          next = upsertById(next as typeof newMessages, msg) as typeof prev;
        }
        return next;
      });
    } else {
      setMessages((prev) => [...prev, ...newMessages]);
    }
    setPreludeTraceExecutions((prev) => {
      const nextExecution: PreludeTraceExecution = {
        toolCallId,
        toolName,
        params,
        result,
        modelOutput: pendingExecution.modelOutput,
        state:
          pendingExecution.state === "output-error"
            ? "output-error"
            : "output-available",
        errorText: pendingExecution.errorText,
      };

      if (pendingExecution.replaceExisting && pendingExecution.toolCallId) {
        return prev.map((execution) =>
          execution.toolCallId === pendingExecution.toolCallId
            ? nextExecution
            : execution,
        );
      }

      return [...prev, nextExecution];
    });
    onExecutionInjected(toolCallId);
  }, [
    isCompareMode,
    onExecutionInjected,
    pendingExecution,
    effectiveMcpToolResultImageRendering,
    setMessages,
  ]);

  useEffect(() => {
    if (!isCompareMode && hasTraceSnapshot) {
      setPreludeTraceExecutions([]);
    }
  }, [hasTraceSnapshot, isCompareMode]);

  // Handle widget state changes
  const handleWidgetStateChange = useCallback(
    (toolCallId: string, state: unknown) => {
      onWidgetStateChange?.(toolCallId, state);
    },
    [onWidgetStateChange],
  );

  const ensureSelectedServerReadyForChat = useCallback(async () => {
    // Environment turns resolve their saved IDs through the environment adapter.
    // The unrelated standalone server selection must not block that target.
    if (
      isEnvironmentMode ||
      !serverName ||
      serverName === "none" ||
      !ensureServersReady
    ) {
      return true;
    }
    // On the multi-select Playground, `serverName` is the app-wide selection,
    // which may not be one of the servers this chat runs against. Only a
    // server the user added here may hold up the send.
    if (
      playgroundServerSelectorProps?.isMultiSelectEnabled &&
      !playgroundServerSelectorProps.selectedMultipleServers.includes(serverName)
    ) {
      return true;
    }

    const connectionStatus = servers[serverName]?.connectionStatus;
    if (connectionStatus === "connected") {
      return true;
    }

    setIsPreparingServerForSend(true);
    try {
      const result = await ensureServersReady([serverName]);
      if (result.readyServerNames.includes(serverName)) {
        // Yield one frame so React can flush the connection-status state
        // update before the caller proceeds to send a message.
        await new Promise<void>((resolve) => {
          if (typeof window !== "undefined" && window.requestAnimationFrame) {
            window.requestAnimationFrame(() => resolve());
            return;
          }
          setTimeout(resolve, 0);
        });
        return true;
      }

      const errorMessage = result.missingServerNames.includes(serverName)
        ? `${serverName} is no longer available in this project.`
        : result.reauthServerNames.includes(serverName)
          ? `Reauthenticate ${serverName} before sending.`
          : `Couldn't connect to ${serverName}.`;
      toast.error(errorMessage);
      return false;
    } finally {
      setIsPreparingServerForSend(false);
    }
  }, [
    ensureServersReady,
    isEnvironmentMode,
    playgroundServerSelectorProps,
    serverName,
    servers,
  ]);

  const compareConsentColumns = isMultiHostMode
    ? multiHostColumns.map(({ compareId, targetKey }) => ({
        compareId, targetKey, harness: localHarnessByColumn.get(compareId)?.autoApproveHarness,
      }))
    : undefined;
  const { ensure: ensureLocalAutoApprove, ...localAutoApprove } = useLocalAutoApproveConsent({
    enabled: !isMultiHostMode && localHarnessRequested && requireToolApproval === false,
    ready: localHarness.phase === "ready",
    projectId: convexProjectId,
    harnessId: localHarness.harnessId ?? "claude-code",
    scopeKey: JSON.stringify([localHarnessScopeKey, localHarnessUserKey, convexProjectId, multiModelSessionGeneration, compareConsentColumns]),
    acknowledged: localHarness.availability?.autoApproveAcknowledged === true,
    compareHarnesses: compareConsentColumns && (convexProjectId
      ? [...new Set(compareConsentColumns.flatMap(({ harness }) => harness ? [harness] : []))]
      : []),
    onCancel: () => setRequireToolApproval(true),
    onAcknowledged: localHarness.refresh,
  });
  useEffect(() => {
    if (consentRevokedError) {
      refreshLocalHarness();
    } else if (
      !isMultiHostMode && localHarnessRequested &&
      error?.message.includes("auto-approve-consent-required")
    ) {
      void localAutoApprove.request();
    }
  }, [error, consentRevokedError, refreshLocalHarness, isMultiHostMode, localHarnessRequested, localAutoApprove.request]);

  // Handle follow-up messages from widgets
  const ensureLocalHarnessReadyForSend =
    useCallback(async (action: "send" | "repair" | "setup" = "send", setupApproval?: { workspaceGrantId: string; expect: LocalHarnessConsentExpectations }): Promise<boolean> => {
      if (action === "send" && localHarnessBlocksSend) return false;
      if (action === "send" && !localHarnessRequested) {
        return !localHarnessSetupBlocksSend({
          inScope: localHarnessInScope,
          phase: localHarness.phase,
        });
      }
      // A ready target sends without a readiness round trip (the turn's own
      // route re-checks it); only Off still confirms consent first.
      if (action === "send" && localHarness.phase === "ready") {
        try {
          return await ensureLocalAutoApprove();
        } catch (error) {
          toast.error(
            error instanceof Error
              ? error.message
              : `${localHarness.harnessName ?? "Claude Code"} is not ready. Retry setup from the client settings.`,
          );
          return false;
        }
      }
      if (!convexProjectId || localHarnessPreparingRef.current) return false;
      const signal = action === "setup" ? localHarness.beginSetup() : undefined;
      if (signal?.aborted) return false;
      localHarnessPreparingRef.current = true;
      setLocalHarnessPreparing(true);
      try {
        // The previewed harness's own readiness and setup: each local harness
        // has its own runtime, authorization and stored consent.
        await ensureLocalHarnessReady(
          convexProjectId,
          action === "setup",
          signal,
          undefined,
          localHarness.harnessId ?? "claude-code",
          setupApproval?.workspaceGrantId,
          setupApproval?.expect,
        );
        if (signal?.aborted) return false;
        return action !== "send" || await ensureLocalAutoApprove();
      } catch (error) {
        if (signal?.aborted) return false;
        if (error instanceof LocalFolderConsentRevokedError) {
          refreshLocalHarness();
          return false;
        }
        toast.error(
          error instanceof Error
            ? error.message
            : `${localHarness.harnessName ?? "Claude Code"} is not ready. Retry setup from the client settings.`,
        );
        return false;
      } finally {
        localHarnessPreparingRef.current = false;
        setLocalHarnessPreparing(false);
      }
    },
    [
      localHarnessRequested,
      localHarnessBlocksSend,
      localHarnessInScope,
      convexProjectId,
      localHarness.phase,
      localHarness.harnessId,
      localHarness.harnessName,
      localHarness.beginSetup,
      refreshLocalHarness,
      ensureLocalAutoApprove,
    ],
  );

  const ensureComposerLocalConsent = useCallback(async () => {
    if (!(await ensureLocalHarnessReadyForSend())) return false;
    if (!isMultiHostMode) return true;
    try {
      return await ensureLocalAutoApprove(true);
    } catch (error) {
      if (error instanceof Error) toast.error(error.message);
      return false;
    }
  }, [isMultiHostMode, ensureLocalHarnessReadyForSend, ensureLocalAutoApprove]);

  const extensionOwnerScope = JSON.stringify([
    currentUserForSender?._id,
    convexProjectId,
    previewedHostId,
  ]);
  const appMessagesUnavailable =
    !extensionScope || isCompareMode || !pluginExtensions.capabilities.messages;
  const pluginMessage = usePluginMessage({
    threadId: appSessionScopeId,
    scope: JSON.stringify([
      extensionOwnerScope,
      appSessionScopeId,
      chatSessionId,
    ]),
    queue: {
      scope: JSON.stringify([
        extensionOwnerScope,
        appSessionScopeId,
        chatSessionId,
        extensionScope?.pluginWorkspace.workspaceId,
        composerExecutionTarget,
        appMessagesUnavailable,
      ]),
      readReply: () => {
        const reply = readAppMessageReplyState();
        return reply === "ready" && isExecuting ? "busy" : reply;
      },
      blocked:
        appMessagesUnavailable ||
        pluginActionInteractivity.sendBlocked ||
        isPreparingServerForSend ||
        conversationSendBlockedRef.current,
      captureSource: (signal) => beginThreadSend(undefined, signal).isCurrent,
    },
    disabled:
      appMessagesUnavailable || composerDisabled || sendBlocked || isStreaming,
    liveBlocked:
      appMessagesUnavailable ||
      pluginActionInteractivity.sendBlocked ||
      isStreamingActive ||
      isStreaming,
    ...getAppDraftInteractivity({
      readOnly:
        !extensionScope ||
        isCompareMode ||
        apiSessionViewOnly ||
        disableChatInput ||
        !pluginExtensions.capabilities.messages,
      transitioning:
        isEnvironmentTargetPending ||
        loadingHistorySessionId !== null ||
        restoringTarget !== null,
      sendInFlight: isPreparingServerForSend,
      isStreamingActive,
    }),
    draft: appMessageDraft.place,
    gates: [
      async () => !conversationSendBlockedRef.current,
      ensureSelectedServerReadyForChat,
      ensureThreadReadyForSend,
      ensureLocalHarnessReadyForSend,
    ],
    newChat: {
      threadId: chatSessionId,
      ownerScope: extensionOwnerScope,
      begin: extensionThreadTransition.begin,
    },
    prepareNew: async (intent, isCurrent) =>
      (await ownedModelWorkspace.prepareMessage(intent, isCurrent)) ??
      threadApps.prepareMessage(intent, isCurrent),
    // Leaves the new chat time to publish and send before the server's
    // preparation lapses.
    preparedForMs: PLUGIN_MESSAGE_PREPARATION_MS - 15_000,
    send: async (intent, isCurrent) => {
      if (sendInColumn) {
        toast.error(
          "Apps can't send into a saved column. Open the multi-model session, or send a message to start a new chat.",
        );
        return false;
      }
      return sendMessage({
        text: "",
        pluginMessage: intent,
        isCurrent,
        metadata: outgoingSenderMetadata,
      });
    },
    onSent: onFirstMessageSent,
  });
  pluginMessageDispatchRef.current = pluginMessage.send;
  cancelQueuedAppMessage.current = pluginMessage.cancelPending;

  const handleSendFollowUp = useCallback(
    // `eventAtTurn`: an MCP event turn's record of the event that started it.
    // `appMessageAtTurn`: the App whose `ui/message` this text is.
    (
      text: string,
      isCallerCurrent: () => boolean = () => true,
      eventAtTurn?: EventAtTurn,
      appMessageAtTurn?: AppMessageAtTurn,
    ) => {
      return (async () => {
        // Same gate as the composer, and for the same reason: a widget-driven
        // follow-up on a reopened conversation would otherwise be the FIRST
        // thing that runs on a target the transcript never used, with no user
        // action in between to make that a choice.
        const { isCurrent: isThreadCurrent, left } = beginThreadSend();
        const isCurrent = () => isCallerCurrent() && isThreadCurrent();
        if (!isCurrent() || conversationSendBlockedRef.current) {
          return false;
        }
        if (!(await ensureSelectedServerReadyForChat()) || !isCurrent()) {
          return false;
        }
        // Every send entry point takes the same thread preflight, not just the
        // composer: a resumed session that moved between subscription updates
        // would otherwise send with a stale `expectedVersion`, and now that the
        // hosted route honors it, the turn runs in full and only THEN takes a
        // 409 and a conflict detach. A no-op when no history thread is open.
        if (!(await ensureThreadReadyForSend(isCurrent)) || !isCurrent()) {
          return false;
        }
        // The local-execution gate runs at EVERY send entry point, exactly as
        // the thread preflight above does. Reaching the transport without it
        // is not a silent downgrade — `prepareSendMessagesRequest` throws — so
        // skipping it here traded the one dialog that can grant authorization
        // for an error the user cannot act on.
        if (!(await ensureLocalHarnessReadyForSend())) {
          // This text arrived as an argument — a widget follow-up, an eval
          // auto-run, a Quick Run — so unlike the composer paths there is no
          // draft sitting behind it. Dropping it left the cold-install notice
          // saying "press Send to continue" over an empty composer, with the
          // prompt it was talking about gone. Putting it there is what makes
          // that instruction true.
          if (isCurrent()) composer.setInput(text);
          return false;
        }
        // The first check is stale once the gates above have yielded. A study
        // block, a target disclosure, or a history restore that landed in that
        // window has to win, or the follow-up still goes out.
        if (!isCurrent() || conversationSendBlockedRef.current) {
          return false;
        }
        const sentContext = modelContextQueue;
        const sent = await sendOrBranch({
          text,
          metadata: outgoingSenderMetadata,
          widgetModelContext: sentContext,
          ...(eventAtTurn ? { eventAtTurn } : {}),
          ...(appMessageAtTurn ? { appMessageAtTurn } : {}),
          left: () => left() || !isCallerCurrent(),
          // The gates above can finish and this call can still await server
          // preparation. The thread and study block are read again at dispatch.
          isCurrent: () => isCurrent() && !conversationSendBlockedRef.current,
        });
        // A refused send runs no turn: keep the text, and the queue as it is.
        if (!sent) {
          if (!left() && isCallerCurrent()) composer.setInput(text);
          return false;
        }
        // A success drops only the objects this request carried: a widget can
        // replace or add entries during the preparation above, and those were
        // not sent.
        setModelContextQueue((current) =>
          current.filter(
            (entry) =>
              !sentContext.some(
                (sentEntry) =>
                  sentEntry.toolCallId === entry.toolCallId &&
                  sentEntry === entry,
              ),
          ),
        );
        return true;
      })();
    },
    [
      beginThreadSend,
      composer,
      ensureSelectedServerReadyForChat,
      ensureThreadReadyForSend,
      ensureLocalHarnessReadyForSend,
      modelContextQueue,
      sendOrBranch,
      outgoingSenderMetadata,
    ],
  );
  // What the transcript sends: typed text, or an App's `ui/message`, which
  // names its App so the turn's trace can.
  const handleThreadFollowUp = useCallback(
    (text: string, app?: AppMessageAtTurn) =>
      handleSendFollowUp(text, undefined, undefined, app),
    [handleSendFollowUp],
  );

  usePublishEventAgent({
    scope: `${chatSessionId}:${selectedModel ? modelRowKey(selectedModel) : ""}:${previewedHostId ?? ""}`,
    isBusy: () => isStreamingActive || isPreparingServerForSend || readAppMessageReplyState?.() === "busy",
    blockedReason: !isSessionBootstrapComplete ||
      !isSelectedModelResolved || previewedHostLoading || restoringAdhoc
      ? "Wait for the agent conversation to finish loading."
      : sendInColumn
      ? "Events can't run in a saved column. Open the multi-model session, then trigger the event again."
      : isStreamingActive || isPreparingServerForSend
        ? "Wait for the current reply to finish before connecting an event."
        : composerDisabled || sendBlocked || conversationSendBlockedRef.current
          ? "The conversation is not ready. Check the agent settings, then trigger the event again."
          : null,
    send: handleSendFollowUp,
  }, undefined, !isCompareMode);

  const compareAutoRun = usePlaygroundAutoRun({
    autoRunInput,
    composer,
    evalChatHandoff,
    isEvalChatHandoffPending,
    isSessionBootstrapComplete,
    isThreadEmpty,
    isStreaming,
    isCompareMode,
    compareReadyCount,
    compareLanesReady,
    submitBlocked,
    clientInit,
    modelContextQueue,
    ensureSelectedServerReadyForChat,
    ensureThreadReadyForSend,
    ensureLocalHarnessReadyForSend: ensureComposerLocalConsent,
    handleSendFollowUp,
    beginThreadSend,
    broadcastSequence,
    onAutoRunStarted,
    onAutoRunSent,
  });

  // Surface the live conversation to embedders (eval preview captures it back
  // into the case spec). Effect-driven so it tracks streaming updates too.
  useEffect(() => {
    onMessagesChange?.(messages, chatSessionId);
  }, [messages, chatSessionId, onMessagesChange]);

  // Surface "is the run busy" to embedders. The eval preview uses the
  // true→false edge to know a Quick Run finished and grade/replay the result.
  // It must stay true across the WHOLE agent loop — including client-side tool
  // execution, when `isStreaming` briefly drops between the model's segments —
  // or the preview would finalize mid-loop (replay clicks while the model is
  // still calling tools). `isStreaming || isExecuting` only goes false when the
  // model AND any tool execution are both done.
  const isRunBusy = isStreaming || !!isExecuting;
  useEffect(() => {
    onStreamingChange?.(isRunBusy);
  }, [isRunBusy, onStreamingChange]);

  const handleResetAllChats = useCallback(() => {
    composer.prepareForClearChat();
    // Clearing empties the transcript and mints a fresh `chatSessionId`, so the
    // next turn persists to a NEW history row. Keeping the previously-opened
    // thread attached would leave the post-stream reconciliation above checking
    // a baseline this session can never advance — the turn lands elsewhere, the
    // old row's version never moves, and the user gets a false "This chat
    // changed elsewhere" detach toast on a chat they just cleared. Same detach
    // `handleNewChat` does, since a cleared thread IS a new one.
    resumedThreadSendBaselineRef.current = null;
    cancelPendingHistorySelection();
    syncResumedVersion(null);
    setPendingDirectVisibility("private");
    resetChat();
    clearLogs();
    setInjectedToolRenderOverrides({});
    setPreludeTraceExecutions([]);
    resetMultiModelSessions();
    clearOpenedColumn();
    setViewingHistoryReplay(false);
  }, [
    cancelPendingHistorySelection,
    clearLogs,
    composer,
    clearOpenedColumn,
    resetChat,
    resetMultiModelSessions,
    syncResumedVersion,
  ]);

  const handleClearChat = useCallback(() => {
    handleResetAllChats();
    setShowClearConfirm(false);
  }, [handleResetAllChats]);

  const handleSingleModelChange = useCallback(
    (model: ModelDefinition, options?: { userInitiated?: boolean }) => {
      setSelectedModel(model, options);
      setSelectedModelIds([String(model.id)]);
      collapseCompareSelectionsTo(model);
      setMultiModelEnabled(false);
    },
    [
      collapseCompareSelectionsTo,
      setMultiModelEnabled,
      setSelectedModel,
      setSelectedModelIds,
    ],
  );

  // Publish the chat composer's controls so the global playground agent tools
  // (ui_select_model / ui_set_system_prompt / ui_reset_chat /
  // ui_stop_generation), whose handlers live in the sibling `usePlaygroundState`
  // subtree, can drive this session. Mirrors the chat-history bridge above:
  // replace whole on any dependency change, clear to null on unmount. Only
  // redacted state crosses (model id/name, prompt presence+length, a bounded
  // history count + last role) — never message text or the prompt itself. The
  // actions reuse the exact functions the composer controls call.
  const setAgentControls = usePlaygroundAgentControlsBridgeStore(
    (s) => s.setControls,
  );
  useEffect(() => {
    const lastMessage =
      messages.length > 0 ? messages[messages.length - 1] : null;
    setAgentControls({
      selectedModel: selectedModel
        ? { id: String(selectedModel.id), name: selectedModel.name }
        : null,
      systemPrompt: {
        present: systemPrompt.trim().length > 0,
        length: systemPrompt.length,
      },
      history: {
        messageCount: messages.length,
        lastRole: lastMessage ? (lastMessage.role as string) : null,
      },
      // Multi-model-aware streaming flag, matching the composer's stop control.
      isGenerating: isStreamingActive,
      selectModel: (identifier) => {
        // Resolves the identifier AND enforces the picker's availability policy
        // (disabled rows rejected), so the agent can't select a locked model.
        const resolution = resolveSelectablePlaygroundModel(
          identifier,
          availableModels,
        );
        if (!resolution.ok) return resolution;
        const { model } = resolution;
        handleSingleModelChange(model);
        return { ok: true, model: { id: String(model.id), name: model.name } };
      },
      setSystemPrompt: (prompt) => setSystemPrompt(prompt),
      resetChat: () => handleResetAllChats(),
      stopGeneration: () => {
        if (!isStreamingActive) return { stopped: false };
        stopActiveChat();
        return { stopped: true };
      },
    });
    return () => setAgentControls(null);
  }, [
    availableModels,
    handleResetAllChats,
    handleSingleModelChange,
    isStreamingActive,
    messages,
    selectedModel,
    setAgentControls,
    setSystemPrompt,
    stopActiveChat,
    systemPrompt,
  ]);

  const handleSelectedModelsChange = useCallback(
    (models: ModelDefinition[]) => {
      const nextSelectedModels = models.slice(0, MAX_COMPARE_SELECTIONS);
      const leadModel = nextSelectedModels[0] ?? selectedModel;

      if (leadModel) {
        // Straight from the multi-model menu, so the lead counts as a pick.
        setSelectedModel(leadModel, { userInitiated: true });
      }
      setSelectedModelIds(
        nextSelectedModels.map((selectedModelItem) =>
          String(selectedModelItem.id),
        ),
      );
      // v2: every card of a still-picked row keeps its effort (Sonnet·Low
      // and Sonnet·High both stay); a new row joins at its default.
      if (compareSelections) {
        setCompareSelections(
          mergePickedRows(
            compareCards ?? [],
            nextSelectedModels,
            hostedOrgModelConfig,
            compareSelections,
          ),
        );
      }
    },
    [
      compareCards,
      compareSelections,
      hostedOrgModelConfig,
      selectedModel,
      setCompareSelections,
      setSelectedModel,
      setSelectedModelIds,
    ],
  );

  // One card's chip. The card's `comparisonKey` changes with its effort, so
  // the replacement card is seeded from the old card's transcript.
  const handleCompareCardEffortChange = useCallback(
    (cardKey: string, effort: ModelReasoningEffort | undefined) => {
      if (!compareCards) return;
      const next = setCompareCardEffort(compareCards, cardKey, effort);
      if (!next) return;
      compareSeedSourceRef.current[next.key] = cardKey;
      const fresh = crypto.randomUUID();
      setEventChatIds((ids) => ({
        ...ids,
        [next.key]: ids[cardKey] ?? cardKey,
        [cardKey]: fresh,
      }));
      // The replaced card unmounts, perhaps mid-restore; left unsettled, its
      // saved column would bring the old effort back on the next reload.
      markComparisonColumnSettled(convexProjectId ?? "local", {
        kind: "model",
        compareId: cardKey,
      });
      setCompareSelections(next.selections);
      // A new effort is a new comparison key; the selected tab follows
      // the card rather than falling back to the first one.
      if (selectedCompareLaneId === `model:${cardKey}`) {
        selectComparePane(`model:${next.key}`);
      }
    },
    [compareCards, convexProjectId, setCompareSelections, selectedCompareLaneId, selectComparePane],
  );

  // Efforts in the model menu: a model and its effort in one pick; in
  // compare, each model × effort is its own pane.
  const seedCompareCard = useCallback((key: string, fromKey: string) => {
    compareSeedSourceRef.current[key] = fromKey;
  }, []);
  const modelEfforts = useModelPickerEfforts({
    enabled: true,
    isMultiModelMode,
    selectedModel,
    reasoningEffort,
    levelsFor: reasoningEffortLevelsFor,
    onSingleModelChange: handleSingleModelChange,
    setReasoningEffortForModel,
    compareCards,
    compareSelections,
    availableModels,
    orgConfig: hostedOrgModelConfig,
    setCompareSelections,
    setSelectedModel,
    setSelectedModelIds,
    seedCard: seedCompareCard,
  });

  const handleMultiModelEnabledChange = useCallback(
    (enabled: boolean) => {
      // A conflict retains the replay pane until the person chooses comparison.
      if (enabled) setViewingHistoryReplay(false);
      setMultiModelEnabled(enabled);
      // Lightweight mutual exclusion (Phase 4 scope). Flipping multi-
      // model ON force-clears multi-host. Also collapse the host
      // compare lineup so it doesn't linger as "two clients checked,
      // Compare off" — that left the user having to manually
      // uncheck/recheck a host to re-enter compare. Falling back to
      // an empty array lets `effectiveSelectedHostIds` in
      // `ClientSelector` pick up the live lead from `currentHostId`.
      // Checked against `selectedHostIds.length` directly, NOT
      // `isComparingHosts` (which also requires `canEnableMultiHost`, a
      // transient signal that lags behind the Convex host-list query) and
      // NOT the separately-persisted `multiHostEnabled` flag. The lineup
      // itself is the durable signal of user intent — if `canEnableMultiHost`
      // happened to be momentarily false when the user enabled multi-model,
      // gating on `isComparingHosts` would skip clearing the lineup, and
      // once the host list caught up afterward `isMultiHostMode` would win
      // over the multi-model the user just turned on, undoing their action
      // with no visible cause.
      if (enabled && comparePanes.length > 1) {
        setMultiHostEnabled(false);
        restorePanes([]);
      }
    },
    [
      setMultiModelEnabled,
      comparePanes.length,
      setMultiHostEnabled,
      restorePanes,
    ],
  );

  // Phase 4 lightweight mutual exclusion (see comment on
  // `handleMultiModelEnabledChange`). Wired into the chat-input
  // `ClientSelector` via `onMultiHostEnabledChange`. The selector does
  // not call `useComparePanes` itself — both the toggle value and its
  // setter come from THIS component's single hook instance, so any flip
  // propagates without storage events.
  const handleMultiHostEnabledChange = useCallback(
    (enabled: boolean) => {
      if (enabled) setViewingHistoryReplay(false);
      setMultiHostEnabled(enabled);
      if (enabled && multiModelEnabled) {
        setMultiModelEnabled(false);
      }
    },
    [setMultiHostEnabled, multiModelEnabled, setMultiModelEnabled],
  );

  // Lead-host promotion: the picker delegates the "make this host the
  // lead" gesture to the parent so the canonical write
  // (`promoteLeadPane(projectId, hostId)`) targets the SAME project
  // id as `useComparePanes` above. If the picker called
  // `promoteLeadPane` itself with a different project id (e.g.
  // `activeProjectId` while the grid was scoped to `convexProjectId`),
  // the storage scope would split and the grid wouldn't see the
  // promotion. See `compare-panes.ts` for the canonical-write
  // contract.
  const handlePromoteLead = useCallback(
    (hostId: string) => {
      if (!multiHostProjectId) return;
      promoteLeadPane(multiHostProjectId, hostId);
    },
    [multiHostProjectId],
  );

  const handleRequireToolApprovalChange = useCallback(
    (enabled: boolean) => {
      setRequireToolApproval(enabled);
      // Approval is plumbed into per-card sessions via `executionConfig`,
      // not the hidden root chat. Both compare grids need a fresh
      // session generation so the new approval setting takes effect on
      // the next turn.
      if (isCompareMode) {
        handleResetAllChats();
      }
    },
    [handleResetAllChats, isCompareMode, setRequireToolApproval],
  );

  const handleMultiModelSummaryChange = useCallback(
    (summary: MultiModelCardSummary) => {
      setCompareSummaries((previous) => ({
        ...previous,
        // `summary.modelId` is the legacy field name; in multi-host mode
        // (Phase 4) it carries the host's `compareId` — see the card.
        [summary.modelId]: summary,
      }));
    },
    [],
  );

  const handleMultiModelHasMessagesChange = useCallback(
    (compareId: string, hasMessages: boolean) => {
      setCompareHasMessages((previous) => ({
        ...previous,
        [compareId]: hasMessages,
      }));
    },
    [],
  );

  const trackSendMessage = useCallback(
    (captureProps?: Record<string, unknown>) => {
      track("app_builder_send_message", {
        location: "app_builder_tab",
        model_id: selectedModel?.id ?? null,
        model_name: selectedModel?.name ?? null,
        model_provider: selectedModel?.provider ?? null,
        multi_model_enabled: isMultiModelMode,
        multi_model_count: isMultiModelMode ? modelCompareCards.length : 1,
        ...(captureProps ?? {}),
      });
    },
    [
      isMultiModelMode,
      modelCompareCards.length,
      selectedModel?.id,
      selectedModel?.name,
      selectedModel?.provider,
    ],
  );

  const broadcastRecipient = (kind: "host" | "model", compareId: string) => {
    const client = clientResolutions.find((value) => value.status === "ready" && value.column.compareId === compareId);
    const laneHostId = client?.status === "ready" ? client.column.hostId : null;
    return compareBroadcastRecipient({
      actorId: currentUserForSender?._id ?? null,
      projectId: convexProjectId ?? activeProjectId ?? null,
      chatSessionId,
      generation: multiModelSessionGeneration,
      kind,
      hostId: kind === "host" ? laneHostId : (previewedHostId ?? null),
      compareId,
      ownerKey: kind === "host" && client?.status === "ready" ? client.ownerKey : null,
    });
  };
  const currentBroadcastRecipients = compareLanes.map(({ id }) => {
    const kind = isMultiHostMode ? "host" : "model";
    return broadcastRecipient(kind, id.slice(kind.length + 1));
  });
  useLayoutEffect(() => {
    broadcastRequest?.retainRecipients(currentBroadcastRecipients);
  }, [broadcastRequest, currentBroadcastRecipients]);
  const queueBroadcastRequest = (
    request: Omit<BroadcastChatTurnRequest, "id">,
    captureProps?: Record<string, unknown>,
  ) => {
    if (!isCompareMode || !ensureCompareReady()) return false;
    trackSendMessage(captureProps);
    trackMultiModelStarted(request.text ?? "");
    const kind = isMultiHostMode ? "host" : "model";
    const recipients = compareLanes.map(({ id }) =>
      broadcastRecipient(kind, id.slice(kind.length + 1)),
    );
    setBroadcastRequest(
      createCompareBroadcast(
        { ...request, id: ++broadcastSequence.current },
        recipients,
      ),
    );
    return true;
  };
  compareAutoRun.queueRef.current = queueBroadcastRequest;

  const mergedToolRenderOverrides = useMemo(
    () => ({
      // `restoredToolRenderOverrides` carries widget snapshots hydrated by
      // `loadChatSession` when a history session is opened. Without it the
      // saved iframes/canvases render as plain attachment cards in the
      // Thread. Live overrides from this turn (`injected*`) and the parent
      // (`external*`) win over restored ones for the same toolCallId.
      ...restoredToolRenderOverrides,
      ...activeInjectedToolRenderOverrides,
      ...externalToolRenderOverrides,
    }),
    [
      restoredToolRenderOverrides,
      activeInjectedToolRenderOverrides,
      externalToolRenderOverrides,
    ],
  );

  // Map UIMessage.id -> promptIndex (0-based ordinal among role: "user"
  // messages). Same key the backend uses to anchor a turn inside the
  // persisted ModelMessage[] transcript blob.
  const userPromptIndexById = useMemo(() => {
    const map = new Map<string, number>();
    let userOrdinal = 0;
    for (const msg of messages) {
      if (msg.role === "user") {
        map.set(msg.id, userOrdinal);
        userOrdinal += 1;
      }
    }
    return map;
  }, [messages]);

  const assistantPromptIndexById = useMemo(
    () => buildAssistantPromptIndex(messages),
    [messages],
  );
  const turnIdByPromptIndex = useMemo(() => {
    const map = new Map<number, string>();
    for (const turn of liveTraceEnvelope?.turns ?? []) {
      map.set(turn.promptIndex, turn.turnId);
    }
    return map;
  }, [liveTraceEnvelope]);

  const recorderPromptIndexSnapshotRef = useRef<{
    key: string;
    entries: Array<[string, number]>;
  } | null>(null);

  // Tier-3 recorder: map each assistant tool call's toolCallId → the ordinal of
  // the user turn that produced it, so part-switch can attribute a recorded
  // widget step to the right turn in the live (span-less) preview. Streaming
  // text changes `messages` often; keep the snapshot identity stable unless the
  // actual toolCallId → promptIndex mapping changes.
  const recorderPromptIndexSnapshot = useMemo(() => {
    if (!recorder) {
      const previous = recorderPromptIndexSnapshotRef.current;
      if (previous?.key === "") return previous;
      const next = { key: "", entries: [] };
      recorderPromptIndexSnapshotRef.current = next;
      return next;
    }
    const entries: Array<[string, number]> = [];
    let userOrdinal = -1;
    for (const msg of messages) {
      if (msg.role === "user") {
        userOrdinal += 1;
        continue;
      }
      if (msg.role !== "assistant") continue;
      for (const part of msg.parts ?? []) {
        if (!isToolPart(part) && !isDynamicTool(part)) continue;
        const info = getToolInfo(part as never);
        if (info.toolCallId && userOrdinal >= 0) {
          entries.push([info.toolCallId, userOrdinal]);
        }
      }
    }
    const key = JSON.stringify(entries);
    const previous = recorderPromptIndexSnapshotRef.current;
    if (previous?.key === key) return previous;
    const next = { key, entries };
    recorderPromptIndexSnapshotRef.current = next;
    return next;
  }, [recorder, messages]);

  const recorderWithResolver = useMemo<RecorderProps | undefined>(() => {
    if (!recorder) return undefined;
    const toolCallPromptIndex = new Map(recorderPromptIndexSnapshot.entries);
    return {
      ...recorder,
      resolvePromptIndex: (toolCallId: string) =>
        toolCallPromptIndex.get(toolCallId),
    };
  }, [recorder, recorderPromptIndexSnapshot]);

  // Placeholder: Chat tab strings for either compare grid; playground
  // default for true single-pane.
  let placeholder = showPostConnectGuide
    ? MINIMAL_CHAT_COMPOSER_PLACEHOLDER
    : isCompareMode
      ? DEFAULT_CHAT_COMPOSER_PLACEHOLDER
      : "Try a prompt that could call your tools...";
  if (disableChatInput) {
    placeholder = disabledInputPlaceholder;
  }
  if (tester) {
    placeholder =
      studyComposerBlocked && tester.composerBlockedReason
        ? tester.composerBlockedReason
        : MINIMAL_CHAT_COMPOSER_PLACEHOLDER;
  }
  if (isAuthLoading) {
    placeholder = "Loading...";
  } else if (disableForAuthentication) {
    placeholder = isCompareMode
      ? "Sign in to use free chat"
      : "Sign in to use chat";
  }

  const shouldShowUpsell = disableForAuthentication && !isAuthLoading;
  const showMultiModelStarterPrompts =
    !tester && !shouldShowUpsell && !isAuthLoading;
  const handleSignUp = () => {
    track("sign_up_button_clicked", {
      location: "app_builder_tab",
    });
    signUp();
  };

  // A turn's content is text OR anything explicitly attached to it: an
  // expanded MCP prompt, a skill, a file. Text-only would disable Send on a
  // composer that visibly holds an attached skill.
  const composerHasContent =
    composerMentions.selections.length > 0 ||
    appMessageDraft.items.length > 0 ||
    threadApps.contextAttachments.length > 0 ||
    ownedModelWorkspace.attachments.length > 0 ||
    composer.input.trim().length > 0 ||
    mcpPromptResults.length > 0 ||
    skillResults.length > 0 ||
    fileAttachments.length > 0;

  // Claude web or ChatGPT web on this computer waits for its sign-in.
  const webClientGate = usePlaygroundWebClientGate({
    hostConfig: previewedHost?.config,
    compareMode: isCompareMode,
    chatSessionId,
    send: (text) => {
      void composerSend.run(async (signal) => {
        trackSendMessage({ single_model_send: true });
        await handleSendFollowUp(text, () => !signal.aborted);
      });
    },
    restore: (text) => composer.setInput(text),
  });

  // Submit handler — the docked composer and the fullscreen overlays reach it
  // through `performComposerSubmit`, one submit at a time.

  const submitComposer = useCallback(async (signal?: AbortSignal) => {
    const { isCurrent, left } = beginThreadSend(undefined, signal);
    if (isCompareMode && !ensureCompareReady()) return false;
    if (!composerHasContent || sendBlocked) {
      return false;
    }
    // Read once: what this send carries is all it may clear.
    const draftItems = appMessageDraft.snapshot();
    // A compare grid has no place for an App's draft items; leaving compare
    // mode sends them with this chat. Checked before any gate or upload runs.
    if (isCompareMode && draftItems.length > 0) {
      toast.error(
        "Items an App added can't go to a comparison. Remove them or leave compare mode.",
      );
      return false;
    }
    // The composer is disabled in this state, so this is the belt to that
    // brace: Enter-to-send and the fullscreen overlays' Send land here.
    if (conversationSendBlockedRef.current) {
      return false;
    }
    if (!(await ensureSelectedServerReadyForChat()) || !isCurrent()) {
      return false;
    }
    if (!(await ensureThreadReadyForSend(isCurrent)) || !isCurrent()) {
      return false;
    }
    // AFTER the other gates and before anything is consumed: a dialog that
    // opened and was cancelled must leave the draft, the attachments and the
    // prompt/skill results exactly as they were.
    if (!(await ensureComposerLocalConsent()) || !isCurrent()) {
      return false;
    }
    // Only text can wait. The server refuses a file before it opens a browser,
    // and says why; holding it would send the text without the file.
    const admission =
      fileAttachments.length > 0 || !composer.input.trim()
        ? "send"
        : await webClientGate.admit(composer.input);
    if (admission !== "send" || !isCurrent()) {
      if (admission === "held" && isCurrent()) composer.setInput("");
      return false;
    }

    if (!isCompareMode && displayMode === "fullscreen" && isWidgetFullscreen) {
      setIsFullscreenChatOpen(true);
    }

    // COMP-14: computer-attached host → land the attachments in the sandbox
    // (via the existing reserve → mint → upload path; the upload route enforces
    // the COMP-8 quota) and append a system-visible note with the sandbox paths
    // so the model can reference them. A failed upload ABORTS the send with the
    // composer state intact — an honest error beats a message whose files
    // silently never reached the box. Inline file parts are unchanged (vision
    // et al. keep working).
    const sentText = composer.input;
    let composerText = sentText;
    if (fileAttachments.length > 0 && computerAttachmentsActive) {
      try {
        const entries = await computerAttachmentUpload.uploadAttachments(
          fileAttachments.map((a) => a.file),
        );
        const note = buildComputerAttachmentNote(entries);
        if (note) {
          composerText =
            composerText.trim().length > 0
              ? `${composerText}\n\n${note}`
              : note;
        }
        track("computer_chat_attachment_uploaded", {
          file_count: entries.length,
        });
      } catch (err) {
        if (!isCurrent()) return false;
        if (isComputerStartLimitError(err)) {
          track("computer_start_limit_hit", {
            location: "playground_attachments",
          });
          useMCPJamLimitDialogStore.getState().notifyLimitHit();
        } else {
          toast.error(
            getBillingErrorMessage(
              err,
              "Could not upload attachments to the computer.",
            ),
          );
        }
        return false;
      }
    }

    const files =
      fileAttachments.length > 0
        ? await attachmentsToFileUIParts(fileAttachments)
        : undefined;
    if (!isCurrent()) return false;

    // Re-read after server prep, thread sync, and attachment work. Those
    // awaits can outlive the check at the top, and a study that blocked in
    // that window must keep the draft: it is cleared only after a send.
    if (conversationSendBlockedRef.current) return false;

    // EXPLICIT injection (INS-4): a prompt the user expanded and a skill they
    // attached are turn CONTENT, not context the model has to go fetch. The
    // Playground was building neither, so an explicitly attached skill was
    // silently dropped — a skill-only send left the composer and produced an
    // empty turn. Same construction as ChatTabV2; the helpers own the shapes.
    const promptMessages = buildMcpPromptMessages(
      mcpPromptResults,
    ) as UIMessage[];
    const skillMessages = buildSkillContextMessages(
      skillResults,
    ) as UIMessage[];
    const prependMessages = [...promptMessages, ...skillMessages];

    if (isCompareMode) {
      // Each card prepends the same messages to its own thread.
      if (!queueBroadcastRequest({
        text: composerText,
        files,
        prependMessages,
        widgetModelContext: modelContextQueue,
      })) return false;
      // The composer's own record of this send — root `messages` will not see
      // it until compare ends (see `compareSentPrompts`).
      if (composerText.trim()) {
        setCompareSentPrompts((prev) => [...prev, composerText]);
      }
      setModelContextQueue(keepUnsent(modelContextQueue));
    } else {
      trackSendMessage({ single_model_send: true });
      // `sendMessage` writes the prompt and skill turns after its own
      // admission check, so a study block during server preparation neither
      // sends nor leaves those turns in the thread.
      const sent = await sendOrBranch({
        text: composerText,
        files,
        metadata: outgoingSenderMetadata,
        widgetModelContext: modelContextQueue,
        pluginMentions: composerMentions.selections,
        extraParts: draftItems.map((item) => item.part),
        prependMessages:
          prependMessages.length > 0 ? prependMessages : undefined,
        isCurrent: () => isCurrent() && !conversationSendBlockedRef.current,
        left,
      });
      if (!sent) return false;
      lastSubmittedExtrasRef.current = {
        draftText: composerText,
        files: fileAttachments.map((a) => a.file),
        mcpPromptResults,
        skillResults,
      };
      composerMentions.discard(composerMentions.selections);
      appMessageDraft.discard(draftItems);
      setModelContextQueue(keepUnsent(modelContextQueue));
    }

    // The box stayed editable during the send: keep what was added meanwhile.
    composer.setInput(keepUnsentText(sentText));
    setMcpPromptResults(keepUnsent(mcpPromptResults));
    setSkillResults(keepUnsent(skillResults));
    revokeFileAttachmentUrls(fileAttachments);
    setFileAttachments(keepUnsent(fileAttachments));
    onFirstMessageSent?.();
    return true;
  }, [
    composer,
    composerHasContent,
    composerMentions.selections,
    composerMentions.discard,
    appMessageDraft.snapshot,
    appMessageDraft.discard,
    mcpPromptResults,
    skillResults,
    fileAttachments,
    sendBlocked,
    ensureSelectedServerReadyForChat,
    ensureThreadReadyForSend,
    ensureComposerLocalConsent,
    webClientGate.admit,
    isCompareMode,
    displayMode,
    isWidgetFullscreen,
    queueBroadcastRequest,
    trackSendMessage,
    modelContextQueue,
    sendOrBranch,
    trackMultiModelStarted,
    compareSentPrompts.length,
    outgoingSenderMetadata,
    onFirstMessageSent,
    computerAttachmentsActive,
    computerAttachmentUpload,
    beginThreadSend,
  ]);
  // An App draft is refused for the whole submit, which captures the composer
  // first and clears it last. One submit at a time: the gates above await the
  // network with the draft still in the box, where a second Enter would send
  // it again. The lock is released after the draft is cleared; until that
  // render lands, the committed `isSubmitting` keeps Enter and Send refused.
  const performComposerSubmit = useCallback(
    async (): Promise<boolean> =>
      (await composerSend.run(async (signal) => {
        const release = appMessageDraft.hold();
        signal.addEventListener("abort", release, { once: true });
        try {
          return await submitComposer(signal);
        } finally {
          release();
        }
      })) ?? false,
    [submitComposer, appMessageDraft.hold, composerSend.run],
  );

  const onboardingDeps = {
    onboardingLiveRef,
    isCompareMode,
    sendBlocked,
    composerDisabled,
    conversationSendBlockedRef,
    ensureSelectedServerReadyForChat,
    ensureThreadReadyForSend,
    ensureLocalHarnessReadyForSend,
    setMessages,
    trackSendMessage,
    sendMessage,
    outgoingSenderMetadata,
    onFirstMessageSent,
    extensionThreadTransition,
  };
  sendPluginOnboardingRef.current = createPluginOnboardingSend(onboardingDeps);
  runPluginOnboardingRef.current = createPluginOnboardingRun({
    ...onboardingDeps,
    sendPluginOnboardingRef,
  });

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await performComposerSubmit();
  };

  // Rewind to a past user message and re-run the turn from edited text. The
  // thread BRANCHES — `rewindToMessage` seeds a fresh session with the prefix,
  // so the original transcript survives in history.
  //
  // Server readiness is checked BEFORE the branch is minted: a branch that
  // never sends would leave an empty orphan thread behind.
  const handleEditUserMessage = useCallback(
    async (message: UIMessage, text: string) => {
      if (sendBlocked) return false;
      // A rewind IS a send, and a costlier one: it mints a branch and runs the
      // edited turn on the CURRENT target, so on a reopened conversation it
      // would both execute somewhere the transcript never ran AND fork the
      // thread to record it. `editDisabled` below carries the same condition
      // so the affordance reads as unavailable rather than failing on click.
      if (conversationSendBlockedRef.current) return false;
      // Same fire-and-forget exposure as the rewind below, and it lands FIRST:
      // `ensureSelectedServerReadyForChat` wraps `ensureServersReady` in
      // try/FINALLY with no catch, so a rejected connect propagates straight
      // out of this handler. `UserMessageRow.submitEdit` does not await it, so
      // that surfaces as an unhandled rejection with the editor already closed.
      let serverReady: boolean;
      try {
        serverReady = await ensureSelectedServerReadyForChat();
      } catch (error) {
        console.error(
          "[PlaygroundMain] Failed to prepare the server for an edit",
          error,
        );
        toast.error("Couldn't prepare the server for that edit. Try again.");
        return false;
      }
      if (!serverReady) return false;
      // Editing revises the prompt text; the original attachments ride along.
      const files = (message.parts ?? []).filter(
        (part): part is Extract<UIMessage["parts"][number], { type: "file" }> =>
          part.type === "file",
      );
      // `rewindToMessage` guards its own send, but the branch mint ahead of it
      // (`startChatWithMessages`) can still reject. `UserMessageRow.submitEdit`
      // invokes this handler fire-and-forget, so a rejection escapes as an
      // unhandled one and the user is left on a closed editor with no turn and
      // no explanation. Refusal (`null`) stays silent; a throw does not.
      let outcome: Awaited<ReturnType<typeof rewindToMessage>>;
      try {
        outcome = await rewindToMessage({
          messageId: message.id,
          text,
          files: files.length > 0 ? files : undefined,
          metadata: outgoingSenderMetadata,
          // Detach from the resumed thread as the branch is minted, not before
          // the rewind. The teardown has to precede the branch's turn — the
          // post-stream conflict check captures its baseline the instant that
          // turn starts, and still attached it would name the ORIGINAL thread,
          // surfacing the deliberate branch as a phantom "this chat changed
          // elsewhere" and re-forking into a third session. But running it up
          // front meant a refusal left the original stripped of its concurrency
          // guard (next ordinary send overwrote its row blind) and stripped of
          // its `?conversation=` id for good, since `clearConversation` masks
          // the param it cleared. `onBeforeBranch` fires only once the rewind is
          // past every refusal that leaves the thread untouched.
          //
          // `cancelPendingHistorySelection` is load-bearing beyond the
          // baseline: it clears `activeHistorySessionId`, which is what stops
          // the reactive history effect from reloading the ORIGINAL transcript
          // over the branch. The conversation has to leave the URL with it —
          // that clearing removes one of the two guards holding the restore
          // effect back, and the other (`hasMessages`) falls too whenever the
          // FIRST message is the one being edited, because the prefix before it
          // is empty. With both down and `?conversation=` still naming the
          // ORIGINAL, the restore refetched the original and reloaded it over
          // the branch. `onReset("fork")` deliberately will not do this — an
          // auth-bootstrap re-mint is the SAME conversation and must keep its
          // id — so a branch says so here, the way New Chat does through
          // `onReset("reset")`.
          onBeforeBranch: () => {
            // The edit is a new chat, so a column opened alone is left behind;
            // otherwise the next send would branch it again.
            clearOpenedColumn();
            resumedThreadSendBaselineRef.current = null;
            cancelPendingHistorySelection();
            syncResumedVersion(null);
            pendingRestoredModelRef.current = null;
            clearConversationUrlRef.current();
          },
        });
      } catch (error) {
        console.error("[PlaygroundMain] Failed to rewind to message", error);
        toast.error("Couldn't apply that edit. Try again.");
        return false;
      }
      // `null` means the rewind was refused — nothing branched, so say nothing.
      if (!outcome) return false;
      track("edit_message", {
        location: "playground",
        model_id: selectedModel?.id ?? null,
        model_name: selectedModel?.name ?? null,
        model_provider: selectedModel?.provider ?? null,
      });
      // Nothing is announced. A rewind forks the session so the original
      // transcript survives in the database, but that is deliberately invisible
      // — same as Claude Code and Codex, where editing a message just edits it.
      // This used to raise a "New branch created" toast with an "Open original"
      // action; both were removed on the task author's call.
      return true;
    },
    [
      sendBlocked,
      ensureSelectedServerReadyForChat,
      cancelPendingHistorySelection,
      clearOpenedColumn,
      syncResumedVersion,
      rewindToMessage,
      outgoingSenderMetadata,
      selectedModel,
    ],
  );

  // Eval Quick Run: re-run the case in the live preview. Two phases so the send
  // never races the reset's `setMessages`:
  //   1. On a new `runPreviewRequest` nonce, reset the thread and mark a pending
  //      run. (If streaming or not yet bootstrapped, the gate defers — the nonce
  //      is left unconsumed so the effect re-fires when those clear.)
  //   2. Once the reset has flushed (thread empty, not streaming), send the
  //      current case prompt (`initialInput`) fresh — NOT the composer content,
  //      so an empty composer or a just-cleared one still re-runs.
  const lastRunPreviewRequestRef = useRef(0);
  const [quickRunPending, setQuickRunPending] = useState(false);
  useEffect(() => {
    if (
      !shouldRunPreview({
        runPreviewRequest,
        alreadyHandledRequest: lastRunPreviewRequestRef.current,
        isSessionBootstrapComplete,
        isStreaming,
        handoffPending: isEvalChatHandoffPending,
      })
    ) {
      return;
    }
    lastRunPreviewRequestRef.current = runPreviewRequest!;
    handleResetAllChats();
    setQuickRunPending(true);
  }, [
    runPreviewRequest,
    evalChatHandoff,
    isEvalChatHandoffPending,
    isSessionBootstrapComplete,
    isStreaming,
    handleResetAllChats,
  ]);
  useEffect(() => {
    if (!quickRunPending) return;
    if (!isThreadEmpty || isStreaming) return;
    const text = (initialInput ?? "").trim();
    setQuickRunPending(false);
    if (text) handleSendFollowUp(text);
  }, [
    quickRunPending,
    isThreadEmpty,
    isStreaming,
    initialInput,
    handleSendFollowUp,
  ]);

  const errorMessage = consentRevokedError && localFolderConsentRevoked
    ? null
    : formattedChatError;

  // The organization AI-key policy's two temporary refusals
  // (`ai_key_policy_unavailable`, `provider_unavailable`) lift on their own, so
  // the banner offers Retry, which resends the last user message's text, as
  // the chat tab's banner does. Every other policy refusal needs a
  // configuration change first and offers no Retry. Single-model only: a
  // compare card's turn is not the root chat's to resend. The resend goes
  // through `handleSendFollowUp`, so it takes the same server readiness,
  // resumed-thread and local-execution gates as every other send; that
  // helper does not track, so the one `trackSendMessage` here is the only
  // analytics event.
  const lastUserMessageText = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role === "user") {
        return extractUserMessageText(message).trim();
      }
    }
    return "";
  }, [messages]);
  useNativeHarnessHandoff({
    error,
    projectId: convexProjectId,
    hostId: previewedHostId,
    chatSessionId,
    refusedText: lastUserMessageText,
    startNewChat: handleNewChat,
    setComposerInput: composer.setInput,
  });
  const handleRetryLastMessage = useCallback(() => {
    if (
      !lastUserMessageText ||
      sendBlocked ||
      conversationSendBlockedRef.current
    ) {
      return;
    }
    // A resend of the same text: one at a time, like the composer.
    void composerSend.run(async (signal) => {
      trackSendMessage({ single_model_send: true });
      await handleSendFollowUp(lastUserMessageText, () => !signal.aborted);
    });
  }, [
    lastUserMessageText,
    sendBlocked,
    trackSendMessage,
    handleSendFollowUp,
    composerSend.run,
  ]);
  // The study chat used to retry a gateway error page and a concurrency
  // throttle. Both lift on their own. A spent allowance does not, and the
  // Playground still offers Retry only for a temporary organization-key refusal
  // or a pending turn its changed client can't continue, which a resend restarts.
  const studyTransientFailure =
    !!tester &&
    (errorMessage?.code === UPSTREAM_ERROR_PAGE_CODE ||
      (errorMessage?.code === "user_rate_limit" &&
        errorMessage.limitKind === "concurrency"));
  const webClientSignInAndSend = webClientGate.signInAndSendAfter(
    errorMessage?.message,
    lastUserMessageText,
  );
  const errorRetryHandler =
    !isCompareMode &&
    lastUserMessageText &&
    (isRetryableOrgKeysRefusal(errorMessage?.code) ||
      errorMessage?.code === CONTINUATION_CHANGED_CODE ||
      errorMessage?.code === "mcpjam_rate_limit" ||
      studyTransientFailure)
      ? handleRetryLastMessage
      : undefined;
  const lastSubmittedExtrasRef = useRef<{
    draftText: string;
    files: File[];
    mcpPromptResults: MCPPromptResult[];
    skillResults: SkillResult[];
  } | null>(null);
  const requestTooLargeTurn = useMemo(
    () =>
      !isCompareMode && isRequestBodyTooLargeError(errorMessage)
        ? extractRejectedChatTurn(
            messages,
            extractLimitBytesFromDetails(errorMessage?.details),
          )
        : null,
    [errorMessage, isCompareMode, messages],
  );
  const handleEditOversizedMessage = useCallback(() => {
    if (!requestTooLargeTurn?.canEditLastMessage) return;
    discardRejectedTurn(requestTooLargeTurn.priorMessages);
    if (requestTooLargeTurn.draftText) composer.setInput(requestTooLargeTurn.draftText);
    const extras = lastSubmittedExtrasRef.current;
    lastSubmittedExtrasRef.current = null;
    if (extras && extras.draftText === requestTooLargeTurn.draftText) {
      if (extras.files.length) setFileAttachments(extras.files.map(createFileAttachment));
      if (extras.mcpPromptResults.length) setMcpPromptResults(extras.mcpPromptResults);
      if (extras.skillResults.length) setSkillResults(extras.skillResults);
    }
  }, [composer, discardRejectedTurn, requestTooLargeTurn]);
  const requestTooLargeEditHandler = requestTooLargeTurn?.canEditLastMessage
    ? handleEditOversizedMessage
    : undefined;

  // Starter chips render in both empty states (compare grid and single-model
  // hero), so route by mode like `submitAgentToolPrompt`: compare mode feeds
  // the broadcast queue, single mode must call `sendMessage` itself — there is
  // no broadcast consumer in single-model mode.
  const handleStarterPrompt = useCallback(
    (prompt: string) => {
      track("chat_starter_prompt_clicked", {
        prompt,
        location: isCompareMode ? "playground_compare" : "playground_single",
      });
      // Same gate as the composer. A starter chip is a one-click SEND, so
      // without this it is the shortest path to running a reopened
      // conversation on a target its transcript never used. Preserved as a
      // draft rather than dropped: the chip's text is the user's input, and
      // it is waiting for them the moment they accept the target.
      if (
        composerDisabled ||
        sendBlocked ||
        conversationSendBlockedRef.current
      ) {
        composer.setInput(prompt);
        return;
      }
      // Shares the composer's lock: the chip clears the composer, so one
      // clicked while a submit is being prepared would wipe that submit's
      // attachments and the submit would still send its draft.
      const inputAtClick = composer.input;
      void composerSend.run(async (signal) => {
        const { isCurrent, refuse, left } = beginThreadSend(
          () => composer.setInput(prompt),
          signal,
        );
        if (!(await ensureSelectedServerReadyForChat()) || !isCurrent()) {
          refuse();
          return;
        }
        if (!(await ensureThreadReadyForSend(isCurrent)) || !isCurrent()) {
          refuse();
          return;
        }
        // Same gate as the composer's, and the same restore on refusal: a
        // cancelled dialog must leave the prompt where the user can see it.
        if (!(await ensureComposerLocalConsent()) || !isCurrent()) {
          refuse();
          return;
        }
        if (isCompareMode) {
          if (
            !queueBroadcastRequest({
              text: prompt,
              prependMessages: [],
              widgetModelContext: modelContextQueue,
            })
          ) {
            refuse();
            return;
          }
        } else {
          trackSendMessage({ single_model_send: true });
          // Held until dispatch: the chips stay on screen through the hosted
          // preflight inside sendMessage, and a second click there would send.
          // A refused send runs no turn: keep the draft, context and attachments.
          const sent = await sendOrBranch({
            text: prompt,
            metadata: outgoingSenderMetadata,
            widgetModelContext: modelContextQueue,
            isCurrent,
            left,
          });
          if (!sent) {
            refuse();
            return;
          }
        }
        setModelContextQueue(keepUnsent(modelContextQueue));
        // Starter sends are text-only: what the composer held at the click is
        // discarded, so it doesn't ride along on the next composer submit.
        // What was added during the send stays.
        composer.setInput(keepUnsentText(inputAtClick));
        setMcpPromptResults(keepUnsent(mcpPromptResults));
        setSkillResults(keepUnsent(skillResults));
        revokeFileAttachmentUrls(fileAttachments);
        setFileAttachments(keepUnsent(fileAttachments));
        onFirstMessageSent?.();
      });
    },
    [
      beginThreadSend,
      composer,
      composerSend.run,
      composerDisabled,
      ensureSelectedServerReadyForChat,
      ensureThreadReadyForSend,
      ensureComposerLocalConsent,
      fileAttachments,
      isCompareMode,
      mcpPromptResults,
      modelContextQueue,
      onFirstMessageSent,
      outgoingSenderMetadata,
      queueBroadcastRequest,
      sendBlocked,
      sendOrBranch,
      skillResults,
      trackSendMessage,
    ],
  );
  // "Ask agent to run" (harness built-in tools): the rail builds a structured
  // prompt and requests a send via the bridge; we route it through the SAME
  // single-model send path as the composer (send-if-ready, else leave it in the
  // composer as a draft). No bespoke execution path — it's a normal turn.
  const submitAgentToolPrompt = useCallback(
    async (text: string) => {
      // Same gate as the composer, and this path is the one the user never
      // typed into: the rail requests the send from a sibling subtree, so a
      // disabled Send button is no protection at all. Left in the composer as
      // a draft, which is exactly what this handler already does for every
      // other not-ready state.
      if (
        composerDisabled ||
        sendBlocked ||
        conversationSendBlockedRef.current
      ) {
        composer.setInput(text);
        return;
      }
      const { isCurrent, refuse, left } = beginThreadSend(() =>
        composer.setInput(text),
      );
      if (!(await ensureSelectedServerReadyForChat()) || !isCurrent()) {
        refuse();
        return;
      }
      if (!(await ensureThreadReadyForSend()) || !isCurrent()) {
        refuse();
        return;
      }
      if (!(await ensureComposerLocalConsent()) || !isCurrent()) {
        refuse();
        return;
      }
      if (isCompareMode) {
        if (!queueBroadcastRequest({
          text,
          prependMessages: [],
          widgetModelContext: modelContextQueue,
        })) {
          refuse();
          return;
        }
        setModelContextQueue(keepUnsent(modelContextQueue));
      } else {
        trackSendMessage({ single_model_send: true });
        const sent = await sendOrBranch({
          text,
          metadata: outgoingSenderMetadata,
          widgetModelContext: modelContextQueue,
          isCurrent,
          left,
        });
        if (!sent) {
          refuse();
          return;
        }
        setModelContextQueue(keepUnsent(modelContextQueue));
      }
      onFirstMessageSent?.();
    },
    [
      beginThreadSend,
      composer,
      composerDisabled,
      sendBlocked,
      ensureSelectedServerReadyForChat,
      ensureThreadReadyForSend,
      ensureComposerLocalConsent,
      isCompareMode,
      queueBroadcastRequest,
      trackSendMessage,
      sendOrBranch,
      outgoingSenderMetadata,
      modelContextQueue,
      onFirstMessageSent,
    ],
  );

  const pendingAgentToolPrompt = useAgentToolPromptBridge((s) => s.pending);
  const consumeAgentToolPrompt = useAgentToolPromptBridge((s) => s.consume);
  const handledAgentToolNonce = useRef<number | null>(null);
  useEffect(() => {
    const req = pendingAgentToolPrompt;
    if (!req || req.nonce === handledAgentToolNonce.current) return;
    handledAgentToolNonce.current = req.nonce;
    consumeAgentToolPrompt();
    void submitAgentToolPrompt(req.prompt);
  }, [pendingAgentToolPrompt, consumeAgentToolPrompt, submitAgentToolPrompt]);

  const traceViewerTrace = effectiveLiveTraceEnvelope ?? {
    traceVersion: 1 as const,
    messages: [],
  };
  const showLiveTracePending =
    activeTraceViewMode === "timeline" &&
    !hasLiveTimelineContent &&
    !preludeTraceEnvelope?.spans?.length;

  /**
   * ONE construction site for the as-run disclosure, consumed by every surface
   * that can be blocked by it.
   *
   * The gate must never be reachable from a surface that cannot lift it. The
   * docked/centered/compare composers take it through `ChatInput`'s `notice`
   * slot; the fullscreen overlay REPLACES those composers, so it takes the
   * same element through its own slot; and a widget full takeover, which
   * renders no composer at all, gets it pinned over the thread (see
   * `showPinnedConversationTargetNotice`). Rendering it in only one of those
   * places disables the visible Send and hides the button that re-enables it.
   */
  const conversationTargetNotice = needsConversationTargetAck ? (
    <ConversationTargetNotice
      disclosure={conversationTargetDisclosure}
      composerHostName={
        previewedHost
          ? clientDisplayName(
              hostList.find((item) => item.hostId === previewedHost.hostId) ??
                previewedHost,
            )
          : null
      }
      composerEnvironmentId={
        composerExecutionTarget.kind === "environment"
          ? composerExecutionTarget.environmentId
          : null
      }
      onAcknowledge={acknowledgeConversationTarget}
    />
  ) : null;

  /**
   * The composer's notice slot, with BOTH statements when both apply.
   *
   * `ChatInput` has one slot, and the as-run conversation-target disclosure
   * already uses it — and that one is not decoration: it carries the only
   * button that re-enables Send. So the local-harness status composes below
   * it rather than replacing it. Overwriting it would disable the visible Send
   * and hide the control that re-enables it.
   */
  const openLocalHarnessSetup = () => {
    if (initialLocalHarnessSetup || localFolderConsentRevoked) {
      setLocalHarnessDialog({ trigger: "setup" });
      return;
    }
    void ensureLocalHarnessReadyForSend("repair").then(() => localHarness.refresh());
  };
  const localHarnessNotice =
    localHarnessInScope &&
    (localHarness.phase !== "unavailable" || localHarnessRequested || localFolderConsentRevoked) ? (
      <LocalHarnessComposerNotice
        controller={
          localHarnessPreparing
            ? { ...localHarness, phase: "authorizing" }
            : localHarness
        }
        onRetry={openLocalHarnessSetup}
        onSetup={openLocalHarnessSetup}
      />
    ) : null;
  const localHarnessReadyNotice =
    localHarnessInScope && localHarnessJustReady ? (
      <LocalHarnessReadyNotice
        onDismiss={() => setLocalHarnessJustReady(false)}
      />
    ) : null;
  const stoppedTurnNotice = stoppedTurnSendBlock ? (
    <div role="status" className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm text-foreground">
      <span>{stoppedTurnSendBlock}</span>
      {stoppedTurnSendBlock === UNKNOWN_TURN_NOTICE && (
        <Button variant="outline" size="sm" onClick={() => void handleNewChat()}>Start a new chat</Button>
      )}
      {stoppedTurnSendBlock === OTHER_CHAT_UNKNOWN_TURN_NOTICE && (
        <Button variant="outline" size="sm" disabled={confirmingOtherChatsChecked} onClick={() => void confirmOtherChatsChecked()}>I've checked it</Button>
      )}
    </div>
  ) : null;
  const apiSessionNotice = apiSessionViewOnly ? (
    <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
      This conversation is driven by an agent. Continue it through the session
      API.
      {restoredSessionHasBrowser ? " You can take over its browser here." : ""}
    </p>
  ) : null;
  const clientInitNotice = playgroundClientInitNotice({
    projectId: multiHostProjectId,
    ...clientInit,
  });
  const signInNotice = signInModelNotice(
    isMultiHostMode
      ? {
          clients: unavailableClients.flatMap((client) =>
            client.status === "unavailable" && needsSignIn(client.model)
              ? [{ clientName: client.compareLabel, modelName: client.model!.name }]
              : [],
          ),
        }
      : { model: selectedModel },
  );
  const webClientWaitingLine = webClientGate.waitingLine;
  const composerNotice =
    webClientWaitingLine ||
    stoppedTurnNotice ||
    multiModelSessions.notice ||
    apiSessionNotice ||
    conversationTargetNotice ||
    localHarnessNotice ||
    localHarnessReadyNotice ||
    clientInitNotice ||
    signInNotice ? (
      <div className="flex flex-col gap-2">
        {webClientWaitingLine}
        {stoppedTurnNotice}
        {multiModelSessions.notice}
        {apiSessionNotice}
        {conversationTargetNotice}
        {localHarnessNotice}
        {localHarnessReadyNotice}
        {clientInitNotice}
        {signInNotice}
      </div>
    ) : null;

  /**
   * The chip's data. Rendered only inside the shared scope, and only with the
   * feature enabled — `phase: "unavailable"` is what the controller answers
   * outside either, so one check covers both.
   */
  const executionTargetChip: ExecutionTargetChipData | undefined =
    localHarnessInScope && localHarness.phase !== "unavailable"
      ? {
          target: localHarness.requestedTarget,
          phase: localHarnessPreparing ? "authorizing" : localHarness.phase,
          ...(localHarness.harnessName
            ? { harnessName: localHarness.harnessName }
            : {}),
          ...(localHarness.runtimeStatus?.state === "downloading"
            ? { percent: localHarness.runtimeStatus.percent }
            : {}),
          ...(localHarness.workspace?.displayRoot
            ? { displayRoot: localHarness.workspace.displayRoot }
            : {}),
          hostedAvailable: false,
          onSelect: (target) => {
            localHarness.select(target);
            track("local_harness_target_selected", { target });
          },
          onOpenDetails: () => setLocalHarnessDialog({
            trigger: initialLocalHarnessSetup ? "setup" : "chip",
          }),
        }
      : undefined;

  // Shared chat input props
  /**
   * Up/Down through this thread's own user messages (BB-183). Same derivation
   * as `ChatTabV2` — the Playground mirrors that component rather than reusing
   * it, so the wiring has to be made twice; the walk itself does not.
   */
  const chatInputHistory = useMemo(() => {
    const fromThread = collectInputHistory(messages);
    if (compareSentPrompts.length === 0) return fromThread;
    // Newest first, like the thread's own, and joined with the same
    // adjacent-duplicate rule across the seam.
    const merged = [...compareSentPrompts].reverse().concat(fromThread);
    return merged.filter((entry, index) => merged[index - 1] !== entry);
  }, [messages, compareSentPrompts]);

  // In model compare the composer chip edits the lead card's effort (each
  // card has its own chip too). Before the v2 migration ran, cards carry no
  // effort, so the chip is withheld rather than shown doing nothing.
  const leadCompareCard = isMultiModelMode ? compareCards?.[0] : undefined;
  const composerEffortProps = !isMultiModelMode
    ? {
        reasoningEffort,
        reasoningEffortLevels,
        onReasoningEffortChange: (effort: ModelReasoningEffort | undefined) => setReasoningEffort(effort, true),
      }
    : leadCompareCard?.editableSelection
      ? {
          reasoningEffort: leadCompareCard.reasoningEffort,
          reasoningEffortLevels: leadCompareCard.reasoningEffortLevels,
          onReasoningEffortChange: (effort: ModelReasoningEffort | undefined) =>
            handleCompareCardEffortChange(leadCompareCard.key, effort),
        }
      : {
          reasoningEffort: undefined,
          reasoningEffortLevels: [],
          onReasoningEffortChange: undefined,
        };

  // Compare lanes run the same prompt, so any lane that called tools stands for all.
  const compareTipTurns = isCompareMode ? Object.values(settledCompareTurns) : [];
  const compareTipSource = pickCompareTipSource(compareTipTurns);
  // Record in the steps editor is already turning this chat into a case.
  const repeatPromptTip = (isCompareMode && !compareTipSource) || recorder?.savePersonSteps || !RepeatPromptTip ? null : (
    <RepeatPromptTip
      projectId={convexProjectId}
      chatSessionId={compareTipSource?.chatSessionId ?? chatSessionId}
      messages={isCompareMode ? (compareTipSource?.messages ?? []) : messages}
      isStreaming={isCompareMode ? false : isStreaming}
      excludeChatSessionIds={compareTipTurns.map((turn) => turn.chatSessionId)}
      serverNames={selectedServers}
      hostIds={isMultiHostMode ? selectedHostIds : previewedHostId ? [previewedHostId] : []}
    />
  );
  const sharedChatInputProps = {
    hideExecutionControls: isMultiHostMode,
    renderVoiceLimitNotice: ({
      refusal,
      onRetry,
    }: {
      refusal: import("@/shared/limit-refusal").LimitRefusal;
      onRetry: () => void;
    }) => (
      <SurfaceLimitNotice
        refusal={refusal}
        activity="playground"
        onRetry={onRetry}
      />
    ),
    showContextPopover: tester ? false : !isMultiHostMode,
    mentions: composerMentions.mentions,
    // Forms take the composer's place whether or not mentions are on.
    formWorkspaceId: extensionScope?.pluginWorkspace.workspaceId,
    contextAttachments: [
      ...composerMentions.contextAttachments,
      ...appMessageDraft.contextAttachments,
      ...threadApps.contextAttachments,
      ...ownedModelWorkspace.attachments,
    ],
    value: composer.input,
    onChange: composer.handleInputChange,
    inputHistory: chatInputHistory,
    onSubmit,
    stop: stopActiveChat,
    disabled: composerDisabled,
    isLoading: isStreamingActive,
    isSubmitting: composerSend.pending,
    onCancelSubmit: composerSend.cancel,
    canStop: !isCompareMode && canStopApproval,
    placeholder,
    currentModel: selectedModel,
    availableModels,
    harnessScope: modelHarnessScope,
    onModelChange: handleSingleModelChange,
    onModelSelectorOpenChange,
    multiModelEnabled: isMultiModelMode,
    selectedModels: resolvedSelectedModels,
    onSelectedModelsChange: handleSelectedModelsChange,
    onMultiModelEnabledChange: handleMultiModelEnabledChange,
    enableMultiModel: canEnableMultiModel,
    modelEfforts,
    // Client chip in the chat input toolbar (sibling to the model chip).
    // Replaces the standalone "Compare" button that used to live in the
    // playground header. Shared sessions can't switch hosts, so leave it off.
    clientSelector: tester || isSharedSession
      ? undefined
      : {
          hosts: hostList,
          projectId: multiHostProjectId,
          // Cloud skills are Convex-scoped: use the real Convex project id
          // (null for the synthetic "Default" project), never the UUID fallback
          // baked into `multiHostProjectId`, which 500s the listSkills query.
          cloudProjectId: convexProjectId,
          currentHostId: previewedHostId ?? null,
          selectedHostIds,
          onHostChange: (hostId: string) => {
            const host = hostList.find((item) => item.hostId === hostId);
            const to = host ? clientDisplayName(host) : "another client";
            confirmEventSwitch("", { kind: "host", hostId }, to, (withEvents) => {
              if (withEvents && activeHistorySessionId && !isCompareMode && !viewingHistoryReplay) {
                switchingEventClient.current = { row: activeHistorySessionId, hostId, chat: chatSessionId };
              }
              setPreviewedHostId(hostId);
            });
          },
          ...compareHandoff,
          // The saved lineup stays as it is for the Playground; this chip
          // shows only the one client this chat runs.
          ...(singleChat ? { environmentPanes: [], environmentLeads: false } : {}),
          onMultiHostEnabledChange: handleMultiHostEnabledChange,
          onPromoteLead: handlePromoteLead,
          enableMultiHost: canEnableMultiHost && !singleChat,
          maxSelectedHosts: chipClientLimit(comparePanes),
        },
    systemPrompt,
    onSystemPromptChange: setSystemPrompt,
    temperature,
    onTemperatureChange: (value: number) => setTemperature(value, true),
    ...composerEffortProps,
    onResetChat: handleResetAllChats,
    submitDisabled:
      disableChatInput ||
      submitBlocked ||
      studyComposerBlocked ||
      composer.submitGatedByServer ||
      waitingForAutoConnectedServers ||
      isPreparingServerForSend ||
      // Same environment-transition gate as `sharedChatInputProps` above.
      isEnvironmentTargetPending ||
      // A reopened conversation whose composer does not describe it. The
      // notice rendered directly above the input says why and carries the
      // one-click way out.
      needsConversationTargetAck ||
      // Setup in flight, or a machine that cannot run this at all. Explicitly
      // NOT missing consent or a missing folder: both Enter and the button are
      // refused by this flag before `onSubmit` runs, so disabling for those
      // would make first-send setup unreachable. The composer notice above
      // carries the explanation for each state that does disable.
      localHarnessBlocksSend ||
      sendOutOfCreditsReason !== null,
    submitDisabledReason,
    notice: composerNotice,
    ...(executionTargetChip ? { executionTarget: executionTargetChip } : {}),
    tokenUsage,
    selectedServers,
    mcpToolsTokenCount,
    mcpToolsTokenCountLoading,
    mcpToolsTokenCountErrors,
    connectedOrConnectingServerConfigs: tester
      ? tester.serverConfigs
      : Object.fromEntries(selectedServers.map((name) => [name, { name }])),
    ...(tester?.optionalServers && tester.optionalServers.length > 0
      ? {
          scenarioAttachableServers: tester.optionalServers,
          onAttachScenarioServer: tester.onEnableOptionalServer,
        }
      : {}),
    systemPromptTokenCount: null,
    // Launchers moved to the rails (global Apps on the left, side panels in
    // the right rail's +); the composer keeps @ mentions only.
    appNavigation: threadApps.navigation,
    systemPromptTokenCountLoading: false,
    mcpPromptResults,
    onChangeMcpPromptResults: setMcpPromptResults,
    skillResults,
    onChangeSkillResults: setSkillResults,
    fileAttachments,
    onChangeFileAttachments: setFileAttachments,
    requireToolApproval,
    onRequireToolApprovalChange: handleRequireToolApprovalChange,
    pulseSubmit: composer.sendButtonOnboardingPulse,
    minimalMode: showPostConnectGuide || Boolean(tester),
    moveCaretToEndTrigger: composer.moveCaretToEndTrigger,
    // ENVIRONMENT MODE swaps the "+" menu's server section wholesale: the
    // backend connects the environment's servers on every turn, so the
    // browser-connection rows (Connect/Retry, Add server) would all be dead
    // controls against the wrong system. The rows shown instead come from the
    // preview and their toggle is the SAME per-turn narrowing override as the
    // header chips (`setServerEnabled`), so the two surfaces cannot disagree.
    ...(isEnvironmentMode
      ? {
          environmentServers: playgroundEnvironment.servers,
          onEnvironmentServerToggle: playgroundEnvironment.setServerEnabled,
          environmentServersOverridden:
            playgroundEnvironment.hasExplicitOverride,
          onResetEnvironmentServers:
            playgroundEnvironment.resetServersToEnvironment,
        }
      : ((isMultiHostMode &&
          paneControls.composerServers(selectedComparePaneId)) || {
          allServerConfigs: playgroundServerSelectorProps?.serverConfigs,
          // The chat's plugins add these to every turn it carries them on,
          // so they show as on and can't be toggled here — and they never
          // enter `selectedServers`. Compare columns run without plugins.
          pluginServers: isCompareMode
            ? NO_PLUGIN_SERVERS
            : hiddenPluginServers,
          onServerToggle: handlePlaygroundServerToggle,
          onReconnectServer: playgroundServerSelectorProps?.onReconnect,
          onDisconnectServer: playgroundServerSelectorProps?.onDisconnect,
          onAddServer: playgroundServerSelectorProps?.onConnect,
        })),
    voiceInputContext: (tester?.hostedContext.projectId ?? convexProjectId)
      ? {
          projectId: tester?.hostedContext.projectId ?? convexProjectId,
          ...(hostedSelectedServerIds.length > 0
            ? { selectedServerIds: hostedSelectedServerIds }
            : {}),
        }
      : undefined,
    voiceInputAuthHeaders: authHeaders,
    onManageOrgProviders: manageOrgProviders,
    requireOrgKeys: orgRequiresOwnKeys(hostedOrgModelConfig),
  };

  // Check if widget should take over the full container
  // Mobile: both fullscreen and pip take over
  // Tablet: only fullscreen takes over (pip stays floating)
  const isMobileFullTakeover =
    storeDeviceType === "mobile" &&
    (displayMode === "fullscreen" || displayMode === "pip");
  const isTabletFullscreenTakeover =
    storeDeviceType === "tablet" && displayMode === "fullscreen";
  const isWidgetFullTakeover =
    isMobileFullTakeover || isTabletFullscreenTakeover;

  // ChatGPT, Codex and Claude (Display modes on): a model-invoked chat App
  // that goes fullscreen moves into a right-rail tab with "Exit full screen",
  // and the chat stays beside it. Other clients keep the full overlay.
  const railFullscreenEligible =
    hasExtensionProvider &&
    !!extensionScope &&
    pluginExtensions.capabilities.displayModes &&
    !isCompareMode &&
    (storeDeviceType === "fill" || storeDeviceType === "desktop");
  const showRailFullscreen =
    railFullscreenEligible &&
    displayMode === "fullscreen" &&
    isWidgetFullscreen &&
    !isWidgetFullTakeover;
  const showFullscreenChatOverlay =
    displayMode === "fullscreen" &&
    isWidgetFullscreen &&
    // "fill" is the desktop-like default layout — it keeps the overlay
    // composer/chat affordance fullscreen widgets had under "desktop".
    (storeDeviceType === "fill" || storeDeviceType === "desktop") &&
    !isWidgetFullTakeover &&
    !showRailFullscreen;

  useEffect(() => {
    if (!showFullscreenChatOverlay) setIsFullscreenChatOpen(false);
  }, [showFullscreenChatOverlay]);
  const extensionStore = useExtensionStore();
  const railSlotElement =
    useExtensionWorkspaceState((state) => state.railSlot) ?? null;
  const railFullscreenRect = useElementViewportRect(
    showRailFullscreen ? railSlotElement : null,
  );
  const exitRailFullscreen = useRef(() => {});
  exitRailFullscreen.current = () => handleDisplayModeChange("inline");
  // The rail tab exists while the App is fullscreen; the App names itself
  // (and its own exit) once it is placed.
  useEffect(() => {
    if (!extensionStore) return;
    if (!showRailFullscreen) {
      if (extensionStore.getState().modelFullscreen)
        extensionStore.setState({ modelFullscreen: null });
      return;
    }
    if (!extensionStore.getState().modelFullscreen)
      extensionStore.setState({
        modelFullscreen: {
          label: "App",
          exit: () => exitRailFullscreen.current(),
        },
      });
    revealRail(extensionStore);
  }, [extensionStore, showRailFullscreen]);
  const railFullscreenPlacement = useMemo<WidgetFullscreenPlacement | null>(
    () =>
      railFullscreenEligible && extensionStore
        ? {
            rect: showRailFullscreen ? railFullscreenRect : null,
            exitLabel: "Exit full screen",
            onEnter: (app) => extensionStore.setState({ modelFullscreen: app }),
            // Leaving from the App gives a narrow window its chat back.
            onExit: () => dismissRail(extensionStore),
            reveal: () => revealRail(extensionStore),
          }
        : null,
    [
      railFullscreenEligible,
      extensionStore,
      showRailFullscreen,
      railFullscreenRect,
    ],
  );

  const showSingleModelEmptyStateComposer =
    !isAuthLoading &&
    !shouldShowUpsell &&
    (showPostConnectGuide || !showFullscreenChatOverlay);

  /**
   * The one layout that renders NO composer: a mobile/tablet widget full
   * takeover hides the footer input and forbids the overlay. A widget can
   * still request a follow-up there, and the as-run gate refuses it — so
   * without this the refusal is silent and there is nothing on screen that
   * could lift it. Pin the disclosure over the thread instead.
   *
   * The two exclusions keep it from doubling up on a notice another surface
   * is already rendering: the centered empty-state composer survives a full
   * takeover (but only ACTUALLY renders on an empty thread, which is the
   * condition that matters here), and the trace-diagnostics shell has its own
   * composer with the device frame behind it set to `display: none`.
   */
  // A study has no welcome hero. The centered shell would float the shared
  // composer in the middle of the page, so an empty study uses the same
  // docked footer as a conversation.
  const threadLayoutEmpty = isThreadEmpty && !showsInlineApp && !tester;
  const showPinnedConversationTargetNotice =
    !!(stoppedTurnNotice || apiSessionNotice || conversationTargetNotice) &&
    isWidgetFullTakeover &&
    !showLiveTraceDiagnostics &&
    !(threadLayoutEmpty && showSingleModelEmptyStateComposer);

  // Thread content - single ChatInput that persists across empty/non-empty states
  const threadContent = (
    <OwnedModelAppPortsProvider value={ownedModelWorkspace.value}>
      {/* While this chat's plugin extensions run (a scope exists only then), the
          client's display rules reach every App in it, owned or not. The
          provider alone isn't enough: it is mounted with the flag off too. */}
      <ChatAppDisplayBehaviorProvider
        value={extensionScope ? displayBehavior : undefined}
      >
      <WidgetFullscreenPlacementContext.Provider value={railFullscreenPlacement}>
      <ChatDeepLinkProvider value={chatDeepLinks}>
      <WorkspaceFileActionsProvider value={threadApps.fileActions}>
        <ClientWorkspace appPanel={threadApps.panel} appOpen={threadApps.open}>
          {/* Each chat keeps its pending forms (and their answers) while
              another chat is shown. */}
          <ChatPluginFormHosts
            current={
              extensionScope
                ? {
                    projectId: extensionScope.projectId,
                    workspaceId: extensionScope.pluginWorkspace.workspaceId,
                  }
                : null
            }
            exclude={
              extensionIdentity
                ? [globalOwnerWorkspace(extensionIdentity).workspaceId]
                : []
            }
            hostProfile={pluginExtensionProfileForHost(previewedHost?.config)}
          />
          {showPinnedConversationTargetNotice ? (
            <div
              data-testid="pinned-conversation-target-notice"
              className="pointer-events-auto absolute inset-x-0 top-0 z-30 px-2 pt-2"
            >
              <div className="rounded-md bg-background/95 shadow-lg backdrop-blur-md">
                {stoppedTurnNotice}
                {apiSessionNotice || conversationTargetNotice}
              </div>
            </div>
          ) : null}
          {threadLayoutEmpty ? (
            // Empty state — centered (welcome + composer, or post-connect guide)
            <div
              data-testid="playground-empty-state-shell"
              className={cn(
                "flex flex-1 min-h-0 overflow-hidden",
                // Text color stays family-keyed — built-ins doesn't carry
                // a foreground token yet. Background comes from built-ins
                // via `hostBackgroundColor` (already resolved at L553) so
                // every tab paints the same color for the same host+theme.
                hostStyleFamily === "chatgpt"
                  ? effectiveThreadTheme === "dark"
                    ? "text-neutral-50"
                    : "text-neutral-950"
                  : effectiveThreadTheme === "dark"
                    ? "text-[#F1F0ED]"
                    : "text-[rgba(61,57,41,1)]",
              )}
              style={{ backgroundColor: hostBackgroundColor }}
            >
              <div
                className={cn(
                  "flex h-full min-h-0 flex-1 items-center justify-center overflow-hidden",
                  composerGutter ?? "px-4",
                )}
                data-testid="playground-empty-state-body"
              >
                <div
                  className={cn(
                    "w-full max-w-4xl shrink-0",
                    !showPostConnectGuide && "py-8",
                  )}
                >
                  <div
                    className={cn(
                      "w-full",
                      !showPostConnectGuide && "text-center",
                    )}
                  >
                    {isAuthLoading ? (
                      <div className="space-y-4 text-center">
                        <div className="mx-auto h-8 w-8 animate-spin rounded-full border-b-2 border-primary" />
                        <p className="text-sm text-muted-foreground">
                          Loading...
                        </p>
                      </div>
                    ) : shouldShowUpsell ? (
                      <div className="text-center">
                        <MCPJamFreeModelsPrompt onSignUp={handleSignUp} />
                      </div>
                    ) : showPostConnectGuide ? (
                      <div className="space-y-6">
                        {errorMessage && (
                          <div className="w-full">
                            <ErrorBox
                              canTopUp={isConvexAuthenticated && errorMessage.code === "free_tier_model_restricted"}
                              organizationId={projectOrganizationId}
                              isScenarioSession={isScenarioSession}
                              onManageOrgProviders={manageOrgProviders}
                              message={errorMessage.message}
                              errorDetails={errorMessage.details}
                              code={errorMessage.code}
                              recovery={errorMessage.recovery}
                              statusCode={errorMessage.statusCode}
                              isRetryable={errorMessage.isRetryable}
                              isMCPJamPlatformError={
                                errorMessage.isMCPJamPlatformError
                              }
                              onRetry={errorRetryHandler}
                              onSignInAndSend={webClientSignInAndSend}
                              onResetChat={handleResetAllChats}
                            />
                          </div>
                        )}
                        <PostConnectGuide />
                      </div>
                    ) : hideWelcomeHero || tester ? null : (
                      <div className="flex w-full flex-col items-center gap-8 [-webkit-user-drag:none]">
                        <div className="text-center max-w-md">
                          {/*
                        BB-106: render both theme variants and toggle with CSS
                        rather than swapping `src`. During NUX `effectiveThreadTheme`
                        flips once `hostContext` resolves asynchronously; swapping the
                        `src` forced a fresh fetch of the other PNG and left a blank
                        frame (the logo "disappearing"). Both files download once, so
                        the theme flip is now instant with no refetch.
                      */}
                          <img
                            src="/mcp_jam_light.png"
                            alt="MCPJam"
                            draggable={false}
                            aria-hidden={effectiveThreadTheme === "dark"}
                            className={cn(
                              "h-10 w-auto mx-auto mb-4",
                              effectiveThreadTheme === "dark" && "hidden",
                            )}
                          />
                          <img
                            src="/mcp_jam_dark.png"
                            alt="MCPJam"
                            draggable={false}
                            aria-hidden={effectiveThreadTheme !== "dark"}
                            className={cn(
                              "h-10 w-auto mx-auto mb-4",
                              effectiveThreadTheme !== "dark" && "hidden",
                            )}
                          />
                          <div className="space-y-3">
                            <h3
                              className={cn(
                                "text-lg font-semibold",
                                hostStyleFamily === "chatgpt"
                                  ? effectiveThreadTheme === "dark"
                                    ? "text-white"
                                    : "text-neutral-950"
                                  : effectiveThreadTheme === "dark"
                                    ? "text-[#F1F0ED]"
                                    : "text-[rgba(61,57,41,1)]",
                              )}
                            >
                              {showPostConnectGuideCopy
                                ? POST_CONNECT_GUIDE_COPY
                                : "This is your playground for MCP."}
                            </h3>
                          </div>
                        </div>
                        <MultiModelStarterPromptsBlock
                          onStarterPrompt={handleStarterPrompt}
                        />
                        {errorMessage && (
                          <div className="w-full">
                            <ErrorBox
                              canTopUp={isConvexAuthenticated && errorMessage.code === "free_tier_model_restricted"}
                              organizationId={projectOrganizationId}
                              isScenarioSession={isScenarioSession}
                              onManageOrgProviders={manageOrgProviders}
                              message={errorMessage.message}
                              errorDetails={errorMessage.details}
                              code={errorMessage.code}
                              recovery={errorMessage.recovery}
                              statusCode={errorMessage.statusCode}
                              isRetryable={errorMessage.isRetryable}
                              isMCPJamPlatformError={
                                errorMessage.isMCPJamPlatformError
                              }
                              onRetry={errorRetryHandler}
                              onSignInAndSend={webClientSignInAndSend}
                              onResetChat={handleResetAllChats}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  {showSingleModelEmptyStateComposer && (
                    <div
                      className={cn(
                        "w-full shrink-0",
                        showPostConnectGuide ? "pt-6" : "pt-8",
                      )}
                    >
                      <ChatInput
                        {...sharedChatInputProps}
                        hasMessages={false}
                      />
                      {!showPostConnectGuide && composer.sendNuxCtaVisible && (
                        <HandDrawnSendHint
                          hostStyle={hostStyle}
                          theme={effectiveThreadTheme}
                          serverName={serverName}
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            // Thread with messages
            <StickToBottom
              className="relative flex flex-1 flex-col min-h-0"
              resize="smooth"
              initial="smooth"
            >
              <div className="relative flex-1 min-h-0">
                <StickToBottom.Content className="flex flex-col min-h-0">
                  <div ref={setInlineAppSlot} />
                  <Thread
                    appSessionScopeId={appSessionScopeId}
                    harnessStartupPhase={harnessStartupPhase}
                    chatSessionId={chatSessionId}
                    messages={messages}
                    sendFollowUpMessage={handleThreadFollowUp}
                    model={selectedModel}
                    isLoading={isStreaming}
                    toolsMetadata={toolsMetadata}
                    toolServerMap={toolServerMap}
                    onWidgetStateChange={handleWidgetStateChange}
                    onModelContextUpdate={handleModelContextUpdate}
                    displayMode={displayMode}
                    onDisplayModeChange={handleDisplayModeChange}
                    onFullscreenChange={setIsWidgetFullscreen}
                    interactive={
                      !apiSessionViewOnly &&
                      loadingHistorySessionId === null &&
                      restoringTarget === null &&
                      !studyComposerBlocked
                    }
                    onToolApprovalResponse={localFolderConsentRevoked || stoppedTurnSendBlock ? undefined : (response) =>
                      conversationSendBlockedRef.current
                        ? Promise.resolve(false)
                        : playgroundSession.decide(decisionSelection, "approval", response.id, (request) => ({
                          ...response, kind: "decide", request,
                        }))}
                    toolRenderOverrides={mergedToolRenderOverrides}
                    mcpToolResultImageRendering={
                      effectiveMcpToolResultImageRendering
                    }
                    minimalMode={Boolean(tester)}
                    reasoningDisplayMode={tester ? "hidden" : "inline"}
                    renderAssistantTurnFooter={
                      tester?.renderAssistantTurnActions && chatSessionId
                        ? (message) => {
                            const promptIndex = assistantPromptIndexById.get(
                              message.id,
                            );
                            if (promptIndex === undefined) return null;
                            return tester.renderAssistantTurnActions?.({
                              message,
                              chatSessionId,
                              promptIndex,
                              turnId:
                                turnIdByPromptIndex.get(promptIndex) ?? null,
                            });
                          }
                        : undefined
                    }
                    showInlineEdit={!hideInlineEdit && !tester}
                    // Also gated on `isConvexAuthenticated`, not just compare mode
                    // and the evals panel's opt-out. Editing seeds a fresh session
                    // with the prefix and leaves the original behind, and the whole
                    // justification for that is the original SURVIVING — persisted
                    // under its own row, which is what the task author asked for
                    // ("if a user decides to rewind messages we shouldn't delete
                    // them, from our db"). Signed out there is no row and no
                    // persistence: every path needs a bearer token (the reactive
                    // Convex query in `use-chat-history.ts`, and the REST fallback
                    // whose endpoint `assertBearerToken`s in
                    // `server/routes/web/chat-history.ts`). A rewind there is a
                    // purely destructive truncation — exactly what this feature
                    // exists to replace.
                    //
                    // NOTE: this gate was originally justified by "signed out there
                    // is no way back to the original". That reason no longer
                    // separates the two cases — the way back (the branch notice and
                    // its "Open original" action) was removed for everyone. The gate
                    // now rests only on persistence, which is a narrower but still
                    // sufficient reason. Worth a second look if the retention
                    // requirement ever changes.
                    //
                    // Keyed on auth rather than `HOSTED_MODE` or a project id: a
                    // signed-in desktop user persists through the same API, and a
                    // signed-in user with no project still gets personal history.
                    // Withheld on harness hosts (Claude Code, Codex). Those
                    // runtimes keep the conversation on their own side, filed under
                    // the chat session id, and we send only the newest user message
                    // — `@ai-sdk/harness` exposes resume-this-exact-session and
                    // nothing else: no fork, no rewind, and the resume payload is
                    // opaque so the discarded tail cannot be trimmed out of it. A
                    // branch is a NEW session id, so there is no state to resume
                    // and the harness would answer the edited message with no
                    // memory of the conversation at all, while the persisted
                    // transcript still shows the full history — a stored turn that
                    // misrepresents what the model was given. Until the harness
                    // turn path flattens the copied prefix into the first prompt,
                    // withholding is the honest option.
                    onEditUserMessage={
                      tester ||
                      isCompareMode ||
                      hideMessageEdit ||
                      !isConvexAuthenticated ||
                      previewedHostConfigUnresolved ||
                      previewedHarnessId
                        ? undefined
                        : handleEditUserMessage
                    }
                    editDisabled={sendBlocked || needsConversationTargetAck}
                    disabledEditMessageId={
                      requestTooLargeTurn?.priorHistoryExceedsLimit
                        ? requestTooLargeTurn.rejectedMessageId
                        : undefined
                    }
                    renderUserMessageActions={
                      !tester &&
                      chatSessionId &&
                      convexProjectId &&
                      SaveAsTestCaseAction
                        ? (message) => {
                            const promptIndex = userPromptIndexById.get(
                              message.id,
                            );
                            if (promptIndex === undefined) return null;
                            return (
                              <SaveAsTestCaseAction
                                chatSessionId={chatSessionId}
                                promptIndex={promptIndex}
                                promptPreview={extractUserMessageText(message)}
                                projectId={convexProjectId}
                                serverNames={selectedServers}
                              />
                            );
                          }
                        : undefined
                    }
                    showSenderAvatars={showSenderAvatars}
                    resolveSenderAvatar={resolveSenderAvatar}
                    recorder={combineRecorders(recorderWithResolver, appStepRecording && playgroundSession.appRecorder)}
                  />
                  {/* Invoking indicator while tool execution is in progress */}
                  {isExecuting && executingToolName && (
                    <InvokingIndicator
                      toolName={executingToolName}
                      customMessage={invokingMessage}
                    />
                  )}
                </StickToBottom.Content>
                <ScrollToBottomButton />
              </div>
            </StickToBottom>
          )}

          {/* Footer ChatInput: with messages, an empty study, or an empty thread
          whose center has no composer (auth loading / upsell). The
          Playground's empty thread uses the centered composer only. */}
          {!isWidgetFullTakeover &&
            !showFullscreenChatOverlay &&
            (!threadLayoutEmpty || shouldShowUpsell || isAuthLoading) && (
              <div
                className={cn(
                  "mx-auto w-full max-w-4xl shrink-0",
                  composerGutter
                    ? cn(composerGutter, "pb-4 pt-3")
                    : threadLayoutEmpty ? "px-4 pb-4" : "p-3",
                )}
              >
                {errorMessage && (
                  <div className="pb-3">
                    <ErrorBox
                              canTopUp={isConvexAuthenticated && errorMessage.code === "free_tier_model_restricted"}
                              organizationId={projectOrganizationId}
                              isScenarioSession={isScenarioSession}
                      onManageOrgProviders={manageOrgProviders}
                      message={errorMessage.message}
                      errorDetails={errorMessage.details}
                      code={errorMessage.code}
                      recovery={errorMessage.recovery}
                      statusCode={errorMessage.statusCode}
                      isRetryable={errorMessage.isRetryable}
                      isMCPJamPlatformError={errorMessage.isMCPJamPlatformError}
                      onRetry={errorRetryHandler}
                      onEditLastMessage={requestTooLargeEditHandler}
                      requestTooLargeHistoryExceeded={
                        requestTooLargeTurn?.historyExceedsLimit
                      }
                      onSignInAndSend={webClientSignInAndSend}
                      onResetChat={handleResetAllChats}
                    />
                  </div>
                )}
                {repeatPromptTip}
                <ChatInput
                  {...sharedChatInputProps}
                  hasMessages={!isThreadEmpty}
                />
              </div>
            )}

          {/* Fullscreen overlay chat (input pinned + collapsible thread) */}
          {showFullscreenChatOverlay && (
            <FullscreenChatOverlay
              contextAttachments={sharedChatInputProps.contextAttachments}
              chatSessionId={chatSessionId}
              appSessionScopeId={appSessionScopeId}
              messages={messages}
              open={isFullscreenChatOpen}
              onOpenChange={setIsFullscreenChatOpen}
              input={composer.input}
              onInputChange={composer.setInput}
              placeholder={placeholder}
              disabled={composerDisabled}
              // The overlay replaces the docked composer, so it carries the
              // disclosure — and its "Continue here" button — itself. Disabling
              // Send without this would leave the user unable to send AND unable
              // to acknowledge, which is a worse failure than the one the gate
              // exists to prevent. The same composed element, for the same reason:
              // the local-setup status has to be reachable from whichever composer
              // is actually on screen.
              notice={composerNotice}
              canSend={
                !sendBlocked &&
                composerHasContent &&
                !needsConversationTargetAck
              }
              isThinking={isStreamingActive}
              isSubmitting={composerSend.pending}
              onCancelSubmit={composerSend.cancel}
              onStop={stopActiveChat}
              // Same submit path as the docked composer. Its own copy dropped
              // attached prompts/skills (it sent raw text and then cleared the
              // prompt results), so an explicit attachment vanished from a
              // fullscreen widget session.
              onSend={() => {
                void performComposerSubmit();
              }}
            />
          )}
        </ClientWorkspace>
      </WorkspaceFileActionsProvider>
      </ChatDeepLinkProvider>
      </WidgetFullscreenPlacementContext.Provider>
      </ChatAppDisplayBehaviorProvider>
    </OwnedModelAppPortsProvider>
  );

  // Device frame container - display mode is passed to widgets via Thread
  const surface = (
    // Surface signal for `MCPAppsRenderer` / `chatgpt-app-renderer`: the
    // `cspMode` they compute on first render must already see
    // "playground" before any descendant subscribes. The legacy
    // `isPlaygroundActive` store flag was set in a passive `useEffect`,
    // which committed on render #2 and flipped `cspMode` mid-session —
    // tearing down the iframe and dropping View state (the
    // "draw a cat, then it vanishes" bug). Context propagates
    // synchronously on the first render, so the fetch-source key is
    // stable from mount #1.
    <WidgetSurfaceProvider value="playground">
      {comparisonRecoveryMissing && (
        <div role="alert" className="p-3 text-sm text-destructive">
          MCPJam couldn’t restore this comparison. Please start a new chat.
        </div>
      )}
      {/* ONE dialog for the surface. Rendered here rather than by a composer
          because there are six composers and a compare view mounts several at
          once — each owning its own would race one approval. */}
      <LocalHarnessAutoApproveDialog
        key={localAutoApprove.promptHarness}
        open={localAutoApprove.open}
        name={HARNESS_DESCRIPTORS[localAutoApprove.promptHarness ?? "claude-code"].displayName}
        onCancel={localAutoApprove.cancel}
        onApprove={localAutoApprove.approve}
      />
      {localHarnessDialog !== null ? (
        <LocalHarnessTrustDialog
          open
          onOpenChange={(next) => {
            if (next) return;
            setLocalHarnessDialog(null);
            // A dialog that closes without authorizing releases the send it
            // was gating. Leaving that promise pending would hang the composer
            // on a dialog that is no longer on screen.
            const cancel = localHarnessCancelSendRef.current;
            localHarnessCancelSendRef.current = null;
            localHarnessPendingSendRef.current = null;
            cancel?.();
          }}
          controller={localHarness}
          scopeKey={localHarnessScopeKey}
          trigger={localHarnessDialog.trigger === "setup" ? "chip" : localHarnessDialog.trigger}
          onSetup={localHarnessDialog.trigger === "setup" ? (workspaceGrantId, expect) => {
            void ensureLocalHarnessReadyForSend("setup", { workspaceGrantId, expect }).then((ready) => {
              if (ready) {
                track("local_harness_consent_granted", {
                  trigger: "chip",
                  cold: localHarness.runtimeStatus?.state !== "ready",
                });
              }
              localHarness.refresh();
            });
          } : undefined}
          {...(window.electronAPI?.localHarness?.pickWorkspace
            ? {
                onPickWorkspace: async () => {
                  const authorization = await getApiAuthorizationHeader();
                  if (!authorization) throw new Error("Sign in to choose a folder for this client");
                  return window.electronAPI!.localHarness!.pickWorkspace(
                    authorization,
                    localHarness.harnessId ?? "claude-code",
                  );
                },
              }
            : {})}
          onAuthorized={() => {
            setLocalHarnessDialog(null);
            // WARM only: the grant is in hand, so the original send continues
            // once. A cold install resolves through the cancel path instead —
            // there is deliberately no queued send.
            const resume = localHarnessPendingSendRef.current;
            localHarnessPendingSendRef.current = null;
            localHarnessCancelSendRef.current = null;
            resume?.();
          }}
        />
      ) : null}
      <div
        className={cn(
          "relative h-full flex flex-col overflow-hidden",
          showPostConnectGuide || isMultiModelLayoutMode
            ? "bg-background"
            : "bg-muted/20",
        )}
      >
        <PluginOnboardingHandoff projectId={convexProjectId} compareActive={isMultiModelLayoutMode} />
        {/* The global owner remains mounted in both single chat and Compare. */}
        {globalFormScope ? (
          <ScenarioHostStyleProvider value={hostStyle}>
            <PlaygroundCapabilitiesScope
              inheritOuter={Boolean(tester)}
              value={hostCapabilitiesOverride}
            >
              <ScenarioHostThemeProvider value={effectiveThreadTheme}>
                <WidgetFullscreenPlacementContext.Provider value={railFullscreenPlacement}>
                  <ChatDeepLinkProvider value={chatDeepLinks}>
                    <WorkspaceFileActionsProvider value={threadApps.fileActions}>
                      <OwnedPluginFormHost
                        retainWhileLoading
                        projectId={globalFormScope.projectId}
                        workspaceId={globalFormScope.pluginWorkspace.workspaceId}
                        hostProfile={pluginExtensionProfileForHost(
                          previewedHost?.config,
                        )}
                      />
                    </WorkspaceFileActionsProvider>
                  </ChatDeepLinkProvider>
                </WidgetFullscreenPlacementContext.Provider>
              </ScenarioHostThemeProvider>
            </PlaygroundCapabilitiesScope>
          </ScenarioHostStyleProvider>
        ) : null}
        {hasExtensionProvider ? (
          // Global Apps are portaled in here: mounted once, never moved, and
          // hidden (not unmounted) when you return to the chat.
          <div
            ref={setGlobalTakeoverSlot}
            data-testid="global-app-takeover"
            className={cn(
              "absolute inset-0 z-30 flex flex-col bg-background",
              !globalTakeoverOpen && "hidden",
            )}
          />
        ) : null}
        {hasExtensionProvider && globalTakeoverOpen ? (
          // The chat fullscreen's floating composer, over the global App.
          // Messages go to the current chat.
          <FullscreenChatOverlay
            contextAttachments={sharedChatInputProps.contextAttachments}
            contained
            chatSessionId={chatSessionId}
            appSessionScopeId={appSessionScopeId}
            messages={messages}
            open={isTakeoverChatOpen}
            onOpenChange={setIsTakeoverChatOpen}
            input={composer.input}
            onInputChange={composer.setInput}
            placeholder={placeholder}
            disabled={composerDisabled}
            notice={composerNotice}
            canSend={
              !sendBlocked && composerHasContent && !needsConversationTargetAck
            }
            isThinking={isStreamingActive}
            isSubmitting={composerSend.pending}
            onCancelSubmit={composerSend.cancel}
            onStop={stopActiveChat}
            onSend={() => {
              setIsTakeoverChatOpen(true);
              void performComposerSubmit();
            }}
          />
        ) : null}
        {hasExtensionProvider && globalTakeoverOpen ? (
          <TakeoverFormSlot
            chatWorkspaceId={extensionScope?.pluginWorkspace.workspaceId}
            globalWorkspaceId={globalFormScope?.pluginWorkspace.workspaceId}
          />
        ) : null}
        {showLoadingOverlay && (
          <div
            className="absolute inset-0 z-30 flex items-center justify-center bg-background/70 backdrop-blur-sm"
            role="status"
            aria-label="Loading chat"
          >
            <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-primary" />
          </div>
        )}
        {/* Center header strip — hidden during onboarding and embedded eval preview */}
        {!showPostConnectGuide && !hideCenterHeaderChrome && !tester && (
          <PlaygroundCenterHeaderBar
            showTraceTabs={showTraceViewTabs}
            mode={activeTraceViewMode}
            onModeChange={(mode) => {
              if (mode === "tools") return;
              setTraceViewMode(mode);
            }}
            activeProjectId={activeProjectId}
            onSaveHostContext={onSaveHostContext}
            protocol={selectedProtocol}
            isMultiModelLayoutMode={isMultiModelLayoutMode}
            hideClientSettings={isMultiHostMode}
            leadHostInMultiHost={
              isMultiHostMode && leadHost
                ? clientDisplayName(
                    hostList.find((item) => item.hostId === leadHost.hostId) ??
                      leadHost,
                  )
                : null
            }
            // Project Environments (Phase 2.5). The header's leading slot is the
            // Playground's only always-rendered chrome row, so the Environments
            // section lives here rather than beside the run pill's client chip
            // (which is a popover and would hide the resolved bundle behind a
            // click). Flag-gated, fail-closed.
            leading={
              environmentsEnabled && !isSharedSession && !isMultiHostMode ? (
                <PlaygroundEnvironmentSection
                  projectId={multiHostProjectId}
                  environment={playgroundEnvironment}
                  // Compare's panes choose theirs in pane settings. Switching
                  // environments forks the chat scope. Doing that mid-turn would strand the
                  // in-flight request — its results vanish from the UI and the
                  // Stop control goes with them. Same gate the chat-input
                  // client selector uses.
                  disabled={isStreamingActive || isPreparingServerForSend}
                />
              ) : null
            }
            // Client switching and host comparison both live in the chat-input
            // client chip (see `clientSelector` in `sharedChatInputProps`), so
            // the header carries no host picker.
            trailing={
              effectiveHasMessages ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1.5 px-2 text-muted-foreground hover:text-foreground"
                      onClick={() => setShowClearConfirm(true)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Clear chat
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent
                    variant="muted"
                    sideOffset={6}
                    collisionPadding={12}
                  >
                    <p className="font-medium">Clear chat</p>
                    <p className="text-xs font-light text-muted-foreground">
                      Clears this conversation and starts fresh ·{" "}
                      {navigator.platform.includes("Mac")
                        ? "⌘⇧K"
                        : "Ctrl+Shift+K"}
                    </p>
                  </TooltipContent>
                </Tooltip>
              ) : null
            }
          />
        )}

        <ConfirmChatResetDialog
          open={showClearConfirm}
          onCancel={() => setShowClearConfirm(false)}
          onConfirm={handleClearChat}
        />

        {!tester && !isMultiModelLayoutMode && (
          <ToolRenameNotice spans={effectiveLiveTraceEnvelope?.spans} />
        )}
        <div className="flex-1 min-h-0 overflow-hidden">
          {isMultiModelLayoutMode &&
          PlaygroundCompareLayout &&
          MultiModelPlaygroundCard ? (
            <PlaygroundCompareThemeScope
              hostStyle={hostStyle}
              hostCapabilitiesOverride={hostCapabilitiesOverride}
              inheritCapabilities={Boolean(tester)}
              chatUiOverride={chatUiOverride}
              // The compare shell is workspace chrome: the canvas and shared
              // composer follow the app theme, not the selected client's saved
              // theme or palette. Per-pane overrides live inside each card.
              effectiveThreadTheme={globalThemeMode}
              hostShellStyle={{ colorScheme: globalThemeMode }}
            >
              {showMultiModelTraceEmptyPanel &&
              multiModelTracePanelModel &&
              MultiModelEmptyTraceDiagnosticsPanel ? (
                <MultiModelEmptyTraceDiagnosticsPanel
                  activeTraceViewMode={activeTraceViewMode}
                  effectiveHasMessages={effectiveHasMessages}
                  hasLiveTimelineContent={hasLiveTimelineContent}
                  traceViewerTrace={traceViewerTrace}
                  model={multiModelTracePanelModel}
                  toolsMetadata={toolsMetadata}
                  toolServerMap={toolServerMap}
                  traceStartedAtMs={liveTraceEnvelope?.traceStartedAtMs ?? null}
                  traceEndedAtMs={liveTraceEnvelope?.traceEndedAtMs ?? null}
                  rawRequestPayloadHistory={{
                    entries: requestPayloadHistory,
                    hasUiMessages: effectiveHasMessages,
                  }}
                  rawEmptyTestId="playground-multi-empty-raw-pending"
                  timelineEmptyTestId="playground-multi-empty-trace-pending"
                  onRevealNavigateToChat={() => setTraceViewMode("chat")}
                  errorFooterSlot={
                    errorMessage ? (
                      <div className="max-w-4xl mx-auto px-4 pt-4">
                        <ErrorBox
                              canTopUp={isConvexAuthenticated && errorMessage.code === "free_tier_model_restricted"}
                              organizationId={projectOrganizationId}
                              isScenarioSession={isScenarioSession}
                          onManageOrgProviders={manageOrgProviders}
                          message={errorMessage.message}
                          errorDetails={errorMessage.details}
                          code={errorMessage.code}
                          recovery={errorMessage.recovery}
                          statusCode={errorMessage.statusCode}
                          isRetryable={errorMessage.isRetryable}
                          isMCPJamPlatformError={
                            errorMessage.isMCPJamPlatformError
                          }
                          onEditLastMessage={requestTooLargeEditHandler}
                          requestTooLargeHistoryExceeded={
                            requestTooLargeTurn?.historyExceedsLimit
                          }
                          onResetChat={handleResetAllChats}
                        />
                      </div>
                    ) : null
                  }
                  chatInputSlot={
                    <ChatInput {...sharedChatInputProps} hasMessages={false} />
                  }
                />
              ) : null}

              {!isMultiHostMode && !effectiveHasMessages && !showMultiModelTraceEmptyPanel ? (
                <MultiModelStartersEmptyLayout
                  isAuthLoading={isAuthLoading}
                  showStarterPrompts={showMultiModelStarterPrompts}
                  authPrimarySlot={
                    isAuthLoading ? (
                      <div className="text-center space-y-4">
                        <div className="mx-auto h-8 w-8 animate-spin rounded-full border-b-2 border-primary" />
                        <p className="text-sm text-muted-foreground">
                          Loading...
                        </p>
                      </div>
                    ) : shouldShowUpsell ? (
                      <div className="space-y-4">
                        <MCPJamFreeModelsPrompt onSignUp={handleSignUp} />
                      </div>
                    ) : null
                  }
                  onStarterPrompt={handleStarterPrompt}
                  chatInputSlot={
                    <ChatInput {...sharedChatInputProps} hasMessages={false} />
                  }
                />
              ) : null}

              <div
                data-testid={
                  isMultiHostMode
                    ? "playground-multi-host-compare-section"
                    : "playground-multi-model-compare-section"
                }
                className={cn(
                  "flex flex-1 min-h-0 flex-col overflow-hidden",
                  !effectiveHasMessages && !isMultiHostMode && "hidden",
                )}
                aria-hidden={!effectiveHasMessages && !isMultiHostMode}
              >
                <PlaygroundCompareLayout
                  lanes={
                    isMultiHostMode
                      ? clientResolutions.map((resolution) =>
                          clientCompareLane(
                            resolution,
                            compareSummaries,
                            globalThemeMode,
                          ),
                        )
                      : modelCompareCards.map((entry) => ({
                          id: `model:${entry.key}`,
                          label: entry.label,
                          logoSrc: getProviderLogo(
                            entry.model.provider,
                            globalThemeMode,
                          ),
                          status: compareSummaries[entry.key]?.status,
                        }))
                  }
                  selectedLaneId={selectedCompareLaneId}
                  onSelectLane={(id) => selectComparePane(isMultiHostMode ? id.slice("host:".length) : id)}
                  gridTestId={
                    isMultiHostMode
                      ? "playground-multi-host-grid"
                      : "playground-multi-model-grid"
                  }
                >
                  {(renderPanel) => isMultiHostMode
                    ? clientResolutions.map((resolution, columnIndex) => {
                        if (resolution.status !== "ready") return renderPanel(`host:${resolution.compareId}`, () => (
                          <div role="status" className="h-full overflow-auto rounded-lg border p-4 text-sm">
                            <div className="flex items-center justify-between gap-2">
                              <strong>{resolution.compareLabel}</strong>
                              {paneControls.blockedPaneActions(
                                resolution.compareId,
                              )}
                            </div>
                            {/* The composer's sign-in notice already explains this case. */}
                            {resolution.status === "unavailable" &&
                            needsSignIn(resolution.model) ? null : (
                              <p>{resolution.reason}</p>
                            )}
                          </div>
                        ));
                        const column = resolution.column;
                        const columnDisplay = paneDisplays[column.compareId];
                        const { theme: columnTheme } = resolveComparePaneTheme(
                          globalThemeMode,
                          columnDisplay?.theme,
                          column.hostConfig.hostContext,
                          column.preferAppThemeInCompare,
                        );
                        return renderPanel(`host:${column.compareId}`, (active) => (
                        <MultiModelPlaygroundCard
                          active={active}
                          extensionBinding={compareLaneBinding(
                            column.hostId,
                            {
                              hostStyle: column.hostConfig.hostStyle,
                              harness: column.hostConfig.harness,
                              agentLoop: column.hostConfig.agentLoop,
                              mcpProfile: column.hostConfig.mcpProfile,
                            },
                            paneControls.environmentLaneServers.get(
                              column.compareId,
                            ) ?? paneLaneServers.get(column.compareId),
                          )}
                          browserWorkspace={{
                            id: comparisonRecoveryGroupId,
                            order: columnIndex,
                            clientCount: multiHostColumns.length,
                          }}
                          {...multiModelColumnProps(`host:${column.compareId}`)}
                          usePageTools={
                            webmcpPageToolsEnabled &&
                            column.hostConfig.mcpProfile?.webmcp !== false
                          }
                          // Include `compareKind` in the key so a mode
                          // swap between multi-model and multi-host can't
                          // accidentally reuse a card instance keyed by a
                          // hostId that happens to equal a modelId string.
                          key={resolution.ownerKey}
                          readinessNotice={resolution.pausedReason}
                          onSendReadinessChange={reportCompareReadiness}
                          compareId={column.compareId}
                          eventConversationId={JSON.stringify(["host", multiModelSessionGeneration, column.compareId])}
                          compareLabel={column.compareLabel}
                          compareKind="host"
                          compareSubLabel={column.compareSubLabel}
                          model={column.model}
                          selection={column.selection}
                          modelPicked={column.modelPicked}
                          inheritedEnvironmentModel={
                            column.inheritedEnvironmentModel
                          }
                          renderPaneHeader={paneControls.renderPaneHeader(
                            column.compareId,
                          )}
                          comparisonSummaries={Object.values(compareSummaries)}
                          selectedServers={
                            paneControls.paneServers(column.compareId)?.names ??
                            selectedServers
                          }
                          broadcastRequest={broadcastRequest?.request ?? null}
                          claimBroadcastDelivery={(request) =>
                              compareAutoRun.claim(
                                broadcastRequest,
                                request,
                                broadcastRecipient("host", column.compareId),
                              )
                          }
                          deterministicExecutionRequest={
                            deterministicExecutionRequest
                          }
                          stopRequestId={stopBroadcastRequestId}
                          executionConfig={{
                            ...column.executionConfig,
                            // Undefined is a real answer — "this turn states
                            // nothing", which lets the server fall back to the
                            // host's own config. Exactly what the single pane
                            // sends, rather than substituting the raw host
                            // list and pre-empting the loading guard.
                            builtInToolIds:
                              columnBrowsers.get(column.compareId)?.builtInToolIds,
                          }}
                          hostedContext={{
                            projectId: convexProjectId,
                            ...paneControls.paneRequest(
                              column.compareId,
                              hostedSelectedServerIds,
                            ),
                          }}
                          hostedOrgModelConfig={hostedOrgModelConfig}
                          personalBrowserEngine={columnBrowsers.get(column.compareId)?.personalBrowserEngine}
                          personalComputerEngine={personalComputerEngineOption}
                          localHarnessExecution={
                            localHarnessByColumn.get(
                              column.compareId,
                            )?.execution ?? localHarnessExecutionOption
                          }
                          secondaryLocalConsent={localHarnessByColumn.get(column.compareId)?.secondaryConsent}
                          displayMode={displayMode}
                          onDisplayModeChange={handleDisplayModeChange}
                          hostStyle={column.hostSnapshot.hostStyle}
                          effectiveThreadTheme={columnTheme}
                          deviceType={columnDisplay?.deviceType ?? storeDeviceType}
                          displayDeviceOverride={columnDisplay?.deviceType}
                          hideInlineEdit={hideInlineEdit}
                          onWidgetStateChange={onWidgetStateChange}
                          toolRenderOverrides={externalToolRenderOverrides}
                          isExecuting={isExecuting}
                          executingToolName={executingToolName}
                          invokingMessage={invokingMessage}
                          onSummaryChange={handleMultiModelSummaryChange}
                          onHasMessagesChange={
                            handleMultiModelHasMessagesChange
                          }
                          showComparisonChrome={false}
                          showIdentityHeader
                          logoSrc={getScenarioHostLogo(
                            column.hostSnapshot.hostStyle,
                            column.hostSnapshot.chatUiOverride,
                            columnTheme,
                          )}
                          suppressThreadEmptyHint={false}
                          compareEnterVersion={1}
                          compareEnterMessages={compareTranscriptsRef.current[clientTranscriptKey(column.compareId)] ?? []}
                          onTranscriptSync={handleClientTranscriptSync}
                          onLocalElicitationEvent={playgroundLocalElicitation.handleEvent}
                          onTurnSettled={handleCompareTurnSettled}
                          showSenderAvatars={showSenderAvatars}
                          resolveSenderAvatar={resolveSenderAvatar}
                          outgoingSenderMetadata={outgoingSenderMetadata}
                          hostSnapshot={column.hostSnapshot}
                          hostCapsResolver={column.hostConfig}
                        />
                        ));
                      })
                    : modelCompareCards.map((entry, modelIndex) => {
                        // `comparisonKey`: Sonnet·Low and Sonnet·High are
                        // two cards, each sending its own selection + effort.
                        const compareId = entry.key;
                        const { model, card } = entry;
                        return renderPanel(`model:${compareId}`, (active) => (
                          <MultiModelPlaygroundCard
                            active={active}
                            extensionBinding={compareLaneBinding(
                              previewedHostId,
                              previewedHost?.config
                                ? {
                                    hostStyle,
                                    harness: previewedHost.config.harness,
                                    agentLoop: previewedHost.config.agentLoop,
                                    mcpProfile:
                                      previewedHost.config.mcpProfile,
                                  }
                                : null,
                            )}
                            browserWorkspace={{
                              id: comparisonRecoveryGroupId,
                              order: modelIndex,
                              clientCount: modelCompareCards.length,
                            }}
                            {...multiModelColumnProps(`model:${compareId}`)}
                            usePageTools={
                              webmcpPageToolsEnabled &&
                              previewedHost?.config?.mcpProfile?.webmcp !==
                                false
                            }
                            // Phase 3: include `compareKind` in the key so
                            // model-mode and host-mode keys never collide
                            // during mode-swap transitions.
                            key={`${multiModelSessionGeneration}:model:${compareId}`}
                            onSendReadinessChange={reportCompareReadiness}
                            compareId={compareId}
                            eventConversationId={modelEventChatId(compareId)}
                            compareLabel={entry.label}
                            pluginHostResolved={!previewedHostConfigUnresolved}
                            pluginComputerAttached={!!previewedHost?.config?.computer}
                            pluginHarnessId={
                              previewedHost?.config?.agentLoop ??
                              previewedHost?.config?.harness
                            }
                            compareKind="model"
                            model={model}
                            selection={card?.selection}
                            reasoningEffort={card?.reasoningEffort}
                            reasoningEffortHarness={compareEffortHarness}
                            effort={
                              card?.editableSelection
                                ? {
                                    levels: card.reasoningEffortLevels,
                                    value: card.reasoningEffort,
                                    onChange: (effort) =>
                                      handleCompareCardEffortChange(
                                        card.key,
                                        effort,
                                      ),
                                    disabled: isStreamingActive,
                                  }
                                : undefined
                            }
                            comparisonSummaries={Object.values(
                              compareSummaries,
                            )}
                            selectedServers={selectedServers}
                            broadcastRequest={broadcastRequest?.request ?? null}
                            claimBroadcastDelivery={(request) =>
                              compareAutoRun.claim(
                                broadcastRequest,
                                request,
                                broadcastRecipient("model", compareId),
                              )
                            }
                            deterministicExecutionRequest={
                              deterministicExecutionRequest
                            }
                            stopRequestId={stopBroadcastRequestId}
                            executionConfig={{
                              systemPrompt,
                              temperature,
                              requireToolApproval,
                              progressiveToolDiscovery:
                                previewedHost?.config?.progressiveToolDiscovery,
                              respectToolVisibility:
                                previewedHost?.config?.respectToolVisibility,
                              runUnloadedToolCalls:
                                previewedHost?.config?.runUnloadedToolCalls,
                              modelVisibleMcpToolResults:
                                previewedHost?.config
                                  ?.modelVisibleMcpToolResults,
                              mcpToolResultImageRendering:
                                effectiveMcpToolResultImageRendering,
                              builtInToolIds: effectiveBuiltInToolIds,
                            }}
                            hostedContext={{
                              projectId: convexProjectId,
                              selectedServerIds: hostedSelectedServerIds,
                              ...(previewedHostId
                                ? { hostId: previewedHostId }
                                : {}),
                            }}
                            // The same org provider config the tab root and
                            // the multi-host columns get. Each column builds
                            // its own model list from this, so without it a
                            // "Your providers" model is missing from the
                            // column's list, its provider gets guessed from
                            // the bare id (which reads as Ollama), and the
                            // turn fails.
                            hostedOrgModelConfig={hostedOrgModelConfig}
                            personalBrowserEngine={personalBrowserEngineOption}
                            personalComputerEngine={
                              personalComputerEngineOption
                            }
                            localHarnessExecution={localHarnessExecutionOption}
                            displayMode={displayMode}
                            onDisplayModeChange={handleDisplayModeChange}
                            hostStyle={hostStyle}
                            effectiveThreadTheme={effectiveThreadTheme}
                            deviceType={storeDeviceType}
                            hideInlineEdit={hideInlineEdit}
                            onWidgetStateChange={onWidgetStateChange}
                            toolRenderOverrides={externalToolRenderOverrides}
                            isExecuting={isExecuting}
                            executingToolName={executingToolName}
                            invokingMessage={invokingMessage}
                            onSummaryChange={handleMultiModelSummaryChange}
                            onHasMessagesChange={
                              handleMultiModelHasMessagesChange
                            }
                            showComparisonChrome={modelCompareCards.length > 1}
                            suppressThreadEmptyHint={false}
                            compareEnterVersion={multiCompareEnterVersion}
                            compareEnterMessages={multiCompareEnterMessages}
                            addColumnSeed={
                              compareAddColumnSeeds[compareId] ?? null
                            }
                            onTranscriptSync={handleMultiModelTranscriptSync}
                            onLocalElicitationEvent={playgroundLocalElicitation.handleEvent}
                            onTurnSettled={handleCompareTurnSettled}
                            // Model-mode does NOT pass `hostSnapshot`. The
                            // card falls back to tab-root provider values
                            // via `useContext`, so the rendered tree is
                            // behavior-identical to today.
                          />
                        ));
                      })}
                </PlaygroundCompareLayout>

                {!showMultiModelTraceEmptyPanel ? (
                  <div className="shrink-0 border-t border-border bg-background/80 backdrop-blur-sm">
                    {!isAuthLoading ? (
                      <div className="w-full p-4">
                        {repeatPromptTip}
                        <ChatInput
                          {...sharedChatInputProps}
                          hasMessages={effectiveHasMessages}
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </PlaygroundCompareThemeScope>
          ) : (
            <>
              {showLiveTraceDiagnostics && SingleModelTraceDiagnosticsBody && (
                <ScenarioHostStyleProvider value={hostStyle}>
                  <PlaygroundCapabilitiesScope
                    inheritOuter={Boolean(tester)}
                    value={hostCapabilitiesOverride}
                  >
                    <ScenarioHostThemeProvider value={effectiveThreadTheme}>
                      <div
                        className={cn(
                          "flex h-full min-h-0 flex-col overflow-hidden",
                          effectiveThreadTheme === "dark" && "dark",
                        )}
                        data-testid="playground-trace-diagnostics"
                        data-theme-preset={themePreset}
                      >
                        <SingleModelTraceDiagnosticsBody
                          chatSessionId={chatSessionId}
                          appSessionScopeId={appSessionScopeId}
                          activeTraceViewMode={activeTraceViewMode}
                          isThreadEmpty={isThreadEmpty}
                          showLiveTracePending={showLiveTracePending}
                          trace={traceViewerTrace}
                          model={selectedModel}
                          toolsMetadata={toolsMetadata}
                          toolServerMap={toolServerMap}
                          traceStartedAtMs={
                            effectiveLiveTraceEnvelope?.traceStartedAtMs ?? null
                          }
                          traceEndedAtMs={
                            effectiveLiveTraceEnvelope?.traceEndedAtMs ?? null
                          }
                          onRevealNavigateToChat={() =>
                            setTraceViewMode("chat")
                          }
                          sendFollowUpMessage={handleThreadFollowUp}
                          displayMode={displayMode}
                          onDisplayModeChange={handleDisplayModeChange}
                          onFullscreenChange={setIsWidgetFullscreen}
                          rawRequestPayloadHistory={{
                            entries: requestPayloadHistory,
                            hasUiMessages: !isThreadEmpty,
                          }}
                          claudeRaw={claudeRaw && {
                            ...claudeRaw,
                            turns: showLiveClaude
                              ? claudeRaw.turns
                              : claudeRaw.turns.map(({ turnId }) => ({ turnId })),
                            sessionId: claudeHistoryId,
                            scope: JSON.stringify([
                              claudeRawScope, compareAuthUser?.id,
                              chatSessionId, reactiveHistorySession?.version,
                            ]),
                          }}
                          rawEmptyTestId="playground-live-raw-pending"
                          timelineEmptyTestId="playground-live-trace-pending"
                          nonRawShellClassName="flex-1 min-h-0 overflow-hidden px-4 py-4"
                        />
                        <div className="flex-shrink-0 border-t border-border bg-background/70">
                          <div className="max-w-4xl mx-auto w-full p-3">
                            {errorMessage && (
                              <div className="pb-3">
                                <ErrorBox
                              canTopUp={isConvexAuthenticated && errorMessage.code === "free_tier_model_restricted"}
                              organizationId={projectOrganizationId}
                              isScenarioSession={isScenarioSession}
                                  onManageOrgProviders={manageOrgProviders}
                                  message={errorMessage.message}
                                  errorDetails={errorMessage.details}
                                  code={errorMessage.code}
                                  recovery={errorMessage.recovery}
                                  statusCode={errorMessage.statusCode}
                                  isRetryable={errorMessage.isRetryable}
                                  isMCPJamPlatformError={
                                    errorMessage.isMCPJamPlatformError
                                  }
                                  onRetry={errorRetryHandler}
                                  onSignInAndSend={webClientSignInAndSend}
                                  onResetChat={handleResetAllChats}
                                />
                              </div>
                            )}
                            <ChatInput
                              {...sharedChatInputProps}
                              hasMessages={!isThreadEmpty}
                            />
                          </div>
                        </div>
                      </div>
                    </ScenarioHostThemeProvider>
                  </PlaygroundCapabilitiesScope>
                </ScenarioHostStyleProvider>
              )}

              {/* Device frame container */}
              <div
                className="flex h-full items-center justify-center min-h-0 overflow-auto"
                style={
                  showLiveTraceDiagnostics ? { display: "none" } : undefined
                }
              >
                <ScenarioHostStyleProvider value={hostStyle}>
                  <PlaygroundCapabilitiesScope
                    inheritOuter={Boolean(tester)}
                    value={hostCapabilitiesOverride}
                  >
                    <ScenarioHostThemeProvider value={effectiveThreadTheme}>
                      <div
                        className={cn(
                          "scenario-host-shell app-theme-scope relative flex flex-col overflow-hidden",
                          effectiveThreadTheme === "dark" && "dark",
                        )}
                        data-testid="playground-thread-shell"
                        data-host-style={hostStyle}
                        data-theme-preset={themePreset}
                        data-thread-theme={effectiveThreadTheme}
                        style={{
                          width: showPostConnectGuide
                            ? "100%"
                            : deviceConfig.width,
                          maxWidth: "100%",
                          height: showPostConnectGuide
                            ? "100%"
                            : isWidgetFullTakeover
                              ? "100%"
                              : deviceConfig.height,
                          maxHeight: "100%",
                          backgroundColor: showPostConnectGuide
                            ? undefined
                            : hostBackgroundColor,
                        }}
                      >
                        <div className="flex flex-col flex-1 min-h-0">
                          {threadContent}
                        </div>
                      </div>
                    </ScenarioHostThemeProvider>
                  </PlaygroundCapabilitiesScope>
                </ScenarioHostStyleProvider>
              </div>
            </>
          )}
        </div>
      </div>
      <AlertDialog
        open={discardDraftDialogOpen}
        onOpenChange={(open) => {
          setDiscardDraftDialogOpen(open);
          if (!open) settleDiscardDraft(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved draft?</AlertDialogTitle>
            <AlertDialogDescription>
              Your chat has text that has not been sent. Discard your current
              draft and continue?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={(event) => {
                event.preventDefault();
                settleDiscardDraft(false);
              }}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                settleDiscardDraft(true);
              }}
            >
              Discard and continue
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/*
        Playground had no elicitation UI at all — a server that asked for input
        here would block until the request timed out with no way to answer.
      */}
      {isCompareMode && playgroundFormConsumer ? (
        <CompareElicitationLane
          chatSessionId={chatSessionId}
          label="Main chat"
          requests={pendingElicitations}
          respond={(answer) => playgroundSession.decide(decisionSelection, "question", answer.rendezvousId, (request) => ({
            kind: "answer", request, action: answer.action, content: answer.content,
          }))}
        />
      ) : (
        <ElicitationRequestDialog
          key={pendingElicitations[0]?.rendezvousId ?? "none"}
          request={pendingElicitations[0] ?? null}
          onRespond={async (answer) => {
            await playgroundSession.decide(decisionSelection, "question", answer.rendezvousId, (request) => ({
              kind: "answer", request, action: answer.action, content: answer.content,
            }));
          }}
          loading={elicitationResponding}
        />
      )}
      <PlaygroundLocalElicitation
        key={playgroundLocalElicitation.requests[0]?.requestId ?? "no-local-elicitation"}
        requests={playgroundLocalElicitation.requests}
        respond={playgroundLocalElicitation.respond}
      />
      <UrlElicitationRequiredDialog
        key={urlElicitationRequired[0]?.toolCallId ?? "no-url-required"}
        event={urlElicitationRequired[0] ?? null}
        onDismiss={dismissUrlElicitationRequired}
      />
      {/* Hosted MRTR (§12.5): a suspended `input_required` round. Durable, so
          it outlives its turn — answering it re-drives the chat turn. */}
      <MrtrElicitationHost />
      <HostedMrtrHost
        hostProfile={pluginExtensionProfileForHost(previewedHost?.config)}
      />
    </WidgetSurfaceProvider>
  );

  // Parts of the thread that show a policy refusal (the web search tool
  // card) read who is reading it, and the fix, from here.
  return (
    <ClientPageDevtoolsProvider value={devtools}>
      <OrgAiRefusalHandoffProvider value={refusalHandoff}>
        <CompareElicitationQueue>{surface}</CompareElicitationQueue>
      </OrgAiRefusalHandoffProvider>
    </ClientPageDevtoolsProvider>
  );
}
