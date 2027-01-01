import { usePlaygroundEventAgentTools } from "@/components/playground/events/PlaygroundEventsProvider";
import { usePublishEventAgent } from "@/components/playground/events/event-agent-bridge";
import type { EventAgent } from "@/components/playground/events/event-dispatch";
import { useCompareChatEnvironment } from "@/hooks/use-compare-chat-environment";
import { LOCAL_FOLDER_CONSENT_REVOKED } from "@/shared/local-harness-consent-terms";
import { REVOKED_LOCAL_FOLDER_APPROVAL_REASON } from "@/lib/transcript-tool-approvals";
import {
  CompareLaneLocalConsentNotice,
  useCompareLaneLocalConsent,
  useRefreshLaneConsentAfterRefusal,
  type CompareLaneLocalConsentScope,
} from "./compare-lane-local-consent";
import type { AppMessageAtTurn } from "@/shared/app-message-at-turn";
import { effectiveHarnessId } from "@/shared/harness-descriptors";
import { paneModelDriftReason } from "@/lib/compare-pane-model";
import type { RenderComparePaneHeader } from "./compare-pane-settings";
import { showPluginNotice } from "@/lib/plugins/plugin-notice-display";
import { SavedClientProvider } from "@/contexts/saved-client-context";
import { PaneDisplayProvider } from "@/contexts/pane-display-context";
import type { PaneDisplay } from "@/stores/compare-pane-display-store";
import { paneDeviceWidth } from "./compare-pane-display";
import { CompareLaneWorkspace } from "@/components/host-workspace/CompareLaneWorkspace";
import { OwnedModelAppPortsProvider } from "@/components/host-workspace/OwnedModelApp";
import { useCompareLaneModelApps } from "@/components/host-workspace/use-compare-lane-model-apps";
import type { LocalPlaygroundElicitationEvent } from "@/shared/local-playground-elicitation";
import { useCompareElicitationLane } from "./compare-elicitation-queue";
import type { DisplayBehavior } from "@mcpjam/sdk/widget-runtime";
import {
  useThreadAppWorkspace,
  type WorkspaceServer,
} from "@/components/host-workspace/ThreadAppPanel";
import {
  compareLaneWorkspace,
  type ExtensionCapabilities,
  type ExtensionOwnerIdentity,
} from "@/components/host-workspace/extension-owners";
import {
  markComparisonColumnSettled,
  readComparisonAuthRecovery,
  registerComparisonColumn,
  prepareComparisonAuthRecovery,
  type ComparisonAuthRecovery,
} from "@/lib/comparison-auth-recovery";
import { getCachedChatHistoryDetail } from "@/components/chat-v2/history/chat-history-prefetch";
import {
  recordChatAuthRecoveryFailure,
  traceChatAuthRecovery,
} from "@/lib/chat-auth-recovery";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Braces, Loader2 } from "lucide-react";
import { StickToBottom } from "use-stick-to-bottom";
import { ScrollToBottomButton } from "@/components/chat-v2/shared/scroll-to-bottom-button";
import type { LocalHarnessTargetIds } from "@/lib/local-harness-consent";
import type { UIMessage } from "ai";
import { cn } from "@/lib/utils";
import type { ModelDefinition } from "@/shared/types";
import { Thread } from "@/components/chat-v2/thread";
import { useAppSessionReopenKey } from "@/components/chat-v2/thread/app-session-scope";
import type { ProjectThreadOwnerAvatar } from "@/components/chat-v2/history/project-thread-owner-avatar";
import type { ReasoningDisplayMode } from "@/components/chat-v2/thread/parts/reasoning-part";
import { ErrorBox } from "@/components/chat-v2/error";
import { useChangeProtocolVersionAction } from "@/hooks/use-change-protocol-version-action";
import {
  cloneUiMessages,
  formatErrorMessage,
} from "@/components/chat-v2/shared/chat-helpers";
import type { ToolRenderOverride } from "@/components/chat-v2/thread/tool-render-overrides";
import {
  type MultiModelCardSummary,
  ModelCompareCardHeader,
} from "@/components/chat-v2/model-compare-card-header";
import { useLatestTurnCost } from "@/components/chat-v2/compare-cost";
import { useCompareCardStatus } from "@/components/chat-v2/compare-card-status";
import { LiveTraceTimelineEmptyState } from "@/components/evals/live-trace-timeline-empty";
import { TraceViewer } from "@/components/evals/trace-viewer";
import { useChatSession } from "@/hooks/use-chat-session";
import {
  getChatComposerInteractivity,
  useCompareStopRequest,
} from "@/hooks/use-chat-stop-controls";
import type { ExecutionConfig } from "@/lib/chat-execution-config";
import type { HostedRuntimeContext } from "@/lib/hosted-runtime-context";
import type { OrgVisibleConfig } from "@/components/chat-v2/shared/model-helpers";
import { createDeterministicToolMessages } from "@/components/ui-playground/playground-helpers";
import {
  buildPreludeTraceEnvelope,
  hostStyleSupportsModelVisibleMcpToolImages,
  type PreludeTraceExecution,
} from "@/components/ui-playground/live-trace-prelude";
import {
  ScenarioChatUiOverrideProvider,
  ScenarioHostStyleProvider,
  ScenarioHostThemeProvider,
  useScenarioChatUiOverride,
} from "@/contexts/scenario-client-style-context";
import {
  ScenarioHostCapabilitiesOverrideProvider,
  useScenarioHostCapabilitiesOverride,
} from "@/contexts/scenario-client-capabilities-override-context";
import {
  ActiveMcpProfileProvider,
  useActiveMcpProfile,
} from "@/contexts/active-mcp-profile-context";
import { ActiveHostCapsResolverScope } from "@/contexts/active-host-client-capabilities-context";
import { useOptionalSharedAppState } from "@/state/app-state-context";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";
import {
  gateMcpToolResultImageRenderingByModelVisibility,
  type HostConfigDtoV2,
} from "@/lib/client-config-v2";
import type { HostSnapshot } from "@/lib/host-snapshot";
import {
  getScenarioChatBackground,
  getScenarioShellStyle,
  type ScenarioHostStyle,
} from "@/lib/scenario-client-style";
import type { DeviceType, DisplayMode } from "@/stores/ui-playground-store";
import type { BroadcastChatTurnRequest } from "@/components/chat-v2/multi-model-chat-card";
import type { TraceViewMode } from "@/components/evals/trace-view-mode-tabs";
import { useWidgetModelContextQueue } from "@/hooks/use-widget-model-context-queue";
import { shouldDeliverModelContext } from "@/shared/context-delivery";
import { fitWidgetModelContext } from "@/lib/widget-model-context";
import { useComparisonBrowser } from "@/hooks/use-comparison-browser";
import type {
  ModelReasoningEffort,
  RequestedModelSelection,
} from "@mcpjam/sdk/browser";
import type { HostConfigHarnessV2 } from "@/lib/client-config-v2";
import {
  CompareCardEffort,
  type CompareCardEffortProps,
} from "@/components/chat-v2/compare-card-effort";

type PlaygroundTraceViewMode = "chat" | "timeline" | "raw";
type ThreadThemeMode = "light" | "dark";

export interface PlaygroundDeterministicExecutionRequest {
  id: number;
  toolName: string;
  params: Record<string, unknown>;
  result: unknown;
  modelOutput?: unknown;
  toolMeta: Record<string, unknown> | undefined;
  state?: "output-available" | "output-error";
  errorText?: string;
  renderOverride?: ToolRenderOverride;
  toolCallId: string;
  replaceExisting?: boolean;
}

// A failed column clears the saved comparison, so a reload starts from the
// current layout; running the comparison again is what recovers it.
const COMPARISON_RESTORE_FAILED_MESSAGE =
  "Could not restore this comparison chat. Run the comparison again.";

function InvokingIndicator({
  toolName,
  customMessage,
}: {
  toolName: string;
  customMessage?: string | null;
}) {
  return (
    <div className="mx-auto max-w-4xl px-4 py-3">
      <div className="flex items-center gap-2 text-sm text-foreground">
        <Braces className="h-4 w-4 shrink-0 text-muted-foreground" />
        {customMessage ? (
          <span>{customMessage}</span>
        ) : (
          <>
            <span>Invoking</span>
            <code className="font-mono text-primary">{toolName}</code>
          </>
        )}
        <Loader2 className="ml-auto h-3 w-3 animate-spin text-muted-foreground" />
      </div>
    </div>
  );
}

interface MultiModelPlaygroundCardProps {
  /** Extra classes on the card root, e.g. hiding it while another card is shown. */
  className?: string;
  active?: boolean;
  readinessNotice?: string;
  /**
   * This lane's client has plugin extensions on (flag, backend access and the
   * client's own setting all passed). The lane then owns its own Apps.
   */
  extensionBinding?: {
    identity: ExtensionOwnerIdentity;
    servers: WorkspaceServer[];
    capabilities: ExtensionCapabilities;
    displayBehavior?: DisplayBehavior;
    profile: "chatgpt" | "codex";
  } | null;
  browserWorkspace?: { id: string; order: number; clientCount: number };
  /**
   * A comparison being restored; read once when the column mounts. Null means
   * none; left out, the column reads the sign-in copy in sessionStorage.
   */
  comparisonRecovery?: ComparisonAuthRecovery | null;
  /** Told once the column has taken its entry from `comparisonRecovery`. */
  onRecoveryColumnRead?: (columnKey: string) => void;
  /**
   * This column's position in its multi-model session; only ever grows.
   * Absent when the feature is off, and then the column saves no group.
   */
  multiModelPosition?: number;
  /**
   * Polymorphic column identity (Phase 3 of the multi-host plan). In model
   * mode it's the card's `comparisonKey` (the bare model id for a default
   * selection, so Sonnet·Low and Sonnet·High are two columns); in host mode
   * it's the pane id, so two panes on one client stay apart. The client
   * itself is `hostedContext.hostId`.
   * The card uses `compareId` to key transcripts/summaries/`hasMessages`
   * callbacks so two columns running the same default model can't collide.
   */
  compareId: string;
  eventConversationId?: string;
  /** Visible title rendered in the card header. */
  compareLabel: string;
  compareKind: "model" | "host";
  playgroundFormConsumer?: boolean;
  /**
   * Secondary line under the title. In model mode this is undefined; in
   * host mode it's the resolved model name (so users see which model the
   * host is running).
   */
  compareSubLabel?: string;
  model: ModelDefinition;
  selection?: import("@mcpjam/sdk/browser").RequestedModelSelection;
  /** This column's own effort, sent on its requests (undefined = Default). */
  reasoningEffort?: ModelReasoningEffort;
  /** Harness the column's host runs (gates the levels the turn may send). */
  reasoningEffortHarness?: HostConfigHarnessV2;
  /** This card's effort chip (model mode); omitted ⇒ none. */
  effort?: CompareCardEffortProps;
  comparisonSummaries: MultiModelCardSummary[];
  selectedServers: string[];
  broadcastRequest: BroadcastChatTurnRequest | null;
  claimBroadcastDelivery?: (request: BroadcastChatTurnRequest) => boolean;
  deterministicExecutionRequest: PlaygroundDeterministicExecutionRequest | null;
  stopRequestId: number;
  reasoningDisplayMode?: ReasoningDisplayMode;
  executionConfig: ExecutionConfig;
  hostedContext?: HostedRuntimeContext;
  hostedOrgModelConfig?: OrgVisibleConfig;
  /**
   * Resolved Local⇄Cloud engine for the project's personal computer, so a
   * comparison column runs bash on the same engine ("This machine") the tab
   * root does — omitted ⇒ cloud, like every other surface.
   */
  personalBrowserEngine?: {
    engine: "local" | "cloud";
    consentToken: string | null;
  };
  personalComputerEngine?: {
    engine: "local" | "cloud";
    consentToken: string | null;
  };
  /** Execution choice inherited only by lanes matching the previewed harness. */
  localHarnessExecution?: {
    requested: boolean;
    consentRevoked?: boolean;
    resolveSendTarget: () => {
      target: LocalHarnessTargetIds;
      token: string;
    } | null;
  };
  secondaryLocalConsent?: CompareLaneLocalConsentScope;
  displayMode: DisplayMode;
  onDisplayModeChange: (mode: DisplayMode) => void;
  hostStyle: ScenarioHostStyle;
  effectiveThreadTheme: ThreadThemeMode;
  deviceType: DeviceType;
  displayDeviceOverride?: DeviceType;
  hideInlineEdit?: boolean;
  onWidgetStateChange?: (toolCallId: string, state: unknown) => void;
  toolRenderOverrides?: Record<string, ToolRenderOverride>;
  isExecuting?: boolean;
  executingToolName?: string | null;
  invokingMessage?: string | null;
  onSummaryChange: (summary: MultiModelCardSummary) => void;
  /**
   * Whether this compare column may use the tools of the page open in the
   * WebMCP tab. Passed down rather than read from the store here so every
   * column in a comparison sends the same turn as the single-model view.
   */
  usePageTools?: boolean;
  onHasMessagesChange?: (compareId: string, hasMessages: boolean) => void;
  /** When false, hides per-card model title and Latency/Tokens/Tools (single selected model in compare mode). */
  showComparisonChrome?: boolean;
  /**
   * When true, shows a compact host identity row (logo + name) above the
   * Trace/Chat/Raw strip. Used for multi-host columns.
   */
  showIdentityHeader?: boolean;
  /** Host / client logo for the identity header. */
  logoSrc?: string | null;
  /** Hide in-card “send a shared message” empty hint when the parent shows the shared starter strip + footer composer. */
  suppressThreadEmptyHint?: boolean;
  compareEnterVersion?: number;
  compareEnterMessages?: UIMessage[];
  addColumnSeed?: { version: number; messages: UIMessage[] } | null;
  onTranscriptSync?: (compareId: string, messages: UIMessage[]) => void;
  onLocalElicitationEvent?: (event: LocalPlaygroundElicitationEvent) => void;
  /** Called with this card's own session once a turn stops streaming. */
  onTurnSettled?: (
    compareId: string,
    chatSessionId: string,
    messages: UIMessage[],
  ) => void;
  /**
   * Optional per-column host snapshot. Consolidates what Phase 3 had as
   * five separate optional props with `*Set` discriminator booleans
   * (`hostCapabilitiesOverride[+Set]`, `chatUiOverride[+Set]`,
   * `mcpProfile[+Set]`). One prop instead of five — a reviewer sees
   * `hostSnapshot={...}` at the call site and knows what fields shadow.
   *
   * Semantics: when `hostSnapshot` is `undefined` (the multi-model caller
   * and any single-host caller), the card reads each context via
   * `useContext` from the tab-root provider — behavior-identical to today.
   * When `hostSnapshot` is set (the multi-host caller, Phase 4), the
   * card's inner providers shadow the tab-root ones for THIS subtree so
   * per-column host UX surface (style, caps, chat UI, MCP profile) flows
   * into chat + trace + raw views.
   *
   * Note: `hostStyle` lives on the snapshot too but is already a required
   * card prop above (`hostStyle: ScenarioHostStyle`) — the multi-host
   * caller passes both, and they must agree. Documenting here so future
   * refactors don't accidentally diverge them.
   */
  hostSnapshot?: HostSnapshot;
  /**
   * Optional host config used to build a per-card
   * `ActiveHostCapsResolverScope`. Kept as a separate prop from
   * `hostSnapshot` because the resolver is a runtime function/object,
   * not part of the persisted host config shape — it lives on a different
   * abstraction layer (execution-plane resolver vs. control-plane
   * config). When undefined, the tab-root scope's resolver is inherited
   * (no per-card shadow).
   */
  hostCapsResolver?: HostConfigDtoV2 | null;
  /** A host pane whose model was picked in it sends that choice. */
  modelPicked?: boolean;
  /** An environment pane's own model, shown without being sent. */
  inheritedEnvironmentModel?: {
    modelId: string | null;
    modelSelection?: RequestedModelSelection | null;
  };
  /** A host pane's settings button and summary row, given this card's lane. */
  renderPaneHeader?: RenderComparePaneHeader;
  onSendReadinessChange?: (laneId: string, ready: boolean, error?: string) => void;
  pluginHarnessId?: string | null;
  pluginHostResolved?: boolean;
  pluginComputerAttached?: boolean;
  showSenderAvatars?: boolean;
  resolveSenderAvatar?: (senderUserId?: string) => ProjectThreadOwnerAvatar;
  outgoingSenderMetadata?: Record<string, unknown>;
}

export function MultiModelPlaygroundCard({
  className,
  active = true,
  readinessNotice,
  extensionBinding = null,
  browserWorkspace,
  comparisonRecovery,
  onRecoveryColumnRead,
  multiModelPosition,
  compareId,
  eventConversationId,
  compareLabel,
  compareKind,
  playgroundFormConsumer = false,
  compareSubLabel,
  model,
  selection,
  reasoningEffort,
  reasoningEffortHarness,
  effort,
  comparisonSummaries,
  selectedServers,
  broadcastRequest,
  claimBroadcastDelivery,
  deterministicExecutionRequest,
  stopRequestId,
  reasoningDisplayMode,
  executionConfig,
  hostedContext,
  hostedOrgModelConfig,
  personalComputerEngine,
  personalBrowserEngine,
  localHarnessExecution,
  secondaryLocalConsent,
  displayMode,
  onDisplayModeChange,
  hostStyle,
  effectiveThreadTheme,
  deviceType,
  displayDeviceOverride,
  hideInlineEdit = false,
  onWidgetStateChange,
  toolRenderOverrides = {},
  isExecuting = false,
  executingToolName,
  invokingMessage,
  onSummaryChange,
  usePageTools,
  onHasMessagesChange,
  showComparisonChrome = true,
  showIdentityHeader = false,
  logoSrc = null,
  suppressThreadEmptyHint = false,
  compareEnterVersion = 0,
  compareEnterMessages = [],
  addColumnSeed = null,
  onTranscriptSync,
  onLocalElicitationEvent,
  onTurnSettled,
  hostSnapshot,
  hostCapsResolver,
  modelPicked = false,
  inheritedEnvironmentModel,
  renderPaneHeader,
  onSendReadinessChange,
  pluginHarnessId,
  pluginHostResolved = true,
  pluginComputerAttached = false,
  showSenderAvatars = false,
  resolveSenderAvatar,
  outgoingSenderMetadata,
}: MultiModelPlaygroundCardProps) {
  const themePreset = usePreferencesStore((state) => state.themePreset);
  const appServers = useOptionalSharedAppState()?.servers ?? null;
  // Resolve effective per-card values from `hostSnapshot` with fall-back
  // to the tab-root provider context. Callers in model mode (or any
  // single-host caller) leave `hostSnapshot` undefined: the card inherits
  // the tab-root values via `useContext` so the rendered tree is
  // behavior-identical to pre-Phase-4. The Phase 4 multi-host caller
  // passes a `hostSnapshot` per column to take advantage of the provider
  // shadowing.
  //
  // We always read all three tab-root contexts (rules-of-hooks): the
  // `hostSnapshot` presence check only picks which value to forward into
  // the inner provider. Note that `undefined` for any individual field on
  // the snapshot is meaningful ("no override; preset wins") — when the
  // snapshot itself is set, we forward the field verbatim including
  // undefined, NOT fall back to the tab-root value.
  const showEffort =
    !!effort && (effort.levels.length > 0 || effort.value !== undefined);
  const tabRootHostCapabilitiesOverride = useScenarioHostCapabilitiesOverride();
  const tabRootChatUiOverride = useScenarioChatUiOverride();
  const tabRootMcpProfile = useActiveMcpProfile();
  const effectiveHostCapabilitiesOverride = hostSnapshot
    ? hostSnapshot.hostCapabilitiesOverride
    : tabRootHostCapabilitiesOverride;
  const effectiveChatUiOverride = hostSnapshot
    ? hostSnapshot.chatUiOverride
    : tabRootChatUiOverride;
  const effectiveMcpProfile = hostSnapshot
    ? hostSnapshot.mcpProfile
    : tabRootMcpProfile;
  const [
    ,
    setModelContextQueue,
    handleModelContextUpdate,
    ,
    ,
    drainModelContextQueue,
    reserveModelContext,
  ] = useWidgetModelContextQueue();
  const resetVersion = useRef(0);
  const [traceViewMode, setTraceViewMode] =
    useState<PlaygroundTraceViewMode>("chat");
  const [revealedInChat, setRevealedInChat] = useState(false);
  const [, setIsWidgetFullscreen] = useState(false);
  const [preludeTraceExecutions, setPreludeTraceExecutions] = useState<
    PreludeTraceExecution[]
  >([]);
  const [injectedToolRenderOverrides, setInjectedToolRenderOverrides] =
    useState<Record<string, ToolRenderOverride>>({});
  const lastExecutionRequestIdRef = useRef<number | null>(null);
  // The broadcast this card's latest prompt answers. A follow-up sent to this
  // card alone, or a reset thread, answers none, so it never ranks on cost.
  const [broadcastId, setBroadcastId] = useState<number>();
  // Read when a restore fails, after the props it closed over may have moved.
  // Set at commit, so a render React discards never counts as received.
  const broadcastRequestRef = useRef(broadcastRequest);
  const claimBroadcastDeliveryRef = useRef(claimBroadcastDelivery);
  const executionRequestIdRef = useRef(deterministicExecutionRequest?.id);
  useLayoutEffect(() => {
    broadcastRequestRef.current = broadcastRequest;
    claimBroadcastDeliveryRef.current = claimBroadcastDelivery;
    executionRequestIdRef.current = deterministicExecutionRequest?.id;
  }, [broadcastRequest, claimBroadcastDelivery, deterministicExecutionRequest?.id]);
  const lastAddColumnVersionRef = useRef(0);
  const lastCompareEnterVersionRef = useRef(0);
  const resolvedModelVisibleMcpToolResults = useMemo(
    () =>
      hostCapsResolver?.modelVisibleMcpToolResults ??
      executionConfig?.modelVisibleMcpToolResults,
    [
      hostCapsResolver?.modelVisibleMcpToolResults,
      executionConfig?.modelVisibleMcpToolResults,
    ],
  );
  const resolvedMcpToolResultImageRendering = useMemo(
    () =>
      gateMcpToolResultImageRenderingByModelVisibility(
        hostCapsResolver?.mcpToolResultImageRendering ??
          executionConfig?.mcpToolResultImageRendering,
        resolvedModelVisibleMcpToolResults,
      ),
    [
      hostCapsResolver?.mcpToolResultImageRendering,
      executionConfig?.mcpToolResultImageRendering,
      resolvedModelVisibleMcpToolResults,
    ],
  );

  const laneIdentityKey = extensionBinding
    ? JSON.stringify([
        extensionBinding.identity.actorId,
        extensionBinding.identity.projectId,
        extensionBinding.identity.hostId,
      ])
    : null;
  const laneIdentity = useMemo(
    () => extensionBinding?.identity ?? null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [laneIdentityKey],
  );
  const laneWorkspaceForSession = useCallback(
    (sessionId: string) =>
      laneIdentity
        ? compareLaneWorkspace(laneIdentity, compareKind, compareId, sessionId)
        : undefined,
    [laneIdentity, compareKind, compareId],
  );
  const laneContextRefs = useRef<{
    workspaceId: string;
    tokens: string[];
  } | null>(null);
  const currentLaneContext = useCallback(
    (workspaceId: string) =>
      laneContextRefs.current?.workspaceId === workspaceId
        ? laneContextRefs.current.tokens
        : [],
    [],
  );
  const hostHarnessId =
    compareKind === "host" ? effectiveHarnessId(hostCapsResolver) : null;
  const localProjectId = hostedContext?.projectId ?? null;
  const laneConsent = useCompareLaneLocalConsent(secondaryLocalConsent, localProjectId, compareId);
  const localConsentRevoked = laneConsent.revoked || localHarnessExecution?.consentRevoked === true;
  const laneLocalExecution = secondaryLocalConsent ? {
    requested: false,
    resolveSendTarget: laneConsent.controller.resolveSendTarget,
  } : localHarnessExecution;
  const { hiddenEnvironment, columnHostedContext } = useCompareChatEnvironment({
    hostedContext,
    harnessId: pluginHarnessId ?? effectiveHarnessId(hostCapsResolver),
    hostResolved: pluginHostResolved,
    computerAttached: hostCapsResolver
      ? !!hostCapsResolver.computer
      : pluginComputerAttached,
  });
  const [recoveryColumn] = useState(() =>
    (comparisonRecovery !== undefined
      ? comparisonRecovery
      : readComparisonAuthRecovery(hostedContext?.projectId ?? "local")
    )?.columns.find(
      (column) => column.compareId === compareId && column.kind === compareKind,
    ),
  );
  const readRecoveryColumnKey = recoveryColumn
    ? `${compareKind}:${compareId}`
    : null;
  useEffect(() => {
    if (readRecoveryColumnKey) onRecoveryColumnRead?.(readRecoveryColumnKey);
  }, [onRecoveryColumnRead, readRecoveryColumnKey]);
  const [recoveryStatus, setRecoveryStatus] = useState<
    "loading" | "ready" | "failed"
  >(recoveryColumn ? "loading" : "ready");
  // The turn already present when a restored column mounts is in its history.
  // A turn sent while the column restores is new, and waits for it.
  const [restoredBroadcastId] = useState(() =>
    recoveryColumn ? broadcastRequest?.id : undefined,
  );
  const [restoredExecutionRequestId] = useState(() =>
    recoveryColumn ? deterministicExecutionRequest?.id : undefined,
  );
  const prepareAuthRecovery = useCallback(
    (continuationId: string) =>
      browserWorkspace
        ? prepareComparisonAuthRecovery(
            browserWorkspace.id,
            compareId,
            continuationId,
            browserWorkspace.clientCount,
          )
        : { ok: true as const },
    [browserWorkspace?.id, browserWorkspace?.clientCount, compareId],
  );
  // The comparison id is the multi-model session's group: a restored
  // comparison keeps the id it was saved under, so its columns stay together.
  const browserWorkspaceId = browserWorkspace?.id;
  const multiModelColumn = useMemo(
    () =>
      browserWorkspaceId !== undefined && multiModelPosition !== undefined
        ? {
            groupId: browserWorkspaceId,
            position: multiModelPosition,
            columnKind: compareKind,
            compareId,
          }
        : undefined,
    [browserWorkspaceId, multiModelPosition, compareKind, compareId],
  );
  const eventPaneId = compareKind === "host" ? compareId : "model:" + compareId;
  const eventAgentTools = usePlaygroundEventAgentTools(eventPaneId);
  const {
    messages,
    setMessages,
    sendMessage,
    stop,
    error,
    chatSessionId,
    appSessionScopeId,
    toolsMetadata,
    toolServerMap,
    liveTraceEnvelope,
    requestPayloadHistory,
    hasTraceSnapshot,
    hasLiveTimelineContent,
    traceViewsSupported,
    isStreaming,
    readAppMessageReplyState,
    status,
    isSessionBootstrapComplete,
    submitBlocked,
    submitBlockReason,
    hiddenEnvironmentActive,
    addToolApprovalResponse,
    startChatWithMessages,
    harnessStartupPhase,
    loadChatSession,
    selectedModel,
    consumeTurnAborted,
    pendingElicitations,
    respondToElicitation,
  } = useChatSession({
    requestLocation: "ui_playground",
    playgroundFormConsumer,
    onLocalElicitationEvent,
    pickedModelSelection: selection,
    inheritedEnvironmentModel,
    savedClientConfig: compareKind === "host" ? hostCapsResolver ?? undefined : undefined,
    deliverWidgetContext: shouldDeliverModelContext(effectiveMcpProfile),
    selectionIntent:
      compareKind === "host" && !modelPicked ? "inherit" : "picked",
    // Bind extension ownership to this lane.
    pluginWorkspace: laneWorkspaceForSession,
    pluginContextReferences: currentLaneContext,
    // A comparison column never shares the member's one personal computer.
    comparePane: true,
    eventAgentTools: eventAgentTools ?? undefined,
    multiModelColumn,
    prepareAuthRecovery,
    authRecoveryPaused: recoveryStatus !== "ready",
    selectedServers,
    usePageTools,
    hostedContext: columnHostedContext,
    hostedOrgModelConfig,
    ...(personalComputerEngine ? { personalComputerEngine } : {}),
    ...(personalBrowserEngine ? { personalBrowserEngine } : {}),
    ...(laneLocalExecution ? { localHarnessExecution: { ...laneLocalExecution, consentRevoked: localConsentRevoked } } : {}),
    executionConfig: {
      ...executionConfig,
      modelId: String(model.id),
    },
    // The column's own row and effort: two cards of one model send their own
    // levels, and an OpenRouter card never resolves to the hosted row.
    pinnedModelProvider: String(model.provider),
    // A client column offers only what its own harness runs, never the lead's list.
    harnessModelTarget: hostHarnessId ? { harnessId: hostHarnessId } : null,
    reasoningEffortEnabled: true,
    reasoningEffortHarness,
    fixedReasoningEffort: reasoningEffort ?? null,
    // Undefined preserves the orchestrator's automatic policy.
    progressiveToolDiscovery: hostCapsResolver?.progressiveToolDiscovery,
    runUnloadedToolCalls: hostCapsResolver?.runUnloadedToolCalls,
    respectToolVisibility: hostCapsResolver?.respectToolVisibility,
    modelVisibleMcpToolResults: resolvedModelVisibleMcpToolResults,
    onReset: (reason) => {
      if (reason !== "conflict-fork") {
        resetVersion.current += 1;
        setModelContextQueue([]);
        setInjectedToolRenderOverrides({});
      }
      setPreludeTraceExecutions([]);
      setBroadcastId(undefined);
    },
  });

  useCompareElicitationLane(chatSessionId, {
    label: compareLabel,
    requests: pendingElicitations,
    respond: respondToElicitation,
  }, playgroundFormConsumer);

  const paneHeader = renderPaneHeader?.({
    environmentId: hiddenEnvironmentActive
      ? hiddenEnvironment.environmentId
      : null,
    pending:
      hiddenEnvironmentActive &&
      hiddenEnvironment.wanted &&
      !hiddenEnvironment.environmentId &&
      !hiddenEnvironment.failed,
  });
  const modelDrift =
    compareKind === "host"
      ? paneModelDriftReason({ label: compareLabel, shown: model, resolved: selectedModel })
      : undefined;
  const readyToSend =
    !readinessNotice && !laneConsent.revoked && isSessionBootstrapComplete && !modelDrift &&
    (!hiddenEnvironmentActive ||
      (!hiddenEnvironment.blockingError &&
        (!hiddenEnvironment.wanted || !!hiddenEnvironment.environmentId)));
  useEffect(() => {
    onSendReadinessChange?.(
      `${compareKind}:${compareId}`,
      readyToSend,
      (laneConsent.revoked ? REVOKED_LOCAL_FOLDER_APPROVAL_REASON : modelDrift) ??
        (hiddenEnvironmentActive ? hiddenEnvironment.blockingError : undefined),
    );
    return () => onSendReadinessChange?.(`${compareKind}:${compareId}`, false);
  }, [
    onSendReadinessChange,
    compareKind,
    compareId,
    readyToSend,
    laneConsent.revoked,
    modelDrift,
    hiddenEnvironment.blockingError,
    hiddenEnvironmentActive,
  ]);

  const noticeStatus = useRef(status);
  useEffect(() => {
    const previous = noticeStatus.current;
    noticeStatus.current = status;
    if (
      status === "submitted" &&
      previous !== "submitted" &&
      hiddenEnvironment.failed &&
      !hiddenEnvironment.blockingError
    ) {
      showPluginNotice(chatSessionId, { kind: "unavailable" });
    }
  }, [
    status,
    chatSessionId,
    hiddenEnvironment.failed,
    hiddenEnvironment.blockingError,
  ]);

  const appReopenKey = useAppSessionReopenKey(chatSessionId, appSessionScopeId);
  const [overrideScope, setOverrideScope] = useState({
    appSessionScopeId,
    appReopenKey,
  });
  if (
    overrideScope.appSessionScopeId !== appSessionScopeId ||
    overrideScope.appReopenKey !== appReopenKey
  ) {
    // Drop stale overrides before the new App host renders.
    setOverrideScope({ appSessionScopeId, appReopenKey });
    setInjectedToolRenderOverrides({});
  }

  // Reopening the source starts a fresh workspace at the same persisted address:
  // the reopen key only makes this a new object.
  const laneScope = useMemo(() => {
    void appReopenKey;
    const pluginWorkspace = laneWorkspaceForSession(appSessionScopeId);
    return pluginWorkspace && laneIdentity
      ? {
          projectId: laneIdentity.projectId,
          hostId: laneIdentity.hostId,
          threadId: appSessionScopeId,
          pluginWorkspace,
        }
      : null;
  }, [laneWorkspaceForSession, appSessionScopeId, laneIdentity, appReopenKey]);
  const { pluginServers } = hiddenEnvironment;
  const laneServers = useMemo(() => {
    const servers = extensionBinding?.servers ?? [];
    const existing = new Set(servers.map((server) => server.serverId));
    return [
      ...servers,
      ...(hiddenEnvironmentActive ? (pluginServers ?? []) : [])
        .filter((server) => !existing.has(server.serverId))
        .map(({ serverId, name }) => ({ serverId, name })),
    ];
  }, [extensionBinding?.servers, hiddenEnvironmentActive, pluginServers]);
  const readinessRef = useRef(false);
  readinessRef.current = !!readinessNotice || laneConsent.revoked;
  const canInvoke = useCallback(() => !readinessRef.current, []);
  const laneApps = useThreadAppWorkspace(laneScope, laneServers, {
    capabilities: extensionBinding?.capabilities,
    displayBehavior: extensionBinding?.displayBehavior,
    launchProfile: extensionBinding?.profile,
    canInvoke,
  });
  const modelApps = useCompareLaneModelApps(
    laneScope,
    extensionBinding?.capabilities,
    extensionBinding?.profile,
    canInvoke,
    extensionBinding?.displayBehavior,
  );
  laneContextRefs.current = laneScope
    ? {
        workspaceId: laneScope.pluginWorkspace.workspaceId,
        tokens: [...laneApps.contextReferences, ...modelApps.references],
      }
    : null;
  // A lane with live Apps keeps placeholder transcripts in its Trace view,
  // so one App never has two live hosts.
  const laneWidgetPolicy = laneScope ? "placeholder" : "live";
  useEffect(() => {
    if (!browserWorkspace || recoveryStatus !== "ready") return;
    return registerComparisonColumn(browserWorkspace.id, {
      compareId,
      kind: compareKind,
      order: browserWorkspace.order,
      chatSessionId,
      hasMessages: messages.some(
        (message) => message.role === "user" || message.role === "assistant",
      ),
    });
  }, [
    browserWorkspace?.id,
    browserWorkspace?.order,
    compareId,
    compareKind,
    chatSessionId,
    messages,
    recoveryStatus,
  ]);
  const recoveryLoaderRef = useRef(loadChatSession);
  recoveryLoaderRef.current = loadChatSession;
  useEffect(() => {
    // Once the column has settled, a later bootstrap or project change must
    // not load the saved transcript over the messages that came after it.
    if (
      !recoveryColumn ||
      recoveryStatus !== "loading" ||
      !isSessionBootstrapComplete
    )
      return;
    let cancelled = false;
    const history = recoveryColumn.hasMessages
      ? getCachedChatHistoryDetail({
          chatSessionId: recoveryColumn.chatSessionId,
          projectId: hostedContext?.projectId ?? undefined,
        })
      : Promise.resolve({
          session: {
            chatSessionId: recoveryColumn.chatSessionId,
            messagesBlobUrl: null,
            version: 0,
          },
          widgetSnapshots: undefined,
          turnTraces: undefined,
        });
    void history
      .then(async (detail) => {
        if (cancelled) return;
        if (
          detail.session.chatSessionId !== recoveryColumn.chatSessionId ||
          (recoveryColumn.hasMessages && !detail.session.messagesBlobUrl)
        )
          throw new Error(COMPARISON_RESTORE_FAILED_MESSAGE);
        await recoveryLoaderRef.current(
          {
            ...detail.session,
            widgetSnapshots: detail.widgetSnapshots,
            turnTraces: detail.turnTraces,
          },
          { shouldApply: () => !cancelled, restoredModel: model },
        );
        if (!cancelled) {
          traceChatAuthRecovery("comparison_restored", {
            chatSessionId: recoveryColumn.chatSessionId,
            projectId: hostedContext?.projectId,
            recoveryResult: "column_restored",
          });
          setRecoveryStatus("ready");
          markComparisonColumnSettled(hostedContext?.projectId ?? "local", {
            kind: recoveryColumn.kind,
            compareId: recoveryColumn.compareId,
          });
        }
      })
      .catch(() => {
        if (cancelled) return;
        // The turns that arrived while restoring are dropped with the alert;
        // the next one starts this column fresh.
        const pendingBroadcast = broadcastRequestRef.current;
        if (pendingBroadcast)
          claimBroadcastDeliveryRef.current?.(pendingBroadcast);
        lastExecutionRequestIdRef.current =
          executionRequestIdRef.current ?? null;
        setRecoveryStatus("failed");
        recordChatAuthRecoveryFailure("comparison_restore_failed", {
          chatSessionId: recoveryColumn.chatSessionId,
          projectId: hostedContext?.projectId,
          recoveryResult: "column_restore_failed",
        });
        // A failed column is settled too: left saved, the next reload would
        // bring the sign-in-time layout back and fail the same way.
        markComparisonColumnSettled(hostedContext?.projectId ?? "local", {
          kind: recoveryColumn.kind,
          compareId: recoveryColumn.compareId,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [
    recoveryColumn,
    recoveryStatus,
    isSessionBootstrapComplete,
    hostedContext?.projectId,
  ]);

  useComparisonBrowser(
    browserWorkspace && hostedContext?.projectId
      ? {
          workspaceId: browserWorkspace.id,
          projectId: hostedContext.projectId,
          sessionId: chatSessionId,
          clientId: compareId,
          name: compareLabel,
          logo: logoSrc,
          order: browserWorkspace.order,
          clientCount: browserWorkspace.clientCount,
          engine: personalBrowserEngine?.engine ?? "cloud",
        }
      : null,
    messages,
  );

  const isThreadEmpty = !messages.some(
    (message) => message.role === "user" || message.role === "assistant",
  );

  const { sendBlocked: fullscreenChatSendBlocked } =
    getChatComposerInteractivity({
      isStreamingActive: isStreaming,
      composerDisabled: !!readinessNotice || laneConsent.revoked,
    });

  useEffect(() => {
    if (compareKind === "host" && !messages.length && compareEnterMessages.length) return;
    onTranscriptSync?.(compareId, messages);
  }, [
    chatSessionId,
    messages,
    compareId,
    compareKind,
    compareEnterMessages,
    onTranscriptSync,
  ]);

  useEffect(() => {
    if (isStreaming || messages.length === 0) return;
    onTurnSettled?.(compareId, chatSessionId, messages);
  }, [isStreaming, messages, compareId, chatSessionId, onTurnSettled]);

  // An empty transcript tells the parent this lane's session is gone.
  const onTurnSettledRef = useRef(onTurnSettled);
  onTurnSettledRef.current = onTurnSettled;
  useEffect(
    () => () => {
      onTurnSettledRef.current?.(compareId, chatSessionId, []);
    },
    [compareId, chatSessionId],
  );

  useEffect(() => {
    // A restored column loads its own history instead of any seed.
    if (recoveryColumn) return;
    if (compareKind === "host") {
      if (lastCompareEnterVersionRef.current > 0) return;
      lastCompareEnterVersionRef.current = 1;
      if (compareEnterMessages.length) void startChatWithMessages(cloneUiMessages(compareEnterMessages));
      return;
    }
    if (
      addColumnSeed &&
      addColumnSeed.version > lastAddColumnVersionRef.current
    ) {
      lastAddColumnVersionRef.current = addColumnSeed.version;
      lastCompareEnterVersionRef.current = compareEnterVersion;
      if (addColumnSeed.messages.length > 0) {
        void startChatWithMessages(cloneUiMessages(addColumnSeed.messages));
      }
      return;
    }

    if (
      compareEnterVersion > 0 &&
      compareEnterVersion > lastCompareEnterVersionRef.current &&
      compareEnterMessages.length > 0
    ) {
      lastCompareEnterVersionRef.current = compareEnterVersion;
      void startChatWithMessages(cloneUiMessages(compareEnterMessages));
    }
  }, [
    compareKind,
    addColumnSeed,
    compareEnterMessages,
    compareEnterVersion,
    startChatWithMessages,
  ]);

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
  const showTraceTabs = traceViewsSupported && !isThreadEmpty;
  const activeTraceViewMode: PlaygroundTraceViewMode = showTraceTabs
    ? traceViewMode
    : "chat";
  const showLiveTraceDiagnostics = activeTraceViewMode !== "chat";
  const showTraceDiagnosticsShell = showLiveTraceDiagnostics || revealedInChat;

  const navigateTraceRevealToChat = useCallback(() => {
    setTraceViewMode("chat");
    setRevealedInChat(true);
  }, []);

  const handleTraceViewModeChange = useCallback((mode: TraceViewMode) => {
    if (mode === "tools") return;
    setTraceViewMode(mode);
    setRevealedInChat(false);
  }, []);

  const showLiveTracePending =
    activeTraceViewMode === "timeline" &&
    !hasLiveTimelineContent &&
    !preludeTraceEnvelope?.spans?.length;
  const traceViewerTrace = effectiveLiveTraceEnvelope ?? {
    traceVersion: 1 as const,
    messages: [],
  };
  const latestTurn = effectiveLiveTraceEnvelope?.turns?.at(-1);
  // Key the summary on the numbers it shows, not on `latestTurn`. The live
  // envelope is rebuilt on every trace event (one per streamed text token),
  // so `latestTurn` is a new object each token even when these numbers have
  // not moved. Every new summary is lifted into the parent's
  // `setCompareSummaries`, and once per token per card was enough nested
  // updates to trip React's "Maximum update depth exceeded" on a fast stream
  // (INSPECTOR-CLIENT-2HP).
  const latestTurnDurationMs = latestTurn?.durationMs ?? null;
  const latestTurnTokens = latestTurn?.usage?.totalTokens ?? 0;
  const latestTurnToolCount = latestTurn?.actualToolCalls?.length ?? 0;
  const latestTurnCost = useLatestTurnCost(effectiveLiveTraceEnvelope);
  const cardStatus = useCompareCardStatus({
    failed: Boolean(error),
    isStreaming,
    isBusy: isExecuting,
    isThreadEmpty,
    consumeTurnAborted,
  });
  const summary = useMemo<MultiModelCardSummary>(
    () => ({
      // `MultiModelCardSummary.modelId` is the legacy field name; in
      // multi-host mode it holds the pane's `compareId`. Renaming the
      // field would ripple to ChatTabV2 + evals — keep the field name,
      // change what we put in it.
      modelId: compareId,
      durationMs: latestTurnDurationMs,
      tokens: latestTurnTokens,
      toolCount: latestTurnToolCount,
      broadcastId,
      ...(latestTurnCost ? { cost: latestTurnCost } : {}),
      status: cardStatus,
      hasMessages: !isThreadEmpty,
    }),
    [
      broadcastId,
      cardStatus,
      compareId,
      isThreadEmpty,
      latestTurnCost,
      latestTurnDurationMs,
      latestTurnTokens,
      latestTurnToolCount,
    ],
  );
  const errorMessage = formatErrorMessage(error);
  const laneConsentRefused = secondaryLocalConsent !== undefined && errorMessage?.code === LOCAL_FOLDER_CONSENT_REVOKED;
  useRefreshLaneConsentAfterRefusal(error, laneConsentRefused, laneConsent.controller.refresh);
  // The client holding the pin that failed here: in host mode the column's own
  // client, in model mode the turn's. Never `compareId`, which names the pane
  // (or, in model mode, a model).
  const changeProtocolVersionHandler = useChangeProtocolVersionAction({
    error: errorMessage,
    hostId: hostedContext?.hostId,
    location: "playground_compare_card",
  });
  const mergedToolRenderOverrides = useMemo(
    () => ({
      ...injectedToolRenderOverrides,
      ...toolRenderOverrides,
    }),
    [injectedToolRenderOverrides, toolRenderOverrides],
  );
  const hostBackgroundColor =
    getScenarioChatBackground(
      hostStyle,
      effectiveThreadTheme,
      effectiveChatUiOverride,
    ) ?? "transparent";
  const isMobileFullTakeover =
    deviceType === "mobile" &&
    (displayMode === "fullscreen" || displayMode === "pip");
  const isTabletFullscreenTakeover =
    deviceType === "tablet" && displayMode === "fullscreen";
  const shellHeightClass =
    isMobileFullTakeover || isTabletFullscreenTakeover ? "min-h-[34rem]" : "";
  const shellMaxWidth = paneDeviceWidth(displayDeviceOverride);
  const paneDisplay = useMemo<PaneDisplay | null>(
    () =>
      compareKind === "host"
        ? { deviceType: displayDeviceOverride, theme: effectiveThreadTheme }
        : null,
    [compareKind, displayDeviceOverride, effectiveThreadTheme],
  );

  const publishSummary = useEffectEvent(() => onSummaryChange(summary));
  const publishHasMessages = useEffectEvent(() => onHasMessagesChange?.(compareId, !isThreadEmpty));

  useEffect(() => {
    publishSummary();
  }, [summary]);

  useEffect(() => {
    publishHasMessages();
  }, [isThreadEmpty, compareId]);

  useEffect(() => {
    if (!traceViewsSupported) {
      setTraceViewMode("chat");
      setRevealedInChat(false);
    }
  }, [traceViewsSupported]);

  useEffect(() => {
    setTraceViewMode("chat");
    setRevealedInChat(false);
    setPreludeTraceExecutions([]);
  }, [chatSessionId]);

  useEffect(() => {
    if (recoveryStatus === "loading") return;
    if (!readyToSend) return;

    if (!broadcastRequest) {
      return;
    }

    if (broadcastRequest.id === restoredBroadcastId) return;
    if (!claimBroadcastDelivery?.(broadcastRequest)) return;
    // A column whose restore failed runs the next turn as a fresh column.
    if (recoveryStatus === "failed") setRecoveryStatus("ready");
    setBroadcastId(broadcastRequest.id);

    if (broadcastRequest.prependMessages.length > 0) {
      setMessages((previous) => [
        ...previous,
        ...(broadcastRequest.prependMessages as UIMessage[]),
      ]);
    }

    const widgetModelContext = drainModelContextQueue();
    sendMessage({
      text: broadcastRequest.text,
      files: broadcastRequest.files,
      metadata: outgoingSenderMetadata,
      widgetModelContext: fitWidgetModelContext([
        ...(broadcastRequest.widgetModelContext ?? []),
        ...widgetModelContext,
      ]),
    });
  }, [
    broadcastRequest,
    recoveryStatus,
    restoredBroadcastId,
    claimBroadcastDelivery,
    drainModelContextQueue,
    readyToSend,
    sendMessage,
    setMessages,
    outgoingSenderMetadata,
  ]);

  useEffect(() => {
    if (recoveryStatus === "loading" || !deterministicExecutionRequest) {
      return;
    }

    if (
      lastExecutionRequestIdRef.current === deterministicExecutionRequest.id
    ) {
      return;
    }

    lastExecutionRequestIdRef.current = deterministicExecutionRequest.id;
    if (deterministicExecutionRequest.id === restoredExecutionRequestId) return;
    if (recoveryStatus === "failed") setRecoveryStatus("ready");

    const deterministicOptions =
      deterministicExecutionRequest.state === "output-error"
        ? {
            state: "output-error" as const,
            errorText: deterministicExecutionRequest.errorText,
            toolCallId: deterministicExecutionRequest.toolCallId,
          }
        : {
            toolCallId: deterministicExecutionRequest.toolCallId,
            modelOutput: deterministicExecutionRequest.modelOutput,
            mcpToolResultImageRendering: resolvedMcpToolResultImageRendering,
          };
    const { messages: newMessages } = createDeterministicToolMessages(
      deterministicExecutionRequest.toolName,
      deterministicExecutionRequest.params,
      deterministicExecutionRequest.result,
      deterministicExecutionRequest.toolMeta,
      deterministicOptions,
    );

    if (deterministicExecutionRequest.renderOverride) {
      setInjectedToolRenderOverrides((previous) => ({
        ...previous,
        [deterministicExecutionRequest.toolCallId]:
          deterministicExecutionRequest.renderOverride!,
      }));
    }

    const upsertById = (
      currentMessages: typeof newMessages,
      nextMessage: (typeof newMessages)[number],
    ) => {
      const existingIndex = currentMessages.findIndex(
        (message) => message.id === nextMessage.id,
      );
      if (existingIndex === -1) {
        return [...currentMessages, nextMessage];
      }
      const copy = [...currentMessages];
      copy[existingIndex] = nextMessage;
      return copy;
    };

    if (
      deterministicExecutionRequest.replaceExisting &&
      deterministicExecutionRequest.toolCallId
    ) {
      setMessages((previous) => {
        let next = [...previous];
        for (const message of newMessages) {
          next = upsertById(
            next as typeof newMessages,
            message,
          ) as typeof previous;
        }
        return next;
      });
    } else {
      setMessages((previous) => [...previous, ...newMessages]);
    }

    if (hasTraceSnapshot) {
      return;
    }

    setPreludeTraceExecutions((previous) => {
      const nextExecution: PreludeTraceExecution = {
        toolCallId: deterministicExecutionRequest.toolCallId,
        toolName: deterministicExecutionRequest.toolName,
        params: deterministicExecutionRequest.params,
        result: deterministicExecutionRequest.result,
        modelOutput: deterministicExecutionRequest.modelOutput,
        state:
          deterministicExecutionRequest.state === "output-error"
            ? "output-error"
            : "output-available",
        errorText: deterministicExecutionRequest.errorText,
      };

      if (
        deterministicExecutionRequest.replaceExisting &&
        deterministicExecutionRequest.toolCallId
      ) {
        return previous.map((execution) =>
          execution.toolCallId === deterministicExecutionRequest.toolCallId
            ? nextExecution
            : execution,
        );
      }

      return [...previous, nextExecution];
    });
  }, [
    deterministicExecutionRequest,
    recoveryStatus,
    restoredExecutionRequestId,
    hasTraceSnapshot,
    resolvedMcpToolResultImageRendering,
    setMessages,
  ]);

  useEffect(() => {
    if (hasTraceSnapshot) {
      setPreludeTraceExecutions([]);
    }
  }, [hasTraceSnapshot]);

  useCompareStopRequest(stopRequestId, stop);

  const sendEvent = useCallback<EventAgent["send"]>(
    async (text, isCurrent, eventAtTurn) => {
      if (!isCurrent() || !canInvoke()) return false;
      const version = resetVersion.current;
      const context = reserveModelContext();
      let accepted = false;
      try {
        accepted = await sendMessage({
          text,
          metadata: outgoingSenderMetadata,
          widgetModelContext: context.entries,
          eventAtTurn,
          isCurrent: () => isCurrent() && canInvoke(),
        });
        if (accepted && version === resetVersion.current) {
          setBroadcastId(undefined);
          if (recoveryStatus === "failed") setRecoveryStatus("ready");
        }
        return accepted;
      } finally {
        context.finish(!accepted && version === resetVersion.current);
      }
    },
    [canInvoke, reserveModelContext, outgoingSenderMetadata, recoveryStatus, sendMessage],
  );
  const eventBlock = readinessNotice ||
    (laneConsent.revoked ? REVOKED_LOCAL_FOLDER_APPROVAL_REASON : modelDrift) ||
    (hiddenEnvironmentActive && hiddenEnvironment.blockingError) ||
    (submitBlocked && submitBlockReason);
  usePublishEventAgent({
    scope: eventConversationId ?? JSON.stringify([eventPaneId, chatSessionId]),
    isBusy: () => isStreaming || readAppMessageReplyState?.() === "busy",
    blockedReason: eventBlock || (!readyToSend || submitBlocked || recoveryStatus === "loading"
      ? "Wait for this chat to finish loading."
      : isStreaming
        ? "This chat is busy. Try again when the turn finishes."
        : null),
    send: sendEvent,
  }, eventPaneId);

  const handleSendFollowUp = useCallback(
    (text: string, app?: AppMessageAtTurn) => {
      if (!canInvoke()) return;
      setBroadcastId(undefined);
      sendMessage({
        text,
        metadata: outgoingSenderMetadata,
        ...(app ? { appMessageAtTurn: app } : {}),
        widgetModelContext: drainModelContextQueue(),
      });
    },
    [drainModelContextQueue, sendMessage, outgoingSenderMetadata, canInvoke],
  );

  // Provider stack wraps the WHOLE card body — header + trace branch +
  // chat branch — so per-card host overrides (Phase 4) flow into all
  // three. Pre-Phase-3 only the chat branch had this stack.
  //
  // Two of the providers (`ActiveMcpProfileProvider`,
  // `ActiveHostCapsResolverScope`) are conditional: they shadow the
  // tab-root only when the caller explicitly passes the relevant prop
  // (`hostSnapshot` and `hostCapsResolver` respectively). This matters
  // because (a) model-mode wants the tab-root values to flow through
  // unchanged, and (b) the contexts' default values aren't meaningful
  // sentinels (their `undefined` defaults represent real states, not
  // "no scope"). The value-providers above use the same gating
  // (`hostSnapshot` presence) to decide between prop and context.
  const cardBody = (
    <div
      data-testid="multi-model-playground-card-root"
      data-host-style={hostStyle}
      data-theme-preset={themePreset}
      data-thread-theme={effectiveThreadTheme}
      className={cn(
        "app-theme-scope flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-border/60 bg-background text-foreground",
        effectiveThreadTheme === "dark" && "dark",
        className,
      )}
      style={{
        ...getScenarioShellStyle(
          hostStyle,
          effectiveThreadTheme,
          effectiveChatUiOverride,
        ),
        colorScheme: effectiveThreadTheme,
      }}
    >
      {readinessNotice ? <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{readinessNotice}</p> : null}
      <ModelCompareCardHeader
        model={model}
        metricsAreLatestTurn
        compareLabel={compareLabel}
        compareSubLabel={compareSubLabel}
        summary={summary}
        allSummaries={comparisonSummaries}
        mode={activeTraceViewMode}
        onModeChange={handleTraceViewModeChange}
        showTraceTabs={showTraceTabs}
        showComparisonChrome={showComparisonChrome}
        showIdentityHeader={showIdentityHeader}
        logoSrc={logoSrc}
        identityActions={paneHeader?.actions}
        identitySummary={paneHeader?.summary}
        titleAccessory={
          effort && showEffort ? (
            <CompareCardEffort model={model} {...effort} />
          ) : null
        }
      />
      {effort && showEffort && !showComparisonChrome ? (
        <div className="flex shrink-0 items-center justify-end border-b border-border/60 px-3 py-1">
          <CompareCardEffort model={model} {...effort} />
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {laneConsent.revoked && localProjectId ? (
          <CompareLaneLocalConsentNotice key={laneConsent.scopeKey} {...laneConsent} projectId={localProjectId} />
        ) : null}
        {errorMessage && !(laneConsentRefused && laneConsent.controller.availability) ? (
          <div className="px-3 pt-3">
            <ErrorBox
              message={errorMessage.message}
              errorDetails={errorMessage.details}
              code={errorMessage.code}
              recovery={errorMessage.recovery}
              statusCode={errorMessage.statusCode}
              isRetryable={errorMessage.isRetryable}
              isMCPJamPlatformError={errorMessage.isMCPJamPlatformError}
              isScenarioSession={Boolean(hostedContext?.scenarioId)}
              onChangeProtocolVersion={changeProtocolVersionHandler}
            />
          </div>
        ) : null}

        {recoveryStatus !== "ready" && (
          <div
            role={recoveryStatus === "failed" ? "alert" : "status"}
            className="p-3 text-sm text-muted-foreground"
          >
            {recoveryStatus === "failed"
              ? COMPARISON_RESTORE_FAILED_MESSAGE
              : "Restoring comparison chat…"}
          </div>
        )}
        <CompareLaneWorkspace
          active={active}
          apps={laneScope ? laneApps : null}
          hostProfile={extensionBinding?.profile}
          showDiagnostics={showTraceDiagnosticsShell}
          diagnostics={
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex min-h-64 flex-1 flex-col overflow-hidden p-3">
              {activeTraceViewMode === "chat" && revealedInChat ? (
                <TraceViewer
                  widgetPolicy={laneWidgetPolicy}
                  chatSessionId={chatSessionId}
                  appSessionScopeId={appSessionScopeId}
                  trace={traceViewerTrace}
                  model={model}
                  toolsMetadata={toolsMetadata}
                  toolServerMap={toolServerMap}
                  traceStartedAtMs={
                    effectiveLiveTraceEnvelope?.traceStartedAtMs ?? null
                  }
                  traceEndedAtMs={
                    effectiveLiveTraceEnvelope?.traceEndedAtMs ?? null
                  }
                  forcedViewMode="chat"
                  hideToolbar
                  fillContent
                  onRevealNavigateToChat={navigateTraceRevealToChat}
                  sendFollowUpMessage={handleSendFollowUp}
                  displayMode={displayMode}
                  onDisplayModeChange={onDisplayModeChange}
                  onWidgetStateChange={onWidgetStateChange}
                  onModelContextUpdate={handleModelContextUpdate}
                  enableFullscreenChatOverlay
                  fullscreenChatPlaceholder="Message…"
                  fullscreenChatSendBlocked={fullscreenChatSendBlocked}
                  onFullscreenChatStop={stop}
                  onFullscreenChange={setIsWidgetFullscreen}
                  onToolApprovalResponse={laneConsent.revoked ? undefined : addToolApprovalResponse}
                  rawRequestPayloadHistory={{
                    entries: requestPayloadHistory,
                    hasUiMessages: !isThreadEmpty,
                  }}
                />
              ) : showLiveTracePending ? (
                <LiveTraceTimelineEmptyState
                  testId={`playground-live-trace-pending-${compareId}`}
                />
              ) : (
                <TraceViewer
                  widgetPolicy={laneWidgetPolicy}
                  chatSessionId={chatSessionId}
                  appSessionScopeId={appSessionScopeId}
                  trace={traceViewerTrace}
                  model={model}
                  toolsMetadata={toolsMetadata}
                  toolServerMap={toolServerMap}
                  traceStartedAtMs={
                    effectiveLiveTraceEnvelope?.traceStartedAtMs ?? null
                  }
                  traceEndedAtMs={
                    effectiveLiveTraceEnvelope?.traceEndedAtMs ?? null
                  }
                  forcedViewMode={activeTraceViewMode}
                  hideToolbar
                  fillContent
                  onRevealNavigateToChat={navigateTraceRevealToChat}
                  displayMode={displayMode}
                  onDisplayModeChange={onDisplayModeChange}
                  onFullscreenChange={setIsWidgetFullscreen}
                  rawRequestPayloadHistory={{
                    entries: requestPayloadHistory,
                    hasUiMessages: !isThreadEmpty,
                  }}
                />
              )}
            </div>
          </div>
          }
        >
          <div
            className={cn(
              "scenario-host-shell relative m-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-[1.25rem] border border-border/50",
              shellHeightClass,
              shellMaxWidth && "mx-auto w-[calc(100%-1.5rem)]",
            )}
            data-host-style={hostStyle}
            data-thread-theme={effectiveThreadTheme}
            style={{
              backgroundColor: hostBackgroundColor,
              maxWidth: shellMaxWidth,
            }}
          >
            {isThreadEmpty ? (
              suppressThreadEmptyHint ? (
                <div className="min-h-[8rem] flex-1" aria-hidden />
              ) : (
                <div className="flex flex-1 items-center justify-center px-6 py-8 text-center text-sm text-muted-foreground">
                  Send a shared message to start this model’s thread.
                </div>
              )
            ) : (
              <StickToBottom
                className="relative flex flex-1 flex-col min-h-0"
                resize="smooth"
                initial="smooth"
              >
                <div className="relative flex-1 min-h-0">
                  <StickToBottom.Content className="flex flex-col min-h-0">
                    <Thread
                      appSessionScopeId={appSessionScopeId}
                      harnessStartupPhase={harnessStartupPhase}
                      chatSessionId={chatSessionId}
                      messages={messages}
                      sendFollowUpMessage={handleSendFollowUp}
                      model={model}
                      isLoading={isStreaming}
                      toolsMetadata={toolsMetadata}
                      toolServerMap={toolServerMap}
                      onWidgetStateChange={onWidgetStateChange}
                      onModelContextUpdate={handleModelContextUpdate}
                      displayMode={displayMode}
                      onDisplayModeChange={onDisplayModeChange}
                      onFullscreenChange={setIsWidgetFullscreen}
                      onToolApprovalResponse={laneConsent.revoked ? undefined : addToolApprovalResponse}
                      toolRenderOverrides={mergedToolRenderOverrides}
                      showInlineEdit={!hideInlineEdit}
                      fullscreenChatSendBlocked={fullscreenChatSendBlocked}
                      onFullscreenChatStop={stop}
                      reasoningDisplayMode={reasoningDisplayMode}
                      mcpToolResultImageRendering={
                        resolvedMcpToolResultImageRendering
                      }
                      showSenderAvatars={showSenderAvatars}
                      resolveSenderAvatar={resolveSenderAvatar}
                    />
                    {isExecuting && executingToolName ? (
                      <InvokingIndicator
                        toolName={executingToolName}
                        customMessage={invokingMessage}
                      />
                    ) : null}
                  </StickToBottom.Content>
                  <ScrollToBottomButton />
                </div>
              </StickToBottom>
            )}
          </div>
        </CompareLaneWorkspace>
      </div>
    </div>
  );

  // Each card shadows only the configuration it owns.
  let wrapped: ReactNode = (
    <ScenarioHostStyleProvider value={hostStyle}>
      <ScenarioHostCapabilitiesOverrideProvider
        value={effectiveHostCapabilitiesOverride}
      >
        <ScenarioChatUiOverrideProvider value={effectiveChatUiOverride}>
          <ScenarioHostThemeProvider value={effectiveThreadTheme}>
            <PaneDisplayProvider value={paneDisplay}>
              {cardBody}
            </PaneDisplayProvider>
          </ScenarioHostThemeProvider>
        </ScenarioChatUiOverrideProvider>
      </ScenarioHostCapabilitiesOverrideProvider>
    </ScenarioHostStyleProvider>
  );

  if (hostSnapshot) {
    wrapped = (
      <ActiveMcpProfileProvider value={effectiveMcpProfile}>
        <SavedClientProvider value={compareKind === "host" ? hostSnapshot : null}>{wrapped}</SavedClientProvider>
      </ActiveMcpProfileProvider>
    );
  }
  if (hostCapsResolver !== undefined) {
    wrapped = (
      <ActiveHostCapsResolverScope
        activeHost={hostCapsResolver}
        hostStyle={hostStyle}
        servers={appServers}
      >
        {wrapped}
      </ActiveHostCapsResolverScope>
    );
  }

  return (
    <OwnedModelAppPortsProvider value={modelApps.value}>
      {wrapped}
    </OwnedModelAppPortsProvider>
  );
}
