import * as memberActor from "../hooks/use-is-member-actor";
import { projectTransitionRecovery } from "../lib/auth/project-transition-recovery";
import { type ReactNode, useLayoutEffect, useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  captureOAuthCallbackFromUrl,
  resetOAuthCallbackInboxForTests,
} from "../lib/oauth-callback-inbox";
import userEvent from "@testing-library/user-event";
import { toast as sonnerToast } from "sonner";
import { RouterProvider } from "react-router";
import App from "../App";
import { resolveSessionPrivacy } from "@/lib/session-privacy";
import { useApiContext } from "../hooks/hosted/use-hosted-api-context";
import {
  beginOrganizationDeletion,
  endOrganizationDeletion,
} from "@/stores/organization-deletion-store";
import {
  markSignOutInProgress,
  resetSignOutLatchForTests,
  SIGN_OUT_SUPPRESSION_WINDOW_MS,
} from "../lib/auth/sign-out-latch";
import { createAppRouter } from "../router";
import { setAppRouter } from "../router-ref";
import {
  clearHostedOAuthPendingState,
  writeHostedOAuthPendingMarker,
} from "../lib/hosted-oauth-callback";
import {
  readHostedOAuthResumeMarker,
  writeHostedOAuthResumeMarker,
} from "../lib/hosted-oauth-resume";
import {
  readBillingSignInReturnPath,
  readPersistedCheckoutIntent,
  persistCheckoutIntent,
  writeBillingSignInReturnPath,
} from "../lib/billing-deep-link";
import {
  clearScenarioSession,
  readScenarioSignInReturnPath,
  writeScenarioSignInReturnPath,
  writeScenarioSession,
} from "../lib/scenario-session";
import {
  readAppSignInReturnPath,
  writeAppSignInReturnPath,
} from "../lib/app-signin-return-path";
import { getGuestSessionRefusal } from "../lib/guest-session";
import { hasStoredThemePreference } from "../lib/theme-utils";

// The organization key policy binding has its own tests; here a template
// seed is created as it is.
vi.mock("@/hooks/use-org-bound-template-seed", () => ({
  useOrgBoundTemplateSeed: () => ({
    ready: true,
    bind: (input: unknown) => ({ kind: "unchanged", input }),
    prepare: (input: unknown) => ({ input }),
  }),
}));

/** Convex-shaped project ids for the cross-organization switch cases. */
const ORG_A_PROJECT_ID = "k57aaaaaaaaaaaaaaaaaaaaaaaa1";
const ORG_B_PROJECT_ID = "k57bbbbbbbbbbbbbbbbbbbbbbbb1";

const existingConvexUser = {
  _id: "user-1",
  externalId: "workos-user-1",
  email: "user@example.com",
  name: "Test User",
  imageUrl: "",
  plan: "free",
  entitlements: {},
  hasSeenOnboarding: true,
  createdAt: 1,
  updatedAt: 1,
};

const {
  createAppStateMock,
  mockPlaygroundTabMounts,
  mockPlaygroundTabProps,
  mockActiveHostServerReconcilerProps,
  mockConvexAuthState,
  mockCompleteHostedOAuthCallback,
  mockDbUserState,
  mockHandleOAuthCallback,
  mockHeader,
  mockHostedShellGateState,
  mockListTools,
  mockMCPSidebar,
  mockOAuthFlowTabState,
  mockOrganizationsTab,
  mockPosthogCapture,
  mockPosthogState,
  mockTrack,
  mockUserTestingTab,
  mockGetGuestBearerToken,
  mockFetchServerSecrets,
  mockServersById,
  mockUseAuth,
  mockUseAppState,
  mockUseConvexAuth,
  mockUseFeatureFlagEnabled,
  mockUseQuery,
  mockWorkOsAuthState,
} = vi.hoisted(() => {
  const featureFlagListeners = new Set<() => void>();
  const createAppStateMock = () => ({
    appState: {
      servers: {},
      selectedServer: undefined,
      selectedMultipleServers: [],
    },
    isLoading: false,
    isLoadingRemoteProjects: false,
    areServersHydrated: true,
    projectServers: {},
    displayServerConfigs: {},
    connectedOrConnectingServerConfigs: {},
    selectedMCPConfig: null,
    handleConnect: vi.fn(),
    handleDisconnect: vi.fn(),
    handleRuntimeDisconnect: vi.fn(),
    clearAutoOAuthEscalation: vi.fn(),
    handleReconnect: vi.fn(),
    reconnectServerWithResult: vi
      .fn()
      .mockResolvedValue({ status: "connected" }),
    connectServerWithResult: vi.fn().mockResolvedValue({
      status: "missing",
      error: "Server was not found",
    }),
    ensureServersReady: vi.fn().mockResolvedValue({
      connected: [],
      failed: [],
      missing: [],
      reauth: [],
    }),
    isConnectionPreflightPending: false,
    handleUpdate: vi.fn().mockResolvedValue({
      ok: true,
      serverName: "test-server",
    }),
    handleRemoveServer: vi.fn(),
    setSelectedServer: vi.fn(),
    setSelectedMCPConfigs: vi.fn(),
    toggleServerSelection: vi.fn(),
    setSelectedMultipleServersToAllServers: vi.fn(),
    projects: {
      ws_local: {
        id: "ws_local",
        name: "Default",
        sharedProjectId: "project-1",
      },
    },
    activeProjectId: "ws_local",
    handleSwitchProject: vi.fn(),
    handleCreateProject: vi.fn(),
    handleUpdateProject: vi.fn(),
    handleDeleteProject: vi.fn(),
    handleLeaveProject: vi.fn(),
    handleProjectShared: vi.fn(),
    saveServerConfigWithoutConnecting: vi.fn(),
    handleConnectWithTokensFromOAuthFlow: vi.fn(),
    handleRefreshTokensFromOAuthFlow: vi.fn(),
    activeOrganizationId: undefined,
    setActiveOrganizationId: vi.fn(),
    clearConvexActiveProjectSelection: vi.fn(),
    clearLocalFallbackProjectSelection: vi.fn(),
    pendingDashboardOAuth: null,
    clearPendingDashboardOAuth: vi.fn(),
    isCloudSyncActive: false,
  });

  return {
    createAppStateMock,
    mockPlaygroundTabMounts: vi.fn(),
    mockPlaygroundTabProps: vi.fn(),
    mockActiveHostServerReconcilerProps: vi.fn(),
    mockConvexAuthState: {
      isAuthenticated: true,
      isLoading: false,
    },
    mockCompleteHostedOAuthCallback: vi.fn(),
    mockDbUserState: {
      isEnsuringUser: false,
      isUserReady: true,
      isCurrentUserLoading: false,
    },
    mockHandleOAuthCallback: vi.fn(),
    mockHostedShellGateState: {
      value: "ready" as
        | "ready"
        | "auth-loading"
        | "project-loading"
        | "logged-out",
    },
    mockListTools: vi.fn().mockResolvedValue({ tools: [] }),
    mockMCPSidebar: vi.fn(() => <div />),
    mockOAuthFlowTabState: {
      shouldThrow: false,
      error: new Error("OAuth debugger failed"),
      lastProps: undefined as unknown,
    },
    mockOrganizationsTab: vi.fn(() => <div />),
    mockPosthogCapture: vi.fn(),
    mockTrack: vi.fn(),
    mockPosthogState: {
      featureFlags: {
        hasLoadedFlags: true,
      },
      onFeatureFlags: vi.fn((callback: () => void) => {
        featureFlagListeners.add(callback);
        return () => featureFlagListeners.delete(callback);
      }),
      emitFeatureFlags: () => {
        for (const callback of Array.from(featureFlagListeners)) {
          callback();
        }
      },
      reset: () => {
        featureFlagListeners.clear();
      },
    },
    mockGetGuestBearerToken: vi.fn(),
    mockFetchServerSecrets: vi.fn(),
    mockServersById: new Map<string, string>(),
    mockUseAuth: vi.fn(),
    mockUseAppState: vi.fn(createAppStateMock),
    mockUseConvexAuth: vi.fn(),
    mockUseFeatureFlagEnabled: vi.fn(),
    mockUseQuery: vi.fn() as unknown as ReturnType<typeof vi.fn>,
    mockUserTestingTab: vi.fn(() => <div>User Testing Tab</div>),
    mockHeader: vi.fn((_props: unknown) => <div data-testid="app-header" />),
    mockWorkOsAuthState: {
      getAccessToken: vi.fn(),
      signIn: vi.fn(),
      user: null as { id: string } | null,
      isLoading: false,
    },
  };
});

function mockFreshGuestUser(
  allProjects?: Array<{ _id: string; organizationId?: string }>,
) {
  mockUseQuery.mockImplementation((ref: string) =>
    ref === "users:getCurrentUser"
      ? {
          ...existingConvexUser,
          _id: "guest-1",
          externalId: "guest-1",
          email: "guest@example.com",
          isAnonymous: true,
          // Fresh guest cookie/user rows have not seen first-run NUX yet.
          hasSeenOnboarding: false,
        }
      : ref === "projects:getMyProjects"
      ? allProjects
      : undefined,
  );
}

function mockSeenGuestUser() {
  mockUseQuery.mockImplementation((ref: string) =>
    ref === "users:getCurrentUser"
      ? {
          ...existingConvexUser,
          _id: "guest-seen-1",
          externalId: "guest-seen-1",
          email: "guest-seen@example.com",
          isAnonymous: true,
          hasSeenOnboarding: true,
        }
      : undefined,
  );
}

function mockUnseenOnboardingState() {
  localStorage.removeItem("mcp-onboarding-state");
  localStorage.removeItem("mcp-first-run-server-choice-state");
}

// Soft reads (billing, credits, quota, notifications) go through useQueries;
// withUseQueries answers them from this mock's useQuery.
vi.mock("convex/react", async () =>
  (await import("@/test/mocks/convex-use-queries")).withUseQueries({
  useConvexAuth: (...args: unknown[]) => mockUseConvexAuth(...args),
  useQuery: (ref: string, ...args: unknown[]) => {
    if (ref === "users:getCurrentUser" && mockDbUserState.isCurrentUserLoading) {
      return undefined;
    }
    const result = mockUseQuery(ref, ...args);
    if (ref === "users:getCurrentUser" && result === undefined) {
      return existingConvexUser;
    }
    return result;
  },
  // Hooks like useScenarioBackfillForProject call the returned mutation as
  // a thenable; return a resolved promise so `.catch(...)` doesn't crash.
  useMutation: () => vi.fn(() => Promise.resolve(undefined)),
  useAction: () => vi.fn(() => Promise.resolve(undefined)),
  // Local-state-migration hook calls useConvex().query for the post-migration
  // OAuth-token import path; the App test never reaches that path (HOSTED_MODE
  // gate exits early), but the hook still calls useConvex() unconditionally.
  useConvex: () => ({ query: vi.fn() }),
}));

vi.mock("@/lib/apis/mcp-tools-api", () => ({
  listTools: (...args: unknown[]) => mockListTools(...args),
  // Read by the services the app's pages get from the router.
  callTool: vi.fn(),
  executeToolApi: vi.fn(),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: (...args: unknown[]) => mockUseAuth(...args),
}));

vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({
    capture: mockPosthogCapture,
    register: vi.fn(),
    featureFlags: mockPosthogState.featureFlags,
    onFeatureFlags: mockPosthogState.onFeatureFlags,
  }),
  useFeatureFlagEnabled: (...args: unknown[]) =>
    mockUseFeatureFlagEnabled(...args),
  // MCPJamLimitDialog (mounted app-wide) reads the guest credit-wall variant.
  // These tests don't exercise that wall, so control (undefined) is fine.
  useFeatureFlagVariantKey: () => undefined,
}));

// The experiment's decision; null runs the real hook.
const mockFirstRunDecision = vi.hoisted(() => ({
  value: null as "pending" | "onboarding" | "checklist" | null,
}));
vi.mock("@/hooks/use-first-run-onboarding-experiment", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/use-first-run-onboarding-experiment")
    >();
  return {
    ...actual,
    useFirstRunOnboardingExperiment: (candidate: boolean) => {
      const real = actual.useFirstRunOnboardingExperiment(candidate);
      return mockFirstRunDecision.value ?? real;
    },
  };
});

// Pass-through, so a test can see which context the shell resolved replay for.
vi.mock("@/lib/session-privacy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-privacy")>();
  return {
    ...actual,
    resolveSessionPrivacy: vi.fn(actual.resolveSessionPrivacy),
  };
});

vi.mock("@/lib/analytics", () => ({
  track: mockTrack,
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    custom: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("../hooks/use-app-state", () => ({
  useAppState: mockUseAppState,
}));

vi.mock("../hooks/useViews", () => ({
  useViewQueries: () => ({ viewsByServer: new Map() }),
  useProjectServers: () => ({ serversById: mockServersById }),
}));

vi.mock("@/lib/apis/server-secrets-api", () => ({
  fetchServerSecrets: mockFetchServerSecrets,
}));

vi.mock("../hooks/hosted/use-hosted-api-context", () => ({
  useApiContext: vi.fn(),
}));

vi.mock("../hooks/useElectronOAuth", () => ({
  useElectronOAuth: vi.fn(),
}));

vi.mock("../contexts/db-user-ready-context", () => ({
  useDbUserBootstrapStatus: vi.fn(() => mockDbUserState),
  useDbUserReady: vi.fn(() => mockDbUserState.isUserReady),
}));

vi.mock("../hooks/usePostHogIdentify", () => ({
  usePostHogIdentify: vi.fn(),
}));

vi.mock("../hooks/usePostHogOrgContext", () => ({
  usePostHogOrgContext: vi.fn(),
}));

vi.mock("../lib/config", () => ({
  HOSTED_MODE: true,
}));

vi.mock("../lib/theme-utils", () => ({
  getInitialThemeMode: () => "light",
  hasStoredThemePreference: vi.fn(() => true),
  updateThemeMode: vi.fn(),
  getInitialThemePreset: () => "default",
  updateThemePreset: vi.fn(),
}));

vi.mock("../lib/oauth/mcp-oauth", () => ({
  // Literal rather than the real export: the module under mock is the one
  // being stubbed out. Drift is caught by the ratchet in
  // lib/oauth/__tests__/oauth-callback-recovery.test.ts, which pins the
  // constant to this exact value.
  OAUTH_PENDING_STORAGE_KEY: "mcp-oauth-pending",
  completeHostedOAuthCallback: mockCompleteHostedOAuthCallback,
  hasOAuthConfig: vi.fn(() => false),
  handleOAuthCallback: mockHandleOAuthCallback,
  isElectronMcpCallbackState: (state: string | null | undefined) =>
    Boolean(state?.startsWith("electron_mcp:")),
}));

vi.mock("../lib/guest-session", () => ({
  clearGuestSession: vi.fn(() => {
    localStorage.removeItem("mcpjam_guest_session_v1");
  }),
  getGuestBearerToken: mockGetGuestBearerToken,
  getCachedGuestSession: vi.fn(() => null),
  getGuestSessionRefusal: vi.fn(() => null),
  getOrCreateGuestSession: vi.fn(async () => null),
  subscribeGuestSessionChanges: vi.fn(() => () => {}),
}));

vi.mock("../components/HomeTab", () => ({
  HomeTab: () => <div data-testid="home-tab" />,
}));
vi.mock("../components/ServersTab", () => ({
  ServersTab: () => <div>Servers Tab</div>,
}));
// Signed-in users get the Hosts hub at /servers (and /clients); the real
// component embeds the legacy Servers tab as its `serversTabElement` view, so
// the mock passes it through to keep "Servers Tab" queries meaningful.
vi.mock("../components/HostsTab", () => ({
  HostsTab: ({ serversTabElement }: { serversTabElement?: ReactNode }) => (
    <div data-testid="hosts-tab">{serversTabElement}</div>
  ),
}));
vi.mock("../components/ToolsTab", () => ({
  ToolsTab: () => <div />,
}));
vi.mock("../components/ResourcesTab", () => ({
  ResourcesTab: () => <div />,
}));
vi.mock("../components/PromptsTab", () => ({
  PromptsTab: () => <div />,
}));
vi.mock("../components/SkillsTab", () => ({
  SkillsTab: () => <div />,
}));
vi.mock("../components/LearningTab", () => ({
  LearningTab: () => <div />,
}));
vi.mock("../components/TasksTab", () => ({
  TasksTab: () => <div />,
}));
vi.mock("../components/EvalsTab", () => ({
  EvalsTab: () => <div data-testid="evals-tab">Evals Tab</div>,
}));
vi.mock("../components/EvaluateTab", () => ({
  EvaluateTab: () => <div data-testid="evaluate-tab">Evaluate</div>,
}));

vi.mock("../components/CiEvalsTab", () => ({
  CiEvalsTab: () => <div data-testid="ci-evals-tab">CI Evals Tab</div>,
}));
vi.mock("../components/UserTestingTab", () => ({
  UserTestingTab: (props: unknown) => mockUserTestingTab(props),
}));
vi.mock("../components/SettingsTab", () => ({
  SettingsTab: () => <div />,
}));
vi.mock("../components/client-config/ProjectClientConfigSync", () => ({
  ProjectClientConfigSync: () => null,
}));
vi.mock("../components/TracingTab", () => ({
  TracingTab: () => <div />,
}));
vi.mock("../components/OAuthFlowTab", () => ({
  OAuthFlowTab: (props: unknown) => {
    mockOAuthFlowTabState.lastProps = props;
    if (mockOAuthFlowTabState.shouldThrow) {
      throw mockOAuthFlowTabState.error;
    }
    return <div data-testid="oauth-flow-tab" />;
  },
}));
vi.mock("../components/xaa/XAAFlowTab", () => ({
  XAAFlowTab: () => <div data-testid="xaa-flow-tab">XAA Debugger Tab</div>,
}));
vi.mock("../components/playground/PlaygroundTab", () => ({
  PlaygroundTab: (props: {
    onOnboardingChange?: (value: boolean) => void;
    isSignedInWithWorkOs?: boolean;
    isWorkOsAuthLoading?: boolean;
    isConvexAuthenticated?: boolean;
    hasSeenFirstRunOnboarding?: boolean;
    firstRunPrompt?: string | null;
    onFirstRunPromptConsumed?: () => void;
    onReady?: () => void;
  }) => {
    mockPlaygroundTabProps(props);
    const { onOnboardingChange } = props;

    useLayoutEffect(() => {
      mockPlaygroundTabMounts();
      onOnboardingChange?.(true);
      return () => onOnboardingChange?.(false);
    }, [onOnboardingChange]);

    return (
      <div data-testid="playground-tab">
        <button type="button" onClick={() => onOnboardingChange?.(false)}>
          Finish onboarding
        </button>
      </div>
    );
  },
}));
vi.mock("../components/ProfileTab", () => ({
  ProfileTab: () => <div />,
}));
vi.mock("../components/billing/BillingUpsellGate", () => ({
  BillingUpsellGate: ({ feature }: { feature: string }) => (
    <div data-testid="billing-upsell-gate">{feature}</div>
  ),
}));
vi.mock("../components/OrganizationsTab", () => ({
  OrganizationsTab: (props: unknown) => mockOrganizationsTab(props),
}));
vi.mock("../components/SupportTab", () => ({
  SupportTab: () => <div />,
}));
vi.mock("../components/oauth/OAuthDebugCallback", () => ({
  default: () => <div />,
}));
vi.mock("../components/mcp-sidebar", () => ({
  MCPSidebar: (props: unknown) => mockMCPSidebar(props),
}));
vi.mock("../components/ui/sidebar", () => ({
  SidebarInset: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarProvider: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
  // `setOpen` is what `SidebarAutoCollapse` drives the open state through.
  useSidebar: () => ({ isMobile: false, setOpen: () => {} }),
}));
vi.mock("../stores/preferences/preferences-provider", () => ({
  PreferencesStoreProvider: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
  usePreferencesStore: () => true,
}));
// Reconciler is App-internal plumbing; mock it out so the test doesn't
// have to thread shared-app-state + preferences mocks deep enough to
// satisfy `useAutoConnectProjectServers`.
vi.mock("../components/ActiveHostServerReconciler", () => ({
  ActiveHostServerReconciler: (props: { suspendAutoConnect?: boolean }) => {
    mockActiveHostServerReconcilerProps(props);
    return null;
  },
}));
vi.mock("@mcpjam/design-system/sonner", () => ({
  Toaster: () => <div />,
}));
vi.mock("../state/app-state-context", () => ({
  AppStateProvider: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
  // ActiveHostServerReconciler reads this via useAutoConnectProjectServers
  // to compute connected/excess servers. Return an empty servers map so
  // the reconciler's reconciliation logic is a no-op in App-level tests.
  useSharedAppState: () => ({ servers: {} }),
  useOptionalSharedAppState: () => ({ servers: {} }),
}));
vi.mock("../components/LoadingScreen", () => ({
  default: () => <div data-testid="hosted-oauth-loading" />,
}));
vi.mock("../components/Header", () => ({
  Header: (props: unknown) => mockHeader(props),
}));
vi.mock("../components/hosted/HostedShellGate", () => ({
  HostedShellGate: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("../components/hosted/hosted-shell-gate-state", () => ({
  resolveHostedShellGateState: () => mockHostedShellGateState.value,
}));
vi.mock("../components/hosted/ScenarioChatPage", () => ({
  ScenarioChatPage: () => <button type="button">Authorize</button>,
  getScenarioPathTokenFromLocation: () => null,
}));

describe("App hosted OAuth callback handling", () => {
  beforeEach(() => {
    projectTransitionRecovery.clear();
    projectTransitionRecovery.observeActor("guest:reset", "/");
    mockServersById.clear();
    mockFetchServerSecrets.mockReset();
    resetSignOutLatchForTests();
    clearHostedOAuthPendingState();
    clearScenarioSession();
    localStorage.clear();
    localStorage.setItem(
      "mcp-onboarding-state",
      JSON.stringify({ status: "completed", completedAt: Date.now() }),
    );
    localStorage.setItem(
      "mcp-first-run-server-choice-state",
      JSON.stringify({
        status: "completed",
        shownAt: Date.now(),
        completedAt: Date.now(),
      }),
    );
    sessionStorage.clear();
    vi.stubGlobal("__APP_VERSION__", "test");
    window.history.replaceState({}, "", "/oauth/callback?code=oauth-code");
    mockUseAuth.mockReset();
    mockUseAuth.mockReturnValue(mockWorkOsAuthState);
    mockUseAppState.mockReset();
    mockUseAppState.mockImplementation(createAppStateMock);
    mockListTools.mockReset();
    mockListTools.mockResolvedValue({ tools: [] });
    mockUseConvexAuth.mockReset();
    mockUseConvexAuth.mockReturnValue(mockConvexAuthState);
    mockPosthogState.featureFlags.hasLoadedFlags = true;
    mockPosthogState.onFeatureFlags.mockClear();
    mockPosthogState.reset();
    mockUseFeatureFlagEnabled.mockReset();
    mockUseFeatureFlagEnabled.mockReturnValue(false);
    mockFirstRunDecision.value = null;
    mockUseQuery.mockReset();
    mockUseQuery.mockImplementation((ref: string) =>
      ref === "users:getCurrentUser" ? existingConvexUser : undefined,
    );
    mockHostedShellGateState.value = "ready";
    mockConvexAuthState.isAuthenticated = true;
    mockConvexAuthState.isLoading = false;
    mockDbUserState.isEnsuringUser = false;
    mockDbUserState.isUserReady = true;
    mockDbUserState.isCurrentUserLoading = false;
    mockWorkOsAuthState.getAccessToken = vi.fn();
    mockWorkOsAuthState.signIn = vi.fn();
    mockWorkOsAuthState.user = null;
    mockWorkOsAuthState.isLoading = false;
    vi.mocked(getGuestSessionRefusal).mockReturnValue(null);
    mockCompleteHostedOAuthCallback.mockReset();
    mockHandleOAuthCallback.mockReset();
    mockGetGuestBearerToken.mockReset();
    mockGetGuestBearerToken.mockResolvedValue("guest-bearer");
    mockOrganizationsTab.mockReset();
    mockOrganizationsTab.mockImplementation(() => <div />);
    mockUserTestingTab.mockReset();
    mockUserTestingTab.mockImplementation(() => <div>User Testing Tab</div>);
    mockHeader.mockReset();
    mockHeader.mockImplementation((_props: unknown) => (
      <div data-testid="app-header" />
    ));
    mockMCPSidebar.mockReset();
    mockMCPSidebar.mockImplementation(() => <div data-testid="mcp-sidebar" />);
    mockOAuthFlowTabState.shouldThrow = false;
    mockOAuthFlowTabState.error = new Error("OAuth debugger failed");
    mockOAuthFlowTabState.lastProps = undefined;
    mockPosthogCapture.mockReset();
    mockTrack.mockReset();
    vi.mocked(sonnerToast.error).mockReset();
    vi.mocked(sonnerToast.success).mockReset();
    vi.mocked(sonnerToast.custom).mockClear();
    vi.mocked(sonnerToast.dismiss).mockClear();
    vi.mocked(hasStoredThemePreference).mockReturnValue(true);
    mockPlaygroundTabMounts.mockReset();
    mockPlaygroundTabProps.mockReset();
    mockActiveHostServerReconcilerProps.mockReset();
    mockCompleteHostedOAuthCallback.mockImplementation(
      () => new Promise<never>(() => {}),
    );
    mockHandleOAuthCallback.mockImplementation(
      () => new Promise<never>(() => {}),
    );

    writeScenarioSession({
      scenarioId: "sbx_1",
      accessVersion: 1,
      payload: {
        projectId: "ws_1",
        scenarioId: "sbx_1",
        name: "Asaan",
        description: "Hosted scenario",
        hostStyle: "claude",
        mode: "invited_only",
        allowGuestAccess: false,
        viewerIsProjectMember: true,
        systemPrompt: "You are helpful.",
        modelId: "openai/gpt-5-mini",
        temperature: 0.4,
        requireToolApproval: true,
        servers: [
          {
            serverId: "srv_asana",
            serverName: "asana",
            useOAuth: true,
            serverUrl: "https://mcp.asana.com/sse",
            clientId: null,
            oauthScopes: null,
          },
        ],
      },
    });
    writeHostedOAuthPendingMarker({
      surface: "scenario",
      projectId: "ws_1",
      serverId: "srv_asana",
      sessionId: "hosted-session-1",
      accessScope: "chat_v2",
      scenarioId: "sbx_1",
      accessVersion: 1,
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      returnPath: "#asaan",
    });
    localStorage.setItem("mcp-oauth-pending", "asana");
    localStorage.setItem("mcp-serverUrl-asana", "https://mcp.asana.com/sse");
  });

  afterEach(() => {
    resetSignOutLatchForTests();
    if (vi.isMockFunction(window.history.replaceState)) {
      vi.mocked(window.history.replaceState).mockRestore();
    }
    vi.unstubAllGlobals();
  });

  it.each(["signing out", "missing user", "expired sign-out"] as const)(
    "handles a revoked or missing user while %s",
    (state) => {
      clearHostedOAuthPendingState();
      clearScenarioSession();
      window.history.replaceState({}, "", "/servers");
      mockWorkOsAuthState.user = { id: "user-1" };
      mockUseQuery.mockImplementation((ref: string) =>
        ref === "users:getCurrentUser" ? null : undefined,
      );
      if (state === "signing out") markSignOutInProgress();
      if (state === "expired sign-out") {
        markSignOutInProgress(Date.now() - SIGN_OUT_SUPPRESSION_WINDOW_MS - 1);
      }
      render(<App />);
      if (state === "signing out") {
        expect(
          screen.queryByTestId("user-setup-error"),
        ).not.toBeInTheDocument();
        expect(screen.getByTestId("hosted-oauth-loading")).toBeInTheDocument();
      } else {
        expect(screen.getByTestId("user-setup-error")).toBeInTheDocument();
      }
    },
  );

  describe("guest whose user row disappears", () => {
    let currentUser: unknown = null;
    const reload = vi.fn();
    const setup = (path = "/servers", { keepScenario = false } = {}) => {
      clearHostedOAuthPendingState();
      if (!keepScenario) clearScenarioSession();
      window.history.replaceState({}, "", path);
      reload.mockReset();
      vi.stubGlobal("location", { ...window.location, reload });
      currentUser = null;
      mockUseQuery.mockImplementation((ref: string) =>
        ref === "users:getCurrentUser" ? currentUser : undefined,
      );
    };

    it("reloads once instead of showing the setup error", () => {
      setup();
      const first = render(<App />);
      expect(screen.queryByTestId("user-setup-error")).not.toBeInTheDocument();
      expect(reload).toHaveBeenCalledTimes(1);
      first.unmount();

      render(<App />);
      expect(screen.getByTestId("user-setup-error")).toBeInTheDocument();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it("re-arms the reload once a user row is back", () => {
      setup();
      sessionStorage.setItem("mcpjam:guest-row-reload", "1");
      currentUser = existingConvexUser;
      const view = render(<App />);
      expect(sessionStorage.getItem("mcpjam:guest-row-reload")).toBeNull();

      currentUser = null;
      view.rerender(<App />);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it("shows the setup error when the reload does not go through", () => {
      vi.useFakeTimers();
      try {
        setup();
        render(<App />);
        expect(reload).toHaveBeenCalledTimes(1);
        act(() => {
          vi.advanceTimersByTime(10_000);
        });
        expect(screen.getByTestId("user-setup-error")).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("shows the setup error when storage cannot record the reload", () => {
      setup();
      const storage = sessionStorage;
      vi.stubGlobal("sessionStorage", {
        getItem: storage.getItem.bind(storage),
        removeItem: storage.removeItem.bind(storage),
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      });
      try {
        render(<App />);
        expect(reload).not.toHaveBeenCalled();
        expect(screen.getByTestId("user-setup-error")).toBeInTheDocument();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it.each(["/callback", "/oauth/callback"])(
      "does not reload the one-shot %s page",
      (path) => {
        setup(path);
        render(<App />);
        expect(reload).not.toHaveBeenCalled();
      },
    );

    it("shows the setup error when ensureUser never finished", () => {
      setup();
      mockDbUserState.isUserReady = false;
      render(<App />);
      expect(reload).not.toHaveBeenCalled();
      expect(screen.getByTestId("user-setup-error")).toBeInTheDocument();
    });

    it("does not reload while AuthKit is still loading", () => {
      setup();
      mockWorkOsAuthState.isLoading = true;
      render(<App />);
      expect(reload).not.toHaveBeenCalled();
    });

    it("does not reload a signed-in tab", () => {
      setup();
      mockWorkOsAuthState.user = { id: "user-1" };
      render(<App />);
      expect(reload).not.toHaveBeenCalled();
      expect(screen.getByTestId("user-setup-error")).toBeInTheDocument();
    });

    it("keeps app /compare on the startup screen during ensureUser", () => {
      setup("/compare");
      mockDbUserState.isEnsuringUser = true;
      render(<App />);
      expect(screen.queryByTestId("user-setup-error")).not.toBeInTheDocument();
    });

    it("does not reload the hosted chat route", () => {
      setup("/servers", { keepScenario: true });
      render(<App />);
      expect(reload).not.toHaveBeenCalled();
    });
  });

  it("shows loading before any hosted authorize CTA can render", async () => {
    const view = render(<App />);

    expect(screen.getByTestId("hosted-oauth-loading")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Authorize" }),
    ).not.toBeInTheDocument();
    await waitFor(() => {
      expect(mockCompleteHostedOAuthCallback).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: "scenario",
          serverName: "asana",
        }),
        "oauth-code",
        expect.objectContaining({
          onTraceUpdate: expect.any(Function),
        }),
      );
    });
  });

  it("captures and copies sanitized OAuth Debugger boundary errors", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, "", "/oauth-flow");
    mockOAuthFlowTabState.shouldThrow = true;
    mockOAuthFlowTabState.error = new Error(
      "token exchange failed client_secret=super-secret Bearer access-token",
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", {
      ...window.navigator,
      clipboard: { writeText },
    });

    render(<App />);

    expect(
      await screen.findByText("OAuth Debugger crashed"),
    ).toBeInTheDocument();
    expect(mockTrack).toHaveBeenCalledWith(
      "oauth_debugger_error_boundary",
      expect.objectContaining({
        message: expect.stringContaining("[redacted]"),
      }),
    );
    expect(JSON.stringify(mockTrack.mock.calls)).not.toContain("super-secret");

    fireEvent.click(screen.getByRole("button", { name: /copy details/i }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        expect.not.stringContaining("super-secret"),
      );
    });
    expect(writeText.mock.calls[0]?.[0]).toContain("[redacted]");
  });

  it("uses hosted completion for guest scenario session callbacks", async () => {
    mockConvexAuthState.isAuthenticated = false;

    render(<App />);

    await waitFor(() => {
      expect(mockHandleOAuthCallback).not.toHaveBeenCalled();
      expect(mockCompleteHostedOAuthCallback).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: "scenario",
          projectId: "ws_1",
          serverId: "srv_asana",
          sessionId: "hosted-session-1",
          scenarioId: "sbx_1",
        }),
        "oauth-code",
        expect.objectContaining({
          authorizationHeader: "Bearer guest-bearer",
          onTraceUpdate: expect.any(Function),
        }),
      );
    });
  });

  it("completes a scenario callback whose answer main.tsx moved into the inbox, then consumes it", async () => {
    mockConvexAuthState.isAuthenticated = false;
    mockCompleteHostedOAuthCallback.mockResolvedValue({
      success: true,
      serverName: "asana",
      serverConfig: {
        url: "https://mcp.asana.com/sse",
        requestInit: { headers: { Authorization: "Bearer token" } },
      },
    });
    resetOAuthCallbackInboxForTests();
    captureOAuthCallbackFromUrl();
    // What App sees in production: the code is no longer in the address bar.
    expect(window.location.search).toBe("?oauth_pending=1");

    render(<App />);

    await waitFor(() => {
      expect(mockCompleteHostedOAuthCallback).toHaveBeenCalledWith(
        expect.objectContaining({ surface: "scenario", serverId: "srv_asana" }),
        "oauth-code",
        expect.objectContaining({
          authorizationHeader: "Bearer guest-bearer",
        }),
      );
    });
    // Finalizing leaves the callback route and takes the reload copy with it.
    await waitFor(() => {
      expect(window.location.pathname).not.toBe("/oauth/callback");
    });
    // The code was never written to storage.
    expect(
      Array.from({ length: sessionStorage.length }, (_, i) =>
        sessionStorage.getItem(sessionStorage.key(i) ?? ""),
      ).join("\n"),
    ).not.toContain("oauth-code");
    resetOAuthCallbackInboxForTests();
  });

  it("uses hosted completion for authenticated scenario callbacks without a hosted session id", async () => {
    clearHostedOAuthPendingState();
    writeHostedOAuthPendingMarker({
      surface: "scenario",
      projectId: "ws_1",
      serverId: "srv_asana",
      accessScope: "chat_v2",
      scenarioId: "sbx_1",
      accessVersion: 1,
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      returnPath: "#asaan",
    });
    localStorage.setItem("mcp-oauth-pending", "asana");
    localStorage.setItem("mcp-serverUrl-asana", "https://mcp.asana.com/sse");

    render(<App />);

    await waitFor(() => {
      expect(mockHandleOAuthCallback).not.toHaveBeenCalled();
      expect(mockCompleteHostedOAuthCallback).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: "scenario",
          projectId: "ws_1",
          serverId: "srv_asana",
          sessionId: null,
          scenarioId: "sbx_1",
        }),
        "oauth-code",
        expect.objectContaining({
          authorizationHeader: undefined,
          onTraceUpdate: expect.any(Function),
        }),
      );
    });
  });

  it("reports a clear guest session error when a scenario callback bearer is unavailable", async () => {
    mockConvexAuthState.isAuthenticated = false;
    mockGetGuestBearerToken.mockResolvedValue(null);

    render(<App />);

    await waitFor(() => {
      expect(readHostedOAuthResumeMarker("scenario")?.errorMessage).toBe(
        "Your guest session expired. Reopen the swarm link and try again.",
      );
    });
    expect(mockCompleteHostedOAuthCallback).not.toHaveBeenCalled();
    expect(mockHandleOAuthCallback).not.toHaveBeenCalled();
  });

  it("attaches the WorkOS bearer when a signed-in user returns to a scenario callback", async () => {
    // Regression for the scenario OAuth 403: on scenario routes useApiContext is
    // gated off, so authFetch's default header resolver demoted signed-in
    // users to guest bearers. The fix explicitly fetches the WorkOS access
    // token and passes it as authorizationHeader, bypassing apiContext.
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = { id: "user-workos-1" };
    mockWorkOsAuthState.getAccessToken = vi
      .fn()
      .mockResolvedValue("workos-token");

    render(<App />);

    await waitFor(() => {
      expect(mockCompleteHostedOAuthCallback).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: "scenario",
          scenarioId: "sbx_1",
        }),
        "oauth-code",
        expect.objectContaining({
          authorizationHeader: "Bearer workos-token",
          onTraceUpdate: expect.any(Function),
        }),
      );
    });
    expect(mockGetGuestBearerToken).not.toHaveBeenCalled();
  });

  it("does not keep the hosted loading screen for project OAuth callbacks", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    writeHostedOAuthPendingMarker({
      surface: "project",
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      accessScope: "project_member",
      returnPath: "#servers",
    });
    localStorage.setItem("mcp-oauth-pending", "asana");
    localStorage.setItem("mcp-serverUrl-asana", "https://mcp.asana.com/sse");

    render(<App />);

    expect(
      screen.queryByTestId("hosted-oauth-loading"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("hosts-tab")).toBeInTheDocument();
    expect(screen.getByText("Servers Tab")).toBeInTheDocument();

    await waitFor(() => {
      expect(mockCompleteHostedOAuthCallback).not.toHaveBeenCalled();
    });
  });

  it("keeps the onboarding connection modal visible while a first-run OAuth return hydrates", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    const startedAt = Date.now() - 1_000;
    localStorage.setItem(
      "mcp-first-run-server-choice-state",
      JSON.stringify({
        status: "started",
        startedAt,
        shownAt: startedAt,
        attemptedServerName: "OAuth server",
      }),
    );
    writeHostedOAuthPendingMarker({
      surface: "project",
      projectId: "ws_1",
      serverId: "srv_oauth",
      serverName: "OAuth server",
      serverUrl: "https://oauth.example/mcp",
      accessScope: "project_member",
      returnPath: "/home",
      suppressErrorToast: true,
      suppressSuccessToast: true,
    });
    localStorage.setItem("mcp-oauth-pending", "OAuth server");
    window.history.replaceState({}, "", "/oauth/callback?code=oauth-code");
    mockConvexAuthState.isLoading = true;
    const appState = createAppStateMock();
    appState.isLoading = true;
    mockUseAppState.mockReturnValue(appState);

    render(<App />);

    expect(
      screen.getByRole("heading", { name: "Connecting to OAuth server" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("hosted-oauth-loading"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("hosted-shell-gate-overlay"),
    ).not.toBeInTheDocument();
  });

  it("escapes a stale queryless callback page back to the root shell", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    localStorage.removeItem("mcp-oauth-pending");
    localStorage.removeItem("mcp-serverUrl-asana");
    window.history.replaceState({}, "", "/callback");
    writeScenarioSignInReturnPath("/user-testing/asana/token-123");
    mockConvexAuthState.isAuthenticated = false;
    mockConvexAuthState.isLoading = false;
    mockWorkOsAuthState.user = null;
    mockWorkOsAuthState.isLoading = false;

    render(<App />);

    await waitFor(() => {
      expect(window.location.pathname).toBe("/");
    });

    expect(
      screen.queryByTestId("callback-auth-timeout"),
    ).not.toBeInTheDocument();
    expect(mockWorkOsAuthState.signIn).not.toHaveBeenCalled();
    expect(readScenarioSignInReturnPath()).toBe(
      "/user-testing/asana/token-123",
    );
  });

  it("clears stale client auth state before retrying a timed-out callback", async () => {
    vi.useFakeTimers();

    try {
      clearHostedOAuthPendingState();
      clearScenarioSession();
      localStorage.removeItem("mcp-oauth-pending");
      localStorage.removeItem("mcp-serverUrl-asana");
      window.history.replaceState({}, "", "/callback?code=oauth-code");
      mockConvexAuthState.isAuthenticated = false;
      mockConvexAuthState.isLoading = false;
      mockWorkOsAuthState.user = null;
      mockWorkOsAuthState.isLoading = false;

      localStorage.setItem("mcp-oauth-pending", "asana");
      localStorage.setItem("mcp-oauth-return-hash", "#asaan");
      localStorage.setItem("workos.test", "stale-local");
      sessionStorage.setItem("workos.session", "stale-session");
      localStorage.setItem(
        "mcpjam_guest_session_v1",
        JSON.stringify({
          guestId: "guest_123",
          token: "guest-token",
          expiresAt: Date.now() + 60_000,
        }),
      );
      writeHostedOAuthPendingMarker({
        surface: "project",
        projectId: "ws_1",
        serverId: "srv_asana",
        serverName: "asana",
        serverUrl: "https://mcp.asana.com/sse",
        accessScope: "project_member",
        returnPath: "#servers",
      });
      writeHostedOAuthResumeMarker({
        surface: "project",
        serverName: "asana",
        serverUrl: "https://mcp.asana.com/sse",
        errorMessage: "stale",
      });

      render(<App />);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });

      expect(screen.getByTestId("callback-auth-timeout")).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole("button", { name: "Try sign in again" }),
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(mockWorkOsAuthState.signIn).toHaveBeenCalledTimes(1);

      expect(window.location.pathname).toBe("/");
      expect(localStorage.getItem("mcp-oauth-pending")).toBeNull();
      expect(localStorage.getItem("mcp-oauth-return-hash")).toBeNull();
      expect(localStorage.getItem("mcp-hosted-oauth-pending")).toBeNull();
      expect(localStorage.getItem("mcp-hosted-oauth-resume")).toBeNull();
      expect(localStorage.getItem("mcpjam_guest_session_v1")).toBeNull();
      expect(localStorage.getItem("workos.test")).toBeNull();
      expect(sessionStorage.getItem("workos.session")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips billing queries while a persisted org id is still being validated", () => {
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeOrganizationId: "stale-org",
    }));

    render(<App />);

    // Status, entitlements, both premiumness states and the plan catalog now
    // ride on one bundled subscription. Every one of its calls must be
    // skipped, not just the first App happens to issue.
    const bundleCalls = mockUseQuery.mock.calls.filter(
      ([name]) => name === "billing:getOrganizationBillingBundle",
    );

    // The bundle is a soft read (useSoftQuery), and a skipped soft read sends
    // no request at all. So "skipped" here means the unvalidated org never
    // reached the bundle. The tests below pin that it does subscribe once the
    // org is valid.
    expect(bundleCalls).toEqual([]);
  });

  it("skips billing queries while a project org id is still unvalidated", () => {
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      projects: {
        ws_local: {
          id: "ws_local",
          name: "Shared project",
          organizationId: "project-org",
          servers: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    }));

    render(<App />);

    // Status, entitlements, both premiumness states and the plan catalog now
    // ride on one bundled subscription. Every one of its calls must be
    // skipped, not just the first App happens to issue.
    const bundleCalls = mockUseQuery.mock.calls.filter(
      ([name]) => name === "billing:getOrganizationBillingBundle",
    );

    // The bundle is a soft read (useSoftQuery), and a skipped soft read sends
    // no request at all. So "skipped" here means the unvalidated org never
    // reached the bundle. The tests below pin that it does subscribe once the
    // org is valid.
    expect(bundleCalls).toEqual([]);
  });

  it("skips project billing and clears stale synced selection when the active project is missing", async () => {
    const clearConvexActiveProjectSelection = vi.fn();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      isCloudSyncActive: true,
      activeOrganizationId: "org-1",
      activeProjectId: "ws-missing",
      clearConvexActiveProjectSelection,
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") {
        return existingConvexUser;
      }

      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });

    render(<App />);

    // The bundle may still run for the organization, but it must not carry a
    // projectId while the project's org is unvalidated.
    const bundleCalls = mockUseQuery.mock.calls.filter(
      ([name]) => name === "billing:getOrganizationBillingBundle",
    );

    expect(bundleCalls.length).toBeGreaterThan(0);
    for (const [, bundleArgs] of bundleCalls) {
      expect(bundleArgs === "skip" || !("projectId" in bundleArgs)).toBe(true);
    }
    await waitFor(() => {
      expect(clearConvexActiveProjectSelection).toHaveBeenCalled();
    });
  });

  it("skips project billing and clears synced selection when the active project org no longer matches the current org", async () => {
    const clearConvexActiveProjectSelection = vi.fn();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      isCloudSyncActive: true,
      activeOrganizationId: "org-1",
      clearConvexActiveProjectSelection,
      projects: {
        ws_local: {
          id: "ws_local",
          name: "Project Two",
          sharedProjectId: "shared-ws-2",
          organizationId: "org-2",
          servers: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") {
        return existingConvexUser;
      }

      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 2,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-2",
            name: "Org Two",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });

    render(<App />);

    // The bundle may still run for the organization, but it must not carry a
    // projectId while the project's org is unvalidated.
    const bundleCalls = mockUseQuery.mock.calls.filter(
      ([name]) => name === "billing:getOrganizationBillingBundle",
    );

    expect(bundleCalls.length).toBeGreaterThan(0);
    for (const [, bundleArgs] of bundleCalls) {
      expect(bundleArgs === "skip" || !("projectId" in bundleArgs)).toBe(true);
    }
    await waitFor(() => {
      expect(clearConvexActiveProjectSelection).toHaveBeenCalled();
    });
  });

  it("keeps the synced project while its org's deletion is pending", async () => {
    const clearConvexActiveProjectSelection = vi.fn();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      isCloudSyncActive: true,
      activeOrganizationId: "org-1",
      clearConvexActiveProjectSelection,
      projects: {
        ws_local: {
          id: "ws_local",
          name: "Project One",
          sharedProjectId: "shared-ws-1",
          organizationId: "org-1",
          servers: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") {
        return existingConvexUser;
      }

      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 2,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-2",
            name: "Org Two",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });
    act(() => beginOrganizationDeletion("org-1"));

    try {
      render(<App />);
      await act(async () => {});

      // A failed delete gives org-1 back; its project must still be selected.
      expect(clearConvexActiveProjectSelection).not.toHaveBeenCalled();
    } finally {
      act(() => endOrganizationDeletion("org-1"));
    }
  });

  // (Removed) "passes a billing-safe project id to the scenarios tab" —
  // the old test asserted that ScenariosTab received
  // `{ projectId: null, organizationId, isBillingContextPending }` when
  // cloud sync was off, gating the org-scoped billing gate. After the
  // 1:1 host↔scenario consolidation the tab signature is just
  // `{ projectId, isAuthenticated }` (no org / billing props), and the
  // ScenariosRoute forwards the route-context `convexProjectId` whether
  // cloud sync is on or off. The previous invariant no longer maps to a
  // prop on this component, so the test was deleted rather than
  // rewritten against a different surface.

  it("does not auto-select the first organization without an explicit org route", async () => {
    const setActiveOrganizationId = vi.fn();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      setActiveOrganizationId,
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-recent",
            name: "Recent Org",
            updatedAt: 2,
            createdAt: 1,
            createdBy: "user-1",
          },
          {
            _id: "org-older",
            name: "Older Org",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
          },
        ];
      }

      return undefined;
    });

    render(<App />);

    await waitFor(() => {
      expect(mockCompleteHostedOAuthCallback).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: "scenario",
          serverName: "asana",
        }),
        "oauth-code",
        expect.objectContaining({
          onTraceUpdate: expect.any(Function),
        }),
      );
    });

    expect(setActiveOrganizationId).not.toHaveBeenCalled();
  });

  it("passes the valid organization route into app state for project actions", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/organizations/org-3");
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeOrganizationId: "org-1",
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-3",
            name: "Org Three",
            updatedAt: 2,
            createdAt: 2,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });

    render(<App />);

    await waitFor(() => {
      expect(mockUseAppState).toHaveBeenCalled();
    });

    const lastCall =
      mockUseAppState.mock.calls[mockUseAppState.mock.calls.length - 1];
    expect(lastCall?.[0]).toMatchObject({
      routeOrganizationId: "org-3",
    });
  });

  it("keeps the sidebar-selected org active when returning from settings to the app", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/servers");

    const setActiveOrganizationIdSpy = vi.fn();
    mockUseAppState.mockImplementation(() => {
      const [activeOrganizationId, setActiveOrganizationId] = useState<
        string | undefined
      >("org-a");

      return {
        ...createAppStateMock(),
        activeOrganizationId,
        setActiveOrganizationId: (organizationId: string | undefined) => {
          setActiveOrganizationIdSpy(organizationId);
          setActiveOrganizationId(organizationId);
        },
      };
    });
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-a",
            name: "Org A",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-b",
            name: "Org B",
            updatedAt: 2,
            createdAt: 2,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });

    render(<App />);

    await waitFor(() => {
      expect(mockMCPSidebar).toHaveBeenCalled();
    });

    const getLastSidebarProps = () =>
      mockMCPSidebar.mock.calls[mockMCPSidebar.mock.calls.length - 1]?.[0] as {
        activeOrganizationId?: string;
        onNavigate?: (section: string) => void;
        onSwitchOrganization?: (organizationId: string) => void;
      };

    act(() => {
      getLastSidebarProps().onSwitchOrganization?.("org-b");
    });

    await waitFor(() => {
      expect(setActiveOrganizationIdSpy).toHaveBeenCalledWith("org-b");
      expect(window.location.pathname).toBe("/organizations/org-b");
    });

    fireEvent.click(screen.getByRole("button", { name: "Back to app" }));

    await waitFor(() => {
      expect(getLastSidebarProps().activeOrganizationId).toBe("org-b");
      expect(window.location.pathname).toBe("/home");
    });
  });

  it("preserves the newly selected org when navigating away immediately", async () => {
    // The switch is carried by the URL, not by hidden state set before it:
    // navigating to Servers in the same tick inherits the project the switch
    // just put in the pathname, so it stays a project in the new org.
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/servers");

    const setActiveOrganizationIdSpy = vi.fn();
    mockUseAppState.mockImplementation(() => {
      const [activeOrganizationId, setActiveOrganizationId] = useState<
        string | undefined
      >("org-a");

      return {
        ...createAppStateMock(),
        activeOrganizationId,
        setActiveOrganizationId: (organizationId: string | undefined) => {
          setActiveOrganizationIdSpy(organizationId);
          setActiveOrganizationId(organizationId);
        },
      };
    });
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-a",
            name: "Org A",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-b",
            name: "Org B",
            updatedAt: 2,
            createdAt: 2,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }
      if (name === "projects:getMyProjects") {
        return [
          {
            _id: ORG_B_PROJECT_ID,
            name: "Org B Project",
            organizationId: "org-b",
            ownerId: "user-1",
            servers: {},
            createdAt: 1,
            updatedAt: 1,
          },
        ];
      }

      return undefined;
    });

    render(<App />);

    await waitFor(() => {
      expect(mockMCPSidebar).toHaveBeenCalled();
    });

    const getLastSidebarProps = () =>
      mockMCPSidebar.mock.calls[mockMCPSidebar.mock.calls.length - 1]?.[0] as {
        activeOrganizationId?: string;
        onNavigate?: (section: string) => void;
        onSwitchOrganization?: (organizationId: string) => void;
      };

    act(() => {
      getLastSidebarProps().onSwitchOrganization?.("org-b");
      getLastSidebarProps().onNavigate?.("servers");
    });

    await waitFor(() => {
      expect(setActiveOrganizationIdSpy).toHaveBeenCalledWith("org-b");
      expect(getLastSidebarProps().activeOrganizationId).toBe("org-b");
      // Servers, still scoped to the project the switch landed on.
      expect(window.location.pathname).toBe(`/p/${ORG_B_PROJECT_ID}/servers`);
    });
  });

  it("does not snap initial project hydration back to servers", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/#settings");

    mockUseAppState.mockImplementation(() => {
      const [hydrated, setHydrated] = useState(false);

      useLayoutEffect(() => {
        setHydrated(true);
      }, []);

      return {
        ...createAppStateMock(),
        isLoadingRemoteProjects: !hydrated,
        activeProjectId: hydrated ? "convex-project" : "local-default",
        projects: hydrated
          ? {
              "convex-project": {
                id: "convex-project",
                name: "Convex Project",
                servers: {},
              },
            }
          : {},
      };
    });

    render(<App />);

    await waitFor(() => {
      expect(mockUseAppState.mock.calls.length).toBeGreaterThan(1);
    });

    expect(window.location.hash).toBe("#settings");
  });

  it("lands on the target org's project when switching from the main sidebar", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/servers");

    const setActiveOrganizationIdSpy = vi.fn();
    (mockUseAppState as any).mockImplementation(() => {
      const [activeOrganizationId, setActiveOrganizationId] = useState<
        string | undefined
      >("org-a");

      return {
        ...createAppStateMock(),
        activeOrganizationId,
        setActiveOrganizationId: (organizationId: string | undefined) => {
          setActiveOrganizationIdSpy(organizationId);
          setActiveOrganizationId(organizationId);
        },
      };
    });
    (mockUseQuery as any).mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-a",
            name: "Org A",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-b",
            name: "Org B",
            updatedAt: 2,
            createdAt: 2,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }
      if (name === "projects:getMyProjects") {
        return [
          {
            _id: ORG_B_PROJECT_ID,
            name: "Org B Project",
            organizationId: "org-b",
            ownerId: "user-1",
            servers: {},
            createdAt: 1,
            updatedAt: 1,
          },
        ];
      }

      return undefined;
    });

    render(<App />);

    await waitFor(() => {
      expect(mockMCPSidebar).toHaveBeenCalled();
    });

    const getLastSidebarProps = () => {
      const lastCall =
        mockMCPSidebar.mock.calls[mockMCPSidebar.mock.calls.length - 1];
      return lastCall?.[0] as unknown as {
        activeOrganizationId?: string;
        onSwitchOrganization?: (organizationId: string) => void;
      };
    };

    act(() => {
      getLastSidebarProps().onSwitchOrganization?.("org-b");
    });

    await waitFor(() => {
      expect(setActiveOrganizationIdSpy).toHaveBeenCalledWith("org-b");
      expect(getLastSidebarProps().activeOrganizationId).toBe("org-b");
      expect(window.location.pathname).toBe(`/p/${ORG_B_PROJECT_ID}/servers`);
    });
  });

  it("moves the URL out of the old org's project when switching organization", async () => {
    // The regression this replaces: the handler set the active organization
    // and asked for `/servers`, which is already the logical path — so the
    // navigation no-opped, the pathname kept org A's project, and the route
    // coordinator read it back as "go to org A", silently undoing the switch.
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", `/p/${ORG_A_PROJECT_ID}/servers`);

    const setActiveOrganizationIdSpy = vi.fn();
    (mockUseAppState as any).mockImplementation(() => {
      const [activeOrganizationId, setActiveOrganizationId] = useState<
        string | undefined
      >("org-a");

      return {
        ...createAppStateMock(),
        activeProjectId: ORG_A_PROJECT_ID,
        projects: {
          [ORG_A_PROJECT_ID]: {
            id: ORG_A_PROJECT_ID,
            name: "Org A Project",
            sharedProjectId: ORG_A_PROJECT_ID,
            organizationId: "org-a",
            servers: {},
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
        activeOrganizationId,
        setActiveOrganizationId: (organizationId: string | undefined) => {
          setActiveOrganizationIdSpy(organizationId);
          setActiveOrganizationId(organizationId);
        },
      };
    });
    (mockUseQuery as any).mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") return existingConvexUser;
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-a",
            name: "Org A",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-b",
            name: "Org B",
            updatedAt: 2,
            createdAt: 2,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }
      if (name === "projects:getMyProjects") {
        return [
          {
            _id: ORG_A_PROJECT_ID,
            name: "Org A Project",
            organizationId: "org-a",
            ownerId: "user-1",
            servers: {},
            createdAt: 1,
            updatedAt: 5,
          },
          {
            _id: ORG_B_PROJECT_ID,
            name: "Org B Project",
            organizationId: "org-b",
            ownerId: "user-1",
            servers: {},
            createdAt: 1,
            updatedAt: 9,
          },
        ];
      }

      return undefined;
    });

    render(<App />);

    await waitFor(() => {
      expect(mockMCPSidebar).toHaveBeenCalled();
    });

    const getLastSidebarProps = () => {
      const lastCall =
        mockMCPSidebar.mock.calls[mockMCPSidebar.mock.calls.length - 1];
      return lastCall?.[0] as unknown as {
        activeOrganizationId?: string;
        onSwitchOrganization?: (organizationId: string) => void;
      };
    };

    act(() => {
      getLastSidebarProps().onSwitchOrganization?.("org-b");
    });

    // `useAppState` is mocked here, so the route never reaches `ready`; what
    // this asserts is the pair that used to disagree — the URL names org B's
    // project, and the coordinator switched the active org to match it.
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/p/${ORG_B_PROJECT_ID}/servers`);
      expect(setActiveOrganizationIdSpy).toHaveBeenCalledWith("org-b");
    });
  });

  it("creating from the switcher navigates rather than pre-selecting", async () => {
    // Same contract as a project row: the URL performs the switch. Passing
    // `switchTo` would be the state-then-URL ordering this surface stopped
    // using, and for a cross-organization create the write is undone on the
    // next render anyway — `activeProjectId` is derived from the
    // organization-FILTERED map, which cannot contain the new project yet.
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/servers");

    const handleCreateProjectSpy = vi.fn(async () => ORG_B_PROJECT_ID);
    const handleSwitchProjectSpy = vi.fn();
    (mockUseAppState as any).mockImplementation(() => ({
      ...createAppStateMock(),
      activeOrganizationId: "org-a",
      isCloudSyncActive: true,
      handleCreateProject: handleCreateProjectSpy,
      handleSwitchProject: handleSwitchProjectSpy,
    }));

    render(<App />);

    await waitFor(() => {
      expect(mockMCPSidebar).toHaveBeenCalled();
    });

    const getLastSidebarProps = () =>
      mockMCPSidebar.mock.calls[mockMCPSidebar.mock.calls.length - 1]?.[0] as {
        onCreateProject?: (
          name: string,
          organizationId?: string,
        ) => Promise<string>;
      };

    await act(async () => {
      await getLastSidebarProps().onCreateProject?.("Payments", "org-b");
    });

    expect(handleCreateProjectSpy).toHaveBeenCalledWith("Payments", false, {
      organizationId: "org-b",
    });
    expect(handleSwitchProjectSpy).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe(`/p/${ORG_B_PROJECT_ID}/servers`);
  });

  it("creating a local project selects it through the create itself", async () => {
    // The one case the URL cannot carry: a local-fallback id is a UUID, which
    // `buildProjectPath` refuses to put in the canonical position. The
    // selection has to happen inside `handleCreateProject`, atomically with
    // the create — `handleSwitchProject` afterwards validates against the
    // project map from the render it was created in, which cannot contain a
    // project dispatched a moment ago, and answers "Project not found".
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/servers");

    const localProjectId = "3f1b2c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    const handleCreateProjectSpy = vi.fn(async () => localProjectId);
    const handleSwitchProjectSpy = vi.fn();
    (mockUseAppState as any).mockImplementation(() => ({
      ...createAppStateMock(),
      isCloudSyncActive: false,
      handleCreateProject: handleCreateProjectSpy,
      handleSwitchProject: handleSwitchProjectSpy,
    }));

    render(<App />);

    await waitFor(() => {
      expect(mockMCPSidebar).toHaveBeenCalled();
    });

    const getLastSidebarProps = () =>
      mockMCPSidebar.mock.calls[mockMCPSidebar.mock.calls.length - 1]?.[0] as {
        onCreateProject?: (
          name: string,
          organizationId?: string,
        ) => Promise<string>;
      };

    await act(async () => {
      await getLastSidebarProps().onCreateProject?.("Scratch");
    });

    expect(handleCreateProjectSpy).toHaveBeenCalledWith("Scratch", true, {
      organizationId: undefined,
    });
    // Never through `handleSwitchProject`: its stale-map check would reject
    // the id and leave the user on the project they were already in.
    expect(handleSwitchProjectSpy).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/servers");
  });

  it("keeps sidebar project creation enabled for uncapped free selected orgs", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/servers");
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeOrganizationId: "org-3",
    }));
    const orgThreeBillingStatus = {
      organizationId: "org-3",
      organizationName: "Org Three",
      plan: "free",
      effectivePlan: "free",
      source: "free",
      billingInterval: null,
      billingConfigured: true,
      subscriptionStatus: null,
      canManageBilling: true,
      isOwner: true,
      hasCustomer: false,
      stripeCurrentPeriodEnd: null,
      stripePriceId: null,
      trialStatus: "none",
      trialPlan: null,
      trialStartedAt: null,
      trialEndsAt: null,
      trialDaysRemaining: null,
      decisionRequired: false,
      trialDecision: null,
    };
    const orgThreePremiumness = {
      plan: "free",
      effectivePlan: "free",
      billingInterval: null,
      source: "free",
      enforcementState: "active",
      decisionRequired: false,
      gates: [
        {
          gateKey: "maxProjects",
          kind: "limit",
          scope: "organization",
          canAccess: true,
          shouldShowUpsell: false,
          upgradePlan: null,
          reason: "within_limit",
          currentValue: 1,
          allowedValue: null,
        },
      ],
    };
    mockUseQuery.mockImplementation((name: string, args?: any) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-3",
            name: "Org Three",
            updatedAt: 2,
            createdAt: 2,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }
      if (args?.organizationId === "org-3") {
        // `useOrganizationBillingStatus` is still its own subscription; the
        // rest of the billing reads arrive together in the bundle.
        if (name === "billing:getOrganizationBillingStatus") {
          return orgThreeBillingStatus;
        }
        if (name === "billing:getOrganizationBillingBundle") {
          return {
            billingStatus: orgThreeBillingStatus,
            entitlements: undefined,
            organizationPremiumness: orgThreePremiumness,
            projectPremiumness: null,
            planCatalog: undefined,
          };
        }
      }

      return undefined;
    });

    render(<App />);

    await waitFor(() => {
      expect(mockMCPSidebar).toHaveBeenCalled();
    });

    const lastCall =
      mockMCPSidebar.mock.calls[mockMCPSidebar.mock.calls.length - 1];
    expect(lastCall?.[0].isCreateProjectDisabled).toBe(false);
    expect(lastCall?.[0].createProjectDisabledReason).toBeUndefined();
  });

  it("shows billing handoff loading and triggers sign-in for guest billing entry", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/billing?plan=team&interval=annual");

    const signIn = vi.fn();
    mockUseAuth.mockReturnValue({
      getAccessToken: vi.fn(),
      signIn,
      user: null,
      isLoading: false,
    });
    mockUseConvexAuth.mockReturnValue({
      // Hosted guests have a real Convex identity. WorkOS user presence, not
      // this flag, must decide whether paid checkout needs sign-in.
      isAuthenticated: true,
      isLoading: false,
    });
    mockFreshGuestUser();

    const view = render(<App />);

    expect(screen.getByTestId("billing-handoff-loading")).toBeInTheDocument();
    await waitFor(() => {
      expect(signIn).toHaveBeenCalled();
    });
    view.rerender(<App />);
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(readPersistedCheckoutIntent()).toEqual({
      plan: "team",
      interval: "annual",
    });
    expect(readBillingSignInReturnPath()).toBe("/billing");
    expect(window.location.pathname).toBe("/billing");
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
    expect(mockOrganizationsTab).not.toHaveBeenCalled();
  });

  it("restores the billing callback back into the billing flow when session intent exists", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    sessionStorage.clear();
    persistCheckoutIntent({ plan: "team", interval: "monthly" });
    writeBillingSignInReturnPath("/billing");
    window.history.replaceState({}, "", "/callback?code=oauth-code");
    mockWorkOsAuthState.user = { id: "workos-user-1" };

    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });

    const replaceStateSpy = vi.spyOn(window.history, "replaceState");

    render(<App />);

    await waitFor(() => {
      expect(replaceStateSpy).toHaveBeenCalledWith({}, "", "/billing");
      expect(screen.getByTestId("billing-handoff-overlay")).toBeInTheDocument();
    });
    expect(readBillingSignInReturnPath()).toBeNull();
  });

  it("waits for the WorkOS user before restoring a guest billing callback", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    sessionStorage.clear();
    persistCheckoutIntent({ plan: "team", interval: "monthly" });
    writeBillingSignInReturnPath("/billing");
    window.history.replaceState({}, "", "/callback?code=oauth-code");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }
      return name === "users:getCurrentUser" ? existingConvexUser : undefined;
    });

    const view = render(<App />);

    expect(window.location.pathname).toBe("/callback");
    expect(readBillingSignInReturnPath()).toBe("/billing");

    mockWorkOsAuthState.user = { id: "workos-user-1" };
    view.rerender(<App />);

    await waitFor(() =>
      expect(window.location.pathname).toBe("/organizations/org-1/plans"),
    );
    expect(readPersistedCheckoutIntent()).toEqual({
      plan: "team",
      interval: "monthly",
    });
  });

  it("waits for the WorkOS user before restoring a generic app return path on callback", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    sessionStorage.clear();
    writeAppSignInReturnPath("/organizations/org-1/billing");
    window.history.replaceState({}, "", "/callback?code=oauth-code");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }
      return name === "users:getCurrentUser" ? existingConvexUser : undefined;
    });

    const view = render(<App />);

    expect(window.location.pathname).toBe("/callback");
    expect(readAppSignInReturnPath()).toBe("/organizations/org-1/billing");

    mockWorkOsAuthState.user = { id: "workos-user-1" };
    view.rerender(<App />);

    await waitFor(() =>
      expect(window.location.pathname).toBe("/organizations/org-1/billing"),
    );
    expect(readAppSignInReturnPath()).toBeNull();
  });

  it("falls back to the default callback destination when billing session intent is missing", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    sessionStorage.clear();
    writeBillingSignInReturnPath("/billing");
    window.history.replaceState({}, "", "/callback?code=oauth-code");

    const replaceStateSpy = vi.spyOn(window.history, "replaceState");

    render(<App />);

    await waitFor(() => {
      expect(replaceStateSpy).toHaveBeenCalledWith({}, "", "/");
      // The restoration NAVIGATES now rather than writing history behind the
      // router's back, so the screen follows the URL it just restored: `/`
      // is Home. (It used to leave the app rendering Servers under a `/` it
      // had silently rewritten — the mismatch this migration removes.)
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
    });
    expect(readBillingSignInReturnPath()).toBeNull();
  });

  it("recovers a stale scoped sign-in return without painting the unavailable screen", async () => {
    clearScenarioSession();
    mockWorkOsAuthState.user = { id: "workos-user-1" };
    const staleProjectId = "k5700000000000000000000000a";
    const currentProjectId = "k5700000000000000000000000b";
    const stalePath = `/p/${staleProjectId}/evals?view=runs#case-3`;
    projectTransitionRecovery.remember(stalePath, "guest:old");
    writeAppSignInReturnPath(stalePath);
    window.history.replaceState({}, "", "/callback?code=oauth-code");
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeProjectId: currentProjectId,
      projects: {
        [currentProjectId]: {
          id: currentProjectId,
          name: "Default Project",
          sharedProjectId: currentProjectId,
          organizationId: "org-1",
          servers: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") return existingConvexUser;
      if (name === "projects:getMyProjects") {
        return [
          {
            _id: currentProjectId,
            name: "Default Project",
            organizationId: "org-1",
            ownerId: "user-1",
            servers: {},
            createdAt: 1,
            updatedAt: 1,
          },
        ];
      }
      return undefined;
    });

    const replaceStateSpy = vi.spyOn(window.history, "replaceState");
    render(<App />);

    await waitFor(() => {
      expect(`${window.location.pathname}${window.location.search}`).toBe(
        `/p/${currentProjectId}/home`,
      );
      expect(window.location.hash).toBe("");
    });
    expect(
      screen.queryByTestId("project-route-inaccessible"),
    ).not.toBeInTheDocument();
    expect(sonnerToast.error).not.toHaveBeenCalled();
    expect(sonnerToast.success).not.toHaveBeenCalled();
    expect(
      replaceStateSpy.mock.calls.filter(
        ([, , target]) => target === `/p/${currentProjectId}/home`,
      ),
    ).toHaveLength(1);
    expect(mockTrack).toHaveBeenCalledWith(
      "project_route_stale_return_recovered",
      { location: "signin-return", outcome: "switched" },
    );
    expect(mockTrack).not.toHaveBeenCalledWith(
      "project_route_inaccessible",
      expect.anything(),
    );
  });

  it("opens a valid scoped sign-in return unchanged", async () => {
    clearScenarioSession();
    mockWorkOsAuthState.user = { id: "workos-user-1" };
    const projectId = "k5700000000000000000000000b";
    const savedPath = `/p/${projectId}/servers?view=grid#tools`;
    projectTransitionRecovery.remember(savedPath, "guest:old");
    writeAppSignInReturnPath(savedPath);
    window.history.replaceState({}, "", "/callback?code=oauth-code");
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeProjectId: projectId,
      projects: {
        [projectId]: {
          id: projectId,
          name: "Current Project",
          sharedProjectId: projectId,
          organizationId: "org-1",
          servers: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") return existingConvexUser;
      if (name === "projects:getMyProjects") {
        return [
          {
            _id: projectId,
            name: "Current Project",
            organizationId: "org-1",
            ownerId: "user-1",
            servers: {},
            createdAt: 1,
            updatedAt: 1,
          },
        ];
      }
      return undefined;
    });

    const replaceStateSpy = vi.spyOn(window.history, "replaceState");
    render(<App />);

    await waitFor(() => {
      expect(
        `${window.location.pathname}${window.location.search}${window.location.hash}`,
      ).toBe(savedPath);
    });
    expect(
      replaceStateSpy.mock.calls.filter(([, , target]) => target === savedPath),
    ).toHaveLength(1);
    expect(sonnerToast.error).not.toHaveBeenCalled();
    expect(sonnerToast.success).not.toHaveBeenCalled();
    expect(mockTrack).not.toHaveBeenCalledWith(
      "project_route_stale_return_recovered",
      expect.anything(),
    );
    expect(mockTrack).not.toHaveBeenCalledWith(
      "project_route_inaccessible",
      expect.anything(),
    );
  });

  it("keeps a scoped callback loading until the database user is ready", async () => {
    clearScenarioSession();
    mockWorkOsAuthState.user = { id: "workos-user-1" };
    const staleProjectId = "k5700000000000000000000000a";
    const currentProjectId = "k5700000000000000000000000b";
    projectTransitionRecovery.remember(
      `/p/${staleProjectId}/servers`,
      "guest:old",
    );
    writeAppSignInReturnPath(`/p/${staleProjectId}/servers`);
    window.history.replaceState({}, "", "/callback?code=oauth-code");
    mockDbUserState.isEnsuringUser = true;
    mockDbUserState.isUserReady = false;
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeProjectId: currentProjectId,
      projects: {
        [currentProjectId]: {
          id: currentProjectId,
          name: "Current Project",
          sharedProjectId: currentProjectId,
          organizationId: "org-1",
          servers: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") return existingConvexUser;
      if (name === "projects:getMyProjects") {
        return [
          {
            _id: currentProjectId,
            name: "Current Project",
            organizationId: "org-1",
            ownerId: "user-1",
            servers: {},
            createdAt: 1,
            updatedAt: 1,
          },
        ];
      }
      return undefined;
    });

    const view = render(<App />);
    expect(window.location.pathname).toBe("/callback");
    expect(screen.getByTestId("hosted-oauth-loading")).toBeInTheDocument();

    mockDbUserState.isEnsuringUser = false;
    mockDbUserState.isUserReady = true;
    view.rerender(<App />);

    await waitFor(() => {
      expect(window.location.pathname).toBe(`/p/${currentProjectId}/home`);
    });
  });

  it.each([
    ["callback", undefined],
    ["callback", false],
    ["sibling", undefined],
    ["sibling", false],
  ] as const)(
    "keeps %s recovery unresolved while member confirmation is %s",
    async (flow, confirmed) => {
      const member = vi
        .spyOn(memberActor, "useIsMemberActor")
        .mockReturnValue(confirmed);
      clearScenarioSession();
      mockWorkOsAuthState.user = { id: "workos-user-1" };
      const staleProjectId = "k5700000000000000000000000a";
      const currentProjectId = "k5700000000000000000000000b";
      projectTransitionRecovery.remember(
        `/p/${staleProjectId}/servers`,
        "guest:old",
      );
      writeAppSignInReturnPath(`/p/${staleProjectId}/servers`);
      const initialPath =
        flow === "callback"
          ? "/callback?code=oauth-code"
          : `/p/${staleProjectId}/servers`;
      window.history.replaceState({}, "", initialPath);

      mockUseAppState.mockImplementation(() => ({
        ...createAppStateMock(),
        activeProjectId: currentProjectId,
        projects: {
          [currentProjectId]: {
            id: currentProjectId,
            name: "Current Project",
            sharedProjectId: currentProjectId,
            organizationId: "org-1",
            servers: {},
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      }));
      mockUseQuery.mockImplementation((name: string) => {
        if (name === "users:getCurrentUser") return existingConvexUser;
        if (name === "projects:getMyProjects") {
          return [
            {
              _id: currentProjectId,
              name: "Current Project",
              organizationId: "org-1",
              ownerId: "user-1",
              servers: {},
              createdAt: 1,
              updatedAt: 1,
            },
          ];
        }
        return undefined;
      });

      const view = render(<App />);
      expect(window.location.pathname).toBe(initialPath.split("?")[0]);
      expect(projectTransitionRecovery.store.getState().marker).not.toBeNull();

      member.mockReturnValue(true);
      view.rerender(<App />);

      await waitFor(() => {
        expect(window.location.pathname).toBe(`/p/${currentProjectId}/home`);
      });
    },
  );


  it("does not automatically recover a stale URL outside the callback", async () => {
    clearScenarioSession();
    const staleProjectId = "k5700000000000000000000000a";
    const currentProjectId = "k5700000000000000000000000b";
    const stalePath = `/p/${staleProjectId}/servers?view=grid#tools`;
    writeAppSignInReturnPath(stalePath);
    window.history.replaceState({}, "", stalePath);
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeProjectId: currentProjectId,
      projects: {
        [currentProjectId]: {
          id: currentProjectId,
          name: "Default Project",
          sharedProjectId: currentProjectId,
          organizationId: "org-1",
          servers: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") return existingConvexUser;
      if (name === "projects:getMyProjects") {
        return [
          {
            _id: currentProjectId,
            name: "Default Project",
            organizationId: "org-1",
            ownerId: "user-1",
            servers: {},
            createdAt: 1,
            updatedAt: 1,
          },
        ];
      }
      return undefined;
    });

    render(<App />);

    expect(
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
    ).toBe(stalePath);
    expect(mockTrack).not.toHaveBeenCalledWith(
      "project_route_stale_return_recovered",
      expect.anything(),
    );
  });

  it("keeps recovery armed while a cached active project waits for membership", async () => {
    clearScenarioSession();
    mockWorkOsAuthState.user = { id: "workos-user-1" };
    const staleProjectId = "k5700000000000000000000000a";
    const currentProjectId = "k5700000000000000000000000b";
    const stalePath = `/p/${staleProjectId}/playground?model=test#chat`;
    projectTransitionRecovery.remember(stalePath, "guest:old");
    writeAppSignInReturnPath(stalePath);
    window.history.replaceState({}, "", "/callback?code=oauth-code");

    let projectsLoaded = false;
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      isLoadingRemoteProjects: !projectsLoaded,
      activeProjectId: projectsLoaded ? currentProjectId : staleProjectId,
      projects: projectsLoaded
        ? {
            [currentProjectId]: {
              id: currentProjectId,
              name: "Default Project",
              sharedProjectId: currentProjectId,
              organizationId: "org-1",
              servers: {},
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          }
        : {
            [staleProjectId]: {
              id: staleProjectId,
              name: "Cached Project",
              sharedProjectId: staleProjectId,
              organizationId: "org-1",
              servers: {},
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") return existingConvexUser;
      if (name === "projects:getMyProjects") {
        return projectsLoaded
          ? [
              {
                _id: currentProjectId,
                name: "Default Project",
                organizationId: "org-1",
                ownerId: "user-1",
                servers: {},
                createdAt: 1,
                updatedAt: 1,
              },
            ]
          : undefined;
      }
      return undefined;
    });

    const view = render(<App />);

    expect(window.location.pathname).toBe("/callback");
    expect(screen.getByTestId("hosted-oauth-loading")).toBeInTheDocument();

    // A reload/remount during membership loading must keep the one-use intent.
    view.unmount();
    const reloaded = render(<App />);
    expect(window.location.pathname).toBe("/callback");
    projectsLoaded = true;
    reloaded.rerender(<App />);

    await waitFor(() => {
      expect(
        `${window.location.pathname}${window.location.search}${window.location.hash}`,
      ).toBe(`/p/${currentProjectId}/home`);
    });
    expect(
      screen.queryByTestId("project-route-inaccessible"),
    ).not.toBeInTheDocument();
    expect(mockTrack).toHaveBeenCalledWith(
      "project_route_stale_return_recovered",
      { location: "signin-return", outcome: "switched" },
    );
    expect(mockTrack).not.toHaveBeenCalledWith(
      "project_route_inaccessible",
      expect.anything(),
    );
  });

  it("preserves the scoped return through a membership timeout and retry", async () => {
    vi.useFakeTimers();
    try {
      clearScenarioSession();
      mockWorkOsAuthState.user = { id: "workos-user-1" };
      const staleProjectId = "k5700000000000000000000000a";
      const currentProjectId = "k5700000000000000000000000b";
      const stalePath = `/p/${staleProjectId}/servers?view=grid#tools`;
      let projectsLoaded = false;
      projectTransitionRecovery.remember(stalePath, "guest:old");
      writeAppSignInReturnPath(stalePath);
      window.history.replaceState({}, "", "/callback?code=oauth-code");
      mockUseAppState.mockImplementation(() => ({
        ...createAppStateMock(),
        isLoadingRemoteProjects: !projectsLoaded,
        activeProjectId: projectsLoaded ? currentProjectId : staleProjectId,
        projects: projectsLoaded
          ? {
              [currentProjectId]: {
                id: currentProjectId,
                name: "Current Project",
                sharedProjectId: currentProjectId,
                organizationId: "org-1",
                servers: {},
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            }
          : {},
      }));
      mockUseQuery.mockImplementation((name: string) => {
        if (name === "users:getCurrentUser") return existingConvexUser;
        if (name === "projects:getMyProjects") {
          return projectsLoaded
            ? [
                {
                  _id: currentProjectId,
                  name: "Current Project",
                  organizationId: "org-1",
                  ownerId: "user-1",
                  servers: {},
                  createdAt: 1,
                  updatedAt: 1,
                },
              ]
            : undefined;
        }
        return undefined;
      });

      const view = render(<App />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });

      expect(screen.getByTestId("callback-auth-timeout")).toBeInTheDocument();
      expect(window.location.pathname).toBe("/callback");
      expect(mockTrack).not.toHaveBeenCalledWith(
        "project_route_stale_return_recovered",
        expect.anything(),
      );
      expect(mockTrack).not.toHaveBeenCalledWith(
        "project_route_inaccessible",
        expect.anything(),
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Try sign in again" }),
      );
      await act(async () => {
        await Promise.resolve();
      });

      expect(mockWorkOsAuthState.signIn).toHaveBeenCalledTimes(1);
      expect(readAppSignInReturnPath()).toBe(stalePath);
      expect(window.location.pathname).toBe("/");

      view.unmount();
      projectsLoaded = true;
      vi.useRealTimers();
      window.history.replaceState({}, "", "/callback?code=retry-code");
      render(<App />);

      await waitFor(() => {
        expect(
          `${window.location.pathname}${window.location.search}${window.location.hash}`,
        ).toBe(`/p/${currentProjectId}/home`);
      });
      expect(readAppSignInReturnPath()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns a no-project account home without claiming it switched projects", async () => {
    clearScenarioSession();
    mockWorkOsAuthState.user = { id: "workos-user-1" };
    const staleProjectId = "k5700000000000000000000000a";
    projectTransitionRecovery.remember(
      `/p/${staleProjectId}/playground?model=test#chat`,
      "guest:old",
    );
    writeAppSignInReturnPath(`/p/${staleProjectId}/playground?model=test#chat`);
    window.history.replaceState({}, "", "/callback?code=oauth-code");
    mockWorkOsAuthState.user = { id: "workos-user-1" };
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeProjectId: "none",
      projects: {},
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") return existingConvexUser;
      if (name === "projects:getMyProjects") return [];
      return undefined;
    });

    render(<App />);

    await waitFor(() => expect(window.location.pathname).toBe("/"));
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("");
    expect(
      screen.queryByTestId("project-route-inaccessible"),
    ).not.toBeInTheDocument();
    expect(sonnerToast.error).not.toHaveBeenCalled();
    expect(mockTrack).toHaveBeenCalledWith(
      "project_route_stale_return_recovered",
      { location: "signin-return", outcome: "no-fallback" },
    );
    expect(mockTrack).not.toHaveBeenCalledWith(
      "project_route_inaccessible",
      expect.anything(),
    );
  });

  it("keeps a persisted billing resume alive when /billing returns without query params", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    sessionStorage.clear();
    persistCheckoutIntent({ plan: "team", interval: "annual" });
    window.history.replaceState({}, "", "/billing");
    mockWorkOsAuthState.user = { id: "workos-user-1" };

    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("billing-handoff-overlay")).toBeInTheDocument();
      expect(mockOrganizationsTab).toHaveBeenCalled();
    });

    expect(
      mockOrganizationsTab.mock.calls.some(
        ([props]) =>
          props &&
          typeof props === "object" &&
          "organizationId" in props &&
          "section" in props &&
          "checkoutIntent" in props &&
          (
            props as {
              organizationId?: string;
              section?: string;
              checkoutIntent?: { plan?: string; interval?: string };
            }
          ).organizationId === "org-1" &&
          (props as { section?: string }).section === "plans" &&
          (props as { checkoutIntent?: { plan?: string } }).checkoutIntent
            ?.plan === "team" &&
          (props as { checkoutIntent?: { interval?: string } }).checkoutIntent
            ?.interval === "annual",
      ),
    ).toBe(true);
  });

  it.each(["", "?surface=preview"])(
    "waits for the account before restoring a scenario return: %s",
    async (query) => {
      clearHostedOAuthPendingState();
      clearScenarioSession();
      sessionStorage.clear();
      const destination = `/user-testing/demo/token-123${query}`;
      writeScenarioSignInReturnPath(destination);
      window.history.replaceState({}, "", "/callback?code=oauth-code");
      mockConvexAuthState.isAuthenticated = true;
      mockConvexAuthState.isLoading = false;
      mockWorkOsAuthState.user = null;
      mockWorkOsAuthState.isLoading = true;
      const replaceStateSpy = vi.spyOn(window.history, "replaceState");
      const view = render(<App />);
      expect(window.location.pathname).toBe("/callback");
      expect(readScenarioSignInReturnPath()).toBe(destination);
      mockWorkOsAuthState.user = { id: "workos-user-1" };
      mockWorkOsAuthState.isLoading = false;
      view.rerender(<App />);
      await waitFor(() => {
        expect(replaceStateSpy).toHaveBeenCalledWith({}, "", destination);
      });
      expect(readScenarioSignInReturnPath()).toBeNull();
    },
  );

  it("prefers scenario callback restoration over billing callback restoration", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    sessionStorage.clear();
    const oldPath = "/p/k5700000000000000000000000a/home";
    projectTransitionRecovery.remember(oldPath, "guest:old");
    writeAppSignInReturnPath(oldPath);
    persistCheckoutIntent({ plan: "team", interval: "annual" });
    writeBillingSignInReturnPath("/billing");
    writeScenarioSignInReturnPath("/user-testing/demo/token-123");
    window.history.replaceState({}, "", "/callback?code=oauth-code");
    mockWorkOsAuthState.user = { id: "workos-user-1" };

    const replaceStateSpy = vi.spyOn(window.history, "replaceState");

    render(<App />);

    await waitFor(() => {
      expect(replaceStateSpy).toHaveBeenCalledWith(
        {},
        "",
        "/user-testing/demo/token-123",
      );
    });
    expect(projectTransitionRecovery.store.getState().marker).toBeNull();
  });

  it("keeps billing resume behind the checkout spinner for signed-in users", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/billing?plan=team&interval=annual");
    mockWorkOsAuthState.user = { id: "workos-user-1" };

    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });

    render(<App />);

    expect(screen.getByText("Preparing checkout...")).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId("billing-handoff-overlay")).toBeInTheDocument();
      expect(mockOrganizationsTab).toHaveBeenCalled();
    });
    expect(window.location.pathname).toBe("/organizations/org-1/plans");
    expect(window.location.search).toBe("?billing_from=pricing_deep_link");

    expect(
      mockOrganizationsTab.mock.calls.some(
        ([props]) =>
          props &&
          typeof props === "object" &&
          "organizationId" in props &&
          "section" in props &&
          "checkoutIntent" in props &&
          (
            props as {
              organizationId?: string;
              section?: string;
              checkoutIntent?: { plan?: string; interval?: string };
            }
          ).organizationId === "org-1" &&
          (props as { section?: string }).section === "plans" &&
          (props as { checkoutIntent?: { plan?: string } }).checkoutIntent
            ?.plan === "team" &&
          (props as { checkoutIntent?: { interval?: string } }).checkoutIntent
            ?.interval === "annual",
      ),
    ).toBe(true);
  });

  it("stays on /billing until signed-in organization data is ready", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/billing?plan=team&interval=annual");
    mockWorkOsAuthState.user = { id: "workos-user-1" };
    let organizationsLoaded = false;
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") return existingConvexUser;
      if (name === "organizations:getMyOrganizations") {
        return organizationsLoaded
          ? [
              {
                _id: "org-1",
                name: "Org One",
                updatedAt: 1,
                createdAt: 1,
                createdBy: "user-1",
                myRole: "owner",
              },
            ]
          : undefined;
      }
      return undefined;
    });

    const view = render(<App />);

    expect(window.location.pathname).toBe("/billing");
    expect(screen.getByTestId("billing-handoff-loading")).toBeInTheDocument();

    organizationsLoaded = true;
    view.rerender(<App />);

    await waitFor(() =>
      expect(window.location.pathname).toBe("/organizations/org-1/plans"),
    );
  });

  it("retries checkout when another route interrupts billing navigation", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/billing?plan=team&interval=annual");
    mockWorkOsAuthState.user = { id: "workos-user-1" };
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }
      return name === "users:getCurrentUser" ? existingConvexUser : undefined;
    });

    const router = createAppRouter();
    const view = render(<RouterProvider router={router} />);
    try {
      await waitFor(() =>
        expect(window.location.pathname).toBe("/organizations/org-1/plans"),
      );

      await act(async () => {
        await router.navigate("/home");
      });

      await waitFor(() =>
        expect(window.location.pathname).toBe("/organizations/org-1/plans"),
      );
      expect(readPersistedCheckoutIntent()).toEqual({
        plan: "team",
        interval: "annual",
      });
    } finally {
      view.unmount();
      router.dispose();
      setAppRouter(null);
    }
  });

  it("drops the billing overlay when checkout intent is consumed", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/billing?plan=team&interval=annual");
    mockWorkOsAuthState.user = { id: "workos-user-1" };

    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });
    mockOrganizationsTab.mockImplementation(
      (props: { onCheckoutIntentConsumed?: () => void }) => (
        <button
          type="button"
          data-testid="consume-checkout-intent"
          onClick={() => props.onCheckoutIntentConsumed?.()}
        >
          Consume checkout intent
        </button>
      ),
    );

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("billing-handoff-overlay")).toBeInTheDocument();
      expect(screen.getByTestId("consume-checkout-intent")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("consume-checkout-intent"));

    await waitFor(() => {
      expect(
        screen.queryByTestId("billing-handoff-overlay"),
      ).not.toBeInTheDocument();
    });
  });

  it("clears billing handoff state when no organization is available", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/billing?plan=team&interval=annual");
    mockWorkOsAuthState.user = { id: "workos-user-1" };

    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [];
      }

      return undefined;
    });

    render(<App />);

    await waitFor(() => {
      expect(
        screen.queryByTestId("billing-handoff-loading"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("billing-handoff-overlay"),
      ).not.toBeInTheDocument();
    });
    expect(mockOrganizationsTab).not.toHaveBeenCalled();
  });

  it("leaves billing usable when checkout parameters are invalid", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/billing?plan=team&interval=weekly");

    render(<App />);

    await waitFor(() => expect(window.location.pathname).toBe("/"));
    expect(readPersistedCheckoutIntent()).toBeNull();
    expect(
      screen.queryByTestId("billing-handoff-loading"),
    ).not.toBeInTheDocument();
  });

  it("renders the organization route from the hash even before active org state catches up", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/organizations/org-1");
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeOrganizationId: undefined,
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });

    render(<App />);

    await waitFor(() => {
      expect(mockOrganizationsTab).toHaveBeenCalled();
    });

    const lastCall =
      mockOrganizationsTab.mock.calls[
        mockOrganizationsTab.mock.calls.length - 1
      ];
    expect(lastCall?.[0]).toMatchObject({
      organizationId: "org-1",
      section: "overview",
    });
  });

  it("optimistically switches to the first owned org after deleting the current org", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/organizations/org-deleted");

    const setActiveOrganizationId = vi.fn();
    const clearConvexActiveProjectSelection = vi.fn();
    const clearLocalFallbackProjectSelection = vi.fn();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeOrganizationId: "org-deleted",
      setActiveOrganizationId,
      clearConvexActiveProjectSelection,
      clearLocalFallbackProjectSelection,
      projects: {
        ws_local: {
          id: "ws_local",
          name: "Deleted Project",
          sharedProjectId: "shared-ws-deleted",
          organizationId: "org-deleted",
          servers: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") {
        return existingConvexUser;
      }

      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-deleted",
            name: "Deleted Org",
            updatedAt: 3,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-owned",
            name: "Owned Org",
            updatedAt: 2,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-member",
            name: "Member Org",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-2",
            myRole: "member",
          },
        ];
      }

      return undefined;
    });
    mockOrganizationsTab.mockImplementation(
      (props: { onOrganizationDeleted?: (organizationId: string) => void }) => (
        <button
          type="button"
          data-testid="delete-org"
          onClick={() => props.onOrganizationDeleted?.("org-deleted")}
        >
          Delete org
        </button>
      ),
    );

    render(<App />);

    fireEvent.click(await screen.findByTestId("delete-org"));

    await waitFor(() => {
      expect(setActiveOrganizationId).toHaveBeenLastCalledWith("org-owned");
    });

    expect(clearConvexActiveProjectSelection).toHaveBeenCalled();
    expect(clearLocalFallbackProjectSelection).toHaveBeenCalledWith(
      "org-deleted",
      "org-owned",
    );
    expect(window.location.pathname).toBe("/servers");
  });

  it("falls back to the first remaining org when no owned org remains after delete", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/organizations/org-deleted");

    const setActiveOrganizationId = vi.fn();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeOrganizationId: "org-deleted",
      setActiveOrganizationId,
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") {
        return existingConvexUser;
      }

      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-deleted",
            name: "Deleted Org",
            updatedAt: 4,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "member",
          },
          {
            _id: "org-first",
            name: "First Remaining Org",
            updatedAt: 3,
            createdAt: 1,
            createdBy: "user-2",
            myRole: "member",
          },
          {
            _id: "org-second",
            name: "Second Remaining Org",
            updatedAt: 2,
            createdAt: 1,
            createdBy: "user-3",
            myRole: "guest",
          },
        ];
      }

      return undefined;
    });
    mockOrganizationsTab.mockImplementation(
      (props: { onOrganizationDeleted?: (organizationId: string) => void }) => (
        <button
          type="button"
          data-testid="delete-org-no-owner"
          onClick={() => props.onOrganizationDeleted?.("org-deleted")}
        >
          Delete org with no owner fallback
        </button>
      ),
    );

    render(<App />);

    fireEvent.click(await screen.findByTestId("delete-org-no-owner"));

    await waitFor(() => {
      expect(setActiveOrganizationId).toHaveBeenLastCalledWith("org-first");
    });

    expect(window.location.pathname).toBe("/servers");
  });

  it("redirects Back to an org whose delete already landed", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/organizations/org-gone");
    mockWorkOsAuthState.user = { id: "user-1" };

    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeOrganizationId: "org-owned",
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") {
        return existingConvexUser;
      }

      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-owned",
            name: "Owned Org",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });
    // A successful delete leaves its id in the store after Convex drops the org.
    act(() => beginOrganizationDeletion("org-gone"));

    try {
      render(<App />);

      await waitFor(() => {
        expect(window.location.pathname).toBe("/servers");
      });
    } finally {
      act(() => endOrganizationDeletion("org-gone"));
    }
  });

  it("clears deleted-org fallback state without switching away from a different active org", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/organizations/org-member");

    const setActiveOrganizationId = vi.fn();
    const clearConvexActiveProjectSelection = vi.fn();
    const clearLocalFallbackProjectSelection = vi.fn();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeOrganizationId: "org-member",
      setActiveOrganizationId,
      clearConvexActiveProjectSelection,
      clearLocalFallbackProjectSelection,
      projects: {
        ws_local: {
          id: "ws_local",
          name: "Active Project",
          sharedProjectId: "shared-ws-active",
          organizationId: "org-member",
          servers: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") {
        return existingConvexUser;
      }

      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-owner",
            name: "Owner Org",
            updatedAt: 3,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-deleted",
            name: "Deleted Org",
            updatedAt: 2,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
          {
            _id: "org-member",
            name: "Member Org",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-2",
            myRole: "member",
          },
        ];
      }

      return undefined;
    });
    mockOrganizationsTab.mockImplementation(
      (props: { onOrganizationDeleted?: (organizationId: string) => void }) => (
        <button
          type="button"
          data-testid="delete-non-current-org"
          onClick={() => props.onOrganizationDeleted?.("org-deleted")}
        >
          Delete non-current org
        </button>
      ),
    );

    render(<App />);

    const activeOrgCallsBeforeDelete =
      setActiveOrganizationId.mock.calls.length;
    fireEvent.click(await screen.findByTestId("delete-non-current-org"));

    await waitFor(() => {
      expect(clearLocalFallbackProjectSelection).toHaveBeenCalledWith(
        "org-deleted",
        "org-owner",
      );
    });

    const postDeleteCalls = setActiveOrganizationId.mock.calls.slice(
      activeOrgCallsBeforeDelete,
    );
    expect(postDeleteCalls).not.toContainEqual(["org-owner"]);
    expect(clearConvexActiveProjectSelection).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/organizations/org-member");
  });

  it("clears org and synced project selection when deleting the last org", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/organizations/org-deleted");

    const setActiveOrganizationId = vi.fn();
    const clearConvexActiveProjectSelection = vi.fn();
    const clearLocalFallbackProjectSelection = vi.fn();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeOrganizationId: "org-deleted",
      setActiveOrganizationId,
      clearConvexActiveProjectSelection,
      clearLocalFallbackProjectSelection,
      projects: {
        ws_local: {
          id: "ws_local",
          name: "Deleted Project",
          sharedProjectId: "shared-ws-deleted",
          organizationId: "org-deleted",
          servers: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") {
        return existingConvexUser;
      }

      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-deleted",
            name: "Deleted Org",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      return undefined;
    });
    mockOrganizationsTab.mockImplementation(
      (props: { onOrganizationDeleted?: (organizationId: string) => void }) => (
        <button
          type="button"
          data-testid="delete-last-org"
          onClick={() => props.onOrganizationDeleted?.("org-deleted")}
        >
          Delete last org
        </button>
      ),
    );

    render(<App />);

    fireEvent.click(await screen.findByTestId("delete-last-org"));

    await waitFor(() => {
      expect(setActiveOrganizationId).toHaveBeenLastCalledWith(undefined);
    });

    expect(clearConvexActiveProjectSelection).toHaveBeenCalled();
    expect(clearLocalFallbackProjectSelection).toHaveBeenCalledWith(
      "org-deleted",
      undefined,
    );
    expect(window.location.pathname).toBe("/servers");
  });

  // (Removed) "still renders the scenarios tab when project premiumness
  // denies scenario creation" — scenario creation no longer happens on the
  // /scenarios tab (it's the publish surface for a host-bound scenario
  // that's created with the host). The test's premise — that the tab
  // has its own billing gate for creation — no longer exists, so the
  // test was deleted rather than rewritten.

  it("navigates back to the User Testing tab after callback completion", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    // This suite runs as a WorkOS guest by default, and since REEV-6 that
    // means `/user-testing` renders the gated preview rather than the tab.
    // The actor here is a project owner who has just authorized a server for
    // their own scenario — a signed-in action by definition — so give the
    // test the identity its scenario actually has. The subject under test is
    // the return-path routing, not the gate.
    mockUseAuth.mockReturnValue({
      ...mockWorkOsAuthState,
      user: { id: "user_owner" },
    });
    writeHostedOAuthPendingMarker({
      surface: "scenario",
      projectId: "ws_1",
      serverId: "srv_asana",
      sessionId: "hosted-session-scenarios",
      accessScope: "chat_v2",
      scenarioId: "sbx_1",
      accessVersion: 1,
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      returnPath: "#scenarios",
    });
    mockCompleteHostedOAuthCallback.mockResolvedValue({
      success: true,
      serverName: "asana",
      serverConfig: {
        url: "https://mcp.asana.com/sse",
        requestInit: { headers: { Authorization: "Bearer token" } },
      },
    });

    render(<App />);

    await waitFor(() => {
      // A legacy `#scenarios` return path resolves to the tab id `scenarios`,
      // whose canonical path is now `/user-testing`.
      expect(window.location.pathname).toBe("/user-testing");
      expect(screen.getByText("User Testing Tab")).toBeInTheDocument();
    });
    expect(screen.queryByText("Servers Tab")).not.toBeInTheDocument();
  });

  it("keeps Playground mounted when onboarding chrome is restored", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/playground");
    mockHandleOAuthCallback.mockReset();
    mockUseFeatureFlagEnabled.mockImplementation(
      (flag: string) => flag === "playground-enabled",
    );

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("playground-tab")).toBeInTheDocument();
    });

    expect(screen.queryByTestId("mcp-sidebar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("app-header")).not.toBeInTheDocument();

    expect(mockPlaygroundTabMounts).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Finish onboarding" }));

    await waitFor(() => {
      expect(screen.getByTestId("mcp-sidebar")).toBeInTheDocument();
      expect(screen.getByTestId("app-header")).toBeInTheDocument();
    });

    expect(mockPlaygroundTabMounts).toHaveBeenCalledTimes(1);
  });

  it("restores chrome after leaving Playground mid-onboarding", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/playground");
    mockHandleOAuthCallback.mockReset();
    mockUseFeatureFlagEnabled.mockImplementation(
      (flag: string) => flag === "playground-enabled",
    );

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("playground-tab")).toBeInTheDocument();
    });

    expect(screen.queryByTestId("mcp-sidebar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("app-header")).not.toBeInTheDocument();

    window.history.pushState({}, "", "/servers");
    window.dispatchEvent(new Event("popstate"));

    await waitFor(() => {
      expect(screen.getByText("Servers Tab")).toBeInTheDocument();
      expect(screen.getByTestId("mcp-sidebar")).toBeInTheDocument();
      expect(screen.getByTestId("app-header")).toBeInTheDocument();
    });

    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it("routes a Convex-authenticated hosted guest to Home and shows first-run onboarding once startup is ready", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/home");
    expect(screen.queryByText("Servers Tab")).not.toBeInTheDocument();
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it.each(["/embed/host-compare", "/embed/score"])(
    "keeps a first-run hosted guest on the public embed %s",
    async (pathname) => {
      clearHostedOAuthPendingState();
      clearScenarioSession();
      mockUnseenOnboardingState();
      window.history.replaceState({}, "", pathname);
      mockHandleOAuthCallback.mockReset();
      mockConvexAuthState.isAuthenticated = true;
      mockWorkOsAuthState.user = null;
      mockHostedShellGateState.value = "ready";
      mockFreshGuestUser();

      render(<App />);

      expect(window.location.pathname).toBe(pathname);
      expect(screen.queryByTestId("home-tab")).not.toBeInTheDocument();
    },
  );

  it("leaves an IdP-initiated visitor on /login instead of auto-routing to Playground", async () => {
    // Same first-run-eligible guest as the test above, at the WorkOS Initiate
    // Login URL. `/login` is not a known tab segment, so the shell resolves it
    // to the `servers` fallback — a first-run-eligible route — and a hosted
    // guest session IS Convex-authenticated. Without the guard in
    // `shouldRouteToFirstRunOnboarding`, the onboarding redirect fires on the
    // commit that mounts LoginInitiationRoute and navigates the visitor to
    // Playground mid-sign-in, stranding the enterprise entry point the route
    // exists to fix.
    //
    // Asserts the App-level half only: `render(<App />)` mounts no Router, so
    // the shell renders its no-router body rather than the route element. That
    // `signIn()` is what actually runs there is covered by
    // `components/auth/__tests__/login-initiation-route.test.tsx`.
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/login");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("mcp-sidebar")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/login");
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it("leaves an owner opening a request email on the request instead of Home", async () => {
    // Same first-run-eligible guest, as a signed-out owner opening the
    // approve link from a request email in a fresh browser. Without the
    // guard, onboarding sends them to Home and the request is gone.
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState(
      {},
      "",
      "/access-requests/req_1?decision=approve",
    );
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("mcp-sidebar")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/access-requests/req_1");
    expect(window.location.search).toBe("?decision=approve");
    expect(
      screen.queryByRole("heading", { name: "Welcome to MCPJam" }),
    ).not.toBeInTheDocument();
  });

  it("shows first-run onboarding on Home from the default route", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/");
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  function renderFirstRunEligibleGuest() {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    return render(<App />);
  }

  it("skips first-run onboarding for the experiment's checklist arm", async () => {
    mockFirstRunDecision.value = "checklist";

    renderFirstRunEligibleGuest();

    await waitFor(() => {
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
      expect(
        JSON.parse(
          localStorage.getItem("mcp-first-run-server-choice-state") ?? "{}",
        ),
      ).toEqual({ status: "dismissed" });
    });
    expect(
      screen.queryByRole("heading", { name: "Welcome to MCPJam" }),
    ).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
  });

  it("holds first-run onboarding while the experiment's decision is pending", async () => {
    mockFirstRunDecision.value = "pending";

    renderFirstRunEligibleGuest();

    await screen.findByTestId("home-tab");
    expect(
      screen.queryByRole("heading", { name: "Welcome to MCPJam" }),
    ).not.toBeInTheDocument();
    expect(
      localStorage.getItem("mcp-first-run-server-choice-state"),
    ).toBeNull();
  });

  it("lets a user who already saw onboarding finish it in the checklist arm", async () => {
    mockFirstRunDecision.value = "onboarding";
    const view = renderFirstRunEligibleGuest();
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    await waitFor(() => {
      expect(
        JSON.parse(
          localStorage.getItem("mcp-first-run-server-choice-state") ?? "{}",
        ),
      ).toEqual(expect.objectContaining({ shownAt: expect.any(Number) }));
    });
    view.unmount();

    mockFirstRunDecision.value = "checklist";
    render(<App />);

    await screen.findByRole("heading", { name: "Connect to your MCP server" });
  });

  it("shows Welcome once and resumes at server choice after a refresh", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    mockUseAppState.mockReturnValue(appState);

    const view = render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    await waitFor(() => {
      expect(
        JSON.parse(
          localStorage.getItem("mcp-first-run-server-choice-state") ?? "{}",
        ),
      ).toEqual(
        expect.objectContaining({
          status: "started",
          shownAt: expect.any(Number),
        }),
      );
    });

    view.unmount();
    appState.projectServers = {
      savedServer: {
        name: "savedServer",
        connectionStatus: "connected",
        enabled: true,
        retryCount: 0,
        lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
        config: {
          transportType: "http",
          url: "https://saved.example/mcp",
        },
      },
    };
    render(<App />);

    await screen.findByRole("heading", {
      name: "Connect to your MCP server",
    });
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Connect to your MCP server" }),
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("heading", { name: "Welcome to MCPJam" }),
    ).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
  });

  it("restores the onboarding server and pending prompt after a refresh", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    localStorage.setItem(
      "mcp-first-run-server-choice-state",
      JSON.stringify({
        status: "completed",
        startedAt: Date.now() - 2_000,
        shownAt: Date.now() - 2_000,
        completedAt: Date.now() - 1_000,
        attemptedServerName: "Excalidraw (App)",
        playgroundPromptPending: true,
      }),
    );
    window.history.replaceState({}, "", "/playground");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockFreshGuestUser();
    const appState = createAppStateMock();
    appState.projectServers = {
      "Excalidraw (App)": {
        name: "Excalidraw (App)",
        connectionStatus: "disconnected",
        enabled: true,
        retryCount: 0,
        lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
        config: {
          transportType: "http",
          url: "https://mcp.excalidraw.com/mcp",
        },
      },
    };
    mockUseAppState.mockReturnValue(appState);

    const view = render(<App />);

    await waitFor(() => {
      expect(appState.setSelectedServer).toHaveBeenCalledWith(
        "Excalidraw (App)",
      );
      expect(appState.setSelectedMCPConfigs).toHaveBeenCalledWith([
        "Excalidraw (App)",
      ]);
      expect(appState.ensureServersReady).toHaveBeenCalledWith([
        "Excalidraw (App)",
      ]);
    });
    expect(mockPlaygroundTabProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        firstRunPrompt: "What can this server do?",
      }),
    );

    appState.setSelectedServer.mockClear();
    appState.setSelectedMCPConfigs.mockClear();
    appState.appState.selectedServer = "Another server";
    appState.appState.selectedMultipleServers = ["Another server"];
    view.rerender(<App />);

    await waitFor(() => {
      expect(mockPlaygroundTabProps).toHaveBeenCalled();
    });
    expect(appState.setSelectedServer).not.toHaveBeenCalled();
    expect(appState.setSelectedMCPConfigs).not.toHaveBeenCalled();
  });

  it("does not restore a consumed onboarding prompt or reconnect its server", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    localStorage.setItem(
      "mcp-first-run-server-choice-state",
      JSON.stringify({
        status: "completed",
        shownAt: Date.now() - 2_000,
        completedAt: Date.now() - 1_000,
        attemptedServerName: "Excalidraw (App)",
        playgroundPromptPending: false,
      }),
    );
    window.history.replaceState({}, "", "/playground");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockFreshGuestUser();
    const appState = createAppStateMock();
    appState.projectServers = {
      "Excalidraw (App)": {
        name: "Excalidraw (App)",
        connectionStatus: "disconnected",
        enabled: true,
        retryCount: 0,
        lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
        config: {
          transportType: "http",
          url: "https://mcp.excalidraw.com/mcp",
        },
      },
    };
    mockUseAppState.mockReturnValue(appState);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("playground-tab")).toBeInTheDocument();
    });
    expect(appState.ensureServersReady).not.toHaveBeenCalled();
    expect(appState.setSelectedServer).not.toHaveBeenCalled();
    expect(mockPlaygroundTabProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ firstRunPrompt: null }),
    );
  });

  it("restores the connected handoff until Open Playground is pressed", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    localStorage.setItem(
      "mcp-first-run-server-choice-state",
      JSON.stringify({
        status: "started",
        startedAt: Date.now() - 2_000,
        shownAt: Date.now() - 2_000,
        attemptedServerName: "Excalidraw (App)",
        connectedServerKind: "demo",
        connectedToolCount: 6,
      }),
    );
    window.history.replaceState({}, "", "/home");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockFreshGuestUser();
    const appState = createAppStateMock();
    mockUseAppState.mockReturnValue(appState);

    render(<App />);

    expect(
      await screen.findByRole("heading", {
        name: "Connected to Excalidraw (App)",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("6 tools ready to use.")).toBeInTheDocument();
  });

  it("keeps onboarding open when a saved server hydrates after Welcome", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    mockUseAppState.mockReturnValue(appState);

    const view = render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });

    appState.projectServers = {
      savedServer: {
        name: "savedServer",
        connectionStatus: "connected",
        enabled: true,
        retryCount: 0,
        lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
        config: {
          transportType: "http",
          url: "https://saved.example/mcp",
        },
      },
    };
    view.rerender(<App />);

    expect(
      screen.getByRole("heading", { name: "Welcome to MCPJam" }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
  });

  it("keeps the active onboarding step open through a readiness flicker", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    mockUseAppState.mockReturnValue(appState);

    const view = render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    expect(
      screen.getByRole("heading", { name: "Connect to your MCP server" }),
    ).toBeInTheDocument();

    window.history.replaceState({}, "", "/tools");
    view.rerender(<App />);

    expect(
      screen.getByRole("heading", { name: "Connect to your MCP server" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Welcome to MCPJam" }),
    ).not.toBeInTheDocument();
  });

  it("shows first-run onboarding from a project-scoped Home route", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/p/k5700000000000000000000000a/home");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser([{ _id: "k5700000000000000000000000a" }]);
    const appState = createAppStateMock();
    appState.activeProjectId = "k5700000000000000000000000a";
    appState.projects = {
      k5700000000000000000000000a: {
        id: "k5700000000000000000000000a",
        sharedProjectId: "k5700000000000000000000000a",
      },
    };
    mockUseAppState.mockReturnValue(appState);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe(
      "/p/k5700000000000000000000000a/home",
    );
  });

  it("shows first-run onboarding over a project-scoped Servers route", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState(
      {},
      "",
      "/p/k5700000000000000000000000a/servers",
    );
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser([{ _id: "k5700000000000000000000000a" }]);
    const appState = createAppStateMock();
    appState.activeProjectId = "k5700000000000000000000000a";
    appState.projects = {
      k5700000000000000000000000a: {
        id: "k5700000000000000000000000a",
        sharedProjectId: "k5700000000000000000000000a",
      },
    };
    mockUseAppState.mockReturnValue(appState);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Servers Tab")).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe(
      "/p/k5700000000000000000000000a/servers",
    );
  });

  it("does not cover an inaccessible project route with onboarding", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState(
      {},
      "",
      "/p/k57missing000000000000000001/servers",
    );
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockUseQuery.mockImplementation((ref: string) =>
      ref === "users:getCurrentUser"
        ? {
            ...existingConvexUser,
            _id: "guest-1",
            externalId: "guest-1",
            email: "guest@example.com",
            isAnonymous: true,
            hasSeenOnboarding: false,
          }
        : ref === "projects:getMyProjects"
        ? []
        : undefined,
    );

    render(<App />);

    await screen.findByTestId("app-shell");
    expect(
      screen.queryByRole("heading", { name: "Welcome to MCPJam" }),
    ).not.toBeInTheDocument();
    expect(window.location.pathname).toBe(
      "/p/k57missing000000000000000001/servers",
    );
  });

  it("does not cover a legacy project query while its project resolves", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState(
      {},
      "",
      "/servers?project=k57missing000000000000000001",
    );
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockUseQuery.mockImplementation((ref: string) =>
      ref === "users:getCurrentUser"
        ? {
            ...existingConvexUser,
            _id: "guest-1",
            externalId: "guest-1",
            email: "guest@example.com",
            isAnonymous: true,
            hasSeenOnboarding: false,
          }
        : ref === "projects:getMyProjects"
        ? []
        : undefined,
    );

    render(<App />);

    await screen.findByTestId("app-shell");
    expect(
      screen.queryByRole("heading", { name: "Welcome to MCPJam" }),
    ).not.toBeInTheDocument();
  });

  it("routes a fresh Playground visitor through the explicit server-choice flow", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/playground");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/home");
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it("keeps a first-run guest in onboarding while their server connects", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    mockUseAppState.mockReturnValue(appState);

    const view = render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.change(screen.getByLabelText("Server URL"), {
      target: { value: "https://mcp.example.com/mcp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Connecting to Example" }),
      ).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/home");
    expect(appState.handleConnect).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Example",
        type: "http",
        url: "https://mcp.example.com/mcp",
        useOAuth: true,
        authMethod: "auto",
      }),
      expect.objectContaining({
        suppressErrorToast: true,
        suppressSuccessToast: true,
        requestOAuthAuthorization: expect.any(Function),
      }),
    );
    expect(mockTrack).toHaveBeenCalledWith(
      "first_run_onboarding_server_selected",
      {
        location: "first_run_onboarding",
        server_kind: "personal",
        transport: "http",
        authentication: "auto",
      },
    );
    expect(mockTrack).toHaveBeenCalledWith(
      "first_run_onboarding_connection_started",
      {
        location: "first_run_onboarding",
        server_kind: "personal",
        transport: "http",
        authentication: "auto",
      },
    );
    expect(
      JSON.parse(
        localStorage.getItem("mcp-first-run-server-choice-state") ?? "{}",
      ),
    ).toEqual(expect.objectContaining({ status: "started" }));

    appState.appState.servers = {
      Example: {
        name: "Example",
        config: { transportType: "http", url: "https://mcp.example.com/mcp" },
        connectionStatus: "failed",
        lastError: "Connection refused",
      },
    };
    view.rerender(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Set up your server" }),
      ).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Failed to connect to MCP server",
      );
    });
    expect(mockTrack).toHaveBeenCalledWith(
      "first_run_onboarding_connection_failed",
      {
        location: "first_run_onboarding",
        server_kind: "personal",
        transport: "http",
        authentication: "auto",
        failure_stage: "handshake",
      },
    );
    const firstRunPayloads = mockTrack.mock.calls
      .filter(([event]) => String(event).startsWith("first_run_onboarding_"))
      .map(([, props]) => props);
    expect(JSON.stringify(firstRunPayloads)).not.toContain(
      "Connection refused",
    );
    expect(JSON.stringify(firstRunPayloads)).not.toContain(
      "https://mcp.example.com/mcp",
    );
  });

  it("asks for OAuth authorization inside onboarding and resumes on approval", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    let authorizationResult: Promise<boolean> | undefined;
    appState.handleConnect.mockImplementation(
      (_formData: unknown, options: Record<string, unknown>) => {
        const requestOAuthAuthorization = options.requestOAuthAuthorization as (
          serverName: string,
        ) => Promise<boolean>;
        authorizationResult = requestOAuthAuthorization("Multiaccount");
      },
    );
    mockUseAppState.mockReturnValue(appState);

    render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.change(screen.getByLabelText("Server URL"), {
      target: { value: "https://multiaccount.example/mcp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await screen.findByRole("heading", {
      name: "Connecting to Multiaccount",
    });
    expect(
      screen.getByRole("button", { name: "Authorize" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Authorize" }));

    await expect(authorizationResult).resolves.toEqual(
      expect.objectContaining({ authMethod: "auto" }),
    );
    expect(
      screen.getByRole("heading", { name: "Connecting to Multiaccount" }),
    ).toBeInTheDocument();
  });

  it("retries Auto after editing server details from an authorization challenge", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    let authorizationResult: Promise<boolean> | undefined;
    appState.handleConnect.mockImplementationOnce(
      (_formData: unknown, options: Record<string, unknown>) => {
        const requestOAuthAuthorization = options.requestOAuthAuthorization as (
          serverName: string,
        ) => Promise<boolean>;
        authorizationResult = requestOAuthAuthorization("Multiaccount");
      },
    );
    mockUseAppState.mockReturnValue(appState);

    render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.change(screen.getByLabelText("Server URL"), {
      target: { value: "https://multiaccount.example/mcp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await screen.findByRole("button", { name: "Edit server details" });
    fireEvent.click(
      screen.getByRole("button", { name: "Edit server details" }),
    );
    await expect(authorizationResult).resolves.toBe(false);
    await screen.findByRole("heading", { name: "Set up your server" });
    expect(
      screen.getByRole("combobox", { name: "Authentication" }),
    ).toHaveTextContent("Auto");

    fireEvent.click(screen.getByRole("button", { name: "Connect server" }));
    await waitFor(() =>
      expect(appState.handleConnect).toHaveBeenCalledTimes(2),
    );
    expect(appState.handleConnect.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        name: "Multiaccount",
        url: "https://multiaccount.example/mcp",
        authMethod: "auto",
        useOAuth: true,
      }),
    );
  });

  it("replaces a pending OAuth challenge with a persisted bearer-token retry", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    let authorizationResult: Promise<boolean> | undefined;
    appState.handleConnect.mockImplementationOnce(
      (_formData: unknown, options: Record<string, unknown>) => {
        const requestOAuthAuthorization = options.requestOAuthAuthorization as (
          serverName: string,
        ) => Promise<boolean>;
        authorizationResult = requestOAuthAuthorization("Secure");
      },
    );
    mockUseAppState.mockReturnValue(appState);

    render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.change(screen.getByLabelText("Server URL"), {
      target: { value: "https://secure.example/mcp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await screen.findByRole("heading", { name: "Connecting to Secure" });
    await userEvent.click(screen.getByRole("combobox"));
    await userEvent.click(screen.getByRole("option", { name: "Bearer Token" }));
    fireEvent.change(screen.getByPlaceholderText("Enter your bearer token"), {
      target: { value: "secret-token" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Authorize" }));

    await expect(authorizationResult).resolves.toBe(false);
    await waitFor(() =>
      expect(appState.handleConnect).toHaveBeenCalledTimes(2),
    );
    expect(appState.handleConnect.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        name: "Secure",
        type: "http",
        url: "https://secure.example/mcp",
        authMethod: "bearer",
        useOAuth: false,
        headers: { Authorization: "Bearer secret-token" },
        secretPatch: {
          headers: { Authorization: "Bearer secret-token" },
        },
      }),
    );
  });

  it("clears only the saved bearer header when onboarding switches to no authentication", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    appState.handleConnect.mockImplementationOnce(
      (_formData: unknown, options: Record<string, unknown>) => {
        const requestOAuthAuthorization = options.requestOAuthAuthorization as (
          serverName: string,
        ) => Promise<boolean>;
        void requestOAuthAuthorization("Secure");
      },
    );
    mockUseAppState.mockReturnValue(appState);
    mockServersById.set("server-secure", "Secure");
    mockFetchServerSecrets.mockResolvedValue({
      env: null,
      headers: {
        Authorization: "Bearer old-token",
        "X-API-Key": "other-secret",
      },
    });

    render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.change(screen.getByLabelText("Server URL"), {
      target: { value: "https://secure.example/mcp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await screen.findByRole("heading", { name: "Connecting to Secure" });
    appState.projectServers.Secure = {
      name: "Secure",
      config: { url: "https://secure.example/mcp" },
      hasBearerToken: true,
      hasHeaders: true,
    } as (typeof appState.projectServers)[string];
    await userEvent.click(screen.getByRole("combobox"));
    await userEvent.click(
      screen.getByRole("option", { name: "No Authentication" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Authorize" }));

    await waitFor(() =>
      expect(appState.handleConnect).toHaveBeenCalledTimes(2),
    );
    expect(appState.handleConnect.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        authMethod: "none",
        headers: { "X-API-Key": "other-secret" },
        secretPatch: { headers: { "X-API-Key": "other-secret" } },
      }),
    );
    expect(mockFetchServerSecrets).toHaveBeenCalledWith({
      projectId: "project-1",
      serverId: "server-secure",
    });
  });

  it("preserves quoted arguments in a first-run stdio command", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    mockUseAppState.mockReturnValue(appState);

    render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.change(screen.getByLabelText("Server URL"), {
      target: { value: 'node server.js --config "My Files/config.json" ""' },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => {
      expect(appState.handleConnect).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "stdio",
          command: "node",
          args: ["server.js", "--config", "My Files/config.json", ""],
        }),
        expect.objectContaining({
          suppressErrorToast: true,
          suppressSuccessToast: true,
          requestOAuthAuthorization: expect.any(Function),
        }),
      );
    });
    expect(mockTrack).toHaveBeenCalledWith(
      "first_run_onboarding_connection_started",
      {
        location: "first_run_onboarding",
        server_kind: "personal",
        transport: "stdio",
        authentication: "auto",
      },
    );
  });

  it("keeps the Excalidraw demo in onboarding while it connects", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    mockListTools.mockResolvedValueOnce({
      tools: Array.from({ length: 6 }, (_, index) => ({
        name: `tool-${index + 1}`,
      })),
    });
    const appState = createAppStateMock();
    mockUseAppState.mockReturnValue(appState);

    const view = render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.click(
      screen.getByRole("button", { name: /Try the Excalidraw demo/ }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", {
          name: "Connecting to Excalidraw (App)",
        }),
      ).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/home");
    expect(appState.handleConnect).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Excalidraw (App)",
        type: "http",
        url: "https://mcp.excalidraw.com/mcp",
      }),
      expect.objectContaining({
        suppressErrorToast: true,
        suppressSuccessToast: true,
        requestOAuthAuthorization: expect.any(Function),
      }),
    );

    appState.appState.servers = {
      "Excalidraw (App)": {
        name: "Excalidraw (App)",
        config: {
          transportType: "http",
          url: "https://mcp.excalidraw.com/mcp",
        },
        connectionStatus: "connected",
      },
    };
    view.rerender(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", {
          name: "Connected to Excalidraw (App)",
        }),
      ).toBeInTheDocument();
    });
    expect(mockListTools).toHaveBeenCalledWith({
      serverId: "Excalidraw (App)",
      refresh: true,
    });
    expect(screen.getByText("6 tools ready to use.")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/home");
    expect(
      JSON.parse(
        localStorage.getItem("mcp-first-run-server-choice-state") ?? "{}",
      ),
    ).toEqual(
      expect.objectContaining({
        status: "started",
        connectedServerKind: "demo",
        connectedToolCount: 6,
      }),
    );
    expect(mockTrack).toHaveBeenCalledWith(
      "first_run_onboarding_connection_succeeded",
      {
        location: "first_run_onboarding",
        server_kind: "demo",
        transport: "http",
        authentication: "none",
        success_stage: "tools_loaded",
        tool_count: 6,
      },
    );

    fireEvent.click(screen.getByRole("button", { name: "Open Playground" }));

    await waitFor(() => {
      expect(screen.getByTestId("playground-tab")).toBeInTheDocument();
    });
    expect(window.location.pathname).toBe("/playground");
    expect(mockPlaygroundTabProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        firstRunPrompt: "What can this server do?",
      }),
    );
    expect(
      screen.getByRole("heading", {
        name: "Connected to Excalidraw (App)",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Opening Playground…" }),
    ).toBeDisabled();

    const playgroundProps = mockPlaygroundTabProps.mock.calls.at(-1)?.[0] as
      | { onReady?: () => void; onFirstRunPromptConsumed?: () => void }
      | undefined;
    playgroundProps?.onReady?.();

    await waitFor(() => {
      expect(
        screen.queryByRole("heading", {
          name: "Connected to Excalidraw (App)",
        }),
      ).not.toBeInTheDocument();
    });
    expect(
      JSON.parse(
        localStorage.getItem("mcp-first-run-server-choice-state") ?? "{}",
      ),
    ).toEqual(
      expect.objectContaining({
        status: "completed",
        playgroundPromptPending: true,
      }),
    );
    expect(mockTrack).toHaveBeenCalledWith(
      "first_run_onboarding_playground_opened",
      {
        location: "first_run_onboarding",
        server_kind: "demo",
        transport: "http",
        authentication: "none",
        tool_count: 6,
      },
    );
    expect(mockMCPSidebar).toHaveBeenLastCalledWith(
      expect.objectContaining({ announcementsEnabled: false }),
    );

    act(() => playgroundProps?.onFirstRunPromptConsumed?.());
    expect(mockMCPSidebar).toHaveBeenLastCalledWith(
      expect.objectContaining({ announcementsEnabled: false }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Finish onboarding" }));

    expect(mockMCPSidebar).toHaveBeenLastCalledWith(
      expect.objectContaining({ announcementsEnabled: true }),
    );
  });

  it("uses the same real tool-count success handoff for a personal server", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    mockListTools.mockResolvedValueOnce({
      tools: [{ name: "draw" }, { name: "export" }],
    });
    const appState = createAppStateMock();
    mockUseAppState.mockReturnValue(appState);

    const view = render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.change(screen.getByLabelText("Server URL"), {
      target: { value: "https://personal.example/mcp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await screen.findByRole("heading", {
      name: "Connecting to Personal",
    });
    appState.appState.servers = {
      Personal: {
        name: "Personal",
        config: {
          transportType: "http",
          url: "https://personal.example/mcp",
        },
        connectionStatus: "connected",
      },
    };
    view.rerender(<App />);

    await screen.findByRole("heading", {
      name: "Connected to Personal",
    });
    expect(mockListTools).toHaveBeenCalledWith({
      serverId: "Personal",
      refresh: true,
    });
    expect(screen.getByText("2 tools ready to use.")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/home");
  });

  it("keeps a successful connection when initial tool discovery fails", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    mockListTools.mockRejectedValueOnce(new Error("Tool listing timed out"));
    const appState = createAppStateMock();
    mockUseAppState.mockReturnValue(appState);

    const view = render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.change(screen.getByLabelText("Server URL"), {
      target: { value: "https://personal.example/mcp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    appState.appState.servers = {
      Personal: {
        name: "Personal",
        config: {
          transportType: "http",
          url: "https://personal.example/mcp",
        },
        connectionStatus: "connected",
      },
    };
    view.rerender(<App />);

    await screen.findByRole("heading", { name: "Connected to Personal" });
    expect(
      screen.getByText("Connected. Tools can finish loading in Playground."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Set up your server" }),
    ).not.toBeInTheDocument();
    expect(
      JSON.parse(
        localStorage.getItem("mcp-first-run-server-choice-state") ?? "{}",
      ),
    ).toEqual(
      expect.objectContaining({
        status: "started",
        connectedServerKind: "personal",
        connectedToolCount: null,
      }),
    );
    expect(mockTrack).toHaveBeenCalledWith(
      "first_run_onboarding_connection_succeeded",
      {
        location: "first_run_onboarding",
        server_kind: "personal",
        transport: "http",
        authentication: "auto",
        success_stage: "handshake_only",
      },
    );
  });

  it("cancels first-run connection progress without completing onboarding", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    mockUseAppState.mockReturnValue(appState);

    render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.click(
      screen.getByRole("button", { name: /Try the Excalidraw demo/ }),
    );
    await screen.findByRole("heading", {
      name: "Connecting to Excalidraw (App)",
    });

    window.history.replaceState({}, "", "/oauth/callback?code=oauth-code");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(window.location.pathname).toBe("/home");
    expect(appState.handleRuntimeDisconnect).toHaveBeenCalledWith(
      "Excalidraw (App)",
    );
    expect(mockTrack).toHaveBeenCalledWith(
      "first_run_onboarding_connection_cancelled",
      {
        location: "first_run_onboarding",
        server_kind: "demo",
        transport: "http",
        authentication: "none",
        cancel_stage: "connecting",
      },
    );
    expect(appState.clearPendingDashboardOAuth).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("heading", { name: "Connect to your MCP server" }),
    ).toBeInTheDocument();
    expect(
      JSON.parse(
        localStorage.getItem("mcp-first-run-server-choice-state") ?? "{}",
      ),
    ).toEqual(expect.objectContaining({ status: "started" }));
  });

  it("ignores an OAuth challenge published after its first-run attempt was canceled", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    let requestAuthorization:
      | ((serverName: string) => Promise<boolean>)
      | undefined;
    appState.handleConnect.mockImplementation(
      (_formData: unknown, options: Record<string, unknown>) => {
        requestAuthorization = options.requestOAuthAuthorization as (
          serverName: string,
        ) => Promise<boolean>;
      },
    );
    mockUseAppState.mockReturnValue(appState);

    render(<App />);
    await screen.findByRole("heading", { name: "Welcome to MCPJam" });
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.click(
      screen.getByRole("button", { name: /Try the Excalidraw demo/ }),
    );
    await screen.findByRole("heading", {
      name: "Connecting to Excalidraw (App)",
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await expect(requestAuthorization?.("Excalidraw (App)")).resolves.toBe(
      false,
    );
    expect(
      screen.getByRole("heading", { name: "Connect to your MCP server" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", {
        name: "Connecting to Excalidraw (App)",
      }),
    ).not.toBeInTheDocument();
  });

  it("waits for project provisioning before starting the first-run handshake", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    appState.projects.ws_local = { id: "ws_local" };
    appState.isConnectionPreflightPending = true;
    mockUseAppState.mockReturnValue(appState);

    const view = render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.click(
      screen.getByRole("button", { name: /Try the Excalidraw demo/ }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", {
          name: "Preparing your MCPJam workspace",
        }),
      ).toBeInTheDocument();
    });
    expect(appState.handleConnect).not.toHaveBeenCalled();

    appState.projects.ws_local = {
      id: "ws_local",
      sharedProjectId: "project-1",
    };
    appState.isConnectionPreflightPending = false;
    view.rerender(<App />);

    await waitFor(() => {
      expect(appState.handleConnect).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Excalidraw (App)",
          url: "https://mcp.excalidraw.com/mcp",
        }),
        expect.objectContaining({
          suppressErrorToast: true,
          suppressSuccessToast: true,
          requestOAuthAuthorization: expect.any(Function),
        }),
      );
      expect(
        screen.getByRole("heading", {
          name: "Connecting to Excalidraw (App)",
        }),
      ).toBeInTheDocument();
    });
  });

  it("waits for client configuration sync before starting the first-run handshake", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    appState.isConnectionPreflightPending = true;
    mockUseAppState.mockReturnValue(appState);

    const view = render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.click(
      screen.getByRole("button", { name: /Try the Excalidraw demo/ }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", {
          name: "Preparing your MCPJam workspace",
        }),
      ).toBeInTheDocument();
    });
    expect(appState.handleConnect).not.toHaveBeenCalled();

    appState.isConnectionPreflightPending = false;
    view.rerender(<App />);

    await waitFor(() => {
      expect(appState.handleConnect).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Excalidraw (App)" }),
        expect.objectContaining({
          suppressErrorToast: true,
          suppressSuccessToast: true,
          requestOAuthAuthorization: expect.any(Function),
        }),
      );
    });
  });

  it("holds announcements while the first-run user's record hydrates", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/tools");
    vi.mocked(hasStoredThemePreference).mockReturnValue(false);
    mockDbUserState.isCurrentUserLoading = true;

    const view = render(<App />);

    expect(screen.getByTestId("hosted-oauth-loading")).toBeInTheDocument();
    expect(mockMCPSidebar).not.toHaveBeenCalled();
    expect(sonnerToast.custom).not.toHaveBeenCalled();
    expect(localStorage.getItem("darkDefaultNudgeSeen")).toBeNull();

    mockDbUserState.isCurrentUserLoading = false;
    mockFreshGuestUser();
    view.rerender(<App />);

    expect(mockMCPSidebar).toHaveBeenLastCalledWith(
      expect.objectContaining({ announcementsEnabled: true }),
    );
    expect(sonnerToast.custom).toHaveBeenCalledTimes(1);
  });

  it("dismisses first-run onboarding when a guest skips it", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    vi.mocked(hasStoredThemePreference).mockReturnValue(false);

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    expect(mockMCPSidebar).toHaveBeenLastCalledWith(
      expect.objectContaining({ announcementsEnabled: false }),
    );
    expect(sonnerToast.custom).not.toHaveBeenCalled();
    expect(localStorage.getItem("darkDefaultNudgeSeen")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Get started" }));
    fireEvent.click(screen.getByRole("button", { name: "Set up later" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(mockMCPSidebar).toHaveBeenLastCalledWith(
      expect.objectContaining({ announcementsEnabled: true }),
    );
    expect(sonnerToast.custom).toHaveBeenCalledTimes(1);

    expect(window.location.pathname).toBe("/");
    expect(
      JSON.parse(
        localStorage.getItem("mcp-first-run-server-choice-state") ?? "{}",
      ),
    ).toEqual({ status: "dismissed" });
    expect(mockTrack).toHaveBeenCalledWith(
      "first_run_onboarding_setup_later_clicked",
      {
        location: "first_run_onboarding",
        screen: "server_choice",
      },
    );
  });

  it("does not let the legacy remote seen flag hide server choice", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockSeenGuestUser();

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/home");
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it("shows onboarding when the only saved server is the incomplete first-run Excalidraw row", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      projectServers: {
        "Excalidraw (App)": {
          name: "Excalidraw (App)",
          connectionStatus: "disconnected",
          enabled: true,
          retryCount: 0,
          lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
          config: {
            transportType: "http",
            url: "https://mcp.excalidraw.com/mcp",
          },
        },
      },
    }));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/home");
  });

  it("repairs a stale started record when its server is already connected", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    localStorage.setItem(
      "mcp-first-run-server-choice-state",
      JSON.stringify({
        status: "started",
        startedAt: Date.now() - 1_000,
        shownAt: Date.now() - 1_000,
        attemptedServerName: "Excalidraw (App)",
      }),
    );
    window.history.replaceState({}, "", "/playground");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      projectServers: {
        "Excalidraw (App)": {
          name: "Excalidraw (App)",
          connectionStatus: "connected",
          enabled: true,
          retryCount: 0,
          lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
          config: {
            transportType: "http",
            url: "https://mcp.excalidraw.com/mcp",
          },
        },
      },
    }));

    render(<App />);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(
        JSON.parse(
          localStorage.getItem("mcp-first-run-server-choice-state") ?? "{}",
        ),
      ).toEqual(expect.objectContaining({ status: "completed" }));
    });
    expect(screen.getByTestId("home-tab")).toBeInTheDocument();
  });

  it("does not let a stale started record pause auto-connect when onboarding cannot open", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    localStorage.setItem(
      "mcp-first-run-server-choice-state",
      JSON.stringify({
        status: "started",
        startedAt: Date.now() - 1_000,
        shownAt: Date.now() - 1_000,
        attemptedServerName: "Personal server",
      }),
    );
    window.history.replaceState({}, "", "/servers");
    // An existing WorkOS account is never eligible for first-run onboarding.
    mockWorkOsAuthState.user = { id: "user-1" };

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Servers Tab")).toBeInTheDocument();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockActiveHostServerReconcilerProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ suspendAutoConnect: false }),
    );
  });

  it("restores the connected handoff after a first-run OAuth callback", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    localStorage.setItem(
      "mcp-first-run-server-choice-state",
      JSON.stringify({
        status: "started",
        startedAt: Date.now() - 1_000,
        shownAt: Date.now() - 1_000,
        attemptedServerName: "OAuth server",
      }),
    );
    window.history.replaceState({}, "", "/home");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const server = {
      name: "OAuth server",
      connectionStatus: "connected" as const,
      enabled: true,
      retryCount: 0,
      lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
      config: {
        transportType: "http" as const,
        url: "https://oauth.example/mcp",
      },
    };
    const appState = createAppStateMock();
    appState.appState.servers = { "OAuth server": server };
    appState.projectServers = { "OAuth server": server };
    appState.pendingDashboardOAuth = {
      serverName: "OAuth server",
      serverUrl: "https://oauth.example/mcp",
      startedAt: Date.now() - 1_000,
    };
    appState.connectServerWithResult.mockResolvedValueOnce({
      status: "reauth",
      error: "OAuth access was denied",
    });
    mockUseAppState.mockReturnValue(appState);
    mockListTools.mockResolvedValueOnce({ tools: [{ name: "search" }] });

    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Connected to OAuth server" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 tool ready to use.")).toBeInTheDocument();
    expect(mockMCPSidebar).toHaveBeenLastCalledWith(
      expect.objectContaining({ announcementsEnabled: false }),
    );
    expect(sonnerToast.custom).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Open Playground" }),
    ).toBeInTheDocument();
    expect(
      JSON.parse(
        localStorage.getItem("mcp-first-run-server-choice-state") ?? "{}",
      ),
    ).toEqual(
      expect.objectContaining({
        status: "started",
        connectedServerKind: "personal",
        connectedToolCount: 1,
      }),
    );
  });

  it("restores the authorization modal after a denied first-run OAuth callback", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    localStorage.setItem(
      "mcp-first-run-server-choice-state",
      JSON.stringify({
        status: "started",
        startedAt: Date.now() - 1_000,
        shownAt: Date.now() - 1_000,
        attemptedServerName: "OAuth server",
      }),
    );
    window.history.replaceState({}, "", "/home");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const server = {
      name: "OAuth server",
      connectionStatus: "failed" as const,
      enabled: true,
      retryCount: 0,
      lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
      lastError: "OAuth access was denied",
      config: {
        transportType: "http" as const,
        url: "https://oauth.example/mcp",
      },
    };
    const appState = createAppStateMock();
    appState.appState.servers = { "OAuth server": server };
    appState.projectServers = { "OAuth server": server };
    appState.pendingDashboardOAuth = {
      serverName: "OAuth server",
      serverUrl: "https://oauth.example/mcp",
      startedAt: Date.now() - 1_000,
    };
    mockUseAppState.mockReturnValue(appState);

    const { rerender } = render(<App />);

    await screen.findByRole("heading", {
      name: "Connecting to OAuth server",
    });
    expect(appState.connectServerWithResult).not.toHaveBeenCalled();

    // useAppState releases the callback marker only after the failed row has
    // remained stable through its short post-redirect settle window.
    appState.pendingDashboardOAuth = null;
    rerender(<App />);

    expect(
      await screen.findByRole("heading", {
        name: "Connecting to OAuth server",
      }),
    ).toBeInTheDocument();
    expect(sonnerToast.error).not.toHaveBeenCalled();
    expect(sonnerToast.success).not.toHaveBeenCalled();
    expect(
      screen.getByText("Your server needs authorization to connect."),
    ).toBeInTheDocument();
    expect(screen.getByText("Authentication")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Edit server details" }),
    ).toBeInTheDocument();
    expect(appState.connectServerWithResult).not.toHaveBeenCalled();

    // This screen is remounted after the OAuth round trip, so its local URL
    // fields are empty. A bearer retry must recover the saved endpoint and
    // must not inherit OAuth-return classification after the new attempt.
    await userEvent.click(screen.getByRole("combobox"));
    await userEvent.click(screen.getByRole("option", { name: "Bearer Token" }));
    fireEvent.change(screen.getByPlaceholderText("Enter your bearer token"), {
      target: { value: "replacement-token" },
    });
    expect(appState.clearAutoOAuthEscalation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Authorize" }));

    await waitFor(() => expect(appState.handleConnect).toHaveBeenCalledOnce());
    // Authorize clears any Auto marker this page left pending, or the retry
    // would fail with "still returns 401 after OAuth". (A marker from before
    // the redirect is already unreachable: it is keyed by the old page's
    // local project id.)
    expect(appState.clearAutoOAuthEscalation).toHaveBeenCalledWith(
      "OAuth server",
    );
    expect(appState.handleConnect).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "OAuth server",
        type: "http",
        url: "https://oauth.example/mcp",
        authMethod: "bearer",
        useOAuth: false,
      }),
      expect.any(Object),
    );
    expect(
      await screen.findByRole("heading", {
        name: "Connecting to OAuth server",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Your server needs authorization to connect."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Set up your server" }),
    ).not.toBeInTheDocument();
  });

  it("returns an abandoned first-run OAuth attempt to server choice", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    const startedAt = Date.now() - 1_000;
    localStorage.setItem(
      "mcp-first-run-server-choice-state",
      JSON.stringify({
        status: "started",
        startedAt,
        shownAt: startedAt,
        attemptedServerName: "OAuth server",
      }),
    );
    window.history.replaceState({}, "", "/home");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const appState = createAppStateMock();
    const connectingServer = {
      name: "OAuth server",
      connectionStatus: "connecting" as const,
      enabled: true,
      retryCount: 0,
      lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
      config: {
        transportType: "http" as const,
        url: "https://oauth.example/mcp",
      },
    };
    appState.appState.servers = { "OAuth server": connectingServer };
    appState.projectServers = { "OAuth server": connectingServer };
    appState.pendingDashboardOAuth = {
      serverName: "OAuth server",
      serverUrl: "https://oauth.example/mcp",
      startedAt,
    };
    mockUseAppState.mockReturnValue(appState);

    const { rerender } = render(<App />);
    await screen.findByRole("heading", { name: "Connecting to OAuth server" });

    const cancelledServer = {
      ...connectingServer,
      connectionStatus: "failed" as const,
      lastError: "Authorization was cancelled. Try again.",
    };
    appState.appState.servers = { "OAuth server": cancelledServer };
    appState.projectServers = { "OAuth server": cancelledServer };
    appState.pendingDashboardOAuth = null;
    rerender(<App />);

    expect(
      await screen.findByRole("heading", {
        name: "Connect to your MCP server",
      }),
    ).toBeInTheDocument();
    expect(appState.clearPendingDashboardOAuth).toHaveBeenCalled();
    expect(appState.clearAutoOAuthEscalation).toHaveBeenCalledWith(
      "OAuth server",
    );
    expect(
      screen.queryByRole("heading", { name: "Connecting to OAuth server" }),
    ).not.toBeInTheDocument();
  });

  it("lets the callback owner publish OAuth success without starting a duplicate reconnect", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    const startedAt = Date.now() - 1_000;
    localStorage.setItem(
      "mcp-first-run-server-choice-state",
      JSON.stringify({
        status: "started",
        startedAt,
        shownAt: startedAt,
        attemptedServerName: "OAuth server",
      }),
    );
    window.history.replaceState({}, "", "/home");
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    const server = {
      name: "OAuth server",
      connectionStatus: "disconnected" as const,
      enabled: true,
      retryCount: 0,
      lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
      config: {
        transportType: "http" as const,
        url: "https://oauth.example/mcp",
      },
    };
    const appState = createAppStateMock();
    appState.appState.servers = { "OAuth server": server };
    appState.projectServers = { "OAuth server": server };
    appState.pendingDashboardOAuth = {
      serverName: "OAuth server",
      serverUrl: "https://oauth.example/mcp",
      startedAt,
    };
    mockUseAppState.mockReturnValue(appState);
    mockListTools.mockResolvedValueOnce({ tools: [{ name: "search" }] });

    const { rerender } = render(<App />);

    await screen.findByRole("heading", {
      name: "Connecting to OAuth server",
    });
    expect(appState.connectServerWithResult).not.toHaveBeenCalled();

    const connectedServer = {
      ...server,
      connectionStatus: "connected" as const,
    };
    appState.appState.servers = { "OAuth server": connectedServer };
    appState.projectServers = { "OAuth server": connectedServer };
    appState.pendingDashboardOAuth = null;
    rerender(<App />);

    expect(
      await screen.findByRole("heading", {
        name: "Connected to OAuth server",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 tool ready to use.")).toBeInTheDocument();
    expect(appState.connectServerWithResult).not.toHaveBeenCalled();
    expect(appState.reconnectServerWithResult).not.toHaveBeenCalled();
    expect(sonnerToast.success).not.toHaveBeenCalled();
  });

  it.each(["connected", "reauth", "superseded"] as const)(
    "reconnects once when OAuth callback recovery releases with %s outcome",
    async (reconnectStatus) => {
      clearHostedOAuthPendingState();
      clearScenarioSession();
      const startedAt = Date.now() - 1_000;
      localStorage.setItem(
        "mcp-first-run-server-choice-state",
        JSON.stringify({
          status: "started",
          startedAt,
          shownAt: startedAt,
          attemptedServerName: "OAuth server",
        }),
      );
      window.history.replaceState({}, "", "/home");
      mockConvexAuthState.isAuthenticated = true;
      mockWorkOsAuthState.user = null;
      mockHostedShellGateState.value = "ready";
      mockFreshGuestUser();
      const server = {
        name: "OAuth server",
        connectionStatus: "disconnected" as const,
        enabled: true,
        retryCount: 0,
        lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
        config: {
          transportType: "http" as const,
          url: "https://oauth.example/mcp",
        },
      };
      const appState = createAppStateMock();
      let resolveReconnect: (result: {
        status: typeof reconnectStatus;
        error?: string;
      }) => void = () => {};
      appState.reconnectServerWithResult.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveReconnect = resolve;
          }),
      );
      appState.appState.servers = { "OAuth server": server };
      appState.projectServers = { "OAuth server": server };
      appState.pendingDashboardOAuth = {
        serverName: "OAuth server",
        serverUrl: "https://oauth.example/mcp",
        startedAt,
      };
      mockUseAppState.mockReturnValue(appState);

      const { rerender } = render(<App />);
      await screen.findByRole("heading", {
        name: "Connecting to OAuth server",
      });
      expect(appState.reconnectServerWithResult).not.toHaveBeenCalled();

      appState.pendingDashboardOAuth = null;
      rerender(<App />);

      await waitFor(() =>
        expect(appState.reconnectServerWithResult).toHaveBeenCalledOnce(),
      );
      expect(appState.reconnectServerWithResult).toHaveBeenCalledWith(
        "OAuth server",
        {
          forceOAuthFlow: false,
          allowInteractiveOAuthFlow: false,
          suppressErrors: true,
          suppressSuccessToast: true,
        },
      );

      rerender(<App />);
      expect(appState.reconnectServerWithResult).toHaveBeenCalledOnce();
      await act(async () => {
        resolveReconnect({
          status: reconnectStatus,
          error:
            reconnectStatus === "reauth" ? "Authorization required" : undefined,
        });
      });
      if (reconnectStatus === "reauth") {
        await screen.findByText("Your server needs authorization to connect.");
      }
      if (reconnectStatus === "superseded") {
        // A newer connect owns the outcome: keep waiting, no false error.
        expect(
          screen.queryByText("Your server needs authorization to connect."),
        ).not.toBeInTheDocument();
        expect(
          screen.getByRole("heading", { name: "Connecting to OAuth server" }),
        ).toBeInTheDocument();
      }
    },
  );

  it("does not auto-route to Playground when any saved server already exists", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockFreshGuestUser();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      projectServers: {
        savedServer: {
          name: "savedServer",
          connectionStatus: "disconnected",
          enabled: true,
          retryCount: 0,
          lastConnectionTime: new Date("2026-01-01T00:00:00.000Z"),
          config: {
            transportType: "http",
            url: "https://example.com/mcp",
          },
        },
      },
    }));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Servers Tab")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/servers");
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it("does not auto-route to Playground while the guest project is still provisioning", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockHostedShellGateState.value = "ready";
    mockFreshGuestUser();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeProjectId: "none",
    }));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Servers Tab")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/servers");
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it("does not auto-route to Playground before hosted guest Convex auth is ready", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockHostedShellGateState.value = "ready";
    mockConvexAuthState.isAuthenticated = false;
    mockConvexAuthState.isLoading = false;
    mockWorkOsAuthState.user = null;
    mockFreshGuestUser();

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Servers Tab")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/servers");
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it("does not auto-route to Playground while the hosted shell is still auth-loading", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockHostedShellGateState.value = "auth-loading";

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("hosted-oauth-loading")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/servers");
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
    expect(screen.queryByText("Servers Tab")).not.toBeInTheDocument();
  });

  it("does not flash Home while hosted auth is still loading on the default route", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/");
    mockHandleOAuthCallback.mockReset();
    mockHostedShellGateState.value = "auth-loading";

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("hosted-oauth-loading")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/");
    expect(screen.queryByTestId("home-tab")).not.toBeInTheDocument();
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  // Auth finished with no WorkOS user and no guest (refused, retries used up,
  // or token rejected) is terminal, not loading: holding it spun forever.
  it("renders Home for a signed-out visitor once hosted auth has settled", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/");
    mockHandleOAuthCallback.mockReset();
    mockHostedShellGateState.value = "ready";
    mockConvexAuthState.isAuthenticated = false;
    mockConvexAuthState.isLoading = false;
    mockWorkOsAuthState.user = null;

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/");
    expect(
      screen.queryByTestId("hosted-oauth-loading"),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it("shows the sign-in banner on Home when the guest session was refused", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/");
    mockHandleOAuthCallback.mockReset();
    mockHostedShellGateState.value = "ready";
    mockConvexAuthState.isAuthenticated = false;
    mockConvexAuthState.isLoading = false;
    mockWorkOsAuthState.user = null;
    // One stable object: the banner reads it as a useSyncExternalStore snapshot.
    const refusal = {
      until: Date.now() + 540_000,
      reason: "rate_limited" as const,
    };
    vi.mocked(getGuestSessionRefusal).mockReturnValue(refusal);

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByTestId("guest-session-refused-banner"),
      ).toBeInTheDocument();
    });

    expect(screen.getByTestId("home-tab")).toBeInTheDocument();
    expect(
      screen.queryByTestId("hosted-oauth-loading"),
    ).not.toBeInTheDocument();
  });

  it("keeps holding Home for a signed-in user whose Convex auth has not landed", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = false;
    mockConvexAuthState.isLoading = true;
    mockWorkOsAuthState.user = { id: "workos-user-1" };
    // Derive the gate from the real resolver so this state is one production
    // can actually reach, not a hand-picked "ready".
    const { resolveHostedShellGateState } = await vi.importActual<
      typeof import("../components/hosted/hosted-shell-gate-state")
    >("../components/hosted/hosted-shell-gate-state");
    mockHostedShellGateState.value = resolveHostedShellGateState({
      hostedMode: true,
      isConvexAuthLoading: mockConvexAuthState.isLoading,
      isConvexAuthenticated: mockConvexAuthState.isAuthenticated,
      isWorkOsLoading: mockWorkOsAuthState.isLoading,
      hasWorkOsUser: !!mockWorkOsAuthState.user,
    });
    expect(mockHostedShellGateState.value).toBe("auth-loading");

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("hosted-oauth-loading")).toBeInTheDocument();
    });

    expect(screen.queryByTestId("home-tab")).not.toBeInTheDocument();
  });

  // Deleting your only org leaves no project to wait for: the project state
  // pins the id to "none" once the org list is known to be empty.
  it("renders Home for a signed-in user whose organization list loaded empty", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/");
    mockWorkOsAuthState.user = { id: "workos-user-1" };
    mockUseQuery.mockImplementation((ref: string) =>
      ref === "users:getCurrentUser"
        ? existingConvexUser
        : ref === "organizations:getMyOrganizations"
          ? []
          : undefined,
    );
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      projects: {},
      activeProjectId: "none",
    }));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("hosted-oauth-loading"),
    ).not.toBeInTheDocument();
  });

  it("keeps holding Home for a guest whose project is still provisioning", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/");
    mockUseQuery.mockImplementation((ref: string) =>
      ref === "users:getCurrentUser"
        ? { ...existingConvexUser, isAnonymous: true }
        : ref === "organizations:getMyOrganizations"
          ? []
          : undefined,
    );
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      projects: {},
      activeProjectId: "none",
    }));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("hosted-oauth-loading")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("home-tab")).not.toBeInTheDocument();
  });

  it("does not flash Home while hosted project and server state hydrate on the default route", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/");
    mockHandleOAuthCallback.mockReset();
    mockHostedShellGateState.value = "ready";
    mockConvexAuthState.isAuthenticated = true;
    mockWorkOsAuthState.user = null;
    mockFreshGuestUser();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      isLoadingRemoteProjects: true,
      areServersHydrated: false,
      activeProjectId: "ws_local",
    }));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("hosted-oauth-loading")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/");
    expect(screen.queryByTestId("home-tab")).not.toBeInTheDocument();
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it("does not hijack a non-default hash route for first-run guests", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUnseenOnboardingState();
    window.history.replaceState({}, "", "/tools");
    mockHandleOAuthCallback.mockReset();
    mockHostedShellGateState.value = "ready";
    mockWorkOsAuthState.user = null;
    mockFreshGuestUser();

    render(<App />);

    await waitFor(() => {
      expect(window.location.pathname).toBe("/tools");
    });

    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it("does not let a local seen state hide NUX for a fresh guest user row", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    localStorage.setItem(
      "mcp-onboarding-state",
      JSON.stringify({ status: "seen", shownAt: Date.now() }),
    );
    localStorage.removeItem("mcp-first-run-server-choice-state");
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockHostedShellGateState.value = "ready";
    mockWorkOsAuthState.user = null;
    mockFreshGuestUser();

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "Welcome to MCPJam" }),
      ).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/home");
    expect(screen.queryByText("Servers Tab")).not.toBeInTheDocument();
  });

  it("does not auto-route signed-in users into Playground once startup is ready", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/servers");
    mockHandleOAuthCallback.mockReset();
    mockWorkOsAuthState.user = { id: "user-1" };

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Servers Tab")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/servers");
    expect(screen.queryByTestId("playground-tab")).not.toBeInTheDocument();
  });

  it.each(["/evals", "/evals/runs"])(
    "redirects %s to Evaluate",
    async (legacyPath) => {
      clearHostedOAuthPendingState();
      clearScenarioSession();
      window.history.replaceState({}, "", legacyPath);
      mockHandleOAuthCallback.mockReset();

      render(<App />);

      await waitFor(() => {
        expect(screen.getByTestId("evaluate-tab")).toBeInTheDocument();
      });

      expect(window.location.pathname).toBe("/evaluate");
      expect(screen.queryByTestId("evals-tab")).not.toBeInTheDocument();
      expect(screen.queryByTestId("ci-evals-tab")).not.toBeInTheDocument();
    },
  );

  it("keeps a conformance share link open", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/conformance/shared/share-token");
    mockHandleOAuthCallback.mockReset();

    mockUseFeatureFlagEnabled.mockImplementation(() => false);

    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Conformance report" }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toMatch(/^\/conformance\/shared/);
    // A guest's replay follows the shared-link rule, not their own policy.
    expect(vi.mocked(resolveSessionPrivacy)).toHaveBeenCalledWith(
      expect.objectContaining({ sharedLink: true }),
    );
  });

  it("leaves the conformance server choice to the page, so the last-selected server is restored", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/conformance");
    localStorage.setItem("mcpjam.conformance.lastServer.v1", "beta");
    const connected = (name: string) => ({
      name,
      config: { transportType: "http", url: `https://${name}.example/mcp` },
      connectionStatus: "connected",
      enabled: true,
      retryCount: 0,
    });
    const appState = createAppStateMock();
    appState.appState.servers = {
      alpha: connected("alpha"),
      beta: connected("beta"),
    };
    appState.projectServers = appState.appState.servers;
    appState.displayServerConfigs = appState.projectServers;
    mockUseAppState.mockReturnValue(appState);

    render(<App />);

    await waitFor(() => {
      expect(appState.setSelectedServer).toHaveBeenCalledWith("beta");
    });
    expect(appState.setSelectedServer).not.toHaveBeenCalledWith("alpha");
  });

  it("keeps host template deep links in place while auth is loading", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/hosts?template=slack");
    mockHandleOAuthCallback.mockReset();
    mockConvexAuthState.isAuthenticated = false;
    mockConvexAuthState.isLoading = true;

    render(<App />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(window.location.pathname).toBe("/hosts");
    expect(window.location.search).toBe("?template=slack");
    expect(screen.queryByTestId("home-tab")).not.toBeInTheDocument();
  });

  it("syncs direct host URLs into the global previewed host selection", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      activeProjectId: "project_local",
      projects: {
        project_local: {
          id: "project_local",
          name: "Project",
          servers: {},
          sharedProjectId: "project_shared",
        },
      },
    }));
    // Convex-shaped ids on purpose: only a real document id is synced and
    // persisted now, so that a catalog slug in the URL (`/hosts/chatgpt`)
    // can't be stored as this project's previewed host — see
    // `HostsRoute.non-id-url.test.tsx`.
    //
    // The route only PERSISTS a host id the project's list confirms, so the
    // list has to actually contain it — the suite default leaves every query
    // but `getCurrentUser` unresolved, which reads as "still loading" and is
    // not the state a real direct-URL visit lands in.
    mockUseQuery.mockImplementation((ref: string) =>
      ref === "users:getCurrentUser"
        ? existingConvexUser
        : ref === "hosts:listHosts"
        ? [
            {
              hostId: "m17b6q9xw2tv4kz8p3r5s0dc",
              name: "Slack",
              hostConfigId: "host-config-slack",
              modelId: "claude-sonnet-4",
              serverCount: 0,
              createdAt: 0,
              updatedAt: 0,
            },
          ]
        : undefined,
    );
    localStorage.setItem(
      "mcp-previewed-host-id",
      JSON.stringify({ project_shared: "kd7n2m5xq9b3tv6yz1r4s0hc" }),
    );
    window.history.replaceState({}, "", "/hosts/m17b6q9xw2tv4kz8p3r5s0dc");

    render(<App />);

    await waitFor(() => {
      expect(
        JSON.parse(localStorage.getItem("mcp-previewed-host-id") ?? "{}"),
      ).toEqual({
        project_shared: "m17b6q9xw2tv4kz8p3r5s0dc",
      });
    });
    expect(screen.getByTestId("hosts-tab")).toBeInTheDocument();
  });

  it("renders xaa-flow", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/xaa-flow");
    mockHandleOAuthCallback.mockReset();

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("xaa-flow-tab")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/xaa-flow");
    expect(screen.queryByText("Servers Tab")).not.toBeInTheDocument();
  });

  it("passes OAuth-only project server selector props on the XAA Debugger tab", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/xaa-flow");
    mockHandleOAuthCallback.mockReset();
    const appStateMock = createAppStateMock();
    const currentProjectServers = {
      "current-project-xaa-oauth": {
        name: "current-project-xaa-oauth",
        config: { url: "https://current-xaa.example/mcp" },
        connectionStatus: "connected",
        enabled: true,
        retryCount: 0,
        useOAuth: true,
        lastConnectionTime: new Date("2024-01-01"),
      },
    };
    appStateMock.projectServers = currentProjectServers;
    appStateMock.appState.servers = {
      ...currentProjectServers,
      "other-project-xaa-oauth": {
        name: "other-project-xaa-oauth",
        config: { url: "https://other-xaa.example/mcp" },
        connectionStatus: "connected",
        enabled: true,
        retryCount: 0,
        useOAuth: true,
        lastConnectionTime: new Date("2024-01-02"),
      },
    };
    mockUseAppState.mockImplementation(() => appStateMock);

    render(<App />);

    await waitFor(() => {
      expect(mockHeader).toHaveBeenCalledWith(
        expect.objectContaining({
          activeServerSelectorProps: expect.objectContaining({
            showOnlyOAuthServers: true,
            autoSelectFilteredServer: "when-empty",
          }),
        }),
      );
    });

    const latestProps = mockHeader.mock.calls.at(-1)?.[0] as {
      activeServerSelectorProps?: { serverConfigs?: unknown };
    };
    expect(latestProps.activeServerSelectorProps?.serverConfigs).toBe(
      currentProjectServers,
    );
  });

  it("passes OAuth-only server selector props on the OAuth Debugger tab", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/oauth-flow");
    mockHandleOAuthCallback.mockReset();
    const appStateMock = createAppStateMock();
    const currentProjectServers = {
      "current-project-oauth": {
        name: "current-project-oauth",
        config: { url: "https://current.example/mcp" },
        connectionStatus: "connected",
        enabled: true,
        retryCount: 0,
        useOAuth: true,
        lastConnectionTime: new Date("2024-01-01"),
      },
    };
    appStateMock.projectServers = currentProjectServers;
    appStateMock.displayServerConfigs = currentProjectServers;
    appStateMock.appState.servers = {
      ...currentProjectServers,
      "other-project-oauth": {
        name: "other-project-oauth",
        config: { url: "https://other.example/mcp" },
        connectionStatus: "connected",
        enabled: true,
        retryCount: 0,
        useOAuth: true,
        lastConnectionTime: new Date("2024-01-02"),
      },
    };
    mockUseAppState.mockImplementation(() => appStateMock);

    render(<App />);

    await waitFor(() => {
      expect(mockHeader).toHaveBeenCalledWith(
        expect.objectContaining({
          activeServerSelectorProps: expect.objectContaining({
            showOnlyOAuthServers: true,
            autoSelectFilteredServer: "when-empty",
          }),
        }),
      );
    });

    const latestProps = mockHeader.mock.calls.at(-1)?.[0] as {
      activeServerSelectorProps?: { serverConfigs?: unknown };
    };
    expect(latestProps.activeServerSelectorProps?.serverConfigs).toBe(
      currentProjectServers,
    );
    expect(
      (mockOAuthFlowTabState.lastProps as { serverConfigs?: unknown })
        .serverConfigs,
    ).toBe(currentProjectServers);
  });

  it("leaves the header server selector unfiltered outside the OAuth Debugger tab", async () => {
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/tools");
    mockHandleOAuthCallback.mockReset();

    render(<App />);

    await waitFor(() => {
      expect(mockHeader).toHaveBeenCalledWith(
        expect.objectContaining({
          activeServerSelectorProps: expect.objectContaining({
            showOnlyOAuthServers: false,
            autoSelectFilteredServer: true,
          }),
        }),
      );
    });
  });

  it("applies the evals billing gate to Runs mode", async () => {
    // Runs used to gate on `cicd` because it was its own tab. Both lenses are
    // one tab now, so the tab-keyed gate is `evals` for both.
    clearHostedOAuthPendingState();
    clearScenarioSession();
    window.history.replaceState({}, "", "/evals/runs");
    mockHandleOAuthCallback.mockReset();
    mockUseAppState.mockImplementation(() => ({
      ...createAppStateMock(),
      isCloudSyncActive: true,
      projects: {
        ws_local: {
          id: "ws_local",
          name: "Project One",
          sharedProjectId: "shared-ws-1",
          organizationId: "org-1",
          servers: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    }));
    mockUseQuery.mockImplementation((name: string) => {
      if (name === "users:getCurrentUser") {
        return existingConvexUser;
      }

      if (name === "organizations:getMyOrganizations") {
        return [
          {
            _id: "org-1",
            name: "Org One",
            updatedAt: 1,
            createdAt: 1,
            createdBy: "user-1",
            myRole: "owner",
          },
        ];
      }

      if (name === "billing:getOrganizationBillingBundle") {
        return {
          billingStatus: undefined,
          entitlements: undefined,
          organizationPremiumness: undefined,
          projectPremiumness: {
            plan: "free",
            enforcementState: "active",
            effectivePlan: "free",
            billingInterval: null,
            source: "free",
            decisionRequired: false,
            gates: [
              {
                gateKey: "evals",
                kind: "feature",
                scope: "organization",
                canAccess: false,
                shouldShowUpsell: true,
                upgradePlan: "team",
                reason: "feature_not_included",
              },
            ],
          },
          planCatalog: undefined,
        };
      }

      return undefined;
    });

    render(<App />);

    const bundleCall = mockUseQuery.mock.calls.find(
      ([name]) => name === "billing:getOrganizationBillingBundle",
    );

    expect(bundleCall?.[1]).toEqual({
      organizationId: "org-1",
      projectId: "shared-ws-1",
    });

    await waitFor(() => {
      expect(screen.getByTestId("home-tab")).toBeInTheDocument();
    });

    expect(window.location.pathname).toBe("/home");
    expect(screen.queryByTestId("evals-tab")).not.toBeInTheDocument();
    expect(screen.queryByTestId("ci-evals-tab")).not.toBeInTheDocument();
  });

  // `projectServerConfig:getConfig` is skipped for a local UUID (CONVEX-HQ,
  // Kestral PLB-47). A skipped query reads as undefined, so the loading flag
  // must use the same guard or `clientConfigSyncPending` never clears.
  describe("project server config loading signal", () => {
    function renderSyncPending(
      sharedProjectId: string,
      projectServerConfig: unknown,
    ) {
      mockUseAppState.mockImplementation(() => ({
        ...createAppStateMock(),
        projects: {
          ws_local: { id: "ws_local", name: "Default", sharedProjectId },
        },
      }));
      mockUseQuery.mockImplementation((name: string) => {
        if (name === "users:getCurrentUser") return existingConvexUser;
        if (name === "projectServerConfig:getConfig") {
          return projectServerConfig;
        }
        return undefined;
      });
      render(<App />);
      return vi.mocked(useApiContext).mock.calls.at(-1)?.[0]
        .clientConfigSyncPending;
    }

    it("does not hold client config sync for a local UUID project id", () => {
      expect(
        renderSyncPending("c10f759d-0262-4805-b599-0aa7fa1c1cc1", undefined),
      ).toBe(false);
    });

    it("holds it while a Convex project's config is unresolved", () => {
      expect(renderSyncPending("jh7abc123def456ghi789jk", undefined)).toBe(
        true,
      );
    });

    it("releases it once that config answers", () => {
      expect(
        renderSyncPending("jh7abc123def456ghi789jk", {
          serverIds: [],
          overrides: {},
        }),
      ).toBe(false);
    });
  });
});
