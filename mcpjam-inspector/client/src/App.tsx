import {
  consumeCallbackProjectReturn,
  useCallbackProjectReturnRecovery,
} from "./lib/callback-project-return";
import { usePlanCheckoutReturn } from "@/hooks/usePlanCheckoutReturn";
import { serverHasSignIn } from "./components/connection/server-auth";
import { projectTransitionRecovery } from "./lib/auth/project-transition-recovery";
import { useProjectTransitionRecovery } from "./hooks/use-project-transition-recovery";
import { PricingFeatureSignInGate } from "./components/billing/PricingFeatureSignInGate";
import {
  isFreeHistoryAccessLimited,
  setFreeHistoryAccessState,
} from "./components/billing/HistoryAccessNotice";
import { useCurrentPathname } from "./lib/app-navigation";
import { isCaniuseLandingHost } from "./lib/vanity-landing-hosts";
import { SettingsDraftProvider } from "./components/settings/SettingsDraftProvider";
import { SettingsNavigation } from "./components/settings/SettingsNavigation";
import { useWebmcpInspectorStore } from "@/stores/webmcp-inspector-store";
import { useOrganizationDeletionStore } from "@/stores/organization-deletion-store";
import { useConvexAuth, useQuery } from "convex/react";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactElement,
} from "react";
import { useInspectorAuth } from "@/hooks/use-inspector-auth";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  AlertTriangle,
  Loader2,
  MessageSquare,
  PanelLeft,
  Users,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { fetchServerSecrets } from "@/lib/apis/server-secrets-api";
import { MCPJamLimitDialog } from "./components/mcpjam-limit-dialog";
import { PlanLimitDialog } from "./components/billing/PlanLimitDialog";
import { AccountCreatedToast } from "./components/sidebar/sidebar-guest-signup-prompt";
import { TrialDecisionDialog } from "./components/billing/TrialDecisionDialog";
import { ReturningGuestDialog } from "./components/auth/returning-guest-prompt";
import { AnnouncementQueueProvider } from "./components/announcement-slot";
import { StdioCommandApprovalDialog } from "./components/connection/StdioCommandApprovalDialog";
import { AutoOAuthAuthorizationDialog, PendingSignInDialog } from "./components/connection/AutoOAuthAuthorizationDialog";
import { LauncherProjectChoiceDialog } from "./components/connection/LauncherProjectChoiceDialog";
import { useLauncherAttach } from "./hooks/use-launcher-attach";
import { isSignOutInProgress } from "./lib/auth/sign-out-latch";
import { useAuthExitCleanup } from "./hooks/use-sign-out";
import { PendingOrganizationDeletions } from "./components/organization/PendingOrganizationDeletions";
import {
  isOrganizationRouteMemberAuthenticated,
  UnavailableOrganizationDialog,
} from "./components/organization/UnavailableOrganizationDialog";
import { SessionRefreshBanner } from "./components/session-refresh-banner";
import { GuestSessionRefusedBanner } from "./components/guest-session-refused-banner";
import { PastDueBanner } from "./components/billing/PastDueBanner";
import {
  getGuestSessionRefusal,
  subscribeGuestSessionChanges,
} from "./lib/guest-session";
import { HomeTab } from "./components/HomeTab";
import { ServersTab } from "./components/ServersTab";
import { ProjectScopedToolsTab } from "./components/tools/ProjectScopedToolsTab";
import { ResourcesTab } from "./components/ResourcesTab";
import { PromptsTab } from "./components/PromptsTab";
import { SkillsTab } from "./components/SkillsTab";
import { LearningTab } from "./components/LearningTab";
import { TaskAccountsTab } from "./components/TaskAccountsTab";
import { EventsTab } from "./components/EventsTab";
import { ActiveHostCapsResolverScope } from "./contexts/active-host-client-capabilities-context";
import type { EvalChatHandoff } from "./lib/eval-chat-handoff";
import { EvaluateTab } from "./components/EvaluateTab";
import { UserTestingTab } from "./components/UserTestingTab";
import { SwarmsTab } from "./components/swarms/SwarmsTab";
import { EmptyState } from "./components/ui/empty-state";
import {
  canManageAsOwnerOrAdmin,
  canViewSwarms,
  PROJECT_CLIENTS_ADMIN_ONLY_MESSAGE,
  shouldQueryProjectId,
  useCanManageProjectClients,
  useProjectQueries,
  useViewerProjectRole,
} from "./hooks/useProjects";
import { ProjectEnvironmentsRoute } from "./components/project-environments/ProjectEnvironmentsRoute";
import { SessionsPanel } from "./components/sessions/SessionsPanel";
import { ClimbsRoute } from "./components/climbs/ClimbsRoute";
import { ReportsRoute } from "./components/reports/ReportsRoute";
import { SettingsTab } from "./components/SettingsTab";
import { ApiKeysRoute } from "./components/settings/ApiKeysRoute";
import { GithubChecksRoute } from "./components/settings/GithubChecksRoute";
import { GithubInstallCallbackRoute } from "./components/settings/GithubInstallCallbackRoute";
import { IntegrationsRoute } from "./components/settings/IntegrationsRoute";
import { ProjectSettingsTab } from "./components/ProjectSettingsTab";
import { ProjectClientConfigSync } from "./components/client-config/ProjectClientConfigSync";
import { ActiveHostServerReconciler } from "./components/ActiveHostServerReconciler";
import { TracingTab } from "./components/TracingTab";
import { WebmcpInspectorTab } from "./components/webmcp-inspector/WebmcpInspectorTab";
import { OAuthFlowTab } from "./components/OAuthFlowTab";
import { createConformanceConnector } from "./components/conformance/connect-conformance-server";
import { ConformanceTab } from "./components/conformance/ConformanceTab";
import { conformanceRunOriginState } from "./components/conformance/conformance-run-origin";
import { ServerDetailModal } from "./components/connection/ServerDetailModal";
import {
  ConformanceHistory,
  ConformanceRunDetailPage,
  ConformanceSharedPage,
} from "./components/conformance/ConformanceHistory";
import { EvalRunSharedPage } from "./components/evals/EvalRunSharedPage";
import { HostCompatPage } from "./components/compat/HostCompatPage";
import { XAAFlowTab } from "./components/xaa/XAAFlowTab";
import { ErrorBoundary } from "./components/ui/error-boundary";
import { PlaygroundTab } from "./components/playground/PlaygroundTab";
import { PLAYGROUND_FIRST_RUN_PROMPT } from "./components/ui-playground/hooks/use-playground-state";
import {
  EXCALIDRAW_SERVER_CONFIG,
  EXCALIDRAW_SERVER_NAME,
} from "./lib/excalidraw-quick-connect";
import {
  isFirstRunServerChoiceEligible,
  markFirstRunPlaygroundPromptConsumed,
  markFirstRunPlaygroundPromptPending,
  markFirstRunServerChoiceCompleted,
  markFirstRunServerChoiceConnected,
  markFirstRunServerChoiceDismissed,
  markFirstRunServerChoiceStarted,
  markFirstRunServerChoiceWelcomeShown,
  readFirstRunServerChoiceState,
} from "./lib/onboarding-state";
import {
  FirstRunOnboardingOverlay,
  type FirstRunConnectionState,
  type FirstRunServerDraft,
} from "./components/onboarding/FirstRunOnboardingOverlay";
import type { ServerFormData } from "@/shared/types.js";
import {
  validateBearerTargetUrl,
  validateServerFormData,
} from "@/lib/server-form-validation";
import { parseCommandInput } from "@/lib/command-input";
import { listTools } from "@/lib/apis/mcp-tools-api";
import { ProfileTab } from "./components/ProfileTab";
import { BillingUpsellGate } from "./components/billing/BillingUpsellGate";
import { buildUpgradeHref } from "./components/billing/upgrade/upgrade-params";
import { openUpgradePage } from "./components/billing/upgrade/open-upgrade-page";
import { OrganizationsTab } from "./components/OrganizationsTab";
import { SupportTab } from "./components/SupportTab";
import { RegistryTab } from "./components/RegistryTab";
import { HostsTab } from "./components/HostsTab";
import { HostConfigCompareView } from "./components/hosts/comparison/HostConfigCompareView";
import { CaniuseCapabilityPage } from "./components/hosts/comparison/CaniuseCapabilityPage";
import { HostSectionTabs } from "./components/hosts/HostSectionTabs";
import { ConnectViewHeader } from "./components/hosts/ConnectViewHeader";
import { ComputerTabView } from "./components/computer/ComputerTabView";
import { useComputersEnabledState } from "./hooks/useComputersEnabled";
import { useWebmcpInspectorEnabledState } from "./hooks/useWebmcpInspectorEnabled";
import { useSkillsEnabledState } from "./hooks/useSkillsEnabled";
import { motion } from "framer-motion";
import { SNAPPY_RAIL } from "./components/hosts/transition-tokens";
import OAuthDebugCallback from "./components/oauth/OAuthDebugCallback";
import OAuthDesktopReturnNotice from "./components/oauth/OAuthDesktopReturnNotice";
import { MCPSidebar } from "./components/mcp-sidebar";
import {
  SidebarInset,
  SidebarProvider,
  useSidebar,
} from "./components/ui/sidebar";
import { SidebarAutoCollapse } from "./components/sidebar/sidebar-auto-collapse";
import { AgentSidePanelMount } from "./components/mcpjam-agent/AgentSidePanelMount";
import { AppChromePanel } from "@/components/app-chrome-panel";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { useAppState, type ServerWithName } from "./hooks/use-app-state";
import { useActorKey } from "./hooks/use-actor-key";
import { useIsMemberActor } from "./hooks/use-is-member-actor";
import { EvalsAuthoring } from "./components/evaluate/authoring/evals-authoring";
import { FeedbackReporterProvider } from "./components/support/FeedbackReporterContext";
import {
  PreferencesStoreProvider,
  usePreferencesStore,
} from "./stores/preferences/preferences-provider";
import { Toaster } from "@mcpjam/design-system/sonner";
import { useElectronOAuth } from "./hooks/useElectronOAuth";
import {
  useHiddenHeaderServers,
  type HeaderSurface,
} from "./hooks/useHiddenHeaderServers";
import { hasDebuggerHeaderServers } from "./lib/debugger-header-servers";
import { usePostHog } from "posthog-js/react";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { usePostHogIdentify } from "./hooks/usePostHogIdentify";
import { useFirstRunOnboardingExperiment } from "./hooks/use-first-run-onboarding-experiment";
import { useSessionRecordingPathGuard } from "./hooks/useSessionRecordingPathGuard";
import { useSessionPrivacy } from "./hooks/useSessionPrivacy";
import {
  telemetryMembershipKey,
  useTelemetryPrivacyContext,
} from "./hooks/useTelemetryPrivacyContext";
import { usePostHogRelayAuth } from "./hooks/usePostHogRelayAuth";
import {
  recordingSurface,
  rememberReplayOff,
  replayOffRemembered,
  resolveSessionPrivacy,
} from "./lib/session-privacy";
import {
  resetTelemetryIdentity,
  setTelemetryActor,
  setTelemetryCaptureContextAndContent,
  setTelemetryIdentity,
} from "./lib/telemetry-context";
import { usePostHogOrgContext } from "./hooks/usePostHogOrgContext";
import { setBillingErrorContext } from "./lib/billing-error-telemetry";
import { PostHogThemeContext } from "./hooks/usePostHogThemeContext";
import { DarkDefaultNudge } from "./components/DarkDefaultNudge";
import { useSentryOrgContext } from "./hooks/useSentryOrgContext";
import { useDbUserBootstrapStatus } from "./contexts/db-user-ready-context";
import { AppStateProvider } from "./state/app-state-context";
import { ServerActionsProvider } from "./state/server-actions-context";
import { usePreviewedHostId } from "./hooks/use-previewed-client-id";
import { useOrganizationQueries } from "./hooks/useOrganizations";
import { useOrganizationBilling } from "./hooks/useOrganizationBilling";
import type { BillingFeatureName } from "./hooks/useOrganizationBilling";

// Import global styles
import "./index.css";
import { track } from "./lib/analytics";
import { useAppLaunchedEvent } from "./lib/launch-tracking";
import {
  trackFirstRunConnectionCancelled,
  trackFirstRunConnectionFailed,
  trackFirstRunConnectionStarted,
  trackFirstRunConnectionSucceeded,
  trackFirstRunPlaygroundOpened,
  trackFirstRunServerSelected,
  type FirstRunAuthentication,
  type FirstRunCancelStage,
  type FirstRunConnectionAnalyticsContext,
  type FirstRunServerKind as FirstRunAnalyticsServerKind,
} from "./lib/first-run-onboarding-analytics";
import {
  getInitialThemeMode,
  updateThemeMode,
  getInitialThemePreset,
  updateThemePreset,
} from "./lib/theme-utils";
import LoadingScreen from "./components/LoadingScreen";
import { StartupScreen } from "./components/startup/StartupScreen";
import { OccupationGate } from "./components/signup/OccupationGate";
import { Header } from "./components/Header";
import { useChecklistChromeStore } from "./components/home/checklist/checklist-chrome-store";
import { ThemePreset } from "./types/preferences/theme";
import type {
  ActiveServerSelectorProps,
  PlaygroundServerSelectorProps,
} from "./components/ActiveServerSelector";
import { useProjectServers } from "./hooks/useViews";
import { useConformanceServerData } from "./hooks/use-conformance-server-data";
import { HostedShellGate } from "./components/hosted/HostedShellGate";
import { resolveHostedShellGateState } from "./components/hosted/hosted-shell-gate-state";
import {
  ScenarioChatPage,
  getScenarioPathTokenFromLocation,
} from "./components/hosted/ScenarioChatPage";
import { useApiContext } from "./hooks/hosted/use-hosted-api-context";
import { useHostedClientCapabilities } from "./hooks/hosted/use-hosted-client-capabilities";
import { useLocalStateMigration } from "./hooks/use-local-state-migration";
import { AppReadyProvider } from "./hooks/use-app-ready";
import { useInspectorCommandBus } from "./hooks/use-inspector-command-bus";
import {
  driveChatScopeStepUp,
  resolveScopeStepUpServer,
} from "./lib/scope-step-up";
import { cancelPendingChatScopeStepUpForCallback } from "./lib/scope-step-up-pending";
import { authorizationFlowDigest } from "./lib/oauth/flow-digest";
import { HOSTED_MODE } from "./lib/config";
import {
  createInspectorCommandClientError,
  registerInspectorCommandHandler,
} from "./lib/inspector-command-handlers";
import { resolveUiNavigationTarget } from "./lib/webmcp/ui-actions";
import { useRegisterUiTools } from "./lib/webmcp/use-register-ui-tools";
import { usePublishNativeUiTools } from "./lib/webmcp/use-publish-native-ui-tools";
import { waitForUiCommit } from "./lib/wait-for-ui-commit";
import { subscribeToOAuthDebuggerRequests } from "./lib/oauth/oauth-debugger-navigation";
import { buildPlansEntryPath } from "./lib/billing-entry-point";
import {
  clearBillingSignInReturnPath,
  clearCheckoutIntentFromUrl,
  clearPersistedCheckoutIntent,
  hasInvalidCheckoutIntervalParam,
  hasInvalidCheckoutQueryParams,
  isBillingEntryPathname,
  persistCheckoutIntent,
  type CheckoutIntent,
  readBillingSignInReturnPath,
  readCheckoutIntentFromSearch,
  readPersistedCheckoutIntent,
  resolveCheckoutOrganizationId,
  type CheckoutIntentWithOrganization,
  writeBillingSignInReturnPath,
} from "./lib/billing-deep-link";
import {
  hasProjectDeepLinkParam,
  readProjectDeepLinkParam,
} from "./lib/project-deep-link";
import {
  buildProjectPath,
  isProjectIdShape,
  readProjectPathSegment,
  stripProjectFromPath,
} from "./lib/project-route";
import { useProjectRouteCoordinator } from "./hooks/use-project-route-coordinator";
import { useProjectClientConfigSyncPending } from "./hooks/use-project-client-config-sync-pending";
import { type ProjectSignInReturnRecoveryIntent } from "./lib/project-route-recovery";
import {
  captureAppSignInReturnPath,
  isAccessRequestPathname,
  readAppSignInReturnPath,
  writeAppSignInReturnPath,
} from "./lib/app-signin-return-path";
import { isHostedTabBlocked } from "./lib/hosted-tab-policy";
import type { OAuthTrace } from "./lib/oauth/oauth-trace";
import {
  formatBillingFeatureName,
  formatPlanName,
  getPremiumnessGateForTab,
  getRequiredBillingFeatureForTab,
  getUpgradePlanForDeniedGate,
  isBillingEnforcementActive,
  isGateAccessDenied,
  isPremiumnessGateDeniedForShell,
} from "./lib/billing-entitlements";
import { BILLING_GATES, resolveBillingGateState } from "./lib/billing-gates";
import { getNewlyConnectedServers } from "./lib/connected-server-auto-open";
import {
  clearHostedOAuthPendingState,
  getHostedOAuthCallbackContext,
  resolveHostedOAuthReturnPath,
} from "./lib/hosted-oauth-callback";
import {
  consumeOAuthCallbackParams,
  readOAuthCallbackAttempt,
  readOAuthCallbackParams,
} from "./lib/oauth-callback-inbox";
import {
  FIRST_RUN_OAUTH_CANCELLED_EVENT,
  getFirstRunOAuthReturnServerName,
} from "./lib/first-run-oauth-return";
import {
  readScenarioSession,
  readScenarioSignInReturnPath,
} from "./lib/scenario-session";
import {
  OAUTH_AUTHORIZATION_CANCELLED_MESSAGE,
  sanitizeHostedOAuthErrorMessage,
  clearHostedOAuthResumeMarker,
  writeHostedOAuthResumeMarker,
} from "./lib/hosted-oauth-resume";
import {
  completeHostedOAuthCallback,
  handleOAuthCallback,
  OAUTH_PENDING_STORAGE_KEY,
} from "./lib/oauth/mcp-oauth";
import {
  buildElectronMcpCallbackUrl,
  resolveEffectiveWireProtocolVersion,
} from "./hooks/use-server-state";
import { disconnectAllRuntimeServers } from "./state/mcp-api";
import {
  isKnownProtocolVersion,
  readTasksPolicy,
  readXaaEnterprisePolicy,
  taskModeForSurface,
  type McpProtocolVersion,
} from "@mcpjam/sdk/browser";
import {
  cloneHostTemplateInput,
  gateMcpToolResultImageRenderingByModelVisibility,
} from "./lib/client-config-v2";
import { useOrgBoundTemplateSeed } from "@/hooks/use-org-bound-template-seed";
import { withModelChoiceNotice } from "@/lib/org-bound-template-seed";
import type { ProjectServerConfigDto } from "./lib/project-server-config";
import {
  shouldQueryHostId,
  useHostList,
  useHostMutations,
} from "@/hooks/useClients";
import { GuestFeaturePreview } from "@/components/guest-preview/GatedFeaturePreview";
import { GuestPreviewCta } from "@/components/guest-preview/GuestPreviewCta";
import type { GatedFeatureId } from "@/components/guest-preview/feature-highlights";
import { useUnifiedSessionsEnabledState } from "@/hooks/useUnifiedSessionsEnabled";
import { useEventsEnabledState } from "@/hooks/useEventsEnabled";
import { LegacyEvalRedirect } from "./components/routing/legacy-eval-redirect";
import {
  HOST_TEMPLATES,
  seedFromHostTemplate,
  type HostTemplateId,
} from "@mcpjam/sdk/host-config/templates";
import { useClaudeCodeHostEnabledState } from "./hooks/useClaudeCodeHostEnabled";
import { useCodexHostEnabledState } from "./hooks/useCodexHostEnabled";
import { useCopilotCliEnabled } from "@/hooks/useCopilotCliEnabled";
import { useCursorHostEnabledState } from "./hooks/useCursorHostEnabled";
import { useOpenCodeHostEnabledState } from "./hooks/useOpenCodeHostEnabled";
import { useWebClientsEnabledState } from "./hooks/useWebClientsEnabled";
import { hostFeatureFlagState } from "@/lib/host-compat/feature-visibility";
import {
  HOST_VERIFY_TAB_PARAM,
  HOST_VERIFY_TEMPLATE_PARAM,
  hostFocusTabToVerifyParam,
  parseHostVerifyTabParam,
} from "./components/hosts/host-verify-deep-link";
import type { HostFocusTabId } from "./components/hosts/redesigned/types";
import {
  buildConformanceRunPath,
  buildHostsPath,
  buildOrganizationSwitchTarget,
  buildProjectSettingsTarget,
  buildProjectSwitchTarget,
  isDebugOAuthCallbackPath,
  navigationTargetToPath,
  navigateApp,
  pathnameToActiveTab,
  routePaths,
  scopeNavigationTarget,
  useCurrentLocationParts,
  useCurrentSearchParam,
  useActiveTab,
  useAppNavigate,
  useCurrentOrgRoute,
} from "./lib/app-navigation";
import { EventReturnSession } from "./components/playground/events/event-return";
import { lastEventsServer } from "./components/events/use-events-selection";
import { ScopedNavigate } from "./components/routing/scoped-navigate";
import { HostedBrowserScopeProvider } from "./hooks/useHostedBrowserAvailability";
import {
  AppRouteReactContext,
  useAppRouteContext,
  type AppRouteContext,
} from "./lib/app-route-context";
import {
  Navigate,
  Outlet,
  UNSAFE_LocationContext,
  useParams,
} from "react-router";
import { ingestOAuthTraceLogs } from "./stores/traffic-log-store";
import { clearGuestSession, getGuestBearerToken } from "./lib/guest-session";
import { resetTokenCache } from "./lib/apis/web/context";
import { publishSelectedServerNames } from "./lib/webmcp/ui-context-source";
import type {
  ConnectServerInspectorCommand,
  DisconnectServerInspectorCommand,
  NavigateInspectorCommand,
  OpenPlaygroundInspectorCommand,
  RemoveServerInspectorCommand,
  SelectServerInspectorCommand,
  SnapshotAppInspectorCommand,
} from "@/shared/inspector-command.js";
import {
  getAppSurfaceByNavSegment,
  isAppSurfaceId,
} from "@/shared/app-surfaces";
import { sanitizeTraceErrorMessage } from "./lib/oauth/trace-redaction";
import { redactStackLikeText } from "./lib/error-technical-details";
import { waitForUiToolNames } from "./lib/webmcp/ui-tools-readiness";
import { listSurfaceGroupToolNames } from "./lib/webmcp/groups";
import {
  readAllSurfaceSnapshots,
  readSurfaceSnapshot,
} from "@/lib/webmcp/surface-snapshot-registry";

const OCCUPATION_GATE_ROLLOUT_MS = Date.parse("2026-04-29T00:00:00.000Z");
// Accounts created on/after this ship date are treated as "new" for the
// first-run Playground redirect. Older accounts (created before the cutoff)
// are never redirected, regardless of their onboarding flag, so returning
// users always keep the Home landing.
const FIRST_RUN_PLAYGROUND_ROLLOUT_MS = Date.parse("2026-06-16T00:00:00.000Z");
const AUTH_EXIT_RUNTIME_CLEANUP_TIMEOUT_MS = 2_500;

function firstRunAuthentication(source: {
  authMethod?: unknown;
  useOAuth?: boolean;
}): FirstRunAuthentication | undefined {
  const { authMethod } = source;
  if (
    authMethod === "auto" ||
    authMethod === "oauth" ||
    authMethod === "none"
  ) {
    return authMethod;
  }
  return source.useOAuth === false ? "none" : undefined;
}

function firstRunAnalyticsContextFromDraft(
  serverKind: FirstRunAnalyticsServerKind,
  draft: Pick<ServerFormData, "type" | "authMethod" | "useOAuth">,
): FirstRunConnectionAnalyticsContext {
  const authentication = firstRunAuthentication(draft);
  return {
    serverKind,
    transport: draft.type,
    ...(authentication ? { authentication } : {}),
  };
}

function firstRunAnalyticsContextFromServer(
  serverKind: FirstRunAnalyticsServerKind,
  server: ServerWithName | undefined,
): FirstRunConnectionAnalyticsContext {
  if (serverKind === "demo") {
    return { serverKind, transport: "http", authentication: "none" };
  }
  if (!server) return { serverKind };

  const authentication = firstRunAuthentication(server);
  return {
    serverKind,
    transport: server.config.command ? "stdio" : "http",
    ...(authentication ? { authentication } : {}),
  };
}

function mergeFirstRunAnalyticsContext(
  current: FirstRunConnectionAnalyticsContext | null,
  fallback: FirstRunConnectionAnalyticsContext,
): FirstRunConnectionAnalyticsContext {
  return { ...fallback, ...current };
}

function getHostedOAuthCallbackErrorMessage(): string {
  // The inbox, not the address bar: see `lib/oauth-callback-inbox.ts`.
  const params = readOAuthCallbackParams() ?? new URLSearchParams();
  const error = params.get("error");
  const description = params.get("error_description");

  if (error === "access_denied" && !description) {
    return OAUTH_AUTHORIZATION_CANCELLED_MESSAGE;
  }

  return sanitizeHostedOAuthErrorMessage(
    description || error,
    "Authorization could not be completed. Try again.",
  );
}

function clearHostedCallbackRetryState() {
  clearHostedOAuthPendingState();
  clearHostedOAuthResumeMarker();
  clearGuestSession();
  localStorage.removeItem(OAUTH_PENDING_STORAGE_KEY);
  localStorage.removeItem("mcp-oauth-return-hash");

  for (const storage of [window.localStorage, window.sessionStorage]) {
    const workosKeys: string[] = [];

    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key && /workos/i.test(key)) {
        workosKeys.push(key);
      }
    }

    for (const key of workosKeys) {
      storage.removeItem(key);
    }
  }
}

function redactOAuthDebuggerError(error: Error | null) {
  return {
    name: sanitizeTraceErrorMessage(error?.name ?? "Error"),
    message: sanitizeTraceErrorMessage(error?.message ?? "Unknown error"),
    stack: redactStackLikeText(error?.stack),
  };
}

function formatOAuthDebuggerErrorDetails(error: Error | null): string {
  const sanitized = redactOAuthDebuggerError(error);
  return [
    "OAuth Debugger error",
    `Name: ${sanitized.name}`,
    `Message: ${sanitized.message}`,
    sanitized.stack ? `Stack:\n${sanitized.stack}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function BillingHandoffLoading({ overlay = false }: { overlay?: boolean }) {
  return (
    <div
      className={
        overlay
          ? "fixed inset-0 z-[100] flex items-center justify-center bg-background"
          : "min-h-screen bg-background flex items-center justify-center"
      }
      data-testid={
        overlay ? "billing-handoff-overlay" : "billing-handoff-loading"
      }
    >
      <div className="text-center">
        <Loader2 className="mx-auto size-12 animate-spin text-muted-foreground" />
        <p className="mt-4 text-muted-foreground">Preparing checkout...</p>
      </div>
    </div>
  );
}

const GUEST_ROW_RELOAD_KEY = "mcpjam:guest-row-reload";

function UserSetupError() {
  return (
    <div
      className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center"
      data-testid="user-setup-error"
    >
      <div className="max-w-md space-y-2">
        <h1 className="text-xl font-semibold">Could not finish setup</h1>
        <p className="text-sm text-muted-foreground">
          We could not create your MCPJam user record. Refresh and try again.
        </p>
      </div>
      <button
        type="button"
        className="rounded bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
        onClick={() => window.location.reload()}
      >
        Refresh
      </button>
    </div>
  );
}

function resolveDeletedOrganizationFallbackId(
  organizations: ReadonlyArray<{ _id: string; myRole?: string }>,
): string | undefined {
  const firstOwnedOrganization = organizations.find(
    (organization) => organization.myRole === "owner",
  );
  return firstOwnedOrganization?._id ?? organizations[0]?._id;
}

function getInitialPendingCheckoutIntent(): CheckoutIntent | null {
  if (typeof window === "undefined") {
    return null;
  }

  if (isBillingEntryPathname(window.location.pathname)) {
    const search = window.location.search;
    const invalid =
      hasInvalidCheckoutQueryParams(search) ||
      hasInvalidCheckoutIntervalParam(search);
    if (invalid) {
      return null;
    }

    const fromUrl = readCheckoutIntentFromSearch(search);
    if (fromUrl) {
      return fromUrl;
    }
  }

  return readPersistedCheckoutIntent();
}

type AppChromeSidebarProps = ComponentProps<typeof MCPSidebar> & {
  hidden: boolean;
};

function AppChromeSidebar({ hidden, ...props }: AppChromeSidebarProps) {
  if (hidden) {
    return null;
  }

  return <MCPSidebar {...props} />;
}

type AppChromeHeaderProps = ComponentProps<typeof Header> & {
  hidden: boolean;
  settings?: boolean;
};

function AppChromeHeader({ hidden, settings, ...props }: AppChromeHeaderProps) {
  const { isMobile } = useSidebar();
  if (settings || (hidden && !isMobile)) {
    return null;
  }

  return <Header {...props} />;
}

import { ScoreRunnerPage } from "@/components/score/ScoreRunnerPage";
import { ScoreResultsPage } from "@/components/score/ScoreResultsPage";
import { BenchRunnerPage } from "@/components/score/BenchRunnerPage";
import { BenchResultsPage } from "@/components/score/BenchResultsPage";

/**
 * The no-router render path.
 *
 * REACHABLE — it is what renders when the app runs without React Router
 * (App.tsx mounts it twice). It is easy to assume otherwise because the router
 * table in `router.tsx` looks like the only route map, which is exactly why the
 * two had drifted: the router handles the legacy `chat` and `client-config`
 * aliases and this switch did not, so those two tab ids fell through to
 * `default` and rendered Servers.
 *
 * `client-config` happened to be harmless (Servers IS its redirect target);
 * `chat` was not — it rendered Servers while the sidebar showed Playground.
 * Both are explicit arms now, pointing at the same destinations `router.tsx`
 * uses. When you add a route there, add it here.
 */
/** Drop trailing slashes so `/settings/` dispatches like `/settings`. */
function normalizePathname(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

function NoRouterRouteBody({ activeTab }: { activeTab: string }) {
  const pathname = normalizePathname(useCurrentPathname());
  switch (activeTab) {
    // Legacy aliases, mirroring router.tsx's ChatAliasRoute /
    // ServersRedirectRoute. A navigate-away effect also fires for these; the
    // arm is what they render in the meantime, so it must match where they
    // are going.
    case "chat":
      return <PlaygroundRoute />;
    case "client-config":
      return <ServersRoute />;
    case "registry":
      return <RegistryRoute />;
    case "tools":
      return <ToolsRoute />;
    case "resources":
      return <ResourcesRoute />;
    case "prompts":
      return <PromptsRoute />;
    case "tasks":
      return <TasksRoute />;
    case "events":
      return <EventsRoute />;
    case "triggers":
      return <EventTriggersRoute />;
    case "skills":
      return <SkillsRoute />;
    case "learning":
      return <LearningRoute />;
    case "conformance":
      if (pathname.startsWith(`${routePaths.conformanceShared}/`)) {
        return <ConformanceSharedRoute />;
      }
      return <ConformanceRoute />;
    case "compatibility":
      return <CompatibilityRoute />;
    case "oauth-flow":
      return <OAuthFlowRoute />;
    case "xaa-flow":
      return <XAAFlowRoute />;
    case "tracing":
      return <TracingRoute />;
    case "webmcp":
      return <WebmcpInspectorRoute />;
    case "clients":
      return <HostsRoute />;
    case "host-compare":
      return <HostCompareRoute />;
    case "computer":
      return <ComputerRoute />;
    case "scenarios":
      return <ScenariosRoute />;
    case "swarms":
      return <SwarmsRoute />;
    case "environments":
      return <EnvironmentsRoute />;
    case "sessions":
      return <SessionsRoute />;
    case "climbs":
      return <ClimbsRoute />;
    case "reports":
      return <ReportsRoute />;
    case "playground":
      return <PlaygroundRoute />;
    case "support":
      return <SupportRoute />;
    case "settings":
      if (pathname === "/settings/api-keys") return <ApiKeysSettingsRoute />;
      if (pathname === "/settings/integrations/github/callback")
        return <GithubInstallCallbackSettingsRoute />;
      if (pathname === "/settings/integrations/github")
        return <GithubChecksSettingsRoute />;
      if (pathname === "/settings/integrations")
        return <IntegrationsSettingsRoute />;
      return <SettingsRoute />;
    case "profile":
      return <ProfileRoute />;
    case "project-settings":
      return <ProjectSettingsRoute />;
    case "organizations":
      return <OrganizationsRoute />;
    case "evals":
      return <LegacyEvalRedirect />;
    case "evaluate":
      return <EvaluateRoute />;
    case "home":
      return <HomeRoute />;
    case "servers":
    default:
      return <ServersRoute />;
  }
}

function ActiveBillingUpsellGate() {
  const {
    activeTabBillingFeature,
    shellBillingStatus,
    upgradePlanForActiveTab,
    billingOrganizationId,
    navigateToTarget,
  } = useAppRouteContext();

  return (
    <BillingUpsellGate
      organizationId={billingOrganizationId}
      feature={activeTabBillingFeature}
      currentPlan={
        shellBillingStatus?.effectivePlan ?? shellBillingStatus?.plan ?? "free"
      }
      upgradePlan={upgradePlanForActiveTab}
      canManageBilling={shellBillingStatus?.canManageBilling ?? false}
      onNavigateToBilling={() => {
        if (!billingOrganizationId) return;
        if (
          upgradePlanForActiveTab !== "pro" &&
          upgradePlanForActiveTab !== "team"
        ) {
          navigateToTarget(`organizations/${billingOrganizationId}/billing`);
          return;
        }
        openUpgradePage(
          buildUpgradeHref({
            tier: upgradePlanForActiveTab,
            source: "upsell_gate",
            organizationId: billingOrganizationId,
            returnTo: window.location.pathname,
          }),
        );
      }}
    />
  );
}

export function ServersRoute() {
  const { convexProjectId, isAuthenticated, handleReconnect } =
    useAppRouteContext();
  const [previewedHostId] = usePreviewedHostId(convexProjectId);
  const navigate = useAppNavigate();
  // `/servers/:serverId` and `/servers/plugins/:pluginId` — the exact
  // permalink targets on Connect. Both render THIS screen (see `router.tsx`),
  // so the param is the whole difference, and it is threaded down rather than
  // read inside `ServersTab` so the local-mode and unauthenticated branches
  // below keep passing it too.
  const routeParams = useParams<{ serverId?: string; pluginId?: string }>();

  // From /servers, "select a host" means navigate to /hosts/:id. State sync
  // happens in HostsRoute via the URL → hostsTabSelectedHostId effect, so
  // here we only need to drive the URL.
  const handleSelectHost = useCallback(
    (next: string | null) => {
      navigate(next ? buildHostsPath(next) : routePaths.servers);
    },
    [navigate],
  );

  // Local mode: the Connect switcher is the only path to Skills, so it must
  // render regardless of auth/guest/project state. HostsTab (which owns the
  // header when a cloud project exists) bails to a bare view without a
  // projectId, so wrap ServersTabBody ourselves in both degraded states.
  if (!HOSTED_MODE && (!isAuthenticated || !convexProjectId)) {
    return (
      <motion.div
        key="servers-local"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SNAPPY_RAIL}
        className="flex h-full min-h-0 flex-col"
      >
        <ConnectViewHeader
          value="servers"
          previewedHostId={previewedHostId}
          onChange={(next) => {
            if (next === "servers") {
              navigate(routePaths.servers);
            } else if (next === "host" && previewedHostId) {
              navigate(buildHostsPath(previewedHostId));
            } else if (next === "computer") {
              navigate(routePaths.computer);
            } else if (next === "skills") {
              navigate(routePaths.skills);
            }
          }}
        />
        <div className="min-h-0 flex-1">
          <ServersTabBody
            routeServerId={routeParams.serverId ?? null}
            routePluginId={routeParams.pluginId ?? null}
          />
        </div>
      </motion.div>
    );
  }

  if (!isAuthenticated) {
    return (
      <ServersTabBody
        routeServerId={routeParams.serverId ?? null}
        routePluginId={routeParams.pluginId ?? null}
      />
    );
  }

  return (
    <HostsTab
      projectId={convexProjectId}
      isAuthenticated={isAuthenticated}
      selectedHostId={null}
      onSelectHost={handleSelectHost}
      onReconnect={handleReconnect}
      serversTabElement={
        <ServersTabBody
          routeServerId={routeParams.serverId ?? null}
          routePluginId={routeParams.pluginId ?? null}
        />
      }
    />
  );
}

function ServersTabBody({
  routeServerId = null,
  routePluginId = null,
}: {
  routeServerId?: string | null;
  routePluginId?: string | null;
} = {}) {
  const {
    projectServers,
    handleConnect,
    handleDisconnect,
    handleReconnect,
    handleUpdate,
    handleRemoveServer,
    saveServerConfigWithoutConnecting,
    projects,
    activeProjectId,
    activeProjectBillingOrganizationId,
    pendingDashboardOAuth,
    isBillingContextPending,
    isAuthLoading,
    isLoadingRemoteProjects,
    areServersHydrated,
    isWorkOsLoading,
    handleProjectShared,
    handleLeaveProject,
    registryEnabled,
    suspendRouteAutoConnect,
    handleNavigate,
  } = useAppRouteContext();

  return (
    <ServersTab
      projectServers={projectServers}
      onConnect={handleConnect}
      onDisconnect={handleDisconnect}
      onReconnect={handleReconnect}
      onUpdate={handleUpdate}
      onRemove={handleRemoveServer}
      onSaveServerConfig={saveServerConfigWithoutConnecting}
      projects={projects}
      activeProjectId={activeProjectId}
      organizationId={activeProjectBillingOrganizationId}
      pendingDashboardOAuth={pendingDashboardOAuth}
      isBillingContextPending={isBillingContextPending}
      isAuthHydrating={isWorkOsLoading || isAuthLoading}
      isLoadingProjects={isLoadingRemoteProjects}
      areServersHydrated={areServersHydrated}
      onProjectShared={handleProjectShared}
      onLeaveProject={() => handleLeaveProject(activeProjectId)}
      routeServerId={routeServerId}
      routePluginId={routePluginId}
      isRegistryEnabled={registryEnabled === true}
      onNavigateToRegistry={
        registryEnabled === true ? () => handleNavigate("registry") : undefined
      }
      suspendAutoConnect={suspendRouteAutoConnect}
    />
  );
}

export function HostsRoute() {
  const {
    convexProjectId,
    hostsTabSelectedHostId,
    isAuthenticated,
    setHostsTabSelectedHostId,
    handleReconnect,
  } = useAppRouteContext();
  const [previewedHostId, setPreviewedHostId] =
    usePreviewedHostId(convexProjectId);
  const params = useParams<{ hostId?: string }>();
  const navigate = useAppNavigate();
  // The pathname fallback (no-Router renders) reads the LOGICAL path: under
  // the router the live one is `/p/<projectId>/hosts/<id>`, and matching that
  // against `/hosts/` would drop the deep-linked host.
  const fallbackHostPathname =
    typeof window === "undefined"
      ? ""
      : stripProjectFromPath(window.location.pathname);
  const routeHostId =
    params.hostId ??
    (fallbackHostPathname.startsWith(`${routePaths.hosts}/`)
      ? fallbackHostPathname.slice(`${routePaths.hosts}/`.length).split("/")[0]
      : null);
  const urlHostId = useMemo(() => {
    if (!routeHostId) return null;
    let decoded = routeHostId;
    try {
      decoded = decodeURIComponent(routeHostId);
    } catch {
      // Malformed escape: fall through with the raw segment.
    }
    // Trimmed HERE so one canonical id reaches every consumer. `useHost` trims
    // before querying, so a padded `/hosts/%20<id>%20` would otherwise resolve
    // the host while the synced and PERSISTED value kept its whitespace — and
    // `HostsTab` reconciles both against the host list, so it would bounce the
    // user to the list and clear the project's previewed host.
    const trimmed = decoded.trim();
    return trimmed.length > 0 ? trimmed : null;
  }, [routeHostId]);
  // Only a Convex document id may be opened, synced, or persisted. Typed and
  // shared links put clients-catalog slugs here too (`/hosts/chatgpt`, whose
  // supported deep link is `/hosts?template=chatgpt`), and such a value can
  // never resolve to a host. `useHost` skips it; what this adds is keeping it
  // out of the project's PERSISTED previewed host, where it would outlive the
  // URL and reopen a dead id on every later visit to `/hosts`.
  //
  // This gate is SHAPE only, so it settles with no host list at all — which is
  // what separates it from the liveness gate below. A slug never resolves for
  // any project, so it is rejected on the first render rather than waiting out
  // a query that would fail argument validation anyway.
  const idShapedHostId =
    urlHostId && shouldQueryHostId(urlHostId) ? urlHostId : null;

  useEffect(() => {
    // Keyed off the raw segment, so `/hosts/%20` (nothing left after trimming)
    // is cleaned up too rather than sitting on a URL that opens nothing.
    // No toast: a slug was never a client of theirs, so "no longer exists"
    // (what a dead permalink says below) would be telling them the wrong story.
    if (routeHostId && !idShapedHostId) {
      navigate(routePaths.hosts, { replace: true });
    }
  }, [routeHostId, idShapedHostId, navigate]);

  const { hosts: routeHosts, isLoading: isRouteHostListLoading } = useHostList({
    isAuthenticated,
    projectId: convexProjectId,
  });

  // Where the URL's id stands against the project's client list. Client URLs
  // are permalinks, so bookmarks and history outlive the client itself, and
  // `dead` — deleted, or a link from a project this session isn't in — is
  // reachable from ordinary navigation.
  //
  // `pending` is a real state, not a rounding of `dead`: the list is empty for
  // a beat on every cold start (and `useHostList` also reports loading while
  // signed out, or while `convexProjectId` is still a placeholder, because it
  // skips the query in both cases). Calling an id dead in that window would
  // break every working deep link.
  //
  // Reads `idShapedHostId`, not the raw URL id: a non-id has already been sent
  // to `/hosts` by the shape gate above, and routing it through here too would
  // stall it in `pending` on a cold start and then fire the dead-permalink
  // toast at someone who never had that client.
  const urlHostState: "none" | "pending" | "live" | "dead" =
    idShapedHostId === null
      ? "none"
      : isRouteHostListLoading
        ? "pending"
        : routeHosts.some((h) => h.hostId === idShapedHostId)
          ? "live"
          : "dead";

  // The id the canvas may open. A dead id resolves to null HERE, before it
  // reaches shared state, which is what keeps this route out of a fight with
  // `HostsTab`: that component reconciles selection and the previewed host
  // against the same list and clears anything missing, so a route that kept
  // re-syncing the dead id from the URL would have it cleared and re-set on
  // every pass. The corrective navigation below is a React Router transition,
  // and the resulting stream of higher-priority state updates starves it — the
  // canvas never lands on `/hosts`, the loop never ends, and it surfaces either
  // as a pegged CPU core or, when the updates chain synchronously, as "Maximum
  // update depth exceeded" (INSPECTOR-CLIENT-224).
  //
  // A `pending` id stays openable so a legitimate permalink opens its canvas
  // immediately rather than flashing the client list for the length of the
  // query. That optimism is safe because it never leaves memory — see the
  // persistence rule below.
  const openableHostId = urlHostState === "dead" ? null : idShapedHostId;

  // Only a CONFIRMED id is written to the project's previewed client, because
  // that store is on disk and outlives the URL that seeded it. Persisting a
  // `pending` id would file an unverified — possibly deleted — client as the
  // project's preview, and closing the tab mid-load would leave it there to be
  // reopened on the next visit.
  const persistableHostId = urlHostState === "live" ? idShapedHostId : null;

  // Bounce a dead permalink to bare `/hosts`, so the user lands on the client
  // list (or their previously previewed client) instead of on a canvas stuck
  // rendering skeletons for a client that isn't there.
  //
  // `replace`, so the dead URL leaves the history stack: a plain push would
  // leave Back pointing at it, and the bounce would repeat on every Back.
  // Keyed by id so it fires once per arrival rather than once per render —
  // and CLEARED whenever the route isn't sitting on a dead id, because this
  // component stays mounted across `/hosts` ↔ `/hosts/:hostId` (both paths
  // render it, so React reuses the instance and the ref survives). Without the
  // reset, returning to a dead id already bounced once this session would skip
  // both the redirect and the toast, stranding the user on the dead URL.
  const bouncedDeadHostIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (urlHostState !== "dead" || !idShapedHostId) {
      bouncedDeadHostIdRef.current = null;
      return;
    }
    if (bouncedDeadHostIdRef.current === idShapedHostId) return;
    bouncedDeadHostIdRef.current = idShapedHostId;
    navigate(routePaths.hosts, { replace: true });
    toast.error("That client no longer exists. It may have been deleted.");
  }, [urlHostState, idShapedHostId, navigate]);

  // The client this page last made the project's previewed client. Cleared
  // when the URL leaves it, so arriving at it again (from the list or another
  // client) selects it again.
  const persistedUrlHostIdRef = useRef<string | null>(null);

  // URL is the source of truth for the open host canvas. Sync into shared
  // state so surfaces reading `hostsTabSelectedHostId` stay aligned.
  //
  // The previewed client is written ONCE per arrival, never re-asserted. That
  // value is shared by every tab of the project (localStorage), so a page
  // that wrote its URL's client back whenever the value differed fought any
  // other tab that picked a different client: two Client configuration tabs
  // on different clients flipped it forever, and every flip was a client
  // switch for every open tab (a reconnect of each server, a toast, App
  // owners closed and rediscovered). A client picked elsewhere after this
  // page opened stands; this canvas keeps showing its URL's client.
  useEffect(() => {
    if (hostsTabSelectedHostId !== openableHostId) {
      setHostsTabSelectedHostId(openableHostId);
    }
    if (persistableHostId) {
      if (persistedUrlHostIdRef.current !== persistableHostId) {
        persistedUrlHostIdRef.current = persistableHostId;
        if (previewedHostId !== persistableHostId) {
          setPreviewedHostId(persistableHostId);
        }
      }
    } else if (persistedUrlHostIdRef.current !== idShapedHostId) {
      // Left that client (the list, or another id still loading). A host list
      // reloading under the same URL keeps it, so it is not selected twice.
      persistedUrlHostIdRef.current = null;
    }
  }, [
    idShapedHostId,
    openableHostId,
    persistableHostId,
    hostsTabSelectedHostId,
    previewedHostId,
    setHostsTabSelectedHostId,
    setPreviewedHostId,
  ]);

  const handleSelectHost = useCallback(
    (next: string | null) => {
      navigate(next ? buildHostsPath(next) : routePaths.hosts);
    },
    [navigate],
  );

  useTemplateVerifyDeepLink({
    isAuthenticated,
    projectId: convexProjectId,
    navigate,
  });

  if (!isAuthenticated) {
    return <ServersTabBody />;
  }

  return (
    <HostsTab
      projectId={convexProjectId}
      isAuthenticated={isAuthenticated}
      selectedHostId={openableHostId ?? previewedHostId}
      onSelectHost={handleSelectHost}
      onReconnect={handleReconnect}
      serversTabElement={<ServersTabBody />}
    />
  );
}

/**
 * How long the verify deep-link waits for a gated template's rollout flag
 * before treating it as off. PostHog seeds no bootstrap flag values, so a
 * blocked or unreachable relay leaves the flag `undefined` for the life of the
 * mount — without a deadline the link would silently do nothing at all.
 */
export const HOST_TEMPLATE_FLAG_WAIT_MS = 5_000;

/**
 * "Verify against your server" deep-link from the public caniuse surface.
 * `/hosts?template=claude` opens that client's host, creating it from the
 * template (matched by name) when the account doesn't already have one — then
 * navigates to `/hosts/:hostId`, which drops the query param. Runs once per
 * mount; guests are covered because host creation doesn't require a full login.
 */
function useTemplateVerifyDeepLink({
  isAuthenticated,
  projectId,
  navigate,
}: {
  isAuthenticated: boolean;
  projectId: string;
  navigate: (to: string, options?: { replace?: boolean }) => void;
}) {
  const themeMode = usePreferencesStore((s) => s.themeMode);
  const { hosts, isLoading: hostsLoading } = useHostList({
    isAuthenticated,
    projectId,
  });
  const { createHost } = useHostMutations();
  const orgSeed = useOrgBoundTemplateSeed(projectId);
  const { canManage: canCreateHost, isLoading: roleLoading } =
    useCanManageProjectClients({ isAuthenticated, projectId });
  const claudeCodeEnabled = useClaudeCodeHostEnabledState();
  const codexEnabled = useCodexHostEnabledState();
  const copilotCliEnabled = useCopilotCliEnabled();
  const cursorCliEnabled = useCursorHostEnabledState();
  const openCodeEnabled = useOpenCodeHostEnabledState();
  const webClientsEnabled = useWebClientsEnabledState();
  const requestedTemplateId = useMemo<HostTemplateId | null>(() => {
    if (typeof window === "undefined") return null;
    const raw = new URLSearchParams(window.location.search).get(
      HOST_VERIFY_TEMPLATE_PARAM,
    );
    if (!raw) return null;
    return HOST_TEMPLATES.some((t) => t.id === raw)
      ? (raw as HostTemplateId)
      : null;
  }, []);
  const requestedFocusTab = useMemo<HostFocusTabId | null>(() => {
    if (typeof window === "undefined") return null;
    return parseHostVerifyTabParam(window.location.search);
  }, []);
  const handledRef = useRef(false);
  // Bounded wait for a gated template's rollout flag — see
  // `HOST_TEMPLATE_FLAG_WAIT_MS`. Once it expires an unresolved flag is read as
  // off, so the link fails visibly (bounce + toast) instead of silently.
  const [flagWaitExpired, setFlagWaitExpired] = useState(false);

  useEffect(() => {
    if (!requestedTemplateId) return;
    const timer = setTimeout(
      () => setFlagWaitExpired(true),
      HOST_TEMPLATE_FLAG_WAIT_MS,
    );
    return () => clearTimeout(timer);
  }, [requestedTemplateId]);

  useEffect(() => {
    if (!requestedTemplateId || !isAuthenticated || handledRef.current) return;
    // The template id is captured at mount, but this component stays mounted
    // across `/hosts` ↔ `/hosts/:hostId`. If the URL no longer asks for the
    // captured template — gone, emptied, or now naming a different one — the
    // link is stale: acting on it would create a host or bounce the user out of
    // the one they opened, and `replace: true` would eat the history entry that
    // leads back to it. Compared against the captured id rather than merely
    // tested for presence, so a template swapped mid-load can never resolve to
    // the host the user is no longer asking for.
    if (
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get(
        HOST_VERIFY_TEMPLATE_PARAM,
      ) !== requestedTemplateId
    ) {
      handledRef.current = true;
      return;
    }
    // Wait for the host list before deciding create-vs-open, and never mint a
    // host against an id `createHost` would reject. The projectId check is
    // stated here rather than left to `useHostList`'s loading flag: the two
    // are separate hooks, and a change to that flag's skip semantics must not
    // be able to let `createHost` fire with a not-yet-real project id.
    if (hostsLoading || !shouldQueryProjectId(projectId)) return;
    const template = HOST_TEMPLATES.find((t) => t.id === requestedTemplateId);
    if (!template) return;

    const existing = hosts.find((h) => h.name === template.label);
    if (existing) {
      handledRef.current = true;
      navigate(buildHostVerifyLandingPath(existing.hostId, requestedFocusTab), {
        replace: true,
      });
      return;
    }

    const templateEnabled = hostFeatureFlagState(requestedTemplateId, {
      claudeCode: claudeCodeEnabled,
      codex: codexEnabled,
      copilotCli: copilotCliEnabled,
      cursorCli: cursorCliEnabled,
      openCode: openCodeEnabled,
      webClients: webClientsEnabled,
    });
    // Gated templates remain visible on caniuse.dev as reference profiles, but
    // they are not available for new-host creation until their rollout flags
    // are enabled. Wait for PostHog before deciding so flagged users do not get
    // bounced during a cold load — but only until the deadline, so a relay that
    // never answers ends in the disabled path instead of a silent no-op.
    if (templateEnabled === undefined && !flagWaitExpired) return;
    if (!templateEnabled) {
      handledRef.current = true;
      navigate(routePaths.hosts, { replace: true });
      toast.error(`${template.label} is not available yet.`);
      return;
    }
    // Creating a client is project-admin only. A member or guest following a
    // caniuse link to a client the project doesn't have yet is told so,
    // instead of firing a create the backend refuses.
    if (roleLoading) return;
    if (!canCreateHost) {
      handledRef.current = true;
      navigate(routePaths.hosts, { replace: true });
      toast.error(PROJECT_CLIENTS_ADMIN_ONLY_MESSAGE);
      return;
    }
    // Until the organization's key policy has answered, the template's hosted
    // model would be saved as is.
    if (!orgSeed.ready) return;

    handledRef.current = true;
    const prepared = orgSeed.prepare(
      cloneHostTemplateInput(
        seedFromHostTemplate(template.id, { theme: themeMode }),
        { themeMode },
      ),
      template.label,
    );
    if (!prepared) {
      navigate(routePaths.hosts, { replace: true });
      return;
    }

    void (async () => {
      try {
        const { hostId } = await createHost({
          projectId,
          name: template.label,
          input: { ...prepared.input, serverIds: [] },
          applyDefaultSystemPrompt: true,
        });
        if (prepared.needsModelChoice) {
          toast.success(
            withModelChoiceNotice(`Created ${template.label} client.`, prepared.needsModelChoice),
          );
        }
        navigate(buildHostVerifyLandingPath(hostId, requestedFocusTab), {
          replace: true,
        });
      } catch (err) {
        // Leave the latch set. This effect also re-runs when the rollout flags
        // resolve, so releasing it here let a failed create fire again with no
        // user gesture — duplicating a host the first attempt may have
        // committed before it timed out. Retrying means opening the link again,
        // which remounts this hook and clears the latch.
        toast.error(
          err instanceof Error ? err.message : "Couldn't open that client",
        );
      }
    })();
  }, [
    requestedTemplateId,
    isAuthenticated,
    hostsLoading,
    hosts,
    projectId,
    requestedFocusTab,
    claudeCodeEnabled,
    codexEnabled,
    cursorCliEnabled,
    copilotCliEnabled,
    openCodeEnabled,
    webClientsEnabled,
    flagWaitExpired,
    roleLoading,
    canCreateHost,
    orgSeed.ready,
    orgSeed.prepare,
    themeMode,
    createHost,
    navigate,
  ]);
}

function buildHostVerifyLandingPath(
  hostId: string,
  tab: HostFocusTabId | null,
): string {
  const path = buildHostsPath(hostId);
  if (!tab) return path;
  const tabParam = hostFocusTabToVerifyParam(tab);
  if (!tabParam) return path;
  const params = new URLSearchParams({ [HOST_VERIFY_TAB_PARAM]: tabParam });
  return `${path}?${params.toString()}`;
}

/**
 * score.mcpjam.com's runner. Chrome-less and guest-first: the visitor mints a
 * guest session automatically, the server row lands in that guest's project,
 * and the whole thing is reachable with no sign-in.
 */
export function ScoreRunnerRoute() {
  const { convexProjectId } = useAppRouteContext();
  return <ScoreRunnerPage convexProjectId={convexProjectId ?? null} />;
}

/**
 * One stored run, addressable only by its secret link token. Reads through an
 * unauthenticated GET on purpose — a shared result must open in an incognito
 * window with no session, no guest cookie, and no project.
 */
export function ScoreResultsRoute() {
  return <ScoreResultsPage />;
}

/**
 * The Connector Bench runner, on the same chrome-less guest surface.
 *
 * Unlike the conformance runner it never executes anything in the browser: it
 * starts a hosted run and then reads it. The run id is a route param, so this
 * component holds no phase a reload could lose.
 */
export function BenchRunnerRoute() {
  const { convexProjectId } = useAppRouteContext();
  return <BenchRunnerPage convexProjectId={convexProjectId ?? null} />;
}

/**
 * One benchmark scorecard, addressable only by its secret link. Read through
 * an unauthenticated GET on purpose — a shared result must open with no
 * session, no guest cookie, and no project.
 */
export function BenchResultsRoute() {
  return <BenchResultsPage />;
}

export function HostCompareRoute({ bare = false }: { bare?: boolean } = {}) {
  const { convexProjectId, isAuthenticated } = useAppRouteContext();
  const [previewedHostId] = usePreviewedHostId(convexProjectId);
  const navigate = useAppNavigate();

  const compareView = (
    <HostConfigCompareView
      projectId={convexProjectId}
      isAuthenticated={isAuthenticated}
      presetOnly={bare}
    />
  );

  // Mirror the gating HostsRoute uses: when signed out, Compare has no peer
  // Servers/Client tabs to switch to, so render bare. `bare` forces the same
  // for the chrome-less embed route (caniuse.dev) regardless of auth.
  if (bare || !isAuthenticated) {
    return compareView;
  }

  return (
    <motion.div
      key="host-compare"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SNAPPY_RAIL}
      className="flex h-full min-h-0 flex-col"
    >
      <ConnectViewHeader
        value="host"
        previewedHostId={previewedHostId}
        onChange={(next) => {
          if (next === "servers") {
            navigate(routePaths.servers);
          } else if (next === "host" && previewedHostId) {
            navigate(buildHostsPath(previewedHostId));
          } else if (next === "computer") {
            navigate(routePaths.computer);
          } else if (next === "skills") {
            navigate(routePaths.skills);
          }
        }}
        rightSlot={
          // Host/Compare sub-nav inline in the header row (single bar) rather
          // than stacked beneath the primary nav.
          <div className="flex min-w-0 flex-wrap items-center justify-center gap-2 @2xl:justify-end">
            <HostSectionTabs
              value="compare"
              hostEnabled={Boolean(previewedHostId)}
              onSelect={(next) => {
                if (next === "host" && previewedHostId) {
                  navigate(buildHostsPath(previewedHostId));
                }
              }}
            />
          </div>
        }
      />
      <div className="min-h-0 flex-1">{compareView}</div>
    </motion.div>
  );
}

export function CaniuseCapabilityRoute() {
  const params = useParams<{ capabilitySlug?: string }>();
  return <CaniuseCapabilityPage capabilitySlug={params.capabilitySlug} />;
}

export function ComputerRoute() {
  const { convexProjectId, isAuthenticated, isGuestProjectActor } =
    useAppRouteContext();
  const [previewedHostId] = usePreviewedHostId(convexProjectId);
  const navigate = useAppNavigate();
  const computersEnabled = useComputersEnabledState();

  // A personal computer is account-scoped. Anonymous guests are provisioned
  // Convex actors (`isAuthenticated === true`), so member-ness — not raw auth —
  // decides whether there are peer tabs to switch to.
  //
  // Chrome only, and deliberately the eager form — same split as SkillsRoute:
  // it guesses member for the commit before `users:getCurrentUser` answers,
  // which for a member cold-load is the right guess.
  const isSignedInMember = isAuthenticated && !isGuestProjectActor;

  // The computer itself gets the ACTOR, tri-state and unflattened.
  //
  // `isGuestProjectActor` is `currentUser?.isAnonymous === true`, so it reads
  // `false` — "not a guest" — for the whole time that query is in flight. That
  // boolean is the skip argument for `projectComputers:getComputerStatus` two
  // components down (`ComputerView`'s `effectiveProjectId`), so passing it here
  // fires a member-only query as a guest and paints the member pane for them.
  // Flattening to `=== true` at this call site instead would fail closed on the
  // query and then tell a signed-in member to sign in, so the third state has
  // to survive the trip.
  const isMemberActor = useIsMemberActor();

  // Only redirect on an explicit `false`. While PostHog hydrates the flag is
  // `undefined`; bouncing then would strand a flagged-in user who cold-loads
  // /computer directly (the redirect fires before the flag resolves). Render
  // nothing until it settles — disabled users get the bounce a beat later.
  if (computersEnabled === false) {
    return <ScopedNavigate to={routePaths.servers} replace />;
  }
  if (computersEnabled === undefined) {
    return null;
  }

  const computerView = (
    <ComputerTabView
      projectId={convexProjectId}
      isSignedInMember={isMemberActor}
    />
  );

  if (!isSignedInMember) {
    return computerView;
  }

  return (
    <motion.div
      key="computer"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SNAPPY_RAIL}
      className="flex h-full min-h-0 flex-col"
    >
      <ConnectViewHeader
        value="computer"
        previewedHostId={previewedHostId}
        onChange={(next) => {
          if (next === "servers") {
            navigate(routePaths.servers);
          } else if (next === "compare") {
            navigate(routePaths.hostCompare);
          } else if (next === "host" && previewedHostId) {
            navigate(buildHostsPath(previewedHostId));
          } else if (next === "skills") {
            navigate(routePaths.skills);
          }
        }}
      />
      <div className="min-h-0 flex-1">{computerView}</div>
    </motion.div>
  );
}

export function RegistryRoute() {
  const {
    registryEnabled,
    convexProjectId,
    isAuthenticated,
    handleConnect,
    handleDisconnect,
    handleNavigate,
    projectServers,
  } = useAppRouteContext();

  if (registryEnabled !== true) return null;

  return (
    <RegistryTab
      projectId={convexProjectId}
      isAuthenticated={isAuthenticated}
      onConnect={handleConnect}
      onDisconnect={handleDisconnect}
      onNavigate={handleNavigate}
      servers={projectServers}
    />
  );
}

export function ToolsRoute() {
  const {
    convexProjectId,
    selectedMCPConfig,
    selectedServerEntry,
    appState,
    activeHost,
  } = useAppRouteContext();
  const prefHostStyle = usePreferencesStore((state) => state.hostStyle);
  const hostStyle = activeHost?.hostStyle ?? prefHostStyle;
  return (
    <ActiveHostCapsResolverScope
      activeHost={activeHost}
      hostStyle={hostStyle}
      servers={appState.servers}
    >
      <div className="h-full overflow-hidden">
        <ProjectScopedToolsTab
          projectId={convexProjectId ?? null}
          serverConfig={selectedMCPConfig}
          serverName={appState.selectedServer}
          server={selectedServerEntry ?? undefined}
          serverConnectionStatus={
            selectedServerEntry?.connectionStatus ?? "disconnected"
          }
          tasksMode={taskModeForSurface(
            readTasksPolicy(activeHost?.config),
            "tools",
          )}
          mcpToolResultImageRendering={gateMcpToolResultImageRenderingByModelVisibility(
            activeHost?.config?.mcpToolResultImageRendering,
            activeHost?.config?.modelVisibleMcpToolResults,
          )}
        />
      </div>
    </ActiveHostCapsResolverScope>
  );
}

/** The public Evaluate experience; sign-in and billing still apply. */
export function EvaluateRoute() {
  return (
    <PricingFeatureSignInGate feature="Evals">
      <EvaluateRouteContent />
    </PricingFeatureSignInGate>
  );
}

function EvaluateRouteContent() {
  const pathname = useCurrentPathname();
  const {
    activeTabBillingLocked,
    activeTabBillingFeature,
    convexProjectId,
    ensureServersReady,
    handleContinueEvalInChat,
    handleConnect,
  } = useAppRouteContext();
  if (activeTabBillingLocked && activeTabBillingFeature) {
    return <ActiveBillingUpsellGate />;
  }

  if (pathname.includes("/evaluate/preview")) {
    return <EvalsAuthoring projectId={convexProjectId} />;
  }

  return (
    <EvaluateTab
      projectId={convexProjectId}
      ensureServersReady={ensureServersReady}
      onContinueInChat={handleContinueEvalInChat}
      handleConnect={handleConnect}
    />
  );
}

export function ConformanceRoute() {
  const {
    displayServerConfigs: serverConfigs,
    selectedServerEntry,
    setSelectedServer,
    convexProjectId,
    isAuthenticated,
    ensureServersReady,
    handleUpdate,
    handleDisconnect,
    handleReconnect,
    reconnectServerWithResult,
  } = useAppRouteContext();
  const {
    servers: projectServers,
    serversByName,
    serversById,
    isLoading: projectServersLoading,
    isBootstrapping: projectServersBootstrapping,
  } = useProjectServers({
    isAuthenticated,
    projectId: convexProjectId,
  });
  const navigate = useAppNavigate();
  const {
    defaultsByServer,
    timeoutsByServer,
    saveTimeout,
    inputsByServer,
    loadDefaults,
    lastRunByServer, findPendingTask,
    saveDefaults,
  } = useConformanceServerData({
    projectId: convexProjectId,
    serversById,
    serversByName,
    serversLoading: projectServersLoading || projectServersBootstrapping,
  });
  // The name the edit form is open on, plus the server as it was then: a
  // rename drops the old name from the project's servers before the new one
  // lands, and without the snapshot the form would close mid-save.
  const [editing, setEditing] = useState<{
    name: string;
    snapshot: ServerWithName;
  } | null>(null);
  const savedServerId = selectedServerEntry?.name
    ? (serversByName.get(selectedServerEntry.name) ?? null)
    : null;
  // The display catalog keeps saved servers across refreshes and includes
  // runtime-only connections when local mode has no active project.
  const servers = Object.values<ServerWithName>(serverConfigs);
  // Each server's logo, as it announced it when it connected (the Servers
  // tab's cards use the same one). Servers without one show initials.
  const serverIcons: Record<string, string> = {};
  for (const server of servers) {
    const src = server.initializationInfo?.serverVersion?.icons?.[0]?.src;
    if (src) serverIcons[server.name] = src;
  }
  const editingServer = editing
    ? (serverConfigs[editing.name] ?? editing.snapshot)
    : undefined;
  const editServer = (name: string) => {
    const server = serverConfigs[name];
    if (server) setEditing({ name, snapshot: server });
  };
  // Follows a rename the way the Servers tab's form does: the new name while
  // the save runs, then the name the save settled on. The snapshot stays the
  // same object, so the form does not reload over the user's draft before
  // the renamed server arrives.
  const followEditedName = (name: string) =>
    setEditing((prev) => (prev ? { ...prev, name } : prev));
  // The snapshot keeps the original name, which still maps to the row while
  // the new one has not synced yet.
  const editingServerId = editing
    ? (serversByName.get(editing.name) ??
      serversByName.get(editing.snapshot.name) ??
      null)
    : null;
  const connectServer = createConformanceConnector({
    ensureServersReady,
    reconnectServerWithResult,
  });
  return (
    <>
      <ConformanceTab
        key={convexProjectId ?? "local"}
        server={selectedServerEntry ?? null}
        servers={servers}
        onSelectServer={setSelectedServer}
        onConnectServer={connectServer}
        onEditServer={editServer}
        serverIdFor={(name) => serversByName.get(name)}
        persist={
          convexProjectId
            ? { projectId: convexProjectId, serverId: savedServerId }
            : undefined
        }
        history={
          convexProjectId ? (
            <ConformanceHistory
              key={convexProjectId}
              projectId={convexProjectId}
              serverNames={serversById}
            />
          ) : undefined
        }
        serverTimeouts={timeoutsByServer}
        onSaveServerTimeout={saveTimeout}
        serverDefaults={defaultsByServer}
        serverInputs={inputsByServer}
        onLoadServerDefaults={loadDefaults}
        isSavedServer={(name) => serversByName.has(name)}
        onSaveServerDefaults={saveDefaults}
        lastRuns={lastRunByServer} findPendingTask={findPendingTask}
        projectServerNames={projectServers?.map(
          (server: { name: string }) => server.name,
        )}
        projectServersLoading={
          projectServersLoading || projectServersBootstrapping
        }
        serverIcons={serverIcons}
        onViewRun={
          convexProjectId
            ? (runId) =>
                navigate(buildConformanceRunPath(runId, convexProjectId), {
                  state: conformanceRunOriginState("overview"),
                })
            : undefined
        }
      />
      {/* Edited here, not on Connect: the page keeps its place. */}
      {editingServer ? (
        <ServerDetailModal
          isOpen
          onClose={() => setEditing(null)}
          server={editingServer}
          defaultTab="configuration"
          onSubmit={async (formData, originalServerName) => {
            followEditedName(formData.name.trim() || originalServerName);
            const result = await handleUpdate(originalServerName, formData);
            followEditedName(result.serverName);
            return result;
          }}
          onDisconnect={handleDisconnect}
          onReconnect={handleReconnect}
          existingServerNames={Object.keys(serverConfigs)}
          projectId={convexProjectId ?? null}
          // Saving an auth change on a server with hidden headers reveals
          // them by row id.
          hostedServerId={editingServerId}
        />
      ) : null}
    </>
  );
}

export function ConformanceRunDetailRoute() {
  const {
    convexProjectId,
    isAuthenticated,
    projectServers,
    ensureServersReady,
  } = useAppRouteContext();
  const { serversById, serversByName, isLoading, isBootstrapping } =
    useProjectServers({
      isAuthenticated,
      projectId: convexProjectId,
    });
  // The run's server Settings, the same defaults the Conformance page reads.
  const {
    defaultsByServer,
    inputsByServer,
    timeoutsByServer,
    loadDefaults,
    saveDefaults,
    saveTimeout,
  } = useConformanceServerData({
    projectId: convexProjectId,
    serversById,
    serversByName,
    serversLoading: isLoading || isBootstrapping,
  });
  const params = useParams<{ runId?: string }>();
  const pathname = getRouteFallbackPathname();
  const raw =
    params.runId ?? pathname.replace(/\/+$/, "").split("/").pop() ?? "";
  return (
    <ConformanceRunDetailPage
      runId={decodeParam(raw) ?? raw}
      projectId={convexProjectId}
      serverNames={serversById}
      serversLoading={isLoading || isBootstrapping}
      serverSettings={
        saveDefaults
          ? {
              defaults: defaultsByServer,
              loaded: true,
              inputs: inputsByServer,
              load: loadDefaults,
              // Runtime entries drop saved auth flags, which CI export needs.
              servers: projectServers,
              connect: async (name, options) => {
                const result = await ensureServersReady(
                  [name],
                  options?.signIn
                    ? { allowInteractiveOAuthFlow: true }
                    : undefined,
                );
                return result.readyServerNames.includes(name)
                  ? "ready"
                  : result.reauthServerNames.includes(name)
                    ? "reauth"
                    : "failed";
              },
              save: saveDefaults,
              timeouts: timeoutsByServer,
              saveTimeout,
            }
          : undefined
      }
    />
  );
}

export function ConformanceSharedRoute() {
  const params = useParams<{ token?: string }>();
  const pathname = getRouteFallbackPathname();
  const raw =
    params.token ?? pathname.replace(/\/+$/, "").split("/").pop() ?? "";
  return <ConformanceSharedPage token={decodeParam(raw) ?? raw} />;
}

export function EvalRunSharedRoute() {
  const params = useParams<{ token?: string }>();
  const pathname = getRouteFallbackPathname();
  const raw =
    params.token ?? pathname.replace(/\/+$/, "").split("/").pop() ?? "";
  return <EvalRunSharedPage token={decodeParam(raw) ?? raw} />;
}

export function CompatibilityRoute() {
  const { appState, selectedServerEntry, activeProjectId, setSelectedServer } =
    useAppRouteContext();
  const connectedServers = Object.values<ServerWithName>(
    appState.servers,
  ).filter((s) => s.connectionStatus === "connected");
  // The page resolves the detail against `servers` (ignoring a stale/
  // disconnected global selection), so it's safe to pass the raw selection.
  return (
    <HostCompatPage
      servers={connectedServers}
      selectedServer={selectedServerEntry ?? null}
      onSelectServer={setSelectedServer}
      projectId={activeProjectId}
    />
  );
}

/**
 * The signed-out preview decision, shared by Swarms and User Testing (REEV-6).
 *
 * Both surfaces answer "is this person signed in?" identically, so the answer
 * lives once. Returns the element to render INSTEAD of the real tab, or `null`
 * to mean "carry on".
 *
 * ONE QUESTION, since the plan gate came out. An earlier pass also asked
 * whether the reader's plan included the feature and showed an upsell if not.
 * Both features are on every plan and bounded by credits rather than
 * entitlement, so there was never a plan-locked reader to catch: the branch
 * was answering a question nobody was asking.
 *
 * The one ordering that still matters: an unresolved identity HOLDS. `user` is
 * null during WorkOS hydrate for signed-in people too, so deciding early
 * flashes a sign-up screen at customers on every cold load.
 *
 * Callers must invoke this from the top of the component with their other
 * hooks — it calls hooks itself, so it can never sit after an early return.
 */
function useGatedFeatureGate(feature: GatedFeatureId): ReactElement | null {
  // `useIsMemberActor`, NOT a WorkOS-identity hook, and the difference is a
  // real production window rather than a preference. In hosted mode every SPA
  // document is served with `__MCP_GUEST_BOOTSTRAP__` injected regardless of
  // session cookie, so a signed-in user's first render carries a GUEST bearer:
  // WorkOS says "member", Convex says "authenticated", and the socket holds a
  // guest. Anything reading `useInspectorAuth().user` answers "member" for a caller the
  // backend will treat as a guest. This hook asks `users:getCurrentUser`, whose
  // answer is resolved from the JWT actually received, so it reports the
  // identity a member-only function would see.
  //
  // REEV-6 shipped its own `useIsHostedGuest` before this existed; that hook is
  // deleted rather than kept beside this one. Two identity hooks that disagree
  // in a window neither names is how the gate drifts from the backend.
  const isMember = useIsMemberActor();
  const isGuest = isMember === undefined ? undefined : !isMember;

  if (isGuest === undefined) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (isGuest) {
    return (
      <GuestFeaturePreview feature={feature}>
        <GuestPreviewCta feature={feature} />
      </GuestFeaturePreview>
    );
  }

  return null;
}

// The User Testing surface: `/user-testing` (the project's scenarios) and
// `/user-testing/:scenarioId` (one scenario). Same billing feature and
// gated-preview decision as Swarms below: identity decides whether a visitor
// gets the preview or the real tab.
export function ScenariosRoute() {
  // NO `PricingFeatureSignInGate` HERE, deliberately, and it is not an
  // oversight from the merge that brought it in.
  //
  // #5104 added that wrapper to Evals, Swarm and User Testing behind
  // `pricing-feature-signin-required`, solving the same problem REEV-6 solves
  // and reaching a different answer: a one-line "Sign in to use User testing."
  // with a sign-in button. Two gates for one job is worse than either alone —
  // whichever flag moves last silently decides what a visitor sees — so REEV-6
  // owns these two routes and the wrapper is removed from them.
  //
  // Evaluate keeps its own sign-in gate; its access policy is independent of
  // the User Testing preview.
  //
  // What the preview has that the message does not: it shows the product, and
  // it offers sign-UP. Their message only offers sign-in, which is the wrong
  // primary action for someone who has never had an account.
  return <ScenariosRouteContent />;
}

function ScenariosRouteContent() {
  const { convexProjectId, isAuthenticated } = useAppRouteContext();
  // Hooks first: the gate below early-returns, and a hook after it would
  // crash React the moment the gate settles between renders.
  const gate = useGatedFeatureGate("user-testing");
  const params = useParams<{ scenarioId?: string }>();

  if (gate) {
    return gate;
  }

  // Router params arrive decoded, but App also renders this component outside
  // a router (the legacy hash path), where `useParams` yields {} — fall back
  // to the pathname there. Deliberately NOT `useLocation`: that throws its
  // router invariant on the no-router path.
  const pathname = getRouteFallbackPathname();
  const rawScenarioId = params.scenarioId ?? scenarioIdFromPathname(pathname);
  // `new` is the create route, never a scenario id. The dedicated
  // `user-testing/new` route already keeps it out of `params.scenarioId`, but
  // reserving the word here means route-ordering can't quietly turn the create
  // page into a "Scenario not found".
  const scenarioId =
    rawScenarioId && rawScenarioId !== "new"
      ? decodeParam(rawScenarioId)
      : null;

  return (
    <UserTestingTab
      key={convexProjectId ?? "no-project"}
      projectId={convexProjectId}
      isAuthenticated={isAuthenticated}
      scenarioId={scenarioId}
      createOpen={isUserTestingCreatePath(pathname)}
      editOpen={isUserTestingEditPath(pathname)}
    />
  );
}

function isUserTestingCreatePath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === "/user-testing/new";
}

function isUserTestingEditPath(pathname: string): boolean {
  return /^\/user-testing\/[^/]+\/edit$/.test(pathname.replace(/\/+$/, ""));
}

/**
 * The logical pathname for the no-Router fallbacks below.
 *
 * Project-relative: the User Testing matchers here are written against
 * `/user-testing/...`, and the live path carries `/p/<projectId>` in front of
 * it.
 */
function getRouteFallbackPathname(): string {
  return typeof window === "undefined"
    ? ""
    : stripProjectFromPath(window.location.pathname);
}

/**
 * `/user-testing/<id>` or `/user-testing/<id>/edit` → `<id>`.
 * `/user-testing/new` is the create route, not a scenario — it must never
 * reach the scenario query as an id.
 */
function scenarioIdFromPathname(pathname: string): string | null {
  const normalized = pathname.replace(/\/+$/, "");
  const editMatch = normalized.match(/^\/user-testing\/([^/]+)\/edit$/);
  if (editMatch?.[1] && editMatch[1] !== "new") return editMatch[1];
  const match = normalized.match(/^\/user-testing\/([^/]+)$/);
  const segment = match?.[1];
  if (!segment || segment === "new") return null;
  return segment;
}

function decodeParam(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.trim() ? decoded : null;
  } catch {
    return raw.trim() ? raw : null;
  }
}

export function SwarmsRoute() {
  // No `PricingFeatureSignInGate`, for the reason spelled out on
  // `ScenariosRoute` above: REEV-6's preview is the gate for this surface.
  return <SwarmsRouteContent />;
}

function SwarmsRouteContent() {
  // Project-scoped Swarms surface (Persona → Journey → Run redesign) — no
  // longer a per-host scenario tab. Keeps the same billing gate as the scenario
  // product surface, and re-mounts per project so selection state can't leak
  // across a project switch.
  const { convexProjectId, isAuthenticated, activeProject } =
    useAppRouteContext();
  // WorkOS identity is the membership match key for the *invitee guest*
  // notice. Convex `isAuthenticated` is also true for anonymous sessions,
  // which never get a WorkOS `user.email` — but those actors still own a
  // personal-org project and pass `requireProjectRole('member')` server-side
  // via userId. Do NOT treat "no WorkOS email" as "not a member".
  const { user, isLoading: isWorkOsLoading } = useInspectorAuth();
  const isWorkOsSignedIn = !!user;
  // The backend made Swarm member-only vs project *invitee guests* (role
  // `guest`): personas/journeys/runs reject that tier. Mirror that for
  // WorkOS-signed-in viewers by resolving role from the members list.
  //
  // Anonymous Convex guests skip this notice and mount SwarmsTab — they are
  // owners of their personal-org default project. Unauthenticated local
  // (no `convexProjectId`) also keeps existing behavior.
  const roleGateActive =
    isAuthenticated && !!convexProjectId && isWorkOsSignedIn;
  const { role, isLoading: roleLoading } = useViewerProjectRole({
    // `roleGateActive`, NOT the bare Convex `isAuthenticated` (REEV-6).
    // `isAuthenticated` is true for an anonymous guest, so passing it fired
    // `projects:getProjectMembers` for a visitor who never mounts SwarmsTab
    // and could not read the answer anyway. A member-only query running on a
    // sign-up screen is the thing the preview was supposed to prevent.
    //
    // This only narrows WHEN the query runs. The role it returns is consulted
    // solely under `roleGateActive`, which is the same condition, so no
    // decision below loses an input it used to have.
    isAuthenticated: roleGateActive,
    projectId: convexProjectId,
    viewerEmail: user?.email,
    // Bound the "wait for email" window to WorkOS hydrate, not Convex auth,
    // so we never spin forever on anonymous sessions.
    identityLoading: isWorkOsLoading,
  });
  // Hook order: must run on EVERY render — the gates below early-return on
  // hydration states that flip between renders, and a hook after them would
  // crash React the moment a gate settles.
  const gate = useGatedFeatureGate("swarms");
  const params = useParams<{ swarmId?: string }>();

  // Guests stop here. `null` means the viewer is a signed-in member.
  //
  // This is ABOVE the invitee-guest notice below on purpose: the two "guests"
  // are different populations. This one has no account at all; that one is a
  // signed-in person holding project role `guest`, who needs to be told to ask
  // an admin, not to sign up for an account they already have.
  if (gate) {
    return gate;
  }

  // Wait for WorkOS before choosing signed-in gate vs anonymous fallthrough,
  // so a real member never briefly mounts (or gets denied) mid-hydrate.
  if (isAuthenticated && !!convexProjectId && isWorkOsLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (roleGateActive) {
    // Wait for members before deciding, so an invitee guest never briefly
    // mounts `SwarmsTab` (which would fire the member-only queries).
    if (roleLoading) {
      return (
        <div className="flex h-full items-center justify-center">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      );
    }

    if (!canViewSwarms(role)) {
      return (
        <EmptyState
          icon={Users}
          title="Swarms is available to project members"
          description="Personas, goals, and their runs can only be viewed and run by project members. Ask a project admin to add you as a member to get access."
        />
      );
    }
  }

  const fallbackSwarmPathname =
    typeof window === "undefined"
      ? ""
      : stripProjectFromPath(window.location.pathname);
  const rawRouteSwarmId =
    params.swarmId ??
    (fallbackSwarmPathname.startsWith(`${routePaths.swarms}/`)
      ? fallbackSwarmPathname
          .slice(`${routePaths.swarms}/`.length)
          .split("/")[0]
      : null);
  // `/swarms/new` is the create route, not a run. The pathname fallback above
  // can't tell them apart on its own, and treating "new" as a swarmId would
  // render a not-found run detail instead of the create flow.
  const createFlow = rawRouteSwarmId === "new";
  const routeSwarmId = createFlow ? null : rawRouteSwarmId;
  let swarmId: string | null = null;
  if (routeSwarmId) {
    try {
      swarmId = decodeURIComponent(routeSwarmId);
    } catch {
      swarmId = routeSwarmId;
    }
  }

  return (
    <SwarmsTab
      key={convexProjectId ?? "no-project"}
      projectId={convexProjectId}
      organizationId={activeProject?.organizationId}
      isAuthenticated={isAuthenticated}
      swarmId={swarmId}
      createFlow={createFlow}
    />
  );
}

export function EnvironmentsRoute() {
  // Project environments (host + server group + skills bundles). The page
  // component itself enforces the `project-environments-enabled` flag —
  // rendering the standard redirect when off — so a direct `/environments`
  // URL cannot bypass the sidebar gate. Writes are project-admin only
  // (`canManageHosts` mirrors the backend's admin gate); everyone else
  // browses read-only.
  const { convexProjectId, isAuthenticated } = useAppRouteContext();
  // `/environments/:environmentId` — the exact permalink target. Same element
  // as `/environments`, so the param is what selects the detail.
  const { environmentId: routeEnvironmentId } = useParams<{
    environmentId?: string;
  }>();
  const { user, isLoading: isWorkOsLoading } = useInspectorAuth();
  const isWorkOsSignedIn = !!user;
  const { role } = useViewerProjectRole({
    isAuthenticated,
    projectId: convexProjectId,
    viewerEmail: user?.email,
    identityLoading: isWorkOsLoading,
  });
  // Shared with SwarmsTab and unit-tested in `useProjects.test.ts`: WorkOS
  // viewers take the role-based admin gate; a SETTLED anonymous Convex owner
  // gets management (they never receive a role); fail-closed while hydrating.
  const canManage = canManageAsOwnerOrAdmin({
    isWorkOsSignedIn,
    role,
    isAuthenticated,
    hasProject: !!convexProjectId,
    identityLoading: isWorkOsLoading,
  });
  return (
    <ProjectEnvironmentsRoute
      projectId={convexProjectId ?? null}
      canManage={canManage}
      isAuthenticated={isAuthenticated}
      routeEnvironmentId={routeEnvironmentId ?? null}
    />
  );
}

export function SessionsRoute() {
  // The cross-surface Sessions feed. Flag-gated while the backing backend
  // queries (`sessionsFeed:*`) roll out; row-level visibility (who sees whose
  // Playground sessions, swarm's member gate) is entirely server-side, so no
  // role gate here — the backend fail-softs a non-member to an empty page.
  const { convexProjectId } = useAppRouteContext();
  const unifiedSessionsEnabled = useUnifiedSessionsEnabledState();

  /**
   * A permalink names ONE exact session, and this feed is the only screen that
   * opens one: every `/v1/sessions` item carries `/sessions?session=<id>` as
   * its link, which the backend mints as the universal target for sessions
   * whose surface-native page does not exist (an eval Quick Run, a session
   * whose parent run was deleted). Nothing else in the app can render it.
   *
   * So the ROLLOUT flag must not swallow that link. It gates who DISCOVERS the
   * feed — the sidebar item, an unaddressed `/sessions` visit — not who may
   * read a session they were handed the id of, and bouncing a permalink to
   * Connect drops the id on the floor and lands the recipient on a screen they
   * never asked for, with nothing to say what happened. Row-level visibility
   * is entirely server-side (`canViewSessionInProject`), so honouring the link
   * exposes nothing the flag was protecting, and the dark-ship ErrorBoundary
   * below still covers a deployment whose feed queries are not live yet.
   */
  const permalinkSessionId = useCurrentSearchParam("session");

  // Only redirect on an explicit `false`. While PostHog hydrates the flag is
  // `undefined`; bouncing then would strand a flagged-in user who cold-loads
  // /sessions directly. (Same tradeoff as SwarmsRoute.)
  if (unifiedSessionsEnabled === false && !permalinkSessionId) {
    return <ScopedNavigate to={routePaths.servers} replace />;
  }
  if (unifiedSessionsEnabled === undefined && !permalinkSessionId) {
    return null;
  }

  if (!convexProjectId) {
    return (
      <EmptyState
        icon={MessageSquare}
        title="Sessions needs a project"
        description="Sign in and select a project to browse its sessions across Playground, User Testing, Evals, and Swarms."
      />
    );
  }

  return (
    // Dark-ship guard: `usePaginatedQuery` against a not-yet-deployed backend
    // query throws. Degrade to copy instead of white-screening the page.
    <ErrorBoundary
      name="sessions-panel"
      fallback={
        <EmptyState
          icon={MessageSquare}
          title="Sessions isn't available yet"
          description="This project's deployment doesn't serve the unified sessions feed yet. It becomes available with the next backend release."
        />
      }
    >
      <SessionsPanel key={convexProjectId} projectId={convexProjectId} />
    </ErrorBoundary>
  );
}

export function ResourcesRoute() {
  const { selectedMCPConfig, selectedServerEntry, appState } =
    useAppRouteContext();
  return (
    <div className="h-full overflow-hidden">
      <ResourcesTab
        serverConfig={selectedMCPConfig}
        serverName={appState.selectedServer}
        server={selectedServerEntry ?? undefined}
        serverConnectionStatus={
          selectedServerEntry?.connectionStatus ?? "disconnected"
        }
      />
    </div>
  );
}

export function PromptsRoute() {
  const { selectedMCPConfig, selectedServerEntry, appState } =
    useAppRouteContext();
  return (
    <div className="h-full overflow-hidden">
      <PromptsTab
        serverConfig={selectedMCPConfig}
        serverName={appState.selectedServer}
        server={selectedServerEntry ?? undefined}
        serverConnectionStatus={
          selectedServerEntry?.connectionStatus ?? "disconnected"
        }
      />
    </div>
  );
}

export function SkillsRoute() {
  const { convexProjectId, isAuthenticated, isGuestProjectActor, appState } =
    useAppRouteContext();
  const servers = appState?.servers as
    Record<string, ServerWithName> | undefined;
  // Names, in both modes. The local manager registers connections under their
  // name, and the hosted API layer resolves a name to its Convex server id
  // inside `buildServerRequest` — so resolving here too would duplicate that,
  // and the label must stay the name regardless: a server must never choose
  // the namespace its skills are addressed under.
  //
  // Memoized on a stable signature rather than rebuilt per render: the
  // consuming section fetches per connection, and a fresh array identity on
  // every render would restart those fetches indefinitely.
  const skillsMcpServers = useMemo(
    () =>
      Object.entries(servers ?? {}).map(([name, server]) => ({
        serverId: name,
        label: name,
        connected: server.connectionStatus === "connected",
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      // JSON, not concatenation: a server NAME may contain the separators, so
      // `a|b` + `c` and `a` + `b|c` would key the same and the memo would hand
      // back a stale list for a genuinely different set of servers.
      JSON.stringify(
        Object.entries(servers ?? {}).map(([name, server]) => [
          name,
          server.connectionStatus,
        ]),
      ),
    ],
  );
  const [previewedHostId] = usePreviewedHostId(convexProjectId);
  const navigate = useAppNavigate();
  const skillsEnabled = useSkillsEnabledState();

  // Skills is a Servers-page view (Servers | Client | Computer | Skills), so
  // it renders the same chrome as its peers. Anonymous guests are provisioned
  // Convex actors (`isAuthenticated === true`), so member-ness — not raw auth —
  // decides whether there are peer tabs to switch to (mirrors ComputerRoute).
  //
  // Chrome only, and deliberately the eager form: it guesses member for the
  // commit before `users:getCurrentUser` answers, which for a member cold-load
  // is the right guess and avoids flashing the bare view under them. Guessing
  // wrong costs a guest one frame of peer tabs. The store's gate below cannot
  // use it — see there.
  const isSignedInMember = isAuthenticated && !isGuestProjectActor;

  // The actor Convex is holding, NOT `isSignedInMember`, for the store.
  //
  // `isGuestProjectActor` is `currentUser?.isAnonymous === true`, so while
  // `users:getCurrentUser` is in flight `undefined?.isAnonymous === true`
  // collapses to `false` — a guest reads as "not a guest" and
  // `isSignedInMember` is true. `isAuthenticated` flips true almost at once for
  // the pre-seeded guest bearer, so that window is real, and it is exactly the
  // window this gate must fail closed on. `useIsMemberActor` answers
  // `undefined` there rather than a wrong `true`, so `=== true` holds it shut
  // until Convex has said who the socket is carrying.
  const isMemberActor = useIsMemberActor();

  // The `skills-enabled` flag gates ONE HALF of this tab, not the tab.
  //
  // Hosted Cloud Skills are a project-MEMBERSHIP resource (authored in Convex,
  // available even without a Computer) still behind the flag until QA
  // completes, and enforced server-side too. Skills over MCP (SEP-2640) is a
  // different thing on the same page: a protocol capability served by whatever
  // the user connected, gated only by mutual declaration, whose
  // `/api/web/server-skills/*` routes carry no product flag. Redirecting the
  // whole route on the Cloud flag would hold the protocol half hostage to an
  // unrelated feature's rollout, so the flag is passed DOWN instead.
  //
  // The same flag also decides whether the local-mode Local/Cloud toggle is
  // offered, because that toggle browses the project store: gating it on
  // `computers-enabled` was a leftover from when cloud skills lived on a
  // Computer's filesystem. That is why the prop below is the flag itself and
  // not `!HOSTED_MODE || flag` — the old form read as "local mode always has
  // the store", which was harmless while the toggle carried its own gate and
  // becomes "no gate at all" the moment the toggle reads this prop instead.
  if (HOSTED_MODE && !convexProjectId) {
    // Wait for the project to resolve before rendering: hosted skills have no
    // local FS to fall back to, and the server-skills routes address their
    // connection by project.
    return null;
  }

  const skillsView = (
    <SkillsTab
      projectId={convexProjectId}
      // Skills over MCP (SEP-2640): the "From MCP servers" section reads its
      // catalog live, per connection, so it needs the CURRENT server list —
      // the label (host-assigned, from our registry) and whether the
      // connection is up. A disconnected server can't answer `skills/list`.
      mcpServers={skillsMcpServers}
      // `undefined` is PostHog still hydrating. Treated as off so the tab
      // renders its protocol half immediately and the Cloud store appears when
      // the flag resolves — content arriving is a better first paint than a
      // blank page for every user who only has the protocol half.
      //
      // AND the Convex actor, because the flag is not a proxy for member-ness:
      // a PostHog rollout is evaluated per distinct-id and resolves for
      // anonymous ones too, while the project store is a MEMBERSHIP resource
      // whose every Convex function is signed-in-only. Guests reach this tab by
      // design (see the bare-view branch below), so the flag alone offered them
      // a store they could only be refused from — a listing that fails and an
      // upload button whose mutation cannot land.
      cloudSkillsEnabled={skillsEnabled === true && isMemberActor === true}
    />
  );

  // Hosted guests keep the bare view (no peer Servers tabs to switch to) —
  // same posture as ComputerRoute. Local users ALWAYS get the Servers-page
  // chrome — the switcher is the only way back to Servers.
  if (HOSTED_MODE && !isSignedInMember) {
    return skillsView;
  }

  return (
    <motion.div
      key="skills"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SNAPPY_RAIL}
      className="flex h-full min-h-0 flex-col"
    >
      <ConnectViewHeader
        value="skills"
        previewedHostId={previewedHostId}
        onChange={(next) => {
          if (next === "servers") {
            navigate(routePaths.servers);
          } else if (next === "compare") {
            navigate(routePaths.hostCompare);
          } else if (next === "host" && previewedHostId) {
            navigate(buildHostsPath(previewedHostId));
          } else if (next === "computer") {
            navigate(routePaths.computer);
          }
        }}
      />
      <div className="min-h-0 flex-1">{skillsView}</div>
    </motion.div>
  );
}

export function LearningRoute() {
  const { activeProjectId } = useAppRouteContext();
  return <LearningTab projectId={activeProjectId ?? null} />;
}

export function TasksRoute() {
  const { selectedMCPConfig, appState } = useAppRouteContext();
  return (
    <div className="h-full overflow-hidden">
      <TaskAccountsTab
        serverConfig={selectedMCPConfig}
        serverName={appState.selectedServer}
        isActive
        connectionStatus={
          appState.servers[appState.selectedServer]?.connectionStatus
        }
      />
    </div>
  );
}

export function EventsRoute() {
  const fallback = useCurrentSearchParam("fallback");
  const {
    selectedMCPConfig,
    appState,
    activeProjectId,
    convexProjectId,
    activeHost,
    activeHostId,
  } = useAppRouteContext();
  const eventsEnabled = useEventsEnabledState();
  if (eventsEnabled === false) {
    return (
      <ScopedNavigate
        to={
          fallback === "playground" ? routePaths.playground : routePaths.servers
        }
        replace
      />
    );
  }
  if (eventsEnabled === undefined) return null;
  return (
    <div className="h-full overflow-hidden">
      <EventsTab
        serverConfig={selectedMCPConfig}
        serverName={appState.selectedServer}
        isActive
        connectionStatus={
          appState.servers[appState.selectedServer]?.connectionStatus
        }
        projectId={convexProjectId ?? null}
        localProjectId={activeProjectId ?? null}
        activeHostId={activeHostId ?? null}
        activeHost={activeHost ?? null}
        serverSignedIn={serverHasSignIn(
          appState.servers[appState.selectedServer],
        )}
      />
    </div>
  );
}

/**
 * Triggers run on MCPJam's hosted runner against a project's hosted
 * subscriptions, so the tab needs a signed-in member and a cloud project. It
 * renders its own explanatory empty state otherwise rather than redirecting,
 * so a local user can see what the feature is.
 */
export function EventTriggersRoute() {
  const triggerId = useCurrentSearchParam("triggerId");
  const eventsEnabled = useEventsEnabledState();
  if (eventsEnabled === false) return <ScopedNavigate to={routePaths.servers} replace />;
  if (eventsEnabled === undefined) return null;
  const query = new URLSearchParams({ panel: "events", background: "1" });
  if (triggerId) query.set("triggerId", triggerId);
  return <ScopedNavigate to={`${routePaths.playground}?${query}`} replace />;
}

export function OAuthFlowRoute() {
  const {
    appState,
    displayServerConfigs,
    areServersHydrated,
    setSelectedServer,
    saveServerConfigWithoutConnecting,
    handleConnectWithTokensFromOAuthFlow,
    handleRefreshTokensFromOAuthFlow,
    oauthServerModalNonce,
    oauthDebuggerHasHeaderServers,
  } = useAppRouteContext();

  return (
    <ErrorBoundary
      fallback={({ error, reset }) => {
        const copyDetails = () => {
          const details = formatOAuthDebuggerErrorDetails(error);
          void navigator.clipboard
            ?.writeText(details)
            .then(() => toast.success("Copied OAuth debugger error"))
            .catch(() => toast.error("Could not copy OAuth debugger error"));
        };

        return (
          <div className="flex h-full items-center justify-center p-6">
            <div className="max-w-md space-y-4 text-center">
              <AlertTriangle className="mx-auto size-10 text-destructive" />
              <div className="space-y-2">
                <h2 className="text-lg font-semibold">
                  OAuth Debugger crashed
                </h2>
                <p className="text-sm text-muted-foreground">
                  {redactOAuthDebuggerError(error).message}
                </p>
              </div>
              <div className="flex justify-center gap-2">
                <Button variant="outline" onClick={reset}>
                  Try again
                </Button>
                <Button variant="outline" onClick={copyDetails}>
                  Copy details
                </Button>
              </div>
            </div>
          </div>
        );
      }}
      onError={(error, errorInfo) => {
        const sanitizedError = redactOAuthDebuggerError(error);
        track("oauth_debugger_error_boundary", {
          location: "oauth_flow",
          name: sanitizedError.name,
          message: sanitizedError.message,
          stack: sanitizedError.stack,
          componentStack: redactStackLikeText(errorInfo.componentStack),
        });
      }}
    >
      <OAuthFlowTab
        serverConfigs={displayServerConfigs}
        selectedServerName={appState.selectedServer}
        hasHeaderServers={oauthDebuggerHasHeaderServers}
        areServersHydrated={areServersHydrated}
        onSelectServer={setSelectedServer}
        onSaveServerConfig={saveServerConfigWithoutConnecting}
        onConnectWithTokens={handleConnectWithTokensFromOAuthFlow}
        onRefreshTokens={handleRefreshTokensFromOAuthFlow}
        openProfileModalSignal={oauthServerModalNonce}
      />
    </ErrorBoundary>
  );
}

export function XAAFlowRoute() {
  const {
    appState,
    displayServerConfigs,
    areServersHydrated,
    activeOrganizationId,
    activeProject,
    convexProjectId,
    setSelectedServer,
    saveServerConfigWithoutConnecting,
    xaaServerModalNonce,
    xaaDebuggerHasHeaderServers,
  } = useAppRouteContext();

  return (
    <ErrorBoundary
      fallback={
        <div className="flex items-center justify-center h-full text-muted-foreground">
          Something went wrong in the XAA Debugger. Try refreshing the page.
        </div>
      }
    >
      <XAAFlowTab
        // The saved project catalog (clientId, scopes, hasClientSecret,
        // xaaAuthzIssuer), not the runtime connection entries — the latter
        // drop the persisted OAuth config, so the Configure modal and the
        // runner saw a confidential server as a public client with no issuer.
        serverConfigs={displayServerConfigs}
        selectedServerName={appState.selectedServer}
        hasHeaderServers={xaaDebuggerHasHeaderServers}
        areServersHydrated={areServersHydrated}
        organizationId={activeOrganizationId ?? null}
        projectId={convexProjectId ?? null}
        projectXaaTestDefaults={activeProject?.xaaTestDefaults ?? null}
        onSelectServer={setSelectedServer}
        onSaveServerConfig={saveServerConfigWithoutConnecting}
        openServerModalSignal={xaaServerModalNonce}
      />
    </ErrorBoundary>
  );
}

export function TracingRoute() {
  return <TracingTab />;
}

export function WebmcpInspectorRoute() {
  const webmcpEnabled = useWebmcpInspectorEnabledState();

  // Only redirect on an explicit `false`. While PostHog hydrates the flag is
  // `undefined`, and bouncing then would strand a flagged-in user who
  // cold-loads /webmcp directly — the same hydration race `ComputerRoute`
  // guards against.
  if (webmcpEnabled === false) {
    return <ScopedNavigate to={routePaths.servers} replace />;
  }
  if (webmcpEnabled === undefined) {
    return null;
  }
  return <WebmcpInspectorTab />;
}

export function PlaygroundRoute() {
  const {
    activeHost,
    activeHostId,
    activeProject,
    activeProjectId,
    appState,
    areServersHydrated,
    ensureServersReady,
    evalChatHandoff,
    handleConnect,
    handleUpdateHostContext,
    isAuthenticated,
    isClientConfigSyncPending,
    isSelectedServerSyncing,
    isWorkOsLoading,
    playgroundServerSelectorProps,
    firstRunPlaygroundPrompt,
    onFirstRunPlaygroundReady,
    projectServers,
    remoteFirstRunOnboardingShown,
    selectedMCPConfig,
    setPlaygroundOnboarding,
    setFirstRunPlaygroundPrompt,
    setEvalChatHandoff,
    workOsUser,
    suspendRouteAutoConnect,
  } = useAppRouteContext();

  return (
    <PlaygroundTab
      serverConfig={selectedMCPConfig}
      serverName={appState.selectedServer}
      servers={projectServers}
      activeProjectId={activeProjectId}
      sharedProjectId={activeProject?.sharedProjectId ?? null}
      isSignedInWithWorkOs={!!workOsUser}
      isWorkOsAuthLoading={isWorkOsLoading}
      isConvexAuthenticated={isAuthenticated}
      isProjectProvisioned={Boolean(activeProject?.sharedProjectId)}
      isClientConfigSyncPending={isClientConfigSyncPending}
      areServersHydrated={areServersHydrated}
      hasSeenFirstRunOnboarding={remoteFirstRunOnboardingShown}
      autoConnectFirstRun={false}
      isServerSyncing={isSelectedServerSyncing}
      onConnect={handleConnect}
      onSaveHostContext={handleUpdateHostContext}
      ensureServersReady={ensureServersReady}
      onOnboardingChange={setPlaygroundOnboarding}
      playgroundServerSelectorProps={playgroundServerSelectorProps}
      firstRunPrompt={firstRunPlaygroundPrompt}
      onReady={onFirstRunPlaygroundReady}
      onFirstRunPromptConsumed={() => {
        setFirstRunPlaygroundPrompt(null);
        markFirstRunPlaygroundPromptConsumed();
      }}
      suspendAutoConnect={suspendRouteAutoConnect}
      activeHost={activeHost}
      activeHostId={activeHostId}
      evalChatHandoff={evalChatHandoff}
      onEvalChatHandoffConsumed={(id) =>
        setEvalChatHandoff((current: EvalChatHandoff | null) =>
          current?.id === id ? null : current,
        )
      }
    />
  );
}

export function ProjectSettingsRoute() {
  const {
    activeProjectId,
    activeProject,
    convexProjectId,
    projectServers,
    activeOrganizationName,
    handleUpdateProject,
    handleDeleteProject,
    handleProjectShared,
    defaultHubRoute,
    handleNavigate,
  } = useAppRouteContext();

  return (
    <ProjectSettingsTab
      activeProjectId={activeProjectId}
      project={activeProject}
      convexProjectId={convexProjectId}
      projectServers={projectServers}
      organizationName={activeOrganizationName}
      onUpdateProject={handleUpdateProject}
      onDeleteProject={handleDeleteProject}
      onProjectShared={handleProjectShared}
      onNavigateAway={() => handleNavigate(defaultHubRoute)}
    />
  );
}

export function SettingsRoute() {
  const { activeOrganizationId, handleNavigate } = useAppRouteContext();
  const pathname = normalizePathname(useCurrentPathname());
  if (pathname === "/settings") return <ProfileTab />;
  return (
    <SettingsTab
      activeOrganizationId={activeOrganizationId}
      onNavigate={handleNavigate}
    />
  );
}

export function ApiKeysSettingsRoute() {
  // Personal keys. The organization inventory mounts ApiKeysRoute with an
  // explicit organizationId from OrganizationsTab instead.
  return <ApiKeysRoute />;
}

export function IntegrationsSettingsRoute() {
  const { activeOrganizationId } = useAppRouteContext();
  // No boundary around the page itself: the only query that can throw here is
  // GitHub availability, and `IntegrationsRoute` already wraps that card in its
  // own boundary so a GitHub-side failure hides one card instead of the page.
  // Slack has to stay reachable regardless.
  return activeOrganizationId ? (
    <OrganizationsRoute organizationId={activeOrganizationId}>
      <IntegrationsRoute activeOrganizationId={activeOrganizationId} />
    </OrganizationsRoute>
  ) : (
    <IntegrationsRoute />
  );
}

export function GithubChecksSettingsRoute() {
  const { activeOrganizationId } = useAppRouteContext();
  // The page's queries THROW rather than resolve when the backend cannot answer
  // — the function is not deployed yet, or the caller is not a member of the
  // active org (the backend throws there on purpose; `disabled` would confirm
  // the org exists). Without a boundary that unmounts the whole app.
  //
  // Redirecting matches what an explicit `disabled` already does: a gated
  // surface that cannot confirm it is available is not available. The error is
  // logged rather than swallowed, so a genuine render bug is still visible.
  return (
    <ErrorBoundary
      onError={(error) =>
        console.error("[settings/integrations/github] unavailable:", error)
      }
      fallback={<Navigate to="/settings" replace />}
    >
      <OrganizationsRoute organizationId={activeOrganizationId}>
        <GithubChecksRoute activeOrganizationId={activeOrganizationId} />
      </OrganizationsRoute>
    </ErrorBoundary>
  );
}

/**
 * `/settings/integrations/github/callback` — GitHub's return path, both legs.
 *
 * Same `ErrorBoundary` doctrine as the settings page: this page's actions THROW
 * when the backend cannot answer (not deployed yet, or the caller is not a
 * member), and without a boundary that unmounts the whole app. It redirects to
 * `/settings` for the same reason too — a gated surface that cannot confirm it
 * is available is not available.
 *
 * No `activeOrganizationId` is passed, and none is needed: the browser arrives
 * back from GitHub carrying only query parameters, and which organization the
 * binding belongs to is recovered server-side from the link session. A page
 * that read it from app state could disagree with the session and would then be
 * asserting an organization nobody proved anything about.
 */
export function GithubInstallCallbackSettingsRoute() {
  return (
    <ErrorBoundary
      onError={(error) =>
        console.error(
          "[settings/integrations/github/callback] unavailable:",
          error,
        )
      }
      fallback={<Navigate to="/settings" replace />}
    >
      <GithubInstallCallbackRoute />
    </ErrorBoundary>
  );
}

export function SupportRoute() {
  return <SupportTab />;
}

export function ProfileRoute() {
  return <ProfileTab />;
}

export function OrganizationsRoute({
  children,
  organizationId,
}: { children?: React.ReactNode; organizationId?: string } = {}) {
  const {
    routeOrganizationId,
    routeOrganizationSection,
    checkoutIntentForBilling,
    consumeCheckoutIntent,
    handleOrganizationDeleted,
  } = useAppRouteContext();

  return (
    <OrganizationsTab
      organizationId={organizationId ?? routeOrganizationId}
      children={
        children ??
        (routeOrganizationSection === "integrations" ? (
          <IntegrationsRoute activeOrganizationId={routeOrganizationId} />
        ) : undefined)
      }
      section={routeOrganizationSection ?? "overview"}
      checkoutIntent={checkoutIntentForBilling}
      onCheckoutIntentConsumed={consumeCheckoutIntent}
      onOrganizationDeleted={handleOrganizationDeleted}
    />
  );
}

export function ChatAliasRoute() {
  // Forward the query string: `/chat?conversation=<id>` is what an OAuth return
  // marker or an old bookmark can still carry, and dropping the search here
  // would land the user on an empty Playground with the id already gone.
  //
  // Scoped to the project the alias was reached IN: `<Navigate to="/playground">`
  // would leave the project sub-tree, land on the unscoped legacy route, and
  // re-resolve the project from persisted state — an extra redirect that can
  // arrive at a DIFFERENT project than the link named.
  const { pathname, search } = useCurrentLocationParts();
  return (
    <Navigate
      to={scopeNavigationTarget(`${routePaths.playground}${search}`, pathname)}
      replace
    />
  );
}

export function ServersRedirectRoute() {
  return <ScopedNavigate to={routePaths.servers} replace />;
}

export function HomeRoute() {
  const {
    activeProjectId,
    homeOrganizationId,
    isHomeContextResolving,
  } = useAppRouteContext();
  return (
    <HomeTab
      // Membership-validated org for `/home` (the route carries none, so it is
      // derived from the active project and checked against the org list — see
      // App). Null → the welcome "Get started" state.
      organizationId={homeOrganizationId ?? null}
      projectId={activeProjectId ?? null}
      isContextLoading={isHomeContextResolving}
    />
  );
}

export default function App() {
  const activeTab = useActiveTab();
  const currentOrgRoute = useCurrentOrgRoute();
  usePlanCheckoutReturn(currentOrgRoute?.orgId ?? null);
  const billingLocation = useCurrentLocationParts();
  const navigate = useAppNavigate();
  const [hostsTabSelectedHostId, setHostsTabSelectedHostId] = useState<
    string | null
  >(null);
  // The "active host" is unified: one selection drives the Chat tab, the
  // Servers/Playground/Hosts top-bar preview, and every MCP `initialize`
  // handshake the inspector performs. `usePreviewedHostId` is the canonical
  // storage (localStorage-backed, project-scoped) — useAppState resolves the
  // hydrated config from it internally so consumers see one source of truth.
  const [evalChatHandoff, setEvalChatHandoff] =
    useState<EvalChatHandoff | null>(null);
  const [
    optimisticallyDeletedOrganizationIds,
    setOptimisticallyDeletedOrganizationIds,
  ] = useState<string[]>([]);
  const [playgroundOnboarding, setPlaygroundOnboarding] = useState(false);
  const [settingsMobileOpen, setSettingsMobileOpen] = useState(false);
  const isMobileViewport = useIsMobile();
  const homeChecklistShown = useChecklistChromeStore((s) => s.checklistShown);
  const [firstRunOverlayDismissed, setFirstRunOverlayDismissed] =
    useState(false);
  const [initialFirstRunServerChoiceState] = useState(() =>
    readFirstRunServerChoiceState(),
  );
  const [isInitialFirstRunOAuthReturn] = useState(() => {
    return getFirstRunOAuthReturnServerName() !== null;
  });
  const isFirstRunOAuthReturnActive =
    isInitialFirstRunOAuthReturn && !firstRunOverlayDismissed;
  const [firstRunOverlaySessionStarted, setFirstRunOverlaySessionStarted] =
    useState(isInitialFirstRunOAuthReturn);
  const skipFirstRunWelcome = Boolean(
    initialFirstRunServerChoiceState?.shownAt,
  );
  const shouldRepairFirstRunStartedState =
    initialFirstRunServerChoiceState?.status === "started";
  const [firstRunConnectionState, setFirstRunConnectionState] =
    useState<FirstRunConnectionState>(() => {
      if (
        initialFirstRunServerChoiceState?.status === "started" &&
        initialFirstRunServerChoiceState.attemptedServerName &&
        initialFirstRunServerChoiceState.connectedServerKind
      ) {
        return {
          status: "connected",
          serverName: initialFirstRunServerChoiceState.attemptedServerName,
          serverKind: initialFirstRunServerChoiceState.connectedServerKind,
          toolCount:
            initialFirstRunServerChoiceState.connectedToolCount ?? null,
        };
      }
      if (
        isInitialFirstRunOAuthReturn &&
        initialFirstRunServerChoiceState?.attemptedServerName
      ) {
        const serverName = initialFirstRunServerChoiceState.attemptedServerName;
        return {
          status: "connecting",
          serverName,
          serverKind:
            serverName === EXCALIDRAW_SERVER_NAME ? "demo" : "personal",
        };
      }
      return { status: "idle" };
    });
  const [firstRunPlaygroundPrompt, setFirstRunPlaygroundPrompt] = useState<
    string | null
  >(() =>
    initialFirstRunServerChoiceState?.playgroundPromptPending
      ? PLAYGROUND_FIRST_RUN_PROMPT
      : null,
  );
  const [isOpeningFirstRunPlayground, setIsOpeningFirstRunPlayground] =
    useState(false);
  const [pendingFirstRunConnection, setPendingFirstRunConnection] =
    useState<ServerFormData | null>(null);
  const firstRunConnectionAttemptRef = useRef(0);
  const firstRunAnalyticsContextRef =
    useRef<FirstRunConnectionAnalyticsContext | null>(null);
  const pendingFirstRunAuthorizationRef = useRef<
    | ((
        authorization:
          | boolean
          | Pick<
              ServerFormData,
              | "authMethod"
              | "oauthProtocolMode"
              | "registrationMode"
              | "oauthScopes"
              | "clientId"
              | "clientSecret"
              | "clearClientSecret"
              | "oauthAllowPathScopedIssuer"
            >,
      ) => void)
    | null
  >(null);
  const restoredFirstRunSelectionRef = useRef<string | null>(null);
  const restoredFirstRunServerRef = useRef<string | null>(null);
  const firstRunOAuthReturnServerRef = useRef<string | null>(null);
  const firstRunAuthorizationRetryServerRef = useRef<string | null>(null);
  const firstRunOAuthReconnectServerRef = useRef<string | null>(null);
  // Bumped to ask the active debugger route to open its own "configure server"
  // modal (XAA / OAuth) instead of the generic Add Server modal — see the
  // onAddServerRequested wiring on the header server picker below.
  const [xaaServerModalNonce, setXaaServerModalNonce] = useState(0);
  const [oauthServerModalNonce, setOauthServerModalNonce] = useState(0);
  const [callbackCompleted, setCallbackCompleted] = useState(false);
  const [callbackRecoveryExpired, setCallbackRecoveryExpired] = useState(false);
  const [pendingProjectReturnRecovery, setPendingProjectReturnRecovery] =
    useState<ProjectSignInReturnRecoveryIntent | null>(null);
  const callbackReturnConsumedRef = useRef(false);
  const billingSignInStartedRef = useRef(false);
  /** True after we read valid plan/interval from the current billing entry. */
  const billingCheckoutQueryConsumedRef = useRef(false);
  const [pendingCheckoutIntent, setPendingCheckoutIntent] =
    useState<CheckoutIntent | null>(() => getInitialPendingCheckoutIntent());
  const posthog = usePostHog();
  const learningEnabled = useFeatureFlagEnabled("mcpjam-learning");
  const registryEnabled = useFeatureFlagEnabled("registry-enabled");
  const compatibilityEnabled = useFeatureFlagEnabled("mcpjam-compatibility");

  // Per-tab "hide from this header" list for the OAuth / XAA debugger chip strip.
  // View-only (localStorage) — the x on a chip dismisses it from this header
  // without touching the server's config, tokens, or Convex row.
  const headerHiddenSurface: HeaderSurface | null =
    activeTab === "oauth-flow"
      ? "oauth"
      : activeTab === "xaa-flow"
        ? "xaa"
        : null;
  const { hidden: hiddenHeaderServers, hide: hideHeaderServer } =
    useHiddenHeaderServers(headerHiddenSurface);

  const {
    getAccessToken,
    signIn,
    user: workOsUser,
    isLoading: isWorkOsLoading,
  } = useInspectorAuth();
  const { isAuthenticated, isLoading: isAuthLoading } = useConvexAuth();
  const guestSessionRefusal = useSyncExternalStore(
    subscribeGuestSessionChanges,
    getGuestSessionRefusal,
    () => null,
  );
  const actorKey = useActorKey();
  // Gates the error card's "Report this": reports need an account, and the
  // identity Convex holds (not WorkOS's) is the one the write would run as.
  const isFeedbackMember = useIsMemberActor();
  const isMemberAuthenticated = isOrganizationRouteMemberAuthenticated({
    isConvexAuthenticated: isAuthenticated,
    isWorkOsLoading,
    hasWorkOsUser: Boolean(workOsUser),
    isMemberActor: isFeedbackMember,
  });
  const currentUser = useQuery(
    "users:getCurrentUser" as any,
    isAuthenticated ? ({} as any) : "skip",
  );
  // Keyed off the stored callback context rather than the platform: the
  // scenario runtime (and its OAuth flows) runs on local/desktop builds too,
  // and the completion effect below is already context-gated.
  const [hostedOAuthHandling, setHostedOAuthHandling] = useState(() => {
    const callbackContext = getHostedOAuthCallbackContext();
    return callbackContext != null && callbackContext.surface !== "project";
  });
  const [exitedScenarioChat, setExitedScenarioChat] = useState(false);
  // The published-scenario runtime route (`/user-testing/<slug>/<token>`, plus the
  // sessionStorage fallback that survives the post-redeem token strip) is
  // platform-uniform: it resolves on hosted, local, and desktop builds
  // alike. Capability gating happens downstream — redeem failures surface
  // through ScenarioChatPage's error states — so local dev gets the same
  // share-link and Preview-pane behavior as production.
  const scenarioPathToken = getScenarioPathTokenFromLocation();
  const scenarioSession = readScenarioSession();
  const hostedRouteKind = useMemo(() => {
    if (scenarioPathToken) {
      return "scenario" as const;
    }

    if (scenarioSession) {
      return "scenario" as const;
    }

    return null;
  }, [scenarioPathToken, scenarioSession]);
  const isScenarioChatRoute =
    !exitedScenarioChat && hostedRouteKind === "scenario";

  // Chrome-less vanity surfaces (caniuse.dev, score.mcpjam.com): render
  // full-bleed without the sidebar/header, and suppress first-run onboarding
  // so a visitor lands on the thing they came for. `router.tsx` alone is not
  // enough — without this branch the score page would render inside the app
  // shell, behind the NUX redirect a guest has never seen.
  //
  // Compared with the trailing slash normalized away: the router matches
  // `/embed/score/` as happily as `/embed/score`, so an exact compare would let
  // a hand-typed or link-appended slash render this guest surface inside the
  // full shell — with the onboarding redirect live.
  const barePathname =
    window.location.pathname.length > 1
      ? window.location.pathname.replace(/\/+$/, "")
      : window.location.pathname;
  // A conformance share link is public, so its reader need not have the
  // Conformance beta. The bare `/conformance/shared` is the same page once the
  // token is stripped from the address bar.
  const isConformanceSharedRoute =
    barePathname === routePaths.conformanceShared ||
    barePathname.startsWith(`${routePaths.conformanceShared}/`);
  const isCaniuseSite =
    (barePathname === "/" && isCaniuseLandingHost(window.location.hostname)) ||
    barePathname === routePaths.caniuseCompare ||
    barePathname === routePaths.capabilities ||
    barePathname.startsWith(`${routePaths.capabilities}/`);
  const isBareCaniuseRoute =
    isCaniuseSite ||
    barePathname === routePaths.embedHostCompare ||
    barePathname === routePaths.embedScore ||
    barePathname === routePaths.upgrade ||
    barePathname === routePaths.embedBench ||
    // `/embed/bench/<runId>` is the same chrome-less screen resumed, so the
    // deep link has to clear the shell and the NUX redirect too — otherwise
    // reloading a running benchmark drops the visitor into onboarding.
    barePathname.startsWith(`${routePaths.embedBench}/`) ||
    barePathname.startsWith(`${routePaths.benchResults}/`) ||
    barePathname.startsWith(`${routePaths.scoreResults}/`) ||
    isConformanceSharedRoute ||
    barePathname.startsWith(`${routePaths.evalsShared}/`);
  // The WorkOS Initiate Login URL, where an IdP-initiated login (the Okta app
  // tile) is parked for the instant it takes `LoginInitiationRoute` to start a
  // fresh sign-in. `/login` is not a known tab segment, so it resolves to the
  // `servers` fallback — which is a first-run-eligible route, and a hosted
  // guest session is Convex-authenticated. Without this the onboarding redirect
  // below can fire on the very commit that mounts the route and navigate the
  // visitor to Playground mid-sign-in, stranding exactly the enterprise entry
  // point this route exists to fix.
  const isLoginInitiationRoute = barePathname === routePaths.login;
  // An owner opening a request email, often signed out in a fresh browser,
  // has to stay on the request instead of being sent to Home's welcome.
  const isAccessRequestRoute = isAccessRequestPathname(barePathname);

  const defaultHubRoute = useMemo((): "home" | "connect" | "servers" => {
    return "home";
  }, []);
  const isHostedChatRoute = isScenarioChatRoute;
  // Public pages render without the app's startup screens.
  const skipsAppStartup =
    isHostedChatRoute ||
    (isCaniuseSite && isCaniuseLandingHost(window.location.hostname));
  const locationContext = useContext(UNSAFE_LocationContext);
  const routeOrganizationId = currentOrgRoute?.orgId;
  const routeOrganizationSection = currentOrgRoute?.orgSection;
  const { isEnsuringUser, isUserReady } = useDbUserBootstrapStatus();
  const { sortedOrganizations, isLoading: isLoadingOrganizations } =
    useOrganizationQueries({ isAuthenticated });
  // The org list once it is authoritative. Its membership key resets the
  // telemetry identity grant whenever memberships reload; `undefined` until
  // then, which reads as "still loading", never as "no organizations".
  const loadedOrganizations =
    isAuthenticated && !isLoadingOrganizations
      ? sortedOrganizations
      : undefined;
  useEffect(() => {
    if (isLoadingOrganizations) {
      return;
    }

    setOptimisticallyDeletedOrganizationIds((currentIds) => {
      const nextIds = currentIds.filter((organizationId) =>
        sortedOrganizations.some((org) => org._id === organizationId),
      );
      return nextIds.length === currentIds.length &&
        nextIds.every(
          (organizationId, index) => organizationId === currentIds[index],
        )
        ? currentIds
        : nextIds;
    });
  }, [isLoadingOrganizations, sortedOrganizations]);
  const deletingOrganizationIds = useOrganizationDeletionStore(
    (state) => state.deletingOrganizationIds,
  );
  const effectiveOrganizations = useMemo(
    () =>
      sortedOrganizations.filter(
        (organization) =>
          !deletingOrganizationIds.includes(organization._id) &&
          !optimisticallyDeletedOrganizationIds.includes(organization._id),
      ),
    [
      deletingOrganizationIds,
      optimisticallyDeletedOrganizationIds,
      sortedOrganizations,
    ],
  );
  // Orgs the user may actually open. A `seatPending` org is a paid-seat invite
  // whose membership hasn't linked yet, so every org-scoped query for it is
  // denied server-side — making it active crashed the route
  // (Sentry INSPECTOR-CLIENT-24C). It stays in `effectiveOrganizations` so the
  // switcher can list it as unavailable, but it must never become the
  // active org, by route or by fallback.
  const selectableOrganizations = useMemo(
    () => effectiveOrganizations.filter((org) => !org.seatPending),
    [effectiveOrganizations],
  );
  const hasRouteOrganization = !!routeOrganizationId
    ? selectableOrganizations.some((org) => org._id === routeOrganizationId)
    : false;

  // Handle hosted OAuth callback: claim the callback before any hosted page renders.
  const hostedOAuthAttempts = useRef(new Set<string>());
  useEffect(() => {
    // Wait for Convex/WorkOS auth to settle before deciding signed-in vs guest
    // bearer. On post-redirect mount the first render sees
    // isAuthenticated=false while isAuthLoading=true; routing a signed-in
    // user's completion through the guest-bearer branch materializes a fresh
    // anonymous user with no scenarioAccess row and 403s on
    // /web/oauth/complete + /web/oauth/session/progress, then clears the
    // pending marker so the post-settle re-run can't recover.
    if (isAuthLoading || isWorkOsLoading) {
      return;
    }
    const callbackContext = getHostedOAuthCallbackContext();
    if (!callbackContext || callbackContext.surface === "project") {
      setHostedOAuthHandling(false);
      return;
    }

    // The callback's answer, from the inbox `main.tsx` moved it into before
    // telemetry started. Read, not consumed: the attempt key dedupes re-runs,
    // and `finalizeHostedOAuth` consumes it on the way out.
    const urlParams = readOAuthCallbackParams() ?? new URLSearchParams();
    const code = urlParams.get("code");
    const error = urlParams.get("error");
    const state = urlParams.get("state");
    // 2R-iss: RFC 9207 issuer identification from the callback URL.
    const iss = urlParams.get("iss");

    const attempt = `${state}:${code ?? error}`;
    if (hostedOAuthAttempts.current.has(attempt)) return;
    hostedOAuthAttempts.current.add(attempt);
    setHostedOAuthHandling(true);

    // Which callback this is. Every pending page has the same URL
    // (`?oauth_pending=1`), so the URL cannot tell attempts apart; the inbox's
    // attempt id can, and it is null once the page has left the callback.
    const callbackAttempt = readOAuthCallbackAttempt();
    const finalizeHostedOAuth = (errorMessage?: string | null) => {
      // Ignore a completion after the user has left or started another attempt.
      if (
        window.location.pathname !== "/oauth/callback" ||
        readOAuthCallbackAttempt() !== callbackAttempt
      )
        return;
      if (errorMessage && callbackContext.serverName) {
        void authorizationFlowDigest(state)
          .then((digest) =>
            cancelPendingChatScopeStepUpForCallback(
              callbackContext.serverName,
              errorMessage,
              digest,
              callbackContext.chatAuthContinuationId,
            ),
          )
          .catch((error: unknown) => {
            console.warn(
              "Could not cancel the chat call waiting on this sign-in.",
              error,
            );
          });
      }
      if (callbackContext.serverName) {
        writeHostedOAuthResumeMarker({
          surface: callbackContext.surface,
          serverName: callbackContext.serverName,
          serverUrl: callbackContext.serverUrl,
          errorMessage:
            errorMessage && errorMessage.trim() ? errorMessage : null,
        });
      }

      clearHostedOAuthPendingState();
      localStorage.removeItem(OAUTH_PENDING_STORAGE_KEY);
      localStorage.removeItem("mcp-oauth-return-hash");
      // The code is spent; it must not outlive the route.
      consumeOAuthCallbackParams(callbackAttempt);
      navigateApp(resolveHostedOAuthReturnPath(callbackContext), {
        replace: true,
      });
    };

    if (error || !code) {
      finalizeHostedOAuth(getHostedOAuthCallbackErrorMessage());
      setHostedOAuthHandling(false);
      return;
    }

    const handleLiveOAuthTrace = (oauthTrace: OAuthTrace) => {
      const serverId = callbackContext.serverId ?? callbackContext.serverName;
      if (!serverId) {
        return;
      }
      ingestOAuthTraceLogs({
        serverId,
        serverName: callbackContext.serverName,
        trace: oauthTrace,
      });
    };

    const hasHostedServerContext =
      !!callbackContext.projectId && !!callbackContext.serverId;
    const isGuestScenarioSessionCallback =
      !isAuthenticated &&
      !!callbackContext.scenarioId &&
      !!callbackContext.sessionId;
    // score.mcpjam.com: a guest authorizing a server in their OWN guest
    // project. There is no scenario here, so the scenario branch above can never
    // match — but the completion is otherwise identical, and without this the
    // callback would fall through to the legacy client-side token exchange,
    // which has no hosted server context to exchange against.
    const isGuestScoreCallback =
      !isAuthenticated &&
      callbackContext.surface === "score" &&
      hasHostedServerContext;
    const shouldUseHostedCompletion =
      hasHostedServerContext &&
      (isAuthenticated ||
        isGuestScenarioSessionCallback ||
        isGuestScoreCallback);

    const completeCallback = shouldUseHostedCompletion
      ? (async () => {
          let authorizationHeader: string | undefined;
          if (isGuestScenarioSessionCallback || isGuestScoreCallback) {
            const guestBearerToken = await getGuestBearerToken();
            if (!guestBearerToken) {
              return {
                success: false,
                error: isGuestScoreCallback
                  ? "Your session expired while you were authorizing. Start the scan again."
                  : "Your guest session expired. Reopen the swarm link and try again.",
              };
            }
            authorizationHeader = `Bearer ${guestBearerToken}`;
          } else if (workOsUser) {
            // On scenario routes, `useApiContext` is disabled (App.tsx
            // `enabled: !isHostedChatRoute`), so the module-level apiContext
            // is EMPTY_CONTEXT. authFetch's default header resolver then sees
            // `!apiContext.isAuthenticated && !apiContext.hasSession`, decides
            // the actor is a guest, and attaches a guest bearer — even though
            // the user is WorkOS-signed-in. The backend then materializes a
            // fresh anonymous user and 403s on scenarioAccess lookup. Explicitly
            // attach the WorkOS bearer here so the scenario-route gating of
            // apiContext cannot demote a signed-in user to a guest.
            try {
              const accessToken = await getAccessToken();
              if (accessToken) {
                authorizationHeader = `Bearer ${accessToken}`;
              }
            } catch {
              // Fall through to authFetch default. The callback will retry
              // via the standard error UI if this token fetch fails.
            }
          }

          return completeHostedOAuthCallback(callbackContext, code, {
            callbackState: state,
            callbackIss: iss,
            onTraceUpdate: handleLiveOAuthTrace,
            authorizationHeader,
          });
        })()
      : handleOAuthCallback(code, {
          onTraceUpdate: handleLiveOAuthTrace,
          callbackState: state,
          callbackIss: iss,
        });

    completeCallback
      .then((result) => {
        if (result.success) {
          finalizeHostedOAuth(null);
          return;
        }

        finalizeHostedOAuth(
          sanitizeHostedOAuthErrorMessage(
            result.error,
            "Authorization could not be completed. Try again.",
          ),
        );
      })
      .catch((callbackError) => {
        finalizeHostedOAuth(
          sanitizeHostedOAuthErrorMessage(
            callbackError,
            "Authorization could not be completed. Try again.",
          ),
        );
      })
      .finally(() => {
        setHostedOAuthHandling(false);
      });
  }, [
    isAuthLoading,
    isWorkOsLoading,
    isAuthenticated,
    workOsUser,
    getAccessToken,
    billingLocation.pathname,
    billingLocation.search,
  ]);

  // Retire any in-memory guest bearer the moment WorkOS auth lands. Without
  // this, a guest token minted before sign-in (or during a brief apiContext
  // teardown) can stay in the 30s bearer cache and ride the next /api/web/*
  // call — Convex then rejects MCPJam-model generation as a guest even though
  // the sidebar already shows the signed-in user.
  const previousWorkOsUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    const workOsUserId = workOsUser?.id ?? null;
    if (workOsUserId && previousWorkOsUserIdRef.current !== workOsUserId) {
      clearGuestSession();
      resetTokenCache();
    }
    previousWorkOsUserIdRef.current = workOsUserId;
  }, [workOsUser?.id]);

  // Telemetry attributes to this actor from now on. A layout effect, so the
  // identity grant is cleared before any passive effect — identify, Sentry's
  // scope — runs for the new actor.
  useLayoutEffect(() => {
    setTelemetryActor(actorKey ?? null);
  }, [actorKey]);
  // Name and email follow the backend's identity answer for this actor
  // (set further down, once the contexts in view are known).
  usePostHogIdentify();
  // PostHog's requests to the relay carry the actor's bearer, so the relay can
  // check what each event was captured under (server/routes/relay.ts).
  usePostHogRelayAuth({
    actorKey,
    signedIn: !!workOsUser,
    getAccessToken,
  });
  // Stops replay while on `/results/<token>` — the init-time
  // `disable_session_recording` flag cannot cover in-app navigation into it.
  useSessionRecordingPathGuard();

  useAppLaunchedEvent(actorKey, Boolean(workOsUser));

  // Set the initial theme mode and preset on page load
  const initialThemeMode = getInitialThemeMode();
  const initialThemePreset: ThemePreset = getInitialThemePreset();
  useEffect(() => {
    updateThemeMode(initialThemeMode);
    updateThemePreset(initialThemePreset);
  }, []);

  // Set up Electron OAuth callback handling
  useElectronOAuth();

  const isDebugCallback = isDebugOAuthCallbackPath(window.location.pathname);
  const isOAuthCallback = window.location.pathname === "/callback";
  const isMcpOAuthCallback = window.location.pathname === "/oauth/callback";
  // Project callbacks are completed by `useServerState`, which has its own
  // project-aware restoration path. The App-level hosted flow intentionally
  // excludes them, so its loading gate must too; otherwise this callback can
  // remain on a blank screen while that hook performs the exchange.
  const isProjectMcpOAuthCallback =
    isMcpOAuthCallback &&
    getHostedOAuthCallbackContext()?.surface === "project";
  const electronMcpCallbackUrl = buildElectronMcpCallbackUrl();
  // A guest whose row vanished was most likely promoted in another tab; a
  // reload picks up the shared AuthKit session. The sessionStorage flag allows
  // one reload per tab until a user row is back, and never on a one-shot
  // callback URL or the hosted chat route.
  const [guestReloadUsed, setGuestReloadUsed] = useState(() => {
    try {
      return sessionStorage.getItem(GUEST_ROW_RELOAD_KEY) !== null;
    } catch {
      return true;
    }
  });
  const shouldReloadForMissingGuest =
    !isHostedChatRoute &&
    !isOAuthCallback &&
    !isMcpOAuthCallback &&
    isAuthenticated &&
    !workOsUser &&
    !isWorkOsLoading &&
    currentUser === null &&
    isUserReady &&
    !guestReloadUsed;
  const hasCurrentUser = currentUser != null;
  useEffect(() => {
    if (!shouldReloadForMissingGuest) {
      if (hasCurrentUser && guestReloadUsed) {
        try {
          sessionStorage.removeItem(GUEST_ROW_RELOAD_KEY);
        } catch {
          // Re-arm in memory anyway; setItem below falls back to the setup error.
        }
        setGuestReloadUsed(false);
      }
      return;
    }
    try {
      sessionStorage.setItem(GUEST_ROW_RELOAD_KEY, "1");
    } catch {
      // Without storage there is no loop guard: show the setup error instead.
      setGuestReloadUsed(true);
      return;
    }
    window.location.reload();
    // A cancelled unload leaves the page alive: fall back to the setup error.
    const fallback = window.setTimeout(() => setGuestReloadUsed(true), 10_000);
    return () => window.clearTimeout(fallback);
  }, [shouldReloadForMissingGuest, hasCurrentUser, guestReloadUsed]);

  useEffect(() => {
    if (!isOAuthCallback) {
      callbackReturnConsumedRef.current = false;
      setPendingProjectReturnRecovery(null);
      setCallbackCompleted(false);
      setCallbackRecoveryExpired(false);
      return;
    }

    // `/callback` without auth params after auth settled is a dead-end state.
    // Return to the shell so the user can start a fresh sign-in without
    // discarding the intended post-login destination.
    if (
      !window.location.search &&
      !isWorkOsLoading &&
      !workOsUser &&
      !isAuthLoading &&
      !isAuthenticated
    ) {
      clearHostedCallbackRetryState();
      window.history.replaceState({}, "", "/");
      setCallbackCompleted(true);
      setCallbackRecoveryExpired(false);
      return;
    }

    // A guest session is also Convex-authenticated. For billing returns, wait
    // for AuthKit to expose the real WorkOS user before consuming the return;
    // otherwise the guest identity can restore `/billing` and start the same
    // sign-in flow again while the successful login is still settling.
    const isBillingReturnWaitingForWorkOs =
      !!readPersistedCheckoutIntent() &&
      !!readBillingSignInReturnPath() &&
      !workOsUser;
    // Convex can still be authenticated as a guest while AuthKit settles.
    // Preserve the scenario and generic app return destinations until the
    // account sign-in completes.
    const isScenarioReturnWaitingForWorkOs =
      !!readScenarioSignInReturnPath() && (!workOsUser || isWorkOsLoading);
    const isAppReturnWaitingForWorkOs =
      !!readAppSignInReturnPath() && (!workOsUser || isWorkOsLoading);
    if (
      isBillingReturnWaitingForWorkOs ||
      isScenarioReturnWaitingForWorkOs ||
      isAppReturnWaitingForWorkOs
    )
      return;

    // Select the return exactly once after AuthKit + Convex auth settle. A
    // project-scoped return stays on `/callback` until the database user and
    // first authoritative membership response are ready below.
    if (
      !isAuthLoading &&
      !isWorkOsLoading &&
      (!projectTransitionRecovery.store.getState().marker || !!workOsUser) &&
      isAuthenticated &&
      !callbackReturnConsumedRef.current
    ) {
      callbackReturnConsumedRef.current = true;
      const { restoredPath, projectReturnIntent } =
        consumeCallbackProjectReturn();
      if (projectReturnIntent) {
        setPendingProjectReturnRecovery(projectReturnIntent);
        return;
      }
      // `navigateApp`, not `history.replaceState`: a raw history write leaves
      // the ROUTER matched on `/callback` while the address bar says
      // `/p/<id>/evals/...`, so the project boundary never mounts and the URL
      // that was just restored decides nothing. This is what makes the
      // complete canonical URL survive the round trip.
      navigateApp(restoredPath, { replace: true });
      setCallbackCompleted(true);
      setCallbackRecoveryExpired(false);
    }
  }, [
    isOAuthCallback,
    isAuthLoading,
    isAuthenticated,
    isWorkOsLoading,
    workOsUser,
  ]);

  // One deadline covers both session bootstrap and the authoritative project
  // response. Dependency changes must not restart it while either is pending.
  useEffect(() => {
    if (!isOAuthCallback || callbackCompleted) return;
    const timeout = window.setTimeout(() => {
      setCallbackRecoveryExpired(true);
    }, 15000);
    return () => window.clearTimeout(timeout);
  }, [isOAuthCallback, callbackCompleted]);

  const handleRetryCallbackSignIn = useCallback(() => {
    if (pendingProjectReturnRecovery) {
      writeAppSignInReturnPath(pendingProjectReturnRecovery.path);
    }
    clearHostedCallbackRetryState();
    callbackReturnConsumedRef.current = false;
    setPendingProjectReturnRecovery(null);
    window.history.replaceState({}, "", "/");
    setCallbackCompleted(true);
    setCallbackRecoveryExpired(false);
    queueMicrotask(() => {
      signIn();
    });
  }, [pendingProjectReturnRecovery, signIn]);

  const handleReloadFromCallback = useCallback(() => {
    clearHostedCallbackRetryState();
    window.location.assign("/");
  }, []);

  const {
    appState,
    isLoading,
    isLoadingRemoteProjects,
    areServersHydrated,
    projectServers,
    displayServerConfigs,
    connectedOrConnectingServerConfigs,
    selectedMCPConfig,
    selectedServerEntry,
    isSelectedServerSyncing,
    handleConnect,
    handleDisconnect: disconnectRuntimeServer,
    handleRuntimeDisconnect,
    clearAutoOAuthEscalation,
    handleReconnect,
    reconnectServerWithResult,
    reconnectServerForClientSwitch,
    ensureServersReady,
    signInToMock,
    ensureHostedServerIdsForNames,
    isConnectionPreflightPending,
    syncAgentStatus,
    handleUpdate,
    handleRemoveServer,
    setSelectedServer,
    setSelectedMCPConfigs,
    toggleServerSelection,
    projects,
    activeProjectId,
    handleSwitchProject,
    handleCreateProject,
    handleLeaveProject,
    handleUpdateProject,
    handleUpdateHostContext,
    handleDeleteProject,
    handleProjectShared,
    saveServerConfigWithoutConnecting,
    handleConnectWithTokensFromOAuthFlow,
    handleRefreshTokensFromOAuthFlow,
    activeOrganizationId,
    setActiveOrganizationId,
    clearConvexActiveProjectSelection,
    clearLocalFallbackProjectSelection,
    pendingDashboardOAuth,
    clearPendingDashboardOAuth,
    isCloudSyncActive,
    persistRuntimeServerToProjectIfNeeded,
    // Connect-screen inspector commands (`ui_add_server` & co) delegate to
    // these — the same handles the Connect screen's own buttons use.
    connectServerWithResult,
    handleRemoveServer: handleRemoveServerAction,
    activeMcpProfile,
    activeHost,
    activeHostId,
    isActiveHostSelectionHydrated,
    setActiveHostId,
  } = useAppState({
    currentUserId: workOsUser?.id ?? null,
    isWorkOsLoading,
    currentActorKey: actorKey,
    hasOrganizations: selectableOrganizations.length > 0,
    isLoadingOrganizations,
    validOrganizations: selectableOrganizations,
    routeOrganizationId: hasRouteOrganization ? routeOrganizationId : undefined,
    requestSignIn: (returnPath) => {
      // Ordinary app sign-in: remember the whole current URL — project
      // segment, query and hash included — so the round trip through WorkOS
      // returns to the exact page, not to the app's front door.
      if (returnPath) writeAppSignInReturnPath(returnPath);
      else captureAppSignInReturnPath();
      void signIn();
    },
  });
  const handleDisconnect = useCallback(
    (name: string) => disconnectRuntimeServer(name, { notifyOtherTabs: true }),
    [disconnectRuntimeServer],
  );
  const activeProject = projects[activeProjectId];
  const convexProjectId = activeProject?.sharedProjectId ?? null;
  const { serversById } = useProjectServers({
    isAuthenticated,
    projectId: convexProjectId,
  });
  const hostedServerIdsByName = useMemo(
    () =>
      Object.fromEntries(
        Array.from(serversById.entries()).map(([id, name]) => [name, id]),
      ),
    [serversById],
  );
  // Every sign-out runs this: WorkOS can redirect before useAppState's own
  // auth-scope cleanup gets a chance to run.
  const disconnectRuntimeServersForAuthExit = useCallback(async () => {
    const inspection = useWebmcpInspectorStore.getState();
    if (
      inspection.session &&
      !inspection.session.sessionId.startsWith("hosted:")
    ) {
      await inspection.closeSession();
    }
    const serverNames = Object.keys(appState.servers);
    const cleanupPromise = Promise.allSettled([
      Promise.allSettled(
        serverNames.map((serverName) => disconnectRuntimeServer(serverName)),
      ),
      disconnectAllRuntimeServers(),
    ]);
    let timeoutId: number | undefined;
    const timeoutPromise = new Promise<void>((resolve) => {
      timeoutId = window.setTimeout(
        resolve,
        AUTH_EXIT_RUNTIME_CLEANUP_TIMEOUT_MS,
      );
    });

    try {
      await Promise.race([cleanupPromise, timeoutPromise]);
    } finally {
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
      }
    }
  }, [appState.servers, disconnectRuntimeServer]);
  useAuthExitCleanup(disconnectRuntimeServersForAuthExit);
  const handleInspectorScopeStepUp = useCallback(
    (event: {
      serverId: string;
      requiredScope?: string;
      resourceMetadataUrl?: string;
    }) => {
      const server = resolveScopeStepUpServer(appState, {
        serverId: event.serverId,
      });
      // The harness delivers a turn's 403 out-of-band, but it is still a CHAT
      // step-up: redirecting here while the turn streams loses the transcript
      // just the same. Same queue as the stream-part channel, so whichever of
      // the two arrives second is deduped rather than doubling the redirect.
      // Outside a turn this is exactly `driveScopeStepUp`.
      driveChatScopeStepUp(server, {
        requiredScope: event.requiredScope,
        resourceMetadataUrl: event.resourceMetadataUrl,
      });
    },
    [appState],
  );
  useInspectorCommandBus({ onScopeStepUp: handleInspectorScopeStepUp });
  // Dev commands (launchInspector, the Vite plugin) attach their server here.
  const launcherSignedIn = Boolean(workOsUser) && isCloudSyncActive;
  useLauncherAttach({
    enabled: !HOSTED_MODE,
    // The developer's sign-in, not whether this tab has loaded: a signed-in
    // tab still loading its project must not ask them to sign in.
    signedIn: Boolean(workOsUser),
    // Only once the project's saved servers have loaded: before that a
    // same-name server the project already has is invisible to the tab.
    project:
      launcherSignedIn && areServersHydrated && activeProject?.sharedProjectId
        ? { id: activeProject.sharedProjectId, name: activeProject.name }
        : null,
    servers: projectServers,
    selectedServer: appState.selectedServer,
    saveAndConnect: (formData, onSaved) =>
      handleConnect(formData, {
        suppressSuccessToast: true,
        onConfigSaved: onSaved,
      }),
    connectSaved: (serverName) =>
      reconnectServerWithResult(serverName, { suppressSuccessToast: true }),
    saveWithoutConnecting: async (formData) =>
      (await saveServerConfigWithoutConnecting(formData)) !== false,
    removeServer: (serverName) => handleRemoveServer(serverName),
    disconnectServer: (serverName) => handleDisconnect(serverName),
    selectServer: setSelectedServer,
    requestSignIn: () => {
      captureAppSignInReturnPath();
      void signIn();
    },
  });
  // MCPJam UI tools: registered in both modes; the always-available side
  // panel drives whichever inspector surface is open, so registration lives
  // at the App root. Disabled on the standalone scenario chat route: its end
  // user is not the inspector operator, so inspector-driving tools must not
  // exist on that page — for either agent below.
  useRegisterUiTools({ enabled: !isScenarioChatRoute });
  // The same tools, published to whatever WebMCP agent the browser is running
  // (`document.modelContext`), so an external agent can operate the inspector
  // without anyone opening Ask MCPJam. Subscribes to the registry, so a
  // surface's mount-scoped tools follow their screen. A no-op where the
  // browser has no WebMCP API.
  usePublishNativeUiTools({ enabled: !isScenarioChatRoute });
  // One-time migration from legacy localStorage state to Convex. No-op in
  // hosted mode and after the first successful run; safe to keep in the tree.
  useLocalStateMigration({
    isAuthenticated,
    isUserBootstrapping: isAuthenticated && !isUserReady,
    organizationId: activeOrganizationId,
  });
  usePostHogOrgContext(activeOrganizationId);
  useSentryOrgContext(activeOrganizationId);
  const oauthDebuggerServersRef = useRef(appState.servers);
  oauthDebuggerServersRef.current = appState.servers;
  const projectServersRef = useRef(projectServers);
  projectServersRef.current = projectServers;
  const selectedServerRef = useRef(appState.selectedServer);
  selectedServerRef.current = appState.selectedServer;
  // Publish the current selection for the agent's per-turn orientation block,
  // which is built in a hook that can't reach app state (ui-context-source).
  // `selectedServer` uses the string "none" as its no-selection sentinel —
  // excluded here so the model isn't told a server literally named "none" is
  // selected.
  useEffect(() => {
    const names = appState.selectedMultipleServers.length
      ? appState.selectedMultipleServers
      : appState.selectedServer && appState.selectedServer !== "none"
        ? [appState.selectedServer]
        : [];
    publishSelectedServerNames(names);
  }, [appState.selectedMultipleServers, appState.selectedServer]);
  const persistRuntimeServerToProjectRef = useRef(
    persistRuntimeServerToProjectIfNeeded,
  );
  persistRuntimeServerToProjectRef.current =
    persistRuntimeServerToProjectIfNeeded;
  // Action-layer handles for the Connect-screen inspector commands. Refs,
  // like the ones above, so the handler-registration effect doesn't tear
  // down and re-register on every render these identities change.
  const connectServerWithResultRef = useRef(connectServerWithResult);
  connectServerWithResultRef.current = connectServerWithResult;
  const handleDisconnectRef = useRef(handleDisconnect);
  handleDisconnectRef.current = handleDisconnect;
  const handleRemoveServerRef = useRef(handleRemoveServerAction);
  handleRemoveServerRef.current = handleRemoveServerAction;
  const getInspectorServerState = useCallback((serverName: string) => {
    const runtimeServer = oauthDebuggerServersRef.current[serverName];
    const projectServer = projectServersRef.current[serverName];
    const server = runtimeServer ?? projectServer;
    return server ? { runtimeServer, projectServer, server } : null;
  }, []);
  useEffect(() => {
    return subscribeToOAuthDebuggerRequests(({ serverName }) => {
      const matchedServerName = Object.entries(
        oauthDebuggerServersRef.current,
      ).find(
        ([name, server]) => name === serverName || server.name === serverName,
      )?.[0];

      if (
        matchedServerName &&
        matchedServerName !== selectedServerRef.current
      ) {
        setSelectedServer(matchedServerName);
      }
    });
  }, [setSelectedServer]);
  const activeOrganizationName = effectiveOrganizations.find(
    (org) => org._id === activeOrganizationId,
  )?.name;
  const hostedShellGateState = resolveHostedShellGateState({
    hostedMode: HOSTED_MODE,
    isConvexAuthLoading: isAuthLoading,
    isConvexAuthenticated: isAuthenticated,
    isWorkOsLoading,
    hasWorkOsUser: !!workOsUser,
  });
  const baseHostedShellGateState = hostedShellGateState;
  const pendingDashboardOAuthServer = pendingDashboardOAuth
    ? projectServers[pendingDashboardOAuth.serverName]
    : null;
  const shouldShowPendingDashboardOAuthGate =
    !!pendingDashboardOAuth && !pendingDashboardOAuthServer;
  const effectiveHostedShellGateState = isFirstRunOAuthReturnActive
    ? "ready"
    : shouldShowPendingDashboardOAuthGate
      ? "project-loading"
      : baseHostedShellGateState;
  const pendingDashboardOAuthMessage = pendingDashboardOAuth
    ? `Finishing OAuth sign-in for ${pendingDashboardOAuth.serverName}...`
    : undefined;
  const isReturningFirstRunOAuth =
    initialFirstRunServerChoiceState?.status === "started" &&
    pendingDashboardOAuth?.serverName ===
      initialFirstRunServerChoiceState.attemptedServerName;
  useEffect(() => {
    if (isReturningFirstRunOAuth && pendingDashboardOAuth) {
      firstRunOAuthReturnServerRef.current = pendingDashboardOAuth.serverName;
    }
  }, [isReturningFirstRunOAuth, pendingDashboardOAuth]);
  const hasAnyFirstRunBlockingProjectServers = Object.keys(projectServers).some(
    (serverName) => serverName !== EXCALIDRAW_SERVER_NAME,
  );
  // A first attempt creates its project server record before the real MCP
  // handshake begins. Keep the overlay mounted while that attempt is active so
  // a failed handshake can return the user to its editable recovery form.
  const isFirstRunConnectionActive = firstRunConnectionState.status !== "idle";
  const remoteFirstRunOnboardingShown =
    currentUser == null
      ? undefined
      : currentUser.hasSeenOnboarding === true ||
        currentUser.hasCompletedOnboarding === true;
  // A signed-in user counts as "new" (and thus gets the first-run Playground
  // redirect) only when their account was created on/after the rollout cutoff.
  // This keeps every pre-existing account on Home even if its onboarding flag
  // was never set, while still sending brand-new signups to Playground.
  const isNewSignedInAccount =
    !!workOsUser &&
    currentUser?.isAnonymous !== true &&
    typeof currentUser?.createdAt === "number" &&
    currentUser.createdAt >= FIRST_RUN_PLAYGROUND_ROLLOUT_MS;
  const isHostedDefaultRoute =
    activeTab === "home" || activeTab === "servers" || activeTab === "clients";
  const shouldHoldHostedDefaultRouteForAuth =
    HOSTED_MODE &&
    !skipsAppStartup &&
    isHostedDefaultRoute &&
    hostedShellGateState === "auth-loading";
  // Auth is done and nobody is signed in: the guest was refused, its
  // bootstrap ran out of retries, or its token was rejected. None of these
  // resolve on their own, and the first-run redirect needs `isAuthenticated`,
  // so there is nothing to wait for — holding here only hides the sign-in
  // banner behind a spinner that never ends.
  const isSettledSignedOut =
    !isWorkOsLoading && !workOsUser && !isAuthLoading && !isAuthenticated;
  // A signed-in user whose org list loaded empty (e.g. they deleted their only
  // org) never gets a project: the project state pins the id to "none". Home
  // shows its "Get started" state for them, so there is nothing to wait for.
  // Guests are excluded: they have no orgs by design and do get a project.
  const isSignedInWithoutOrganization =
    !!workOsUser &&
    isAuthenticated &&
    !isLoadingOrganizations &&
    selectableOrganizations.length === 0;
  const shouldHoldHostedHomeRouteForAppReady =
    HOSTED_MODE &&
    !skipsAppStartup &&
    activeTab === "home" &&
    effectiveHostedShellGateState === "ready" &&
    !isSettledSignedOut &&
    (isAuthLoading ||
      !isAuthenticated ||
      isLoadingRemoteProjects ||
      !areServersHydrated ||
      ((!activeProjectId || activeProjectId === "none") &&
        !isSignedInWithoutOrganization));
  const openFirstRunServerConnection = useCallback(
    async (draft: FirstRunServerDraft) => {
      // A token retry or edited submission replaces any OAuth authorization
      // challenge that is currently awaiting the user's decision.
      pendingFirstRunAuthorizationRef.current?.(false);
      pendingFirstRunAuthorizationRef.current = null;
      firstRunOAuthReturnServerRef.current = null;
      const attemptId = ++firstRunConnectionAttemptRef.current;
      const authorizationServerName =
        firstRunConnectionState.status === "authorization-required"
          ? firstRunConnectionState.serverName
          : "";
      const effectiveServerName = draft.name.trim() || authorizationServerName;
      const savedServer =
        projectServers[effectiveServerName] ??
        appState.servers[effectiveServerName];
      const savedHttpUrl =
        savedServer?.config && "url" in savedServer.config
          ? String(savedServer.config.url)
          : "";
      const effectiveUrlOrCommand = draft.urlOrCommand.trim() || savedHttpUrl;
      const stdioCommand = parseCommandInput(effectiveUrlOrCommand);
      const authorizationHeader =
        draft.authentication === "bearer" && draft.bearerToken?.trim()
          ? `Bearer ${draft.bearerToken.trim()}`
          : undefined;
      const clearSavedBearer =
        draft.authentication !== "bearer" &&
        savedServer?.hasBearerToken === true;
      let headerPatch: Record<string, string> | undefined;
      if (authorizationHeader || clearSavedBearer) {
        const failHeaderLoad = (error: string) => {
          setFirstRunConnectionState({
            status:
              firstRunAuthorizationRetryServerRef.current ===
              effectiveServerName
                ? "authorization-required"
                : "failed",
            serverName: effectiveServerName,
            serverKind: "personal",
            error,
          });
        };
        const savedRequestHeaders =
          savedServer?.config && "requestInit" in savedServer.config
            ? savedServer.config.requestInit?.headers
            : undefined;
        let existingHeaders = savedRequestHeaders
          ? Object.fromEntries(new Headers(savedRequestHeaders).entries())
          : undefined;
        if (
          savedServer?.hasHeaders &&
          (!existingHeaders || Object.keys(existingHeaders).length === 0)
        ) {
          const serverId = hostedServerIdsByName[effectiveServerName];
          if (!convexProjectId || !serverId) {
            failHeaderLoad(
              "Saved server headers are still loading. Try again before changing authentication.",
            );
            return;
          }
          try {
            existingHeaders =
              (
                await fetchServerSecrets({
                  projectId: convexProjectId,
                  serverId,
                })
              ).headers ?? undefined;
          } catch {
            if (firstRunConnectionAttemptRef.current !== attemptId) return;
            failHeaderLoad(
              "Couldn't load this server's saved headers. Try again before changing authentication.",
            );
            return;
          }
          if (!existingHeaders) {
            if (firstRunConnectionAttemptRef.current !== attemptId) return;
            failHeaderLoad(
              "Couldn't load this server's saved headers. Try again before changing authentication.",
            );
            return;
          }
        }
        if (firstRunConnectionAttemptRef.current !== attemptId) return;
        headerPatch = Object.fromEntries(
          Object.entries(existingHeaders ?? {}).filter(
            ([key]) => key.toLowerCase() !== "authorization",
          ),
        );
        if (authorizationHeader)
          headerPatch.Authorization = authorizationHeader;
      }
      const formData: ServerFormData = {
        name: effectiveServerName,
        type: draft.transport,
        ...(draft.transport === "http"
          ? { url: effectiveUrlOrCommand }
          : {
              command: stdioCommand.command,
              args: stdioCommand.args,
            }),
        useOAuth:
          draft.authentication === "auto" || draft.authentication === "oauth",
        useXaa: draft.authentication === "xaa",
        authMethod: draft.authentication,
        oauthProtocolMode: draft.oauthProtocolMode,
        registrationMode: draft.registrationMode,
        oauthScopes: draft.oauthScopes,
        clientId: draft.clientId,
        clientSecret: draft.clientSecret,
        hasClientSecret: draft.hasStoredClientSecret,
        clearClientSecret: draft.clearClientSecret,
        oauthAllowPathScopedIssuer: draft.oauthAllowPathScopedIssuer,
        xaaClientAuth: draft.xaaClientAuth,
        xaaAuthzIssuer: draft.xaaAuthzIssuer,
        xaaAllowPathScopedIssuer: draft.xaaAllowPathScopedIssuer,
        xaaSubject: draft.xaaSubject,
        xaaEmail: draft.xaaEmail,
        authServerMode: draft.authentication === "xaa" ? "mcpjam" : undefined,
        ...(headerPatch
          ? { headers: headerPatch, secretPatch: { headers: headerPatch } }
          : {}),
      };
      const analyticsContext = firstRunAnalyticsContextFromDraft(
        "personal",
        formData,
      );
      firstRunAnalyticsContextRef.current = analyticsContext;
      trackFirstRunServerSelected(analyticsContext);
      const validationError =
        (authorizationHeader && draft.transport === "http"
          ? validateBearerTargetUrl(effectiveUrlOrCommand)
          : null) ?? validateServerFormData(formData);
      if (validationError) {
        trackFirstRunConnectionFailed(analyticsContext, "validation");
        setFirstRunConnectionState({
          status:
            firstRunAuthorizationRetryServerRef.current === formData.name
              ? "authorization-required"
              : "failed",
          serverName: formData.name,
          serverKind: "personal",
          error: validationError,
        });
        return;
      }

      markFirstRunServerChoiceStarted(formData.name);
      setPendingFirstRunConnection(formData);
      setFirstRunConnectionState({
        status: "preparing",
        serverName: formData.name,
        serverKind: "personal",
      });
    },
    [
      appState.servers,
      convexProjectId,
      firstRunConnectionState,
      hostedServerIdsByName,
      projectServers,
    ],
  );

  const connectFirstRunDemo = useCallback(() => {
    firstRunOAuthReturnServerRef.current = null;
    const analyticsContext = firstRunAnalyticsContextFromDraft(
      "demo",
      EXCALIDRAW_SERVER_CONFIG,
    );
    firstRunAnalyticsContextRef.current = analyticsContext;
    trackFirstRunServerSelected(analyticsContext);
    firstRunConnectionAttemptRef.current += 1;
    markFirstRunServerChoiceStarted(EXCALIDRAW_SERVER_CONFIG.name);
    setPendingFirstRunConnection(EXCALIDRAW_SERVER_CONFIG);
    setFirstRunConnectionState({
      status: "preparing",
      serverName: EXCALIDRAW_SERVER_NAME,
      serverKind: "demo",
    });
  }, []);

  // Hosted project creation is asynchronous. `handleConnect` deliberately
  // rejects earlier attempts with "Finishing setup." because it needs the
  // shared Convex project id. Keep the selected server here and launch the
  // normal save, handshake, compatibility, and tool-discovery path as soon as
  // that project is available instead of surfacing an unusable connection UI.
  const isFirstRunProjectReady =
    !isConnectionPreflightPending && (!HOSTED_MODE || isAuthenticated);
  useEffect(() => {
    if (
      !HOSTED_MODE ||
      !isSettledSignedOut ||
      firstRunConnectionState.status !== "preparing"
    )
      return;
    setPendingFirstRunConnection(null);
    setFirstRunConnectionState({
      status: "failed",
      serverName: firstRunConnectionState.serverName,
      serverKind: firstRunConnectionState.serverKind,
      error:
        "Your session could not be established. Sign in, then try connecting again.",
    });
  }, [isSettledSignedOut, firstRunConnectionState]);
  const requestFirstRunOAuthAuthorization = useCallback(
    (serverName: string, attemptId: number) =>
      new Promise<
        | boolean
        | Pick<
            ServerFormData,
            | "authMethod"
            | "oauthProtocolMode"
            | "registrationMode"
            | "oauthScopes"
            | "clientId"
            | "clientSecret"
            | "clearClientSecret"
            | "oauthAllowPathScopedIssuer"
          >
      >((resolve) => {
        if (firstRunConnectionAttemptRef.current !== attemptId) {
          resolve(false);
          return;
        }
        pendingFirstRunAuthorizationRef.current?.(false);
        pendingFirstRunAuthorizationRef.current = resolve;
        setFirstRunConnectionState((current) => ({
          status: "authorization-required",
          serverName,
          serverKind:
            current.status === "idle"
              ? serverName === EXCALIDRAW_SERVER_NAME
                ? "demo"
                : "personal"
              : current.serverKind,
        }));
      }),
    [],
  );
  const authorizeFirstRunConnection = useCallback(
    (draft: FirstRunServerDraft) => {
      const resolve = pendingFirstRunAuthorizationRef.current;
      const serverName =
        firstRunConnectionState.status === "authorization-required"
          ? firstRunConnectionState.serverName
          : null;
      if (!serverName) return;
      firstRunAuthorizationRetryServerRef.current = serverName;
      setFirstRunConnectionState((current) =>
        current.status === "authorization-required"
          ? { ...current, status: "connecting" }
          : current,
      );
      if (resolve) {
        pendingFirstRunAuthorizationRef.current = null;
        if (
          draft.authentication === "oauth" ||
          draft.authentication === "auto"
        ) {
          resolve({
            authMethod: draft.authentication,
            oauthProtocolMode: draft.oauthProtocolMode,
            registrationMode: draft.registrationMode,
            oauthScopes: draft.oauthScopes,
            clientId: draft.clientId,
            clientSecret: draft.clientSecret,
            clearClientSecret: draft.clearClientSecret,
            oauthAllowPathScopedIssuer: draft.oauthAllowPathScopedIssuer,
          });
        } else {
          resolve(false);
          openFirstRunServerConnection(draft);
        }
        return;
      }

      // After an OAuth round trip the original authorization promise no longer
      // exists. Start a fresh first-run attempt so the settings selected in the
      // inline authentication editor are applied before retrying. Reconnecting
      // the saved row directly would silently discard those edits.
      clearAutoOAuthEscalation(serverName);
      openFirstRunServerConnection(draft);
    },
    [
      clearAutoOAuthEscalation,
      firstRunConnectionState,
      openFirstRunServerConnection,
    ],
  );

  useEffect(() => {
    if (
      !pendingFirstRunConnection ||
      firstRunConnectionState.status !== "preparing" ||
      !isFirstRunProjectReady
    ) {
      return;
    }

    setPendingFirstRunConnection(null);
    setFirstRunConnectionState({
      status: "connecting",
      serverName: pendingFirstRunConnection.name,
      serverKind: firstRunConnectionState.serverKind,
    });
    const attemptId = firstRunConnectionAttemptRef.current;
    const analyticsContext = firstRunAnalyticsContextFromDraft(
      firstRunConnectionState.serverKind,
      pendingFirstRunConnection,
    );
    firstRunAnalyticsContextRef.current = analyticsContext;
    trackFirstRunConnectionStarted(analyticsContext);
    void handleConnect(pendingFirstRunConnection, {
      suppressErrorToast: true,
      suppressSuccessToast: true,
      requestOAuthAuthorization: (serverName) =>
        requestFirstRunOAuthAuthorization(serverName, attemptId),
    });
  }, [
    firstRunConnectionState.status,
    handleConnect,
    isFirstRunProjectReady,
    pendingFirstRunConnection,
    requestFirstRunOAuthAuthorization,
  ]);

  useEffect(() => {
    if (firstRunConnectionState.status !== "connecting") return;
    const serverName = firstRunConnectionState.serverName;
    if (firstRunOAuthReturnServerRef.current !== serverName) return;
    if (pendingDashboardOAuth) return;
    const server = appState.servers[serverName];
    if (
      server?.connectionStatus === "connected" ||
      server?.connectionStatus === "failed" ||
      firstRunOAuthReconnectServerRef.current === serverName
    ) {
      return;
    }

    // The callback owner normally publishes the terminal runtime row. If it
    // has released its marker without doing so, retry exactly once rather than
    // leaving first-run onboarding on an endless spinner.
    firstRunOAuthReconnectServerRef.current = serverName;
    const attemptId = firstRunConnectionAttemptRef.current;
    void reconnectServerWithResult(serverName, {
      forceOAuthFlow: false,
      // OAuth has already returned to onboarding. This recovery pass may use
      // the credential that was just stored, but it must never launch a
      // second interactive flow (or its generic Authorize toast) while the
      // onboarding modal is still waiting for a terminal result.
      allowInteractiveOAuthFlow: false,
      suppressErrors: true,
      suppressSuccessToast: true,
    })
      .then((result) => {
        // "superseded": a newer connect owns the outcome and will publish the
        // terminal runtime row, so this is not a failure.
        if (result.status === "connected" || result.status === "superseded") {
          return;
        }
        if (firstRunConnectionAttemptRef.current !== attemptId) return;
        firstRunOAuthReconnectServerRef.current = null;
        setFirstRunConnectionState({
          status: "authorization-required",
          serverName,
          serverKind:
            serverName === EXCALIDRAW_SERVER_NAME ? "demo" : "personal",
          error: sanitizeHostedOAuthErrorMessage(
            result.error,
            "MCPJam could not verify the server after authorization. Try again.",
          ),
        });
      })
      .catch((error: unknown) => {
        if (firstRunConnectionAttemptRef.current !== attemptId) return;
        firstRunOAuthReconnectServerRef.current = null;
        setFirstRunConnectionState({
          status: "authorization-required",
          serverName,
          serverKind:
            serverName === EXCALIDRAW_SERVER_NAME ? "demo" : "personal",
          error: sanitizeHostedOAuthErrorMessage(
            error instanceof Error ? error.message : undefined,
            "MCPJam could not verify the server after authorization. Try again.",
          ),
        });
      });
  }, [
    appState.servers,
    firstRunConnectionState,
    reconnectServerWithResult,
    pendingDashboardOAuth,
  ]);

  useEffect(() => {
    if (
      !isReturningFirstRunOAuth ||
      !pendingDashboardOAuth ||
      firstRunConnectionState.status !== "idle"
    ) {
      return;
    }

    // OAuth leaves the app, so the in-memory connection state is lost even
    // though the first-run attempt and OAuth callback marker both survive.
    // Re-arm the normal observer so callback success reaches the connected
    // handoff and callback failure reaches the editable recovery form.
    setFirstRunConnectionState({
      status: "connecting",
      serverName: pendingDashboardOAuth.serverName,
      serverKind:
        pendingDashboardOAuth.serverName === EXCALIDRAW_SERVER_NAME
          ? "demo"
          : "personal",
    });
  }, [
    firstRunConnectionState.status,
    isReturningFirstRunOAuth,
    pendingDashboardOAuth,
  ]);

  useEffect(() => {
    if (firstRunConnectionState.status !== "connecting") return;

    const server = appState.servers[firstRunConnectionState.serverName];
    if (!server) return;

    if (server.connectionStatus === "connected") {
      firstRunOAuthReturnServerRef.current = null;
      firstRunAuthorizationRetryServerRef.current = null;
      firstRunOAuthReconnectServerRef.current = null;
      const attemptId = firstRunConnectionAttemptRef.current;
      const { serverKind, serverName } = firstRunConnectionState;
      const analyticsContext = mergeFirstRunAnalyticsContext(
        firstRunAnalyticsContextRef.current,
        firstRunAnalyticsContextFromServer(serverKind, server),
      );
      firstRunAnalyticsContextRef.current = analyticsContext;
      setPendingFirstRunConnection(null);
      setFirstRunConnectionState({
        status: "loading-tools",
        serverName,
        serverKind,
      });
      void listTools({ serverId: serverName, refresh: true })
        .then(({ tools }) => {
          if (firstRunConnectionAttemptRef.current !== attemptId) return;
          // Persist the real outcome before the user presses the final CTA so
          // a refresh cannot replay onboarding after a successful handshake.
          markFirstRunServerChoiceConnected(serverKind, tools.length);
          trackFirstRunConnectionSucceeded(
            analyticsContext,
            "tools_loaded",
            tools.length,
          );
          setFirstRunConnectionState({
            status: "connected",
            serverName,
            serverKind,
            toolCount: tools.length,
          });
        })
        .catch(() => {
          if (firstRunConnectionAttemptRef.current !== attemptId) return;
          // Tool discovery is supplemental to the successful MCP handshake.
          // Keep the server connected and let Playground retry discovery
          // rather than presenting a false connection failure.
          markFirstRunServerChoiceConnected(serverKind, null);
          trackFirstRunConnectionSucceeded(analyticsContext, "handshake_only");
          setFirstRunConnectionState({
            status: "connected",
            serverName,
            serverKind,
            toolCount: null,
          });
        });
      return;
    }

    if (server.connectionStatus === "failed") {
      if (server.lastError === OAUTH_AUTHORIZATION_CANCELLED_MESSAGE) {
        clearAutoOAuthEscalation(firstRunConnectionState.serverName);
        firstRunOAuthReturnServerRef.current = null;
        firstRunAuthorizationRetryServerRef.current = null;
        firstRunOAuthReconnectServerRef.current = null;
        setPendingFirstRunConnection(null);
        clearHostedOAuthResumeMarker();
        clearPendingDashboardOAuth();
        setFirstRunConnectionState({ status: "idle" });
        return;
      }
      const isOAuthReturnFailure =
        firstRunOAuthReturnServerRef.current ===
        firstRunConnectionState.serverName;
      const isAuthorizationRetryFailure =
        firstRunAuthorizationRetryServerRef.current ===
        firstRunConnectionState.serverName;
      // The saved project row can briefly replay the 401 from before OAuth
      // while the callback owner is importing the new credential. The
      // recovery effect above owns that window and will either publish the
      // credential-aware success or return to the authorization modal. Do not
      // let this stale failure launch a second account-picker flow.
      if (isOAuthReturnFailure && pendingDashboardOAuth) return;
      const analyticsContext = mergeFirstRunAnalyticsContext(
        firstRunAnalyticsContextRef.current,
        firstRunAnalyticsContextFromServer(
          firstRunConnectionState.serverKind,
          server,
        ),
      );
      firstRunAnalyticsContextRef.current = analyticsContext;
      trackFirstRunConnectionFailed(analyticsContext, "handshake");
      setPendingFirstRunConnection(null);
      setFirstRunConnectionState({
        status:
          isOAuthReturnFailure || isAuthorizationRetryFailure
            ? "authorization-required"
            : "failed",
        serverName: firstRunConnectionState.serverName,
        serverKind: firstRunConnectionState.serverKind,
        error:
          isOAuthReturnFailure || isAuthorizationRetryFailure
            ? sanitizeHostedOAuthErrorMessage(
                server.lastError,
                "MCPJam could not verify the server with these authorization settings. Review the error and try again.",
              )
            : server.lastError || "MCPJam could not connect to this server.",
      });
    }
  }, [
    appState.servers,
    clearAutoOAuthEscalation,
    clearPendingDashboardOAuth,
    firstRunConnectionState,
    pendingDashboardOAuth,
  ]);

  // Repair stale `started` records left by the earlier flow, which created the
  // server successfully but never wrote its onboarding completion marker.
  useEffect(() => {
    if (
      !shouldRepairFirstRunStartedState ||
      !areServersHydrated ||
      isReturningFirstRunOAuth ||
      isFirstRunConnectionActive
    ) {
      return;
    }
    if (readFirstRunServerChoiceState()?.status !== "started") return;

    const connectedServerNames = new Set(
      [
        ...Object.values(projectServers),
        ...Object.values<ServerWithName>(appState.servers),
      ]
        .filter((server) => server.connectionStatus === "connected")
        .map((server) => server.name),
    );
    const attemptedServerName =
      initialFirstRunServerChoiceState?.attemptedServerName;
    const isNamedAttemptConnected =
      attemptedServerName !== undefined &&
      connectedServerNames.has(attemptedServerName);
    // Records from builds before attemptedServerName existed can be repaired
    // only after they are clearly stale and exactly one server is connected.
    // This avoids mistaking a fresh refresh at the choice screen for success.
    const isLegacyStaleConnection =
      attemptedServerName === undefined &&
      connectedServerNames.size === 1 &&
      Date.now() -
        (initialFirstRunServerChoiceState?.startedAt ?? Date.now()) >=
        5 * 60_000;
    if (!isNamedAttemptConnected && !isLegacyStaleConnection) return;

    markFirstRunServerChoiceCompleted();
    setFirstRunOverlayDismissed(true);
  }, [
    appState.servers,
    areServersHydrated,
    initialFirstRunServerChoiceState,
    isFirstRunConnectionActive,
    isReturningFirstRunOAuth,
    projectServers,
    shouldRepairFirstRunStartedState,
  ]);

  const cancelFirstRunConnection = useCallback(() => {
    window.dispatchEvent(new Event(FIRST_RUN_OAUTH_CANCELLED_EVENT));
    pendingFirstRunAuthorizationRef.current?.(false);
    pendingFirstRunAuthorizationRef.current = null;
    firstRunConnectionAttemptRef.current += 1;
    firstRunOAuthReturnServerRef.current = null;
    firstRunAuthorizationRetryServerRef.current = null;
    firstRunOAuthReconnectServerRef.current = null;
    // Cancel can happen while the OAuth callback URL is still active. Leave
    // that route before clearing the state which identifies it as a project
    // callback; otherwise the generic callback gate takes ownership and
    // replaces onboarding with a full-page loading screen.
    if (
      window.location.pathname === "/oauth/callback" ||
      window.location.pathname.startsWith("/oauth/callback/")
    ) {
      navigateApp(routePaths.home, { replace: true });
    }
    clearHostedOAuthResumeMarker();
    clearPendingDashboardOAuth();
    setPendingFirstRunConnection(null);
    if (firstRunConnectionState.status !== "idle") {
      const server = appState.servers[firstRunConnectionState.serverName];
      const analyticsContext = mergeFirstRunAnalyticsContext(
        firstRunAnalyticsContextRef.current,
        firstRunAnalyticsContextFromServer(
          firstRunConnectionState.serverKind,
          server,
        ),
      );
      const cancelStage: FirstRunCancelStage =
        firstRunConnectionState.status === "preparing"
          ? "project_preparing"
          : firstRunConnectionState.status === "loading-tools"
            ? "loading_tools"
            : "connecting";
      trackFirstRunConnectionCancelled(analyticsContext, cancelStage);
      handleRuntimeDisconnect(firstRunConnectionState.serverName);
    }
    firstRunAnalyticsContextRef.current = null;
    setFirstRunConnectionState({ status: "idle" });
  }, [
    appState.servers,
    clearPendingDashboardOAuth,
    firstRunConnectionState,
    handleRuntimeDisconnect,
    navigateApp,
  ]);

  const returnToFirstRunChoice = useCallback(() => {
    pendingFirstRunAuthorizationRef.current?.(false);
    pendingFirstRunAuthorizationRef.current = null;
    firstRunConnectionAttemptRef.current += 1;
    firstRunOAuthReturnServerRef.current = null;
    setPendingFirstRunConnection(null);
    firstRunAnalyticsContextRef.current = null;
    setFirstRunConnectionState({ status: "idle" });
  }, []);

  const openFirstRunPlayground = useCallback(() => {
    if (firstRunConnectionState.status === "connected") {
      const server = appState.servers[firstRunConnectionState.serverName];
      const analyticsContext = mergeFirstRunAnalyticsContext(
        firstRunAnalyticsContextRef.current,
        firstRunAnalyticsContextFromServer(
          firstRunConnectionState.serverKind,
          server,
        ),
      );
      trackFirstRunPlaygroundOpened(
        analyticsContext,
        firstRunConnectionState.toolCount ?? undefined,
      );
    }
    pendingFirstRunAuthorizationRef.current?.(false);
    pendingFirstRunAuthorizationRef.current = null;
    firstRunConnectionAttemptRef.current += 1;
    firstRunOAuthReturnServerRef.current = null;
    setPendingFirstRunConnection(null);
    firstRunAnalyticsContextRef.current = null;
    setIsOpeningFirstRunPlayground(true);
    setFirstRunPlaygroundPrompt(PLAYGROUND_FIRST_RUN_PROMPT);
    markFirstRunServerChoiceCompleted();
    markFirstRunPlaygroundPromptPending();
    navigateApp(routePaths.playground);
  }, [appState.servers, firstRunConnectionState, navigateApp]);

  const handleFirstRunPlaygroundReady = useCallback(() => {
    if (!isOpeningFirstRunPlayground) return;
    setIsOpeningFirstRunPlayground(false);
    setFirstRunConnectionState({ status: "idle" });
    setFirstRunOverlayDismissed(true);
  }, [isOpeningFirstRunPlayground]);

  const dismissFirstRunOverlay = useCallback(() => {
    pendingFirstRunAuthorizationRef.current?.(false);
    pendingFirstRunAuthorizationRef.current = null;
    firstRunConnectionAttemptRef.current += 1;
    firstRunOAuthReturnServerRef.current = null;
    markFirstRunServerChoiceDismissed();
    setPendingFirstRunConnection(null);
    firstRunAnalyticsContextRef.current = null;
    setFirstRunConnectionState({ status: "idle" });
    setFirstRunOverlayDismissed(true);
  }, []);

  const previousConnectedServersRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const connectedServers = new Set(
      Object.entries<ServerWithName>(appState.servers)
        .filter(([, server]) => server.connectionStatus === "connected")
        .map(([name]) => name),
    );

    const previousConnectedServers = previousConnectedServersRef.current;
    const newlyConnectedServers = getNewlyConnectedServers(
      previousConnectedServers,
      connectedServers,
    );

    if (activeTab === "servers" || activeTab === "clients") {
      const firstVisitServer = newlyConnectedServers.find((serverName) => {
        try {
          return (
            localStorage.getItem(`testing-auto-opened:${serverName}`) !== "true"
          );
        } catch {
          return true;
        }
      });

      if (firstVisitServer) {
        try {
          localStorage.setItem(
            `testing-auto-opened:${firstVisitServer}`,
            "true",
          );
        } catch {
          // Ignore localStorage failures and still select the server.
        }
        setSelectedServer(firstVisitServer);
      }
    }

    previousConnectedServersRef.current = connectedServers;
  }, [activeTab, appState.servers, setSelectedServer]);

  // Auto-select a connected server when navigating to tabs that need one.
  // Conformance is left out: ConformanceTab picks its own (the server last
  // selected there first), and this effect runs after it, so it would
  // overwrite that.
  useEffect(() => {
    const needsServer =
      activeTab === "playground" ||
      activeTab === "tools" ||
      activeTab === "resources" ||
      activeTab === "prompts" ||
      activeTab === "tasks" ||
      activeTab === "events" ||
      activeTab === "compatibility";
    if (!needsServer || selectedMCPConfig) return;

    if (activeTab === "events") {
      const previous = lastEventsServer(actorKey, convexProjectId ?? activeProjectId, HOSTED_MODE);
      const status = previous && projectServers[previous]?.connectionStatus;
      if (status === "connecting") return;
      if (previous && status === "connected") {
        setSelectedServer(previous);
        return;
      }
    }

    const firstConnected = Object.entries(projectServers).find(
      ([, server]) => (server as any).connectionStatus === "connected",
    );
    if (firstConnected) {
      setSelectedServer(firstConnected[0]);
      // Playground reads `selectedMultipleServers` as the authoritative
      // selection; if we only seed `selectedServer`, the first toggle in
      // the composer popover flips the auto-selected server off because
      // the multi-set goes from `[]` → `[toggled]` and the single-server
      // fallback drops out.
      if (
        activeTab === "playground" &&
        appState.selectedMultipleServers.length === 0
      ) {
        setSelectedMCPConfigs([firstConnected[0]]);
      }
    }
  }, [
    actorKey,
    activeProjectId,
    convexProjectId,
    activeTab,
    selectedMCPConfig,
    projectServers,
    setSelectedServer,
    setSelectedMCPConfigs,
    appState.selectedMultipleServers,
  ]);

  // The first successful onboarding server is also the first Playground
  // context. Restore both its selection and live connection after a reload so
  // the tools pane and the durable starter prompt do not come back empty.
  useEffect(() => {
    if (activeTab !== "playground" || !areServersHydrated) return;
    if (
      initialFirstRunServerChoiceState?.status !== "completed" ||
      initialFirstRunServerChoiceState.playgroundPromptPending !== true
    ) {
      return;
    }

    const serverName = initialFirstRunServerChoiceState.attemptedServerName;
    if (!serverName || !projectServers[serverName]) return;

    if (restoredFirstRunSelectionRef.current !== serverName) {
      restoredFirstRunSelectionRef.current = serverName;
      if (appState.selectedServer !== serverName) {
        setSelectedServer(serverName);
      }
      if (!appState.selectedMultipleServers.includes(serverName)) {
        setSelectedMCPConfigs([
          ...appState.selectedMultipleServers,
          serverName,
        ]);
      }
    }

    if (
      projectServers[serverName].connectionStatus === "connected" ||
      restoredFirstRunServerRef.current === serverName
    ) {
      return;
    }

    restoredFirstRunServerRef.current = serverName;
    void ensureServersReady([serverName]);
  }, [
    activeTab,
    appState.selectedMultipleServers,
    appState.selectedServer,
    areServersHydrated,
    ensureServersReady,
    initialFirstRunServerChoiceState,
    projectServers,
    setSelectedMCPConfigs,
    setSelectedServer,
  ]);

  // Create effective app state that uses the correct projects (Convex when authenticated)
  const effectiveAppState = useMemo(
    () => ({
      ...appState,
      projects,
      activeProjectId,
    }),
    [appState, projects, activeProjectId],
  );

  // Get the Convex project ID from the active project
  const isClientConfigSyncPending =
    useProjectClientConfigSyncPending(activeProjectId);
  // Fallback chain: active named host (top-bar selection or project default
  // resolved inside useAppState) → project clientConfig shadow → SDK defaults.
  // The host is the authoritative source once `activeHost` hydrates; the
  // shadow path only matters during the bootstrap window before
  // `hostConfigsV2:getProjectDefault` returns.
  // Memoized because this feeds `useApiContext`'s dependency array. Computing
  // it inline returned a fresh object on every render whenever the host had
  // not hydrated capabilities — i.e. whenever a server was failing to connect —
  // which closed a render-speed refetch loop on /api/web/tools/list. See the
  // hook for the full chain.
  const hostedClientCapabilities = useHostedClientCapabilities(
    activeHost?.clientCapabilities,
    activeProject?.clientConfig,
  );
  const canQueryProjectServerConfig =
    isUserReady && shouldQueryProjectId(convexProjectId);
  const projectServerConfigDto = useQuery(
    "projectServerConfig:getConfig" as never,
    canQueryProjectServerConfig
      ? ({ projectId: convexProjectId } as never)
      : "skip",
  ) as ProjectServerConfigDto | null | undefined;
  // A skipped query reads as `undefined`, so this already covers the window
  // where `canQueryProjectServerConfig` is false for a project-scoped session.
  const isProjectServerConfigLoading =
    shouldQueryProjectId(convexProjectId) &&
    projectServerConfigDto === undefined;
  // hostsTabSelectedHostId is a Hosts-tab-local cursor; drop it when scope
  // changes so it can't bleed across projects. `activeHostId` is owned by
  // useAppState (project-keyed in localStorage) and self-resets.
  useEffect(() => {
    if (!isAuthenticated || !convexProjectId) {
      setHostsTabSelectedHostId(null);
    }
  }, [isAuthenticated, convexProjectId]);
  useEffect(() => {
    setHostsTabSelectedHostId(null);
  }, [convexProjectId]);
  const routeScopedOrganizationId = hasRouteOrganization
    ? (routeOrganizationId ?? null)
    : null;
  const rawBillingOrganizationId =
    routeScopedOrganizationId ??
    activeOrganizationId ??
    activeProject?.organizationId ??
    null;
  const billingOrganizationId =
    !isLoadingOrganizations &&
    rawBillingOrganizationId &&
    selectableOrganizations.some((org) => org._id === rawBillingOrganizationId)
      ? rawBillingOrganizationId
      : null;
  const activeProjectBillingOrganizationId =
    activeProject?.organizationId &&
    billingOrganizationId &&
    activeProject.organizationId === billingOrganizationId
      ? billingOrganizationId
      : null;
  const isBillingContextPending =
    isAuthenticated &&
    isLoadingOrganizations &&
    !!(
      routeOrganizationId ||
      activeOrganizationId ||
      activeProject?.organizationId ||
      convexProjectId
    );
  const billingProjectId =
    isCloudSyncActive &&
    !isBillingContextPending &&
    activeProject &&
    convexProjectId &&
    activeProjectBillingOrganizationId
      ? convexProjectId
      : null;
  const {
    billingStatus: shellBillingStatus,
    organizationPremiumness,
    projectPremiumness,
    isLoadingProjectPremiumness,
    isLoadingOrganizationPremiumness,
    selectFreeAfterTrial,
    isSelectingFreeAfterTrial,
    openPortal: openShellBillingPortal,
    isOpeningPortal: isOpeningShellBillingPortal,
  } = useOrganizationBilling(isAuthenticated ? billingOrganizationId : null, {
    projectId: billingProjectId,
  });
  // Plain assignment, like the refs above: billing refusals read it later.
  setBillingErrorContext({
    organizationId: billingOrganizationId,
    plan: shellBillingStatus?.effectivePlan ?? shellBillingStatus?.plan,
    role: effectiveOrganizations.find((org) => org._id === billingOrganizationId)
      ?.myRole,
  });
  setFreeHistoryAccessState({
    organizationId: billingOrganizationId ?? null,
    isLimited: isFreeHistoryAccessLimited(organizationPremiumness),
  });
  // Resolve every visible context using this actor's access. Unverified
  // contexts stay strict and id-only; the most restrictive answer wins.
  const telemetryOrganizationIds = [
    routeScopedOrganizationId,
    activeOrganizationId,
    activeProject?.organizationId,
  ];
  const telemetryProjectIds = [convexProjectId];
  const telemetryActor = isWorkOsLoading ? undefined : (actorKey ?? null);
  // A guest reading someone else's shared page keeps replay off, whatever
  // the viewer's own policy says.
  const isSharedLinkRoute = isScenarioChatRoute || isConformanceSharedRoute;
  const telemetryPrivacy = useTelemetryPrivacyContext({
    // Content and identity still need answers on surfaces with replay off.
    enabled: true,
    actor: telemetryActor,
    sharedLink: isSharedLinkRoute,
    membershipKey: telemetryMembershipKey(loadedOrganizations),
    projectIds: telemetryProjectIds,
    organizationIds: telemetryOrganizationIds,
  });
  // Stamp the context and its fresh answer before passive capture effects run.
  useLayoutEffect(() => {
    setTelemetryCaptureContextAndContent(
      {
        projectIds: telemetryProjectIds,
        organizationIds: telemetryOrganizationIds,
        sharedLink: isSharedLinkRoute,
      },
      telemetryPrivacy.actor,
      telemetryPrivacy.answered ? telemetryPrivacy.policy?.content : undefined,
      telemetryPrivacy.policy?.suppressClientLocation,
    );
  });
  // Identity answers belong to this actor; missing answers stay id-only.
  useLayoutEffect(() => {
    if (telemetryPrivacy.identity === undefined) {
      resetTelemetryIdentity();
    } else {
      setTelemetryIdentity(telemetryPrivacy.actor, telemetryPrivacy.identity);
    }
  }, [telemetryPrivacy.identity, telemetryPrivacy.actor]);
  // Only fresh backend answers permit replay. Remembered off answers keep
  // it stopped while the next answer is missing.
  const answeredRecording = telemetryPrivacy.answered
    ? telemetryPrivacy.policy?.content === "strict"
      ? "off"
      : telemetryPrivacy.policy?.recording
    : undefined;
  useEffect(() => {
    if (answeredRecording !== undefined) {
      rememberReplayOff(telemetryPrivacy.actor, answeredRecording === "off");
    }
  }, [answeredRecording, telemetryPrivacy.actor]);
  const telemetryRecording =
    answeredRecording ??
    (replayOffRemembered(telemetryActor) ? "off" : undefined);
  // Full replay waits for verified policy and the destination's data.
  useSessionPrivacy(
    resolveSessionPrivacy({
      surface: recordingSurface(),
      sharedLink: isSharedLinkRoute,
      recording: telemetryRecording,
    }),
    {
      contextReady:
        !isAuthLoading &&
        !isLoadingOrganizations &&
        !isProjectServerConfigLoading,
      permissionKey: telemetryPrivacy.scope,
    },
  );
  const navPremiumness =
    billingProjectId && projectPremiumness
      ? projectPremiumness
      : organizationPremiumness;
  const activeTabGate = getPremiumnessGateForTab(activeTab);
  const activeTabBillingLocked = isPremiumnessGateDeniedForShell({
    projectPremiumness,
    organizationPremiumness,
    hasProject: !!billingProjectId,
    gateKey: activeTabGate,
  });
  const activeTabBillingFeature = getRequiredBillingFeatureForTab(activeTab);
  const upgradePlanForActiveTab = getUpgradePlanForDeniedGate(
    navPremiumness,
    activeTabGate,
  );
  const projectCreationGate = resolveBillingGateState({
    organizationId: billingOrganizationId,
    billingStatus: shellBillingStatus,
    premiumness: organizationPremiumness,
    gate: BILLING_GATES.projectCreation,
  });
  const evalsBillingPending =
    isBillingContextPending ||
    isLoadingProjectPremiumness ||
    isLoadingOrganizationPremiumness;
  const sidebarGateDenied = useMemo(() => {
    const denied: Partial<Record<BillingFeatureName, boolean>> = {};
    for (const key of ["evals", "scenarios"] as const) {
      denied[key] = isGateAccessDenied(navPremiumness, key);
    }
    return denied;
  }, [navPremiumness]);
  const billingGateEnforcementActive =
    isBillingEnforcementActive(navPremiumness);
  const isGuestProjectActor = currentUser?.isAnonymous === true;
  const guestProjectLimitReached =
    isGuestProjectActor && Object.keys(projects).length >= 1;
  const noOrganizationsAvailable =
    isAuthenticated &&
    !isLoadingOrganizations &&
    effectiveOrganizations.length === 0;
  const activeOrgMyRole = activeOrganizationId
    ? effectiveOrganizations.find((org) => org._id === activeOrganizationId)
        ?.myRole
    : undefined;
  const insufficientOrgRoleForCreate =
    isAuthenticated &&
    !!activeOrganizationId &&
    activeOrgMyRole !== undefined &&
    activeOrgMyRole !== "owner" &&
    activeOrgMyRole !== "admin" &&
    activeOrgMyRole !== "member";
  const isCreateProjectDisabled =
    projectCreationGate.isDenied ||
    guestProjectLimitReached ||
    noOrganizationsAvailable ||
    insufficientOrgRoleForCreate;
  const createProjectDisabledReason = guestProjectLimitReached
    ? "Sign in to create more projects"
    : noOrganizationsAvailable
      ? "Create or join an organization to create projects"
      : insufficientOrgRoleForCreate
        ? "You don't have permission to create projects"
        : (projectCreationGate.denialMessage ?? undefined);
  const [trialModalDismissedForOrg, setTrialModalDismissedForOrg] = useState<
    string | null
  >(null);
  const trialModalDismissed =
    trialModalDismissedForOrg === billingOrganizationId;
  const showTrialDecisionModal =
    shellBillingStatus?.decisionRequired === true &&
    shellBillingStatus?.isOwner === true &&
    !trialModalDismissed;
  const showTrialDecisionNotice =
    shellBillingStatus?.decisionRequired === true &&
    shellBillingStatus?.isOwner === false;

  useEffect(() => {
    // A pending delete hides the org, which nulls billingProjectId; keep the
    // project so a failed delete gives it back.
    const activeProjectOrganizationId = activeProject?.organizationId;
    const isActiveProjectDeletionPending =
      !!activeProjectOrganizationId &&
      deletingOrganizationIds.includes(activeProjectOrganizationId) &&
      !optimisticallyDeletedOrganizationIds.includes(
        activeProjectOrganizationId,
      );
    const hasStaleCloudProjectSelection =
      isCloudSyncActive &&
      !isLoadingOrganizations &&
      !isLoadingRemoteProjects &&
      activeProjectId !== "none" &&
      (!!convexProjectId || !activeProject) &&
      !isActiveProjectDeletionPending &&
      !billingProjectId;

    if (!hasStaleCloudProjectSelection) {
      return;
    }

    clearConvexActiveProjectSelection();
  }, [
    activeProject,
    activeProjectId,
    billingProjectId,
    clearConvexActiveProjectSelection,
    convexProjectId,
    deletingOrganizationIds,
    isCloudSyncActive,
    isLoadingOrganizations,
    isLoadingRemoteProjects,
    optimisticallyDeletedOrganizationIds,
  ]);

  const hostedMcpProfilePins = useMemo(() => {
    const rawClientInfo = activeMcpProfile?.initialize?.clientInfo;
    const clientInfo =
      rawClientInfo &&
      typeof rawClientInfo === "object" &&
      !Array.isArray(rawClientInfo)
        ? rawClientInfo
        : undefined;

    const rawSupportedVersions =
      activeMcpProfile?.initialize?.supportedProtocolVersions;
    const supportedProtocolVersions =
      Array.isArray(rawSupportedVersions) && rawSupportedVersions.length > 0
        ? rawSupportedVersions.filter(
            (v): v is string => typeof v === "string" && v.trim() !== "",
          )
        : undefined;

    const rawHostPin = activeMcpProfile?.mcpProtocolVersion;
    const hostPin: McpProtocolVersion | undefined =
      typeof rawHostPin === "string" && isKnownProtocolVersion(rawHostPin)
        ? rawHostPin
        : undefined;

    const mcpProtocolVersionsByServerId: Record<string, McpProtocolVersion> =
      {};
    const seenServerIds = new Set<string>();
    for (const [serverName, serverId] of Object.entries(
      hostedServerIdsByName,
    )) {
      if (seenServerIds.has(serverId)) continue;
      seenServerIds.add(serverId);
      // Project-server config is the control-plane source for per-server
      // protocol overrides. Host config mirrors it through Convex fan-out,
      // but hosted API calls should not fall back to the host default while
      // that reactive host snapshot is still catching up.
      const rawServerOverride =
        projectServerConfigDto?.overrides?.[serverId]
          ?.mcpProtocolVersionOverride ??
        activeHost?.serverConnectionOverrides?.[serverId]
          ?.mcpProtocolVersionOverride;
      const serverOverride: McpProtocolVersion | undefined =
        typeof rawServerOverride === "string" &&
        isKnownProtocolVersion(rawServerOverride)
          ? rawServerOverride
          : undefined;
      // Share the client resolver's precedence so hosted chat/eval pick up the
      // 2026 wire era a server carries via its OAuth profile / stamped config —
      // not just explicit per-server overrides. Otherwise a modal-saved 2026
      // OAuth server passes the immediate probe but hosted backend connects
      // fall back to the 2025 initialize path. (`override → config pin →
      // OAuth-profile 2026 → host default`.)
      const effective = resolveEffectiveWireProtocolVersion({
        serverConfig: undefined,
        server: appState.servers[serverName],
        serverOverride,
        hostPin,
      });
      if (!effective) continue;
      mcpProtocolVersionsByServerId[serverId] = effective;
    }

    // Enterprise-managed authorization policy — sent only when validly ON.
    // An `invalid` stored value is NOT silently dropped to off: host-bound
    // turns hit the server-authoritative 409, and interactive connects
    // fail in buildResolverConnectionDefaults with an actionable message.
    const xaaPolicyState = readXaaEnterprisePolicy(activeMcpProfile);
    const xaaPolicy =
      xaaPolicyState.kind === "on" ? xaaPolicyState.policy : undefined;

    // SEP-2243 mirroring. Host-level, so there is no per-server map to build:
    // only `"omit"` reaches the wire, as `false`.
    const mirrorToolParamHeaders =
      activeMcpProfile?.toolParamHeaderMirroring === "omit" ? false : undefined;
    // Sibling conformance knobs — same host-level shape, only the non-default
    // value reaches the wire.
    const firstPageOnly =
      activeMcpProfile?.paginationTraversal === "firstPageOnly"
        ? (true as const)
        : undefined;
    const supportsMrtr =
      activeMcpProfile?.mrtrSupport === "none" ? (false as const) : undefined;
    const suppressListenChannel =
      activeMcpProfile?.toolListChanged?.listens === false
        ? (true as const)
        : undefined;
    const dropToolListChanged =
      activeMcpProfile?.toolListChanged?.refetches === false
        ? (true as const)
        : undefined;
    // Forward the degraded leaves; the SDK picks the one matching the era each
    // connection negotiates, which an unpinned host only learns at connect.
    const cancellationLeaves = Object.fromEntries(
      (["legacy", "modern"] as const)
        .filter(
          (key) => activeMcpProfile?.toolCallCancellation?.[key] === false,
        )
        .map((key) => [key, false]),
    );
    const toolCallCancellation =
      Object.keys(cancellationLeaves).length > 0
        ? cancellationLeaves
        : undefined;

    return {
      clientInfo,
      supportedProtocolVersions,
      mcpProtocolVersionsByServerId:
        Object.keys(mcpProtocolVersionsByServerId).length > 0
          ? mcpProtocolVersionsByServerId
          : undefined,
      mirrorToolParamHeaders,
      firstPageOnly,
      supportsMrtr,
      suppressListenChannel,
      dropToolListChanged,
      toolCallCancellation,
      xaaPolicy,
    };
  }, [
    activeHost?.serverConnectionOverrides,
    activeMcpProfile,
    hostedServerIdsByName,
    projectServerConfigDto?.overrides,
    // The hosted protocol-version map now derives the OAuth-era pin from each
    // server's config/OAuth profile, so it must recompute when server state
    // changes (e.g. a modal-saved 2026 profile or a persisted config pin).
    appState.servers,
  ]);
  useApiContext({
    sessionUserId: workOsUser?.id,
    taskOwnerId:
      typeof currentUser?._id === "string" ? currentUser._id : undefined,
    projectId: convexProjectId,
    serverIdsByName: hostedServerIdsByName,
    clientCapabilities: hostedClientCapabilities,
    clientInfo: hostedMcpProfilePins.clientInfo,
    supportedProtocolVersions: hostedMcpProfilePins.supportedProtocolVersions,
    mcpProtocolVersionsByServerId:
      hostedMcpProfilePins.mcpProtocolVersionsByServerId,
    mirrorToolParamHeaders: hostedMcpProfilePins.mirrorToolParamHeaders,
    firstPageOnly: hostedMcpProfilePins.firstPageOnly,
    supportsMrtr: hostedMcpProfilePins.supportsMrtr,
    suppressListenChannel: hostedMcpProfilePins.suppressListenChannel,
    dropToolListChanged: hostedMcpProfilePins.dropToolListChanged,
    toolCallCancellation: hostedMcpProfilePins.toolCallCancellation,
    xaaPolicy: hostedMcpProfilePins.xaaPolicy,
    clientConfigSyncPending:
      isClientConfigSyncPending || isProjectServerConfigLoading,
    getAccessToken,
    // `ApiContext.isAuthenticated` means "WorkOS user is signed in",
    // not "Convex is authenticated". Convex reports authenticated for guest
    // sessions too (because `useUnifiedConvexAuth` returns a placeholder user
    // to satisfy the provider), so passing the Convex flag here makes the
    // guest-bearer fallback in `getApiAuthorizationHeader` think a real
    // user is signed in and return null. The WorkOS user object is the
    // correct signal.
    isAuthenticated: !!workOsUser,
    hasSession: !!workOsUser || isWorkOsLoading,
    enabled: !isHostedChatRoute,
  });

  const navigateToTarget = useCallback(
    (target: string, options?: { replace?: boolean }) => {
      navigateApp(navigationTargetToPath(target), options);
    },
    [],
  );
  const navigateToServers = useCallback(
    (options?: { replace?: boolean }) => {
      // Compared on the LOGICAL path: `/p/<id>/servers` is already Servers,
      // and re-navigating would push a duplicate history entry that Back has
      // to be pressed through twice.
      const logicalPathname = stripProjectFromPath(window.location.pathname);
      if (logicalPathname === routePaths.servers) {
        return;
      }
      navigateToTarget(routePaths.servers, options);
    },
    [navigateToTarget],
  );

  useEffect(() => {
    if (!routeOrganizationId || !hasRouteOrganization) {
      return;
    }
    if (activeOrganizationId !== routeOrganizationId) {
      setActiveOrganizationId(routeOrganizationId);
    }
  }, [
    activeOrganizationId,
    hasRouteOrganization,
    routeOrganizationId,
    setActiveOrganizationId,
  ]);

  useEffect(() => {
    if (!HOSTED_MODE || !isHostedTabBlocked(activeTab)) {
      return;
    }
    toast.error(
      "Tracing isn’t available in MCPJam’s hosted web app. To use it, run npx @mcpjam/inspector@latest on your computer or use the MCPJam desktop app.",
    );
    setActiveOrganizationId(undefined);
    if (window.location.pathname !== routePaths.servers) {
      navigateApp(routePaths.servers, { replace: true });
    }
  }, [activeTab, setActiveOrganizationId]);

  // Registered in BOTH local and hosted modes: these handlers serve the
  // local SSE command bus (which only subscribes in local mode) AND the
  // WebMCP UI tools, which work everywhere. Hosted-blocked navigation
  // targets are rejected per the hosted tab policy instead of silently
  // falling back.
  useLayoutEffect(() => {
    const unregisterNavigate = registerInspectorCommandHandler(
      "navigate",
      async (rawCommand) => {
        const command = rawCommand as NavigateInspectorCommand;
        const resolved = resolveUiNavigationTarget(command.payload.target);
        if (!resolved.ok) {
          throw createInspectorCommandClientError(
            "invalid_request",
            resolved.reason,
          );
        }

        navigateApp(resolved.path);
        await waitForUiCommit();

        // Resolve from where the shell ACTUALLY landed, not the requested tab:
        // a gating effect (feature flags, hosted policy) can redirect right
        // after the navigation commits. Using the committed tab means a
        // redirect away from a group surface won't make us wait 1.5s for tools
        // that will never register there.
        const committedTab = pathnameToActiveTab(window.location.pathname);

        // Same-turn advertisement for mount-scoped tool groups: a surface with
        // `agentTools.kind === "group"` registers its tools in a layout effect
        // as it mounts, and the chat pipeline drains the registry per POST —
        // waiting here lets the auto-resume POST after this tool call already
        // advertise the group, instead of burning a model turn before the
        // tools appear. The boolean is deliberately ignored: on timeout the
        // next POST simply re-snapshots whatever is registered by then (the
        // tools are additive context, not a precondition).
        const landedSurface = getAppSurfaceByNavSegment(committedTab);
        if (landedSurface?.agentTools.kind === "group") {
          await waitForUiToolNames(
            listSurfaceGroupToolNames(landedSurface.id),
            1500,
          );
        }

        // Report the tab the shell actually landed on — the caller (SSE bus /
        // WebMCP UI tools) plans its next step from this.
        return { activeTab: pathnameToActiveTab(window.location.pathname) };
      },
    );

    const unregisterSelectServer = registerInspectorCommandHandler(
      "selectServer",
      async (rawCommand) => {
        const command = rawCommand as SelectServerInspectorCommand;
        let serverState = getInspectorServerState(command.payload.serverName);
        if (!serverState) {
          await syncAgentStatus();
          await waitForUiCommit();
          serverState = getInspectorServerState(command.payload.serverName);
        }

        if (!serverState) {
          throw createInspectorCommandClientError(
            "unknown_server",
            `Unknown server "${command.payload.serverName}".`,
          );
        }

        const connectionStatus =
          serverState.runtimeServer?.connectionStatus ??
          serverState.projectServer?.connectionStatus ??
          "disconnected";
        if (connectionStatus !== "connected") {
          throw createInspectorCommandClientError(
            "disconnected_server",
            `Server "${command.payload.serverName}" is ${connectionStatus}.`,
          );
        }

        setSelectedServer(command.payload.serverName);
        await waitForUiCommit();

        return {
          selectedServer: command.payload.serverName,
          connectionStatus,
        };
      },
    );

    const unregisterOpenPlayground = registerInspectorCommandHandler(
      "openPlayground",
      async (rawCommand) => {
        const command = rawCommand as OpenPlaygroundInspectorCommand;

        if (command.payload.serverName) {
          let serverState = getInspectorServerState(command.payload.serverName);
          if (!serverState) {
            await syncAgentStatus();
            await waitForUiCommit();
            serverState = getInspectorServerState(command.payload.serverName);
          }

          if (!serverState) {
            throw createInspectorCommandClientError(
              "unknown_server",
              `Unknown server "${command.payload.serverName}".`,
            );
          }

          setSelectedServer(command.payload.serverName);
          // Playground reads `selectedMultipleServers` as the authoritative
          // selection whenever it is non-empty (see PlaygroundMain /
          // PlaygroundTab). If we only set `selectedServer`, an external
          // `openPlayground` command targeting server C while the user
          // already has `[A, B]` selected lands on Playground with the
          // header focused on C but tools/LLM still scoped to A+B; and
          // the `needsServer` auto-select effect can't rescue it because
          // `selectedMCPConfig` is now set, so it early-returns. The
          // command's intent is "focus Playground on this server", so
          // replace the multi-set rather than merging.
          setSelectedMCPConfigs([command.payload.serverName]);
          const runtimeForPersist = serverState.runtimeServer;
          if (runtimeForPersist?.connectionStatus === "connected") {
            void persistRuntimeServerToProjectRef.current(
              command.payload.serverName,
              runtimeForPersist,
            );
          }
        }

        navigateApp(routePaths.playground);
        await waitForUiCommit();

        return {
          activeTab: "playground",
          selectedServer:
            command.payload.serverName || selectedServerRef.current || "none",
        };
      },
    );

    // The ONE `snapshotApp` handler. Surfaces contribute via the provider
    // registry rather than registering their own handler here: the bus
    // dispatches newest-first and returns the first success, so a second
    // handler would shadow this one whenever its surface happened to be
    // mounted — a whole-app snapshot would silently become a one-screen one.
    //
    // Always registered, so `ui_snapshot_app` works from anywhere. It stays
    // read-only: it never mounts a surface to observe it, which is what
    // makes its `readOnlyHint` (and its approval exemption) honest.
    const unregisterSnapshotApp = registerInspectorCommandHandler(
      "snapshotApp",
      async (rawCommand) => {
        const command = rawCommand as SnapshotAppInspectorCommand;
        const hasSurfaceKey =
          command.payload != null && "surface" in command.payload;
        const requested = command.payload?.surface;

        // Handlers cast rather than parse, so the type is no guarantee. An
        // absent `surface` means whole-app; a PRESENT surface that isn't a
        // real id (empty string, junk) is an error, not a silent fall-through
        // to whole-app.
        if (hasSurfaceKey && !isAppSurfaceId(requested)) {
          throw createInspectorCommandClientError(
            "invalid_request",
            `Invalid surface ${JSON.stringify(
              requested,
            )}. Omit it to snapshot the whole app, or pass a known screen id.`,
          );
        }

        if (requested) {
          const result = await readSurfaceSnapshot(requested);
          if (!result.ok) {
            // A missing provider means the screen isn't open (recoverable by
            // navigating); a provider that threw or timed out is a genuine
            // execution failure. Same error string, different code — the
            // agent reacts differently to each.
            if (result.reason === "no_provider") {
              throw createInspectorCommandClientError(
                "unsupported_in_mode",
                `${result.error} That screen is not open — navigate to it first, or omit "surface" for app-level state.`,
              );
            }
            throw createInspectorCommandClientError(
              "execution_failed",
              result.error,
            );
          }
          return { surface: requested, [requested]: result.data };
        }

        const pathname = window.location.pathname;
        // "none" is the no-selection sentinel — don't report it as a server.
        const focused =
          selectedServerRef.current && selectedServerRef.current !== "none"
            ? selectedServerRef.current
            : undefined;
        const selectedServers = appState.selectedMultipleServers?.length
          ? appState.selectedMultipleServers
          : focused
            ? [focused]
            : [];
        return {
          path: pathname,
          activeTab: pathnameToActiveTab(pathname),
          selectedServers,
          servers: Object.entries(projectServersRef.current).map(
            ([name, server]) => ({
              name,
              connectionStatus:
                (server as { connectionStatus?: string })?.connectionStatus ??
                "unknown",
            }),
          ),
          surfaces: await readAllSurfaceSnapshots(),
        };
      },
    );

    // --- Connect-screen commands -------------------------------------
    // These delegate to the SAME action layer the Connect screen's own
    // buttons use (`use-app-state`), so an agent-added server is
    // byte-identical to a hand-added one. No DOM events, no component
    // internals — the difference between driving the app and puppeting it.

    const requireKnownServer = (serverName: string) => {
      const state = getInspectorServerState(serverName);
      if (!state) {
        throw createInspectorCommandClientError(
          "unknown_server",
          `Unknown server "${serverName}".`,
        );
      }
      return state;
    };

    const readConnectionStatus = (serverName: string) => {
      const state = getInspectorServerState(serverName);
      return (
        state?.runtimeServer?.connectionStatus ??
        state?.projectServer?.connectionStatus ??
        "disconnected"
      );
    };

    // `addServer` lives in ServersTab, NOT here: creating a server has to
    // honor `BILLING_GATES.serverCreation`, and that gate is a hook that only
    // exists on the Connect screen. Registering it here would have bypassed
    // the same limit the Add button enforces. connect/disconnect/remove don't
    // create servers, so they stay App-level.

    const unregisterConnectServer = registerInspectorCommandHandler(
      "connectServer",
      async (rawCommand) => {
        const command = rawCommand as ConnectServerInspectorCommand;
        const serverName = command.payload.serverName;
        requireKnownServer(serverName);

        const result = await connectServerWithResultRef.current(serverName);
        await waitForUiCommit();

        // Report what happened, including the outcomes that are neither
        // success nor failure. `reauth` is the important one: the server
        // needs the USER to authorize it, and saying "failed" would send
        // the agent off retrying something only a human can finish.
        if (result.status === "reauth") {
          return {
            serverName,
            status: "authorization_required",
            connectionStatus: readConnectionStatus(serverName),
            message: `"${serverName}" needs authorization. The user must click Authorize on the Connect screen; it opens their identity provider.`,
          };
        }
        if (result.status === "superseded") {
          return {
            serverName,
            status: "superseded",
            message: `Another connection attempt for "${serverName}" is already in flight; leaving it alone.`,
          };
        }
        if (result.status !== "connected") {
          throw createInspectorCommandClientError(
            "execution_failed",
            result.error ?? `Could not connect "${serverName}".`,
          );
        }

        return {
          serverName,
          status: "connected",
          connectionStatus: readConnectionStatus(serverName),
        };
      },
    );

    const unregisterDisconnectServer = registerInspectorCommandHandler(
      "disconnectServer",
      async (rawCommand) => {
        const command = rawCommand as DisconnectServerInspectorCommand;
        const serverName = command.payload.serverName;
        requireKnownServer(serverName);

        await handleDisconnectRef.current(serverName);
        await waitForUiCommit();
        return {
          serverName,
          connectionStatus: readConnectionStatus(serverName),
        };
      },
    );

    const unregisterRemoveServer = registerInspectorCommandHandler(
      "removeServer",
      async (rawCommand) => {
        const command = rawCommand as RemoveServerInspectorCommand;
        const serverName = command.payload.serverName;
        requireKnownServer(serverName);

        await handleRemoveServerRef.current(serverName);
        await waitForUiCommit();

        // Verify rather than assume: `handleRemoveServer` resolves void and
        // the tool result is the only thing the user will read.
        if (getInspectorServerState(serverName)) {
          throw createInspectorCommandClientError(
            "execution_failed",
            `"${serverName}" is still present after the remove.`,
          );
        }
        return { serverName, removed: true };
      },
    );

    return () => {
      unregisterNavigate();
      unregisterSelectServer();
      unregisterOpenPlayground();
      unregisterSnapshotApp();
      unregisterConnectServer();
      unregisterDisconnectServer();
      unregisterRemoveServer();
    };
  }, [
    appState.selectedMultipleServers,
    getInspectorServerState,
    setSelectedServer,
    setSelectedMCPConfigs,
    syncAgentStatus,
  ]);

  // The snap-to-Servers effect that used to live here is gone with the URL
  // migration. It existed because a project switch changed hidden state and
  // left the URL naming a resource in the project being left; now the URL is
  // the switch, so there is nothing to repair afterwards — and an effect that
  // navigates on every observed project change would race the coordinator
  // that just performed one.

  const consumeCheckoutIntent = useCallback(() => {
    clearPersistedCheckoutIntent();
    clearBillingSignInReturnPath();
    clearCheckoutIntentFromUrl();
    setPendingCheckoutIntent(null);
    billingSignInStartedRef.current = false;
  }, []);

  // `/billing?plan=&interval=` → auth (if needed) → org plans path → plan confirmation when intent is valid.
  useEffect(() => {
    if (isDebugCallback) return;
    if (isHostedChatRoute) return;

    const path = billingLocation.pathname;
    if (!isBillingEntryPathname(path)) {
      billingCheckoutQueryConsumedRef.current = false;
    }

    if (path === "/callback") return;

    const onBillingEntry = isBillingEntryPathname(path);
    let checkoutIntent = pendingCheckoutIntent;

    if (onBillingEntry) {
      const search = billingLocation.search;
      const invalid =
        hasInvalidCheckoutQueryParams(search) ||
        hasInvalidCheckoutIntervalParam(search);

      if (invalid) {
        consumeCheckoutIntent();
        navigate(routePaths.root, { replace: true, unscoped: true });
        return;
      }

      const fromUrl = readCheckoutIntentFromSearch(search);
      if (fromUrl && !billingCheckoutQueryConsumedRef.current) {
        checkoutIntent = fromUrl;
        persistCheckoutIntent(fromUrl);
        if (
          pendingCheckoutIntent?.plan !== fromUrl.plan ||
          pendingCheckoutIntent?.interval !== fromUrl.interval
        ) {
          setPendingCheckoutIntent(fromUrl);
        }
        billingCheckoutQueryConsumedRef.current = true;
      } else if (fromUrl) {
        // The URL hook can trail a same-tick replaceState while checkout is
        // being consumed. Do not restore the intent from that stale render.
        checkoutIntent = pendingCheckoutIntent;
      } else if (!new URLSearchParams(search).has("plan")) {
        const persistedIntent = readPersistedCheckoutIntent();
        if (persistedIntent) {
          checkoutIntent = persistedIntent;
          billingCheckoutQueryConsumedRef.current = true;
          if (
            pendingCheckoutIntent?.plan !== persistedIntent.plan ||
            pendingCheckoutIntent?.interval !== persistedIntent.interval
          ) {
            setPendingCheckoutIntent(persistedIntent);
          }
        } else if (!billingCheckoutQueryConsumedRef.current) {
          consumeCheckoutIntent();
          navigate(routePaths.root, { replace: true, unscoped: true });
          return;
        }
      }
    }

    if (!checkoutIntent) {
      billingSignInStartedRef.current = false;
      return;
    }

    if (!workOsUser) {
      if (isWorkOsLoading || billingSignInStartedRef.current) return;
      billingSignInStartedRef.current = true;
      writeBillingSignInReturnPath(routePaths.billing);
      void Promise.resolve()
        .then(() => signIn())
        .then((result) => {
          if (result === "blocked") consumeCheckoutIntent();
        })
        .catch(() => {
          billingSignInStartedRef.current = false;
          toast.error("Could not start sign in. Try again.");
          consumeCheckoutIntent();
        });
      return;
    }
    billingSignInStartedRef.current = false;

    if (!isAuthenticated || isAuthLoading) return;
    if (!isUserReady || currentUser?.isAnonymous === true) return;
    if (isLoadingOrganizations) return;

    const projectOrgId = activeProject?.organizationId;
    const orgId = resolveCheckoutOrganizationId(
      selectableOrganizations,
      activeOrganizationId,
      projectOrgId,
    );

    if (!orgId) {
      toast.error("Create or join an organization to continue with checkout.");
      consumeCheckoutIntent();
      return;
    }

    if (routeOrganizationId === orgId && routeOrganizationSection === "plans") {
      return;
    }

    // The current route is the retry guard. If another redirect wins after
    // this navigation, the changed route reruns the effect and resumes the
    // handoff instead of leaving a lifetime ref latched until reload.
    navigate(buildPlansEntryPath(orgId, "pricing_deep_link"), { replace: true });
  }, [
    activeOrganizationId,
    activeProject?.organizationId,
    billingLocation.pathname,
    billingLocation.search,
    consumeCheckoutIntent,
    currentUser?.isAnonymous,
    isAuthLoading,
    isAuthenticated,
    isDebugCallback,
    isHostedChatRoute,
    isLoadingOrganizations,
    isUserReady,
    isWorkOsLoading,
    navigate,
    pendingCheckoutIntent,
    routeOrganizationId,
    routeOrganizationSection,
    signIn,
    selectableOrganizations,
    workOsUser?.id,
  ]);

  useEffect(() => {
    if (
      activeTabBillingLocked &&
      activeTabBillingFeature &&
      activeTab !== "scenarios"
    ) {
      toast.error(
        `${formatBillingFeatureName(
          activeTabBillingFeature,
        )} is not included in the ${formatPlanName(
          shellBillingStatus?.plan,
        )} plan. Upgrade the organization to continue.`,
      );
      navigateToTarget(defaultHubRoute, { replace: true });
    } else if (activeTab === "clients" && !isAuthenticated && !isAuthLoading) {
      navigateToTarget(defaultHubRoute, { replace: true });
    } else if (activeTab === "registry" && registryEnabled !== true) {
      navigateToTarget(defaultHubRoute, { replace: true });
    } else if (
      activeTab === "learning" &&
      (learningEnabled !== true || !isAuthenticated)
    ) {
      navigateToTarget(defaultHubRoute, { replace: true });
    } else if (activeTab === "client-config") {
      navigateToTarget(defaultHubRoute, { replace: true });
    } else if (
      activeTab === "compatibility" &&
      compatibilityEnabled === false
    ) {
      // Only bounce on an explicit `false`. While PostHog hydrates the flag is
      // `undefined`; redirecting then would strand a flagged-in user who
      // cold-loads /compatibility (the redirect fires before the flag
      // resolves) — the "refresh sends me home" bug.
      navigateToTarget(defaultHubRoute, { replace: true });
    }
  }, [
    compatibilityEnabled,
    defaultHubRoute,
    registryEnabled,
    learningEnabled,
    isAuthenticated,
    isAuthLoading,
    activeTab,
    navigateToTarget,
  ]);

  const handleNavigate = (section: string) => {
    navigateToTarget(section);
  };

  // The URL owns which project this tab is on. This reconciles the two
  // continuously — on cold open, on Back/Forward, and on every in-app
  // navigation — switching organization first when the link crosses one.
  const { allProjects: allMembershipProjects } = useProjectQueries({
    isAuthenticated,
  });

  const handleSidebarSwitchOrganization = useCallback(
    (organizationId: string) => {
      if (organizationId === activeOrganizationId) return;
      // The URL is the switch, exactly as it is for a project row. Navigating
      // to a project that lives in the target organization is what makes the
      // route coordinator switch the organization; setting the active org here
      // and then asking for `/servers` could not work, because the logical
      // path is already Servers (so the navigation no-ops) and the pathname
      // keeps `/p/<project-in-the-old-org>` — which the coordinator then reads
      // back as an instruction to return to the organization we just left.
      navigateToTarget(
        buildOrganizationSwitchTarget(organizationId, allMembershipProjects),
      );
    },
    [activeOrganizationId, allMembershipProjects, navigateToTarget],
  );

  const handleContinueEvalInChat = useCallback(
    (handoff: Omit<EvalChatHandoff, "id">) => {
      setSelectedMCPConfigs(handoff.serverNames);
      setEvalChatHandoff({
        ...handoff,
        id: `eval-chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      });
      navigateApp(routePaths.playground);
    },
    [setSelectedMCPConfigs],
  );

  const handleUnavailableOrganizationContinue = useCallback(() => {
    setActiveOrganizationId(undefined);
    navigateToServers({ replace: true });
  }, [navigateToServers, setActiveOrganizationId]);

  const handleOrganizationDeleted = useCallback(
    (deletedOrganizationId: string) => {
      setOptimisticallyDeletedOrganizationIds((currentIds) =>
        currentIds.includes(deletedOrganizationId)
          ? currentIds
          : [...currentIds, deletedOrganizationId],
      );

      const remainingOrganizations = selectableOrganizations.filter(
        (organization) => organization._id !== deletedOrganizationId,
      );
      const fallbackOrganizationId = resolveDeletedOrganizationFallbackId(
        remainingOrganizations,
      );
      const isDeletedCurrentOrganization =
        activeOrganizationId === deletedOrganizationId ||
        routeOrganizationId === deletedOrganizationId ||
        activeProject?.organizationId === deletedOrganizationId;

      clearLocalFallbackProjectSelection(
        deletedOrganizationId,
        fallbackOrganizationId,
      );

      if (
        isDeletedCurrentOrganization &&
        (activeProject?.organizationId === deletedOrganizationId ||
          !fallbackOrganizationId)
      ) {
        clearConvexActiveProjectSelection();
      }

      if (!isDeletedCurrentOrganization) {
        return;
      }

      setActiveOrganizationId(fallbackOrganizationId);
      navigateToServers();
    },
    [
      activeOrganizationId,
      activeProject?.organizationId,
      clearLocalFallbackProjectSelection,
      clearConvexActiveProjectSelection,
      selectableOrganizations,
      navigateToServers,
      routeOrganizationId,
      setActiveOrganizationId,
    ],
  );

  const allMembershipProjectIds = useMemo(
    () =>
      allMembershipProjects
        ? new Set(allMembershipProjects.map((project) => project._id))
        : undefined,
    [allMembershipProjects],
  );
  // Silent: the URL already told the user which project they are in, so a
  // toast on every cold open of a shared link would be narrating the address
  // bar back at them.
  const switchProjectForRoute = useCallback(
    (projectId: string) => handleSwitchProject(projectId, { silent: true }),
    [handleSwitchProject],
  );
  const projectRouteState = useProjectRouteCoordinator({
    isAuthenticated,
    isAuthLoading,
    isLoadingRemoteProjects,
    projects,
    allProjects: allMembershipProjects,
    activeProjectId,
    activeOrganizationId,
    setActiveOrganizationId,
    switchProject: switchProjectForRoute,
  });

  // A "Verify against your server" deep-link (`/hosts?template=claude`) must
  // reach HostsRoute so it can open/create that client's host. Without this
  // guard the first-run onboarding redirect below drops the deep-link.
  const hasHostTemplateVerifyParam =
    typeof window !== "undefined" &&
    (() => {
      const raw = new URLSearchParams(window.location.search).get("template");
      return raw != null && HOST_TEMPLATES.some((t) => t.id === raw);
    })();
  const requestedFirstRunProjectId =
    typeof window !== "undefined"
      ? (readProjectPathSegment(window.location.pathname) ??
        readProjectDeepLinkParam(window.location.search))
      : null;
  const hasProjectScopedFirstRunDestination =
    typeof window !== "undefined" &&
    (hasProjectDeepLinkParam(window.location.search) ||
      requestedFirstRunProjectId !== null);
  const isProjectScopedFirstRunDestinationReady =
    requestedFirstRunProjectId === null ||
    (projectRouteState.status === "ready" &&
      projectRouteState.projectId === requestedFirstRunProjectId);
  const isFirstRunOnboardingAllowedHere =
    !isMcpOAuthCallback &&
    !isOAuthCallback &&
    !isDebugCallback &&
    !isHostedChatRoute &&
    pendingCheckoutIntent === null &&
    !isBareCaniuseRoute &&
    !isLoginInitiationRoute &&
    !isAccessRequestRoute &&
    !hasHostTemplateVerifyParam &&
    isProjectScopedFirstRunDestinationReady &&
    !isWorkOsLoading &&
    effectiveHostedShellGateState === "ready" &&
    !(isAuthenticated && currentUser === undefined) &&
    (!HOSTED_MODE ||
      (isAuthenticated &&
        !isLoadingRemoteProjects &&
        areServersHydrated &&
        !!activeProjectId &&
        activeProjectId !== "none"));
  const isFirstRunChoiceEligible = isFirstRunServerChoiceEligible(
    hasAnyFirstRunBlockingProjectServers && !isFirstRunConnectionActive,
    activeTab,
    initialFirstRunServerChoiceState,
    !!workOsUser,
    isNewSignedInAccount,
  );
  // Only a user about to see onboarding for the first time enters the
  // experiment. One who already saw it, or is mid-connection, finishes it.
  const isFirstRunExperimentCandidate =
    isFirstRunOnboardingAllowedHere &&
    isFirstRunChoiceEligible &&
    !firstRunOverlaySessionStarted &&
    !isFirstRunConnectionActive &&
    !skipFirstRunWelcome &&
    !firstRunOverlayDismissed;
  const firstRunOnboardingDecision = useFirstRunOnboardingExperiment(
    isFirstRunExperimentCandidate,
  );
  const isFirstRunExperimentPending =
    isFirstRunExperimentCandidate && firstRunOnboardingDecision === "pending";
  const shouldSkipFirstRunOnboardingForChecklist =
    isFirstRunExperimentCandidate && firstRunOnboardingDecision === "checklist";
  const shouldRouteToFirstRunOnboarding =
    isFirstRunOnboardingAllowedHere &&
    (firstRunOverlaySessionStarted ||
      isFirstRunConnectionActive ||
      (isFirstRunChoiceEligible &&
        (skipFirstRunWelcome || firstRunOnboardingDecision === "onboarding")));
  const shouldRouteToFirstRunHome =
    shouldRouteToFirstRunOnboarding &&
    !firstRunOverlayDismissed &&
    !isOpeningFirstRunPlayground &&
    activeTab !== "home" &&
    !hasProjectScopedFirstRunDestination;
  // Once the first-run overlay is visible, keep that session mounted until
  // the user explicitly dismisses or completes it. Auth/project readiness can
  // briefly regress while guest data revalidates; closing and reopening the
  // dialog in that window produces the visible double-splash flicker and also
  // resets focus. The route exclusions still win so special full-screen flows
  // are never covered by onboarding.
  const shouldKeepFirstRunOverlayOpen =
    firstRunOverlaySessionStarted &&
    !firstRunOverlayDismissed &&
    !isHostedChatRoute &&
    !isBareCaniuseRoute &&
    !isLoginInitiationRoute &&
    !isAccessRequestRoute &&
    !hasHostTemplateVerifyParam;
  const shouldShowFirstRunOverlay =
    shouldKeepFirstRunOverlayOpen ||
    (shouldRouteToFirstRunOnboarding &&
      (activeTab === "home" || hasProjectScopedFirstRunDestination) &&
      !firstRunOverlayDismissed);
  // On an OAuth return there is a short auth/project hydration window before
  // the overlay can mount again. Suspending only when it is already visible
  // lets the background reconciler connect the same server and emit its own
  // success toast. A persisted started record means onboarding still owns the
  // connection, but only while the OAuth return is in flight or onboarding can
  // still open: a stale record on an ineligible route or account would
  // otherwise pause auto-connect indefinitely, and the repair effect that
  // clears it needs a connected server to do so.
  const shouldSuspendFirstRunBackgroundConnections =
    shouldShowFirstRunOverlay ||
    (!firstRunOverlayDismissed &&
      initialFirstRunServerChoiceState?.status === "started" &&
      (isReturningFirstRunOAuth || shouldRouteToFirstRunOnboarding));

  useLayoutEffect(() => {
    if (shouldRouteToFirstRunOnboarding) {
      setFirstRunOverlaySessionStarted(true);
    }
  }, [shouldRouteToFirstRunOnboarding]);

  useLayoutEffect(() => {
    if (shouldRouteToFirstRunHome) {
      navigateApp(routePaths.home);
    }
  }, [shouldRouteToFirstRunHome]);

  // The experiment's checklist arm: the same end state as "set up later", so
  // the user stays on (or is sent to) Home, where the setup checklist is.
  useLayoutEffect(() => {
    if (!shouldSkipFirstRunOnboardingForChecklist) return;
    markFirstRunServerChoiceDismissed();
    setFirstRunOverlayDismissed(true);
    if (activeTab !== "home" && !hasProjectScopedFirstRunDestination) {
      navigateApp(routePaths.home);
    }
  }, [
    shouldSkipFirstRunOnboardingForChecklist,
    activeTab,
    hasProjectScopedFirstRunDestination,
  ]);

  const isProjectRecoveryReady =
    isFeedbackMember === true &&
    isAuthenticated &&
    !isAuthLoading &&
    !isWorkOsLoading &&
    isUserReady;
  const authoritativeMembershipProjectIds =
    isProjectRecoveryReady && !isLoadingRemoteProjects
      ? allMembershipProjectIds
      : undefined;
  const fallbackProjectIdForStaleReturn =
    activeProject && authoritativeMembershipProjectIds?.has(activeProjectId)
      ? activeProjectId
      : (allMembershipProjects?.[0]?._id ?? null);
  const projectTransitionPending = useProjectTransitionRecovery({
    actor: actorKey ? `${workOsUser ? "workos" : "guest"}:${actorKey}` : null,
    ready: isProjectRecoveryReady,
    routeReady:
      isAuthenticated &&
      !isAuthLoading &&
      !isWorkOsLoading &&
      isUserReady &&
      projectRouteState.status === "ready",
    membershipProjectIds: authoritativeMembershipProjectIds,
    fallbackProjectId: fallbackProjectIdForStaleReturn,
  });
  useCallbackProjectReturnRecovery({
    intent: pendingProjectReturnRecovery,
    membershipProjectIds: authoritativeMembershipProjectIds,
    fallbackProjectId: fallbackProjectIdForStaleReturn,
    isCallback: isOAuthCallback,
    ready: isProjectRecoveryReady,
    onResolved: () => {
      setPendingProjectReturnRecovery(null);
      setCallbackCompleted(true);
      setCallbackRecoveryExpired(false);
    },
  });

  /**
   * Picking another project in the switcher NAVIGATES. It does not switch
   * state and then repair the URL: that ordering is what let a stale effect
   * bounce the user off the page they had just opened, and it left the
   * address bar naming project A while the app rendered project B.
   */
  const handleSidebarSwitchProject = useCallback(
    (projectId: string) => {
      navigateToTarget(buildProjectSwitchTarget(projectId));
    },
    [navigateToTarget],
  );

  /** The switcher's per-row gear — one gesture, one URL, no pre-switch. */
  const handleSidebarOpenProjectSettings = useCallback(
    (projectId: string) => {
      navigateToTarget(buildProjectSettingsTarget(projectId));
    },
    [navigateToTarget],
  );

  /**
   * Creating from the switcher always lands you in the new project, and the
   * URL is what performs that switch — same contract as picking an existing
   * row. A project created in ANOTHER organization resolves through the route
   * coordinator: the URL names a project the active org's filtered list does
   * not contain, so the coordinator switches organization first and then the
   * project, once the subscription delivers the new row.
   *
   * `switchTo` is off in cloud mode. Pre-selecting the new project would be
   * the state-then-URL ordering this whole surface just stopped using, and for
   * a cross-organization create the write is undone on the next render anyway:
   * `activeProjectId` is derived from the organization-FILTERED project map,
   * which does not contain a project in the org being moved to.
   *
   * Local project creation is the exception: a local id is a UUID, which
   * `buildProjectPath` refuses to put in the canonical position, so state
   * is the only thing that can select it. That selection has to happen INSIDE
   * `handleCreateProject`, atomically with the create — calling
   * `handleSwitchProject` afterwards does not work, because it validates the id
   * against the project map captured in the render it was created in, which
   * cannot contain a project dispatched a moment ago, and answers
   * "Project not found".
   */
  const handleSidebarCreateProject = useCallback(
    async (name: string, organizationId?: string) => {
      const projectId = await handleCreateProject(name, !isCloudSyncActive, {
        organizationId,
      });
      if (projectId && isProjectIdShape(projectId)) {
        navigateToTarget(buildProjectSwitchTarget(projectId));
      }
      return projectId;
    },
    [handleCreateProject, isCloudSyncActive, navigateToTarget],
  );

  /**
   * Deleting the project you are looking at has to move the URL, because the
   * URL is what names it. Left alone, the address bar would keep pointing at
   * a project that no longer exists and the route boundary would render the
   * inaccessible state on a deletion the user performed deliberately.
   *
   * The fallback is VALIDATED — a project still visible in this organization,
   * preferring the default one — and when there is none the viewer goes to
   * the unscoped root, which is the onboarding/no-project surface. A guessed
   * or stale id here would put someone in a project they did not choose.
   */
  const handleDeleteProjectAndLeave = useCallback(
    async (projectId: string) => {
      const remainingIds = Object.keys(projects).filter(
        (id) => id !== projectId,
      );
      const fallbackProjectId =
        remainingIds.find((id) => (projects[id] as any)?.isDefault) ??
        remainingIds[0] ??
        null;

      const deleted = await handleDeleteProject(projectId);
      if (!deleted) return deleted;
      // Only the tab whose URL named the deleted project moves. A deletion
      // performed from Project settings while parked on a global route (say
      // Organizations) should not yank the user off it.
      if (readProjectPathSegment(window.location.pathname) !== projectId) {
        return deleted;
      }
      if (fallbackProjectId && isProjectIdShape(fallbackProjectId)) {
        navigateApp(buildProjectPath(fallbackProjectId, routePaths.servers), {
          replace: true,
        });
      } else {
        // `unscoped`: the current URL still names the project that was just
        // deleted, and the ordinary scope inheritance would carry that id
        // straight back into the root target.
        navigateApp(routePaths.root, { replace: true, unscoped: true });
      }
      return deleted;
    },
    [handleDeleteProject, projects],
  );

  const isBillingEntryHandoff =
    !isHostedChatRoute &&
    isBillingEntryPathname(window.location.pathname) &&
    pendingCheckoutIntent !== null;
  const checkoutIntentForBilling =
    useMemo((): CheckoutIntentWithOrganization | null => {
      if (
        activeTab !== "organizations" ||
        !routeOrganizationId ||
        routeOrganizationSection !== "plans" ||
        !pendingCheckoutIntent
      ) {
        return null;
      }
      return {
        plan: pendingCheckoutIntent.plan,
        interval: pendingCheckoutIntent.interval,
        organizationId: routeOrganizationId,
      };
    }, [
      activeTab,
      routeOrganizationId,
      routeOrganizationSection,
      pendingCheckoutIntent?.interval,
      pendingCheckoutIntent?.plan,
    ]);

  const playgroundServerSelectorProps = useMemo(():
    | PlaygroundServerSelectorProps
    | undefined => {
    if (activeTab !== "playground") return undefined;
    return {
      serverConfigs: displayServerConfigs,
      selectedServer: appState.selectedServer,
      selectedMultipleServers: appState.selectedMultipleServers,
      // Playground supports multi-server selection — the user can toggle
      // several servers on simultaneously, the chat session sees their union,
      // and the docked tools pane aggregates tools across all of them.
      isMultiSelectEnabled: true,
      onServerChange: setSelectedServer,
      onMultiServerToggle: toggleServerSelection,
      onSelectMultipleServers: setSelectedMCPConfigs,
      onConnect: handleConnect,
      onReconnect: handleReconnect,
      onDisconnect: handleDisconnect,
      showOnlyOAuthServers: false,
      showOnlyServersWithViews: false,
    };
  }, [
    activeTab,
    displayServerConfigs,
    appState.selectedServer,
    appState.selectedMultipleServers,
    setSelectedServer,
    toggleServerSelection,
    setSelectedMCPConfigs,
    handleConnect,
    handleReconnect,
    handleDisconnect,
  ]);

  if (isDebugCallback) {
    return <OAuthDebugCallback />;
  }

  if (electronMcpCallbackUrl) {
    return (
      <OAuthDesktopReturnNotice returnToElectronUrl={electronMcpCallbackUrl} />
    );
  }

  if (hostedOAuthHandling && !isFirstRunOAuthReturnActive) {
    return <LoadingScreen />;
  }

  // MCP OAuth completion/reconnect is handled by useServerState above. Keep
  // the app shell hidden until that effect restores the exact saved route so
  // the Servers tab never flashes between the authorization server and chat.
  if (
    isMcpOAuthCallback &&
    !isProjectMcpOAuthCallback &&
    !isFirstRunOAuthReturnActive
  ) {
    return <LoadingScreen />;
  }

  if (isOAuthCallback && !callbackCompleted && !isFirstRunOAuthReturnActive) {
    if (callbackRecoveryExpired) {
      return (
        <div
          className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center"
          data-testid="callback-auth-timeout"
        >
          <p className="text-sm text-muted-foreground">
            Sign-in is taking longer than expected.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
              onClick={handleRetryCallbackSignIn}
            >
              Try sign in again
            </button>
            <button
              type="button"
              className="rounded border px-4 py-2 text-sm font-medium"
              onClick={handleReloadFromCallback}
            >
              Reload
            </button>
          </div>
        </div>
      );
    }

    return <LoadingScreen />;
  }

  if (isLoading && !skipsAppStartup && !isFirstRunOAuthReturnActive) {
    return <StartupScreen />;
  }

  const shouldShowBillingHandoffOverlay =
    !isHostedChatRoute &&
    !isOAuthCallback &&
    pendingCheckoutIntent !== null;

  if (
    !isFirstRunOAuthReturnActive &&
    (shouldHoldHostedDefaultRouteForAuth ||
      shouldHoldHostedHomeRouteForAppReady)
  ) {
    // Home also waits here for projects, which wait for the user record.
    return <StartupScreen />;
  }

  if (
    !skipsAppStartup &&
    isAuthenticated &&
    !isFirstRunOAuthReturnActive &&
    (currentUser === undefined ||
      // Session revocation can return a null user before Convex's auth state
      // changes or WorkOS finishes navigating away. That is expected at logout.
      (currentUser === null &&
        (isEnsuringUser ||
          isSignOutInProgress() ||
          shouldReloadForMissingGuest)))
  ) {
    return <StartupScreen />;
  }

  if (!isHostedChatRoute && isAuthenticated && currentUser === null) {
    return <UserSetupError />;
  }

  if (
    !isHostedChatRoute &&
    !!workOsUser &&
    isAuthenticated &&
    currentUser?.isAnonymous !== true &&
    typeof currentUser?.createdAt === "number" &&
    currentUser.createdAt >= OCCUPATION_GATE_ROLLOUT_MS &&
    !currentUser?.occupation?.trim()
  ) {
    return (
      <OccupationGate
        userId={workOsUser?.id ?? null}
        email={workOsUser?.email}
      />
    );
  }

  if (isBillingEntryHandoff) {
    return <BillingHandoffLoading />;
  }

  const shouldShowActiveServerSelector =
    activeTab === "tools" ||
    activeTab === "resources" ||
    activeTab === "prompts" ||
    activeTab === "tasks" ||
    activeTab === "events" ||
    activeTab === "compatibility" ||
    activeTab === "oauth-flow" ||
    activeTab === "xaa-flow" ||
    activeTab === "chat";

  const oauthDebuggerHasHeaderServers = hasDebuggerHeaderServers({
    serverConfigs: projectServers,
    hiddenServers: hiddenHeaderServers,
  });
  const xaaDebuggerHasHeaderServers = hasDebuggerHeaderServers({
    serverConfigs: projectServers,
    hiddenServers: hiddenHeaderServers,
    includeXaaServers: true,
  });

  const activeServerSelectorProps: ActiveServerSelectorProps | undefined =
    shouldShowActiveServerSelector
      ? {
          // Stays on projectServers (NOT displayServerConfigs): the header
          // picker also drives the OAuth Debugger / XAA tabs, and tests
          // explicitly guard against surfacing runtime-only entries there
          // (cross-project / cross-org leak prevention).
          serverConfigs: projectServers,
          selectedServer: appState.selectedServer,
          onServerChange: setSelectedServer,
          // XAA targets are saved server configs, never live connections.
          // Adding one from the header picker must NOT launch a browser OAuth
          // flow (handleConnect does a full-page redirect to the auth server,
          // which strands the user on an error page when the client isn't
          // registered). Save without connecting, then select it as the target.
          onConnect:
            activeTab === "xaa-flow"
              ? async (formData) => {
                  await saveServerConfigWithoutConnecting(formData);
                  const name = formData.name?.trim();
                  if (name) setSelectedServer(name);
                }
              : handleConnect,
          onReconnect: handleReconnect,
          // The XAA / OAuth debuggers add servers through their own purpose-built
          // modals (target URL + client credentials + simulated identity), not
          // the generic Add Server modal. Route the header "Add Server" click to
          // the active debugger's modal so it matches the in-canvas "Configure"
          // button; other tabs fall back to the generic modal (prop omitted).
          onAddServerRequested:
            activeTab === "xaa-flow"
              ? () => setXaaServerModalNonce((n) => n + 1)
              : activeTab === "oauth-flow"
                ? () => setOauthServerModalNonce((n) => n + 1)
                : undefined,
          isMultiSelectEnabled: activeTab === "chat",
          onMultiServerToggle: toggleServerSelection,
          selectedMultipleServers: appState.selectedMultipleServers,
          showOnlyOAuthServers:
            activeTab === "oauth-flow" || activeTab === "xaa-flow",
          includeXaaServers: activeTab === "xaa-flow",
          // Only the OAuth / XAA debugger headers get the "hide from this tab"
          // x button; other surfaces omit onHideServer so no x renders.
          hiddenServers: hiddenHeaderServers,
          onHideServer: headerHiddenSurface ? hideHeaderServer : undefined,
          // Debugger tabs: if the header has an eligible target and NOTHING
          // is selected yet, select it instead of leaving the canvas in a
          // prompt-less empty state — but never replace an existing
          // selection, since the debuggers fire live auth requests at their
          // target and it must not change without an explicit click. Other
          // tabs keep full auto-select (stale selections get replaced).
          autoSelectFilteredServer:
            activeTab === "oauth-flow" || activeTab === "xaa-flow"
              ? "when-empty"
              : true,
          showOnlyServersWithViews: false,
          hasMessages: false,
        }
      : undefined;

  const isEvalsTab = activeTab === "evals" || activeTab === "evaluate";
  const clientBootstrapProps =
    isAuthenticated &&
    convexProjectId &&
    !isEvalsTab &&
    // Preserve the existing initialization scope; these workflows own their
    // client initialization and selection.
    activeTab !== "playground" &&
    activeTab !== "scenarios" &&
    activeTab !== "swarms" &&
    // The OAuth / XAA debuggers target a specific server via their own server
    // picker; the global host/client bar is irrelevant there.
    activeTab !== "oauth-flow" &&
    activeTab !== "xaa-flow"
      ? {
          projectId: convexProjectId,
        }
      : undefined;

  // The home route has no org segment, so its org is resolved from the active
  // project (see HomeRoute). Until auth, the db user, the org list, and the
  // project list have all settled, that org is transiently null — which must
  // read as "loading", not as the empty "no organization" state. Bounded:
  // every signal here resolves once its query/bootstrap completes.
  const isHomeContextResolving =
    isAuthLoading ||
    (isAuthenticated &&
      (isEnsuringUser ||
        !isUserReady ||
        isLoadingOrganizations ||
        isLoadingRemoteProjects));

  // Org shown on `/home`. Falls back to the active project's org (the route
  // carries none) and then validates membership against the loaded org list —
  // the same gate billing applies to `rawBillingOrganizationId` above — so a
  // stale project pointing at an org the user no longer belongs to resolves to
  // null (→ welcome CTA) instead of firing org-scoped queries that would throw.
  const rawHomeOrganizationId =
    activeOrganizationId ?? activeProject?.organizationId ?? null;
  const homeOrganizationId =
    !isLoadingOrganizations &&
    rawHomeOrganizationId &&
    selectableOrganizations.some((org) => org._id === rawHomeOrganizationId)
      ? rawHomeOrganizationId
      : null;

  const routeContext: AppRouteContext = {
    // What the URL's project segment resolved to. `ProjectRouteBoundary`
    // renders on it, and the legacy normalizer reads the rest of this bag to
    // decide which project an old link should adopt.
    projectTransitionPending,
    projectRouteState,
    evalsBillingPending,
    evalsBillingDenied: sidebarGateDenied.evals,
    activeMcpProfile,
    activeOrganizationId,
    activeOrganizationName,
    activeProject,
    isHomeContextResolving,
    homeOrganizationId,
    activeProjectBillingOrganizationId,
    activeProjectId,
    activeTabBillingFeature,
    activeTabBillingLocked,
    appState,
    billingOrganizationId,
    billingProjectId,
    activeHost,
    activeHostId,
    checkoutIntentForBilling,
    connectedOrConnectingServerConfigs,
    currentUser,
    consumeCheckoutIntent,
    displayServerConfigs,
    convexProjectId,
    defaultHubRoute,
    ensureServersReady,
    evalChatHandoff,
    firstRunPlaygroundPrompt,
    onFirstRunPlaygroundReady: handleFirstRunPlaygroundReady,
    suspendRouteAutoConnect: shouldSuspendFirstRunBackgroundConnections,
    handleConnect,
    handleConnectWithTokensFromOAuthFlow,
    handleContinueEvalInChat,
    handleDeleteProject: handleDeleteProjectAndLeave,
    handleDisconnect,
    handleLeaveProject,
    handleNavigate,
    handleOrganizationDeleted,
    handleProjectShared,
    handleReconnect,
    reconnectServerWithResult,
    handleRuntimeDisconnect,
    handleRefreshTokensFromOAuthFlow,
    handleRemoveServer,
    handleUpdate,
    handleUpdateHostContext,
    handleUpdateProject,
    hostsTabSelectedHostId,
    isAuthLoading,
    isAuthenticated,
    isClientConfigSyncPending,
    isGuestProjectActor,
    isBillingContextPending,
    isLoadingRemoteProjects,
    areServersHydrated,
    isSelectedServerSyncing,
    isWorkOsLoading,
    navigateToTarget,
    pendingDashboardOAuth,
    playgroundServerSelectorProps,
    posthog,
    projectServers,
    projects,
    registryEnabled,
    remoteFirstRunOnboardingShown,
    routeOrganizationId,
    routeOrganizationSection,
    saveServerConfigWithoutConnecting,
    selectedMCPConfig,
    selectedServerEntry,
    setPlaygroundOnboarding,
    setFirstRunPlaygroundPrompt,
    setActiveHostId,
    setEvalChatHandoff,
    setHostsTabSelectedHostId,
    setSelectedMCPConfigs,
    setSelectedServer,
    shellBillingStatus,
    toggleServerSelection,
    upgradePlanForActiveTab,
    workOsUser,
    oauthDebuggerHasHeaderServers,
    xaaDebuggerHasHeaderServers,
    xaaServerModalNonce,
    oauthServerModalNonce,
  };

  // Shared by the top bar and the middle panel: the panel's 16px top radius +
  // shadow are only correct when the bar is above them.
  const appChromeHeaderHidden =
    playgroundOnboarding ||
    (activeTab === "home" && !!workOsUser && !homeChecklistShown);

  const settingsProject =
    activeProject?.organizationId === activeOrganizationId
      ? activeProject
      : Object.values(projects).find(
          (project) => project.organizationId === activeOrganizationId,
        );
  const settingsShellActive = [
    "settings",
    "profile",
    "organizations",
    "project-settings",
    "billing",
  ].includes(activeTab);
  const announcementsEnabled =
    !isBareCaniuseRoute &&
    !isWorkOsLoading &&
    !isAuthLoading &&
    effectiveHostedShellGateState === "ready" &&
    !(isAuthenticated && currentUser === undefined) &&
    (!HOSTED_MODE ||
      (isAuthenticated &&
        !isLoadingRemoteProjects &&
        areServersHydrated &&
        !!activeProjectId &&
        activeProjectId !== "none")) &&
    !shouldShowBillingHandoffOverlay &&
    !(shouldRouteToFirstRunOnboarding && !firstRunOverlayDismissed) &&
    !isFirstRunExperimentPending &&
    !shouldSuspendFirstRunBackgroundConnections &&
    !isOpeningFirstRunPlayground &&
    firstRunPlaygroundPrompt === null &&
    !playgroundOnboarding;
  const appContent = (
    <SettingsDraftProvider enabled={settingsShellActive}>
      <SidebarProvider defaultOpen={true}>
        {/* With the opt-in Appearance setting on, wide working surfaces
          (Playground, Evaluate, OAuth Debugger, Swarms) collapse the sidebar
          to its icon rail; navigating back out of them expands it again. */}
        <SidebarAutoCollapse activeTab={activeTab} />
        <AppChromeSidebar
          hidden={playgroundOnboarding || settingsShellActive}
          onNavigate={handleNavigate}
          activeTab={activeTab}
          projects={projects}
          activeProjectId={activeProjectId}
          onSwitchProject={handleSidebarSwitchProject}
          onOpenProjectSettings={handleSidebarOpenProjectSettings}
          onCreateProject={handleSidebarCreateProject}
          onDeleteProject={handleDeleteProjectAndLeave}
          isLoadingProjects={isLoadingRemoteProjects}
          activeOrganizationId={activeOrganizationId}
          activeOrganizationName={activeOrganizationName}
          onSwitchOrganization={handleSidebarSwitchOrganization}
          evalsBillingPending={evalsBillingPending}
          billingGateDenied={sidebarGateDenied}
          billingGateEnforcementActive={billingGateEnforcementActive}
          isCreateProjectDisabled={isCreateProjectDisabled}
          createProjectDisabledReason={createProjectDisabledReason}
          conformanceServers={displayServerConfigs}
          announcementsEnabled={announcementsEnabled}
        />
        <SettingsNavigation
          enabled={settingsShellActive}
          mobileOpen={settingsMobileOpen}
          onMobileOpenChange={setSettingsMobileOpen}
          context={{
            organizationId: activeOrganizationId,
            projectId: settingsProject?.sharedProjectId ?? settingsProject?.id,
            authenticated: isAuthenticated,
            remoteProject: !!settingsProject?.sharedProjectId,
            personalOrganization: sortedOrganizations.find(
              (org) => org._id === activeOrganizationId,
            )?.isPersonal,
          }}
          organizations={sortedOrganizations}
          projects={Object.values(projects).map((project) => ({
            ...project,
            id: project.sharedProjectId ?? project.id,
            remoteProject: !!project.sharedProjectId,
          }))}
          defaultHub={defaultHubRoute}
          onSwitchLocalProject={async (id) => {
            await handleSwitchProject(id);
          }}
        />
        {/* The inset is the linen shell: the sidebar and top bar read as one
          continuous outer chrome and the off-white panel below is the working
          surface. `bg-sidebar` overrides the primitive's `bg-background`. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-row has-[[data-agent-dock=bottom]]:flex-col">
          <SidebarInset className="bg-sidebar flex flex-col min-h-0">
            <PastDueBanner
              billingStatus={shellBillingStatus}
              viewerRole={
                effectiveOrganizations.find(
                  (org) => org._id === billingOrganizationId,
                )?.myRole
              }
              hidden={shouldShowBillingHandoffOverlay || isGuestProjectActor}
              openPortal={openShellBillingPortal}
              isOpeningPortal={isOpeningShellBillingPortal}
            />
            <AppChromeHeader
              // "make nux clean" (#2868) hid this on Home for everyone, but that
              // also hid guests' only Sign in / Create account affordance there
              // (PUR-35). Keep Home clean for signed-in users; show the header
              // for guests so they still get sign-in/sign-up.
              settings={settingsShellActive}
              hidden={appChromeHeaderHidden || settingsShellActive}
              activeServerSelectorProps={activeServerSelectorProps}
              clientBootstrapProps={clientBootstrapProps}
            />
            {settingsShellActive && isMobileViewport ? (
              <div className="flex items-center gap-2 border-b border-border/50 bg-sidebar px-3 py-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-2 px-2 text-sidebar-foreground"
                  onClick={() => setSettingsMobileOpen(true)}
                  aria-label="Open settings navigation"
                >
                  <PanelLeft className="h-4 w-4" />
                  <span>Settings</span>
                </Button>
              </div>
            ) : null}
            {/* The header spans the working panel and the Ask dock, so its
              actions stay in the top-right corner while chat is open. */}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-row">
              <AppChromePanel
                settings={settingsShellActive}
                headerHidden={appChromeHeaderHidden || settingsShellActive}
              >
                <PendingOrganizationDeletions />
                {announcementsEnabled && showTrialDecisionNotice ? (
                  <div className="border-b border-border/60 px-4 py-3">
                    <Alert>
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>Billing decision required</AlertTitle>
                      <AlertDescription>
                        This organization&apos;s trial has ended. An owner must
                        upgrade or choose the free plan to restore full access.
                      </AlertDescription>
                    </Alert>
                  </div>
                ) : null}
                <AppRouteReactContext.Provider value={routeContext}>
                  {locationContext ? (
                    <EventReturnSession actor={actorKey}>
                      <Outlet context={routeContext} />
                    </EventReturnSession>
                  ) : (
                    <NoRouterRouteBody activeTab={activeTab} />
                  )}
                </AppRouteReactContext.Provider>
              </AppChromePanel>
              <div className={settingsShellActive ? "hidden" : "contents"}>
                <AgentSidePanelMount
                  hidden={settingsShellActive}
                  projectId={activeProjectId ?? null}
                  organizationId={activeOrganizationId ?? null}
                  activeTab={activeTab}
                />
              </div>
            </div>
          </SidebarInset>
        </div>
        <TrialDecisionDialog
          eligible={announcementsEnabled && showTrialDecisionModal}
          onDismiss={() =>
            setTrialModalDismissedForOrg(billingOrganizationId ?? null)
          }
        >
          <DialogHeader>
            <DialogTitle>Choose how to continue</DialogTitle>
            <DialogDescription>
              Your trial has ended. Upgrade to keep paid features, or move
              this organization to the Free plan.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={isSelectingFreeAfterTrial}
              onClick={() => {
                void (async () => {
                  try {
                    await selectFreeAfterTrial();
                    toast.success(
                      "This organization is now on the Free plan.",
                    );
                  } catch {
                    toast.error("Could not update plan. Try again.");
                  }
                })();
              }}
            >
              {isSelectingFreeAfterTrial ? "Saving…" : "Choose free"}
            </Button>
            <Button
              type="button"
              onClick={() => {
                setTrialModalDismissedForOrg(billingOrganizationId ?? null);
                if (billingOrganizationId) {
                  openUpgradePage(
                    buildUpgradeHref({
                      tier: "team",
                      source: "trial_ended",
                      organizationId: billingOrganizationId,
                      returnTo: window.location.pathname,
                    }),
                  );
                }
              }}
            >
              Upgrade
            </Button>
          </DialogFooter>
        </TrialDecisionDialog>
        <ReturningGuestDialog enabled={announcementsEnabled} />
      </SidebarProvider>
    </SettingsDraftProvider>
  );

  // Vanity-domain caniuse.dev pages: render the matched route full-bleed
  // without the sidebar/header chrome.
  // Still nested inside every provider in the return below, so auth, project,
  // and the guest session resolve exactly as on the normal route.
  const bareCompareContent = (
    <div className="flex h-[100dvh] min-w-0 max-w-full flex-col overflow-hidden bg-background">
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        <AppRouteReactContext.Provider value={routeContext}>
          {locationContext ? (
            <Outlet context={routeContext} />
          ) : (
            <NoRouterRouteBody activeTab={activeTab} />
          )}
        </AppRouteReactContext.Provider>
      </div>
    </div>
  );

  const firstRunRecoveryServerDraft = (() => {
    if (firstRunConnectionState.status !== "authorization-required") {
      return undefined;
    }
    const serverName = firstRunConnectionState.serverName;
    const savedServer =
      projectServers[serverName] ?? appState.servers[serverName];
    const savedUrl =
      savedServer?.config && "url" in savedServer.config
        ? String(savedServer.config.url)
        : "";
    if (!savedUrl) return undefined;
    return {
      name: serverName,
      transport: "http" as const,
      urlOrCommand: savedUrl,
      authentication: savedServer.authMethod ?? "auto",
      oauthProtocolMode: savedServer.oauthProtocolMode,
      registrationMode: savedServer.registrationMode,
      oauthScopes: savedServer.oauthFlowProfile?.scopes
        ?.trim()
        .split(/[,\s]+/)
        .map((scope) => scope.trim())
        .filter(Boolean),
      clientId: savedServer.oauthFlowProfile?.clientId,
      hasStoredClientSecret: savedServer.hasClientSecret === true,
      projectId: convexProjectId,
      hostedServerId: hostedServerIdsByName[serverName] ?? null,
      oauthAllowPathScopedIssuer: savedServer.oauthAllowPathScopedIssuer,
      xaaClientAuth: savedServer.xaaClientAuth,
      xaaAuthzIssuer: savedServer.xaaAuthzIssuer,
      xaaAllowPathScopedIssuer: savedServer.xaaAllowPathScopedIssuer,
      xaaSubject: savedServer.xaaSubject,
      xaaEmail: savedServer.xaaEmail,
    };
  })();

  const shell = (
    <PreferencesStoreProvider
      themeMode={initialThemeMode}
      themePreset={initialThemePreset}
    >
      <PostHogThemeContext />
      <ProjectClientConfigSync
        activeProjectId={activeProjectId}
        savedClientConfig={activeProject?.clientConfig}
      />
      <AppStateProvider appState={effectiveAppState}>
        <ServerActionsProvider
          actions={{
            ensureServersReady,
            signInToMock,
            ensureHostedServerIdsForNames,
            runtimeDisconnectServer: handleRuntimeDisconnect,
            reconnectServer: reconnectServerForClientSwitch,
            setSelectedServerNames: setSelectedMCPConfigs,
          }}
        >
          <ActiveHostServerReconciler
            projectId={convexProjectId}
            isAuthenticated={isAuthenticated}
            activeHost={activeHost}
            activeHostId={activeHostId}
            isActiveHostSelectionHydrated={isActiveHostSelectionHydrated}
            suspendAutoConnect={
              shouldSuspendFirstRunBackgroundConnections ||
              (HOSTED_MODE && isHostedChatRoute)
            }
          />
          <AppReadyProvider
            isLoadingAppState={isLoading}
            isConvexAuthLoading={isAuthLoading}
            isConvexAuthenticated={isAuthenticated}
            effectiveActiveProjectId={activeProjectId}
            isLoadingRemoteProjects={isLoadingRemoteProjects}
          >
            <Toaster />
            <DarkDefaultNudge enabled={announcementsEnabled} />
            <MCPJamLimitDialog />
            {/* /upgrade is where the ticket's payment happens, not where it returns. */}
            {barePathname !== routePaths.upgrade && <PlanLimitDialog />}
            <AccountCreatedToast />
            <StdioCommandApprovalDialog />
            <AutoOAuthAuthorizationDialog />
            <PendingSignInDialog />
            <LauncherProjectChoiceDialog />
            <UnavailableOrganizationDialog
              isAuthenticated={isMemberAuthenticated}
              routeTab={activeTab}
              routeOrganizationId={routeOrganizationId}
              isLoadingOrganizations={isLoadingOrganizations}
              hasRouteOrganization={hasRouteOrganization}
              isDeletionPending={
                !!routeOrganizationId &&
                ((deletingOrganizationIds.includes(routeOrganizationId) &&
                  sortedOrganizations.some(
                    (org) => org._id === routeOrganizationId,
                  )) ||
                  optimisticallyDeletedOrganizationIds.includes(
                    routeOrganizationId,
                  ))
              }
              isDeleted={
                !!routeOrganizationId &&
                deletingOrganizationIds.includes(routeOrganizationId)
              }
              isSeatPending={sortedOrganizations.some(
                (org) => org._id === routeOrganizationId && org.seatPending,
              )}
              accountEmail={currentUser?.email || workOsUser?.email}
              onContinue={handleUnavailableOrganizationContinue}
            />
            <SessionRefreshBanner />
            <GuestSessionRefusedBanner />
            <div
              data-testid="app-shell"
              aria-hidden={shouldShowBillingHandoffOverlay || undefined}
              className={
                shouldShowBillingHandoffOverlay
                  ? "pointer-events-none opacity-0"
                  : undefined
              }
              inert={shouldShowBillingHandoffOverlay || undefined}
            >
              <HostedShellGate
                state={effectiveHostedShellGateState}
                loadingMessage={
                  shouldShowPendingDashboardOAuthGate
                    ? pendingDashboardOAuthMessage
                    : undefined
                }
              >
                {isScenarioChatRoute ? (
                  <ScenarioChatPage
                    pathToken={scenarioPathToken}
                    onExitScenarioChat={() => setExitedScenarioChat(true)}
                  />
                ) : isBareCaniuseRoute ? (
                  bareCompareContent
                ) : (
                  // The app shell's error cards may offer "Report this" to a
                  // signed-in member on the hosted app, and to nobody else.
                  <FeedbackReporterProvider
                    enabled={HOSTED_MODE && isFeedbackMember === true}
                  >
                    <HostedBrowserScopeProvider
                      organizationId={activeOrganizationId}
                      projectId={
                        shouldQueryProjectId(convexProjectId)
                          ? convexProjectId
                          : null
                      }
                    >
                      {appContent}
                    </HostedBrowserScopeProvider>
                  </FeedbackReporterProvider>
                )}
              </HostedShellGate>
              <FirstRunOnboardingOverlay
                open={shouldShowFirstRunOverlay}
                skipWelcome={skipFirstRunWelcome}
                connectionState={firstRunConnectionState}
                recoveryServerDraft={firstRunRecoveryServerDraft}
                onConnectOwnServer={openFirstRunServerConnection}
                onConnectDemo={connectFirstRunDemo}
                onAuthorizeConnection={authorizeFirstRunConnection}
                onCancelConnection={cancelFirstRunConnection}
                onReturnToChoice={returnToFirstRunChoice}
                onOpenPlayground={openFirstRunPlayground}
                isOpeningPlayground={isOpeningFirstRunPlayground}
                onWelcomeShown={markFirstRunServerChoiceWelcomeShown}
                onSkip={dismissFirstRunOverlay}
                guestSessionRefusal={guestSessionRefusal?.reason ?? null}
                organizationId={activeOrganizationId}
                isSignedIn={Boolean(workOsUser)}
                onSignIn={() => {
                  captureAppSignInReturnPath();
                  void Promise.resolve(signIn()).catch(() => {});
                }}
              />
            </div>
            {shouldShowBillingHandoffOverlay ? (
              <BillingHandoffLoading overlay />
            ) : null}
          </AppReadyProvider>
        </ServerActionsProvider>
      </AppStateProvider>
    </PreferencesStoreProvider>
  );

  return (
    <AnnouncementQueueProvider enabled={isCaniuseSite || announcementsEnabled}>
      {shell}
    </AnnouncementQueueProvider>
  );
}
