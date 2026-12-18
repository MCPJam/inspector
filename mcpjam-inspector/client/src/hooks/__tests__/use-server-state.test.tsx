import { serverCheckQueue } from "@/lib/server-check-queue";
import { useEffect } from "react";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorToastMessage } from "@/test/utils";
import type { AppState, AppAction, ServerWithName } from "@/state/app-types";
import { appReducer } from "@/state/app-reducer";
import {
  buildElectronMcpCallbackUrl,
  shouldRetryOAuthConnectionFailure,
  useServerState,
  type ServerUpdateResult,
} from "../use-server-state";
import {
  CLIENT_CONFIG_SYNC_PENDING_ERROR_MESSAGE,
  PROJECT_NOT_PROVISIONED_ERROR_MESSAGE,
} from "@/lib/client-config";
import type { ProjectClientConfig } from "@/lib/client-config";
import { useClientConfigStore } from "@/stores/client-config-store";
import { useHostContextStore } from "@/stores/client-context-store";
import { authFetch } from "@/lib/session-token";
import {
  SIGN_IN_TIMED_OUT_MESSAGE,
  SIGN_IN_TIMEOUT_MS,
} from "@/lib/oauth/sign-in-timeout";
import { serverCheckQueue } from "@/lib/server-check-queue";
import { readCliSignInReturnPath } from "@/lib/cli-signin-return-path";
import { useAutoOAuthAuthorizationStore } from "@/lib/oauth/auto-oauth-escalation";
import { injectHostedServerMapping } from "@/lib/apis/web/context";
import {
  captureOAuthCallbackFromUrl,
  resetOAuthCallbackInboxForTests,
} from "@/lib/oauth-callback-inbox";

const {
  toastError,
  toastSuccess,
  toastWarning,
  completeHostedOAuthCallbackMock,
  handleOAuthCallbackMock,
  initiateOAuthMock,
  getStoredTokensMock,
  clearOAuthDataMock,
  readStoredOAuthConfigMock,
  testConnectionMock,
  reconnectServerMock,
  getInitializationInfoMock,
  importHostedOAuthTokensMock,
  tryResolveProjectServerMock,
  listOAuthConnectionsMock,
  mockConvexQuery,
  mockCreateServer,
  mockCreateServerIfMissing,
  mockCreateServerWithClientSecret,
  mockUpdateServer,
  mockUpdateServerWithClientSecret,
  mockDeleteServer,
  mockUseDbUserReady,
  mockHostedMode,
} = vi.hoisted(() => ({
  listOAuthConnectionsMock: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  completeHostedOAuthCallbackMock: vi.fn(),
  handleOAuthCallbackMock: vi.fn(),
  initiateOAuthMock: vi.fn(),
  getStoredTokensMock: vi.fn(),
  clearOAuthDataMock: vi.fn(),
  readStoredOAuthConfigMock: vi.fn(),
  testConnectionMock: vi.fn(),
  reconnectServerMock: vi.fn(),
  getInitializationInfoMock: vi.fn(),
  importHostedOAuthTokensMock: vi.fn(),
  tryResolveProjectServerMock: vi.fn<
    (serverNameOrId: string) => { projectId: string; serverId: string } | null
  >(() => null),
  mockConvexQuery: vi.fn(),
  mockCreateServer: vi.fn(),
  mockCreateServerIfMissing: vi.fn(),
  mockCreateServerWithClientSecret: vi.fn(),
  mockUpdateServer: vi.fn(),
  mockUpdateServerWithClientSecret: vi.fn(),
  mockDeleteServer: vi.fn(),
  mockUseDbUserReady: vi.fn(() => false),
  mockHostedMode: vi.fn(() => false),
}));

const { analyticsTrackMock } = vi.hoisted(() => ({
  analyticsTrackMock: vi.fn(),
}));
vi.mock("@/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics")>()),
  track: analyticsTrackMock,
}));

vi.mock("sonner", () => ({
  toast: {
    error: toastError,
    success: toastSuccess,
    warning: toastWarning,
  },
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({
    query: mockConvexQuery,
  }),
}));

vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: mockUseDbUserReady,
}));

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...actual,
    get HOSTED_MODE() {
      return mockHostedMode();
    },
    get SANITIZE_OAUTH_TRACES() {
      return mockHostedMode();
    },
  };
});

vi.mock("@/state/mcp-api", () => ({
  testConnection: testConnectionMock,
  deleteServer: vi.fn(),
  listServers: vi.fn(),
  reconnectServer: reconnectServerMock,
  getInitializationInfo: getInitializationInfoMock,
}));

const hasAuthChallengeAwaitingCallbackMock = vi.hoisted(() =>
  vi.fn((_serverName: string) => false),
);
vi.mock("@/state/oauth-orchestrator", () => ({
  ensureAuthorizedForReconnect: vi.fn(),
  // The OAuth callback settles the sign-in ledger.
  markAuthChallengeSignedIn: vi.fn(() => 0),
  hasAuthChallengeAwaitingCallback: hasAuthChallengeAwaitingCallbackMock,
}));

vi.mock("@/lib/oauth/mcp-oauth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/oauth/mcp-oauth")>();
  return {
    ...actual,
    completeHostedOAuthCallback: completeHostedOAuthCallbackMock,
    handleOAuthCallback: handleOAuthCallbackMock,
    getStoredTokens: getStoredTokensMock,
    clearOAuthData: clearOAuthDataMock,
    initiateOAuth: initiateOAuthMock,
    readStoredOAuthConfig: readStoredOAuthConfigMock,
  };
});

vi.mock("@/lib/apis/web/context", () => ({
  injectHostedServerMapping: vi.fn(),
  tryGetHostedServerDisplayName: vi.fn(),
  tryResolveProjectServer: tryResolveProjectServerMock,
}));

vi.mock("@/lib/apis/web/oauth-connections", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/apis/web/oauth-connections")
  >();
  return { ...actual, listOAuthConnections: listOAuthConnectionsMock };
});

vi.mock("@/lib/apis/hosted-oauth-import-tokens-api", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/apis/hosted-oauth-import-tokens-api")
  >();
  return {
    ...actual,
    importHostedOAuthTokens: importHostedOAuthTokensMock,
  };
});

vi.mock("@/lib/session-token", () => ({
  authFetch: vi.fn(async () => ({
    json: async () => ({}),
  })),
}));

vi.mock("@/stores/ui-playground-store", () => ({
  useUIPlaygroundStore: {
    getState: vi.fn(() => ({
      setSelectedToolResult: vi.fn(),
      setCspMode: vi.fn(),
      setMcpAppsCspMode: vi.fn(),
    })),
  },
}));

vi.mock("../useProjects", () => ({
  useServerMutations: () => ({
    createServer: mockCreateServer,
    createServerIfMissing: mockCreateServerIfMissing,
    updateServer: mockUpdateServer,
    deleteServer: mockDeleteServer,
    createServerWithClientSecret: mockCreateServerWithClientSecret,
    updateServerWithClientSecret: mockUpdateServerWithClientSecret,
  }),
}));

function createAppState(options?: {
  projectClientConfig?: ProjectClientConfig;
  serverCapabilities?: Record<string, unknown>;
}): AppState {
  return {
    projects: {
      default: {
        id: "default",
        name: "Default",
        clientConfig: options?.projectClientConfig,
        servers: {
          "demo-server": {
            name: "demo-server",
            config: {
              type: "http",
              url: "https://example.com/mcp",
              capabilities: options?.serverCapabilities,
            } as any,
            lastConnectionTime: new Date(),
            connectionStatus: "connecting",
            retryCount: 0,
            enabled: true,
            useOAuth: true,
          },
        },
        createdAt: new Date(),
        updatedAt: new Date(),
        isDefault: true,
      },
    },
    activeProjectId: "default",
    servers: {
      "demo-server": {
        name: "demo-server",
        config: {
          type: "http",
          url: "https://example.com/mcp",
          capabilities: options?.serverCapabilities,
        } as any,
        lastConnectionTime: new Date(),
        connectionStatus: "connecting",
        retryCount: 0,
        enabled: true,
        useOAuth: true,
      },
    },
    selectedServer: "demo-server",
    selectedMultipleServers: [],
    isMultiSelectMode: false,
  };
}

function createTestLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
}

function createCloudCliAppState(): AppState {
  return {
    projects: {
      proj_cloud: {
        id: "proj_cloud",
        name: "Cloud project",
        servers: {},
        createdAt: new Date(),
        updatedAt: new Date(),
        sharedProjectId: "proj_cloud",
        organizationId: "org_1",
      },
    },
    activeProjectId: "proj_cloud",
    servers: {},
    selectedServer: "",
    selectedMultipleServers: [],
    isMultiSelectMode: false,
  };
}

function renderUseServerState(
  dispatch: (action: AppAction) => void,
  appState = createAppState(),
  options?: {
    hasSignedInUser?: boolean;
    isAuthenticated?: boolean;
    isUserReady?: boolean;
    activeOrganizationId?: string;
    restoreActiveOrganizationId?: (organizationId: string) => void;
    effectiveProjects?: AppState["projects"];
    effectiveActiveProjectId?: string;
    activeProjectServersFlat?: any;
    activeMcpProfile?: any;
    activeHostConfig?: any;
    requestSignIn?: () => void | Promise<void>;
    logger?: ReturnType<typeof createTestLogger>;
  }
) {
  mockUseDbUserReady.mockReturnValue(
    options?.isUserReady ?? options?.isAuthenticated ?? false
  );

  return renderHook(() =>
    useServerState({
      appState,
      dispatch,
      isLoading: false,
      isAuthenticated: options?.isAuthenticated ?? false,
      hasSignedInUser: options?.hasSignedInUser ?? false,
      currentUserId: options?.hasSignedInUser ? "user_1" : null,
      oauthProjectIds: new Set(["project-1", "project_pinned"]),
      isAuthLoading: false,
      isLoadingProjects: false,
      activeOrganizationId: options?.activeOrganizationId,
      restoreActiveOrganizationId: options?.restoreActiveOrganizationId,
      effectiveProjects: options?.effectiveProjects ?? appState.projects,
      effectiveActiveProjectId:
        options?.effectiveActiveProjectId ?? appState.activeProjectId,
      activeProjectServersFlat: options?.activeProjectServersFlat,
      activeMcpProfile: options?.activeMcpProfile,
      activeHostConfig: options?.activeHostConfig,
      requestSignIn: options?.requestSignIn,
      logger: options?.logger ?? createTestLogger(),
    })
  );
}

async function flushAsyncWork(iterations = 5): Promise<void> {
  for (let index = 0; index < iterations; index += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  listOAuthConnectionsMock.mockReset().mockResolvedValue({
    connections: [],
    shared: false,
  });
  readStoredOAuthConfigMock.mockReset();
  mockHostedMode.mockReturnValue(false);
  mockUseDbUserReady.mockReturnValue(true);
  vi.mocked(authFetch).mockReset();
  vi.mocked(authFetch).mockResolvedValue({
    json: async () => ({}),
  } as Response);
  sessionStorage.clear();
  readStoredOAuthConfigMock.mockReturnValue({
    registryServerId: undefined,
    useRegistryOAuthProxy: false,
  });
  tryResolveProjectServerMock.mockReturnValue({
    projectId: "project_default",
    serverId: "srv_demo",
  });
  reconnectServerMock.mockReset();
  importHostedOAuthTokensMock.mockReset();
  importHostedOAuthTokensMock.mockResolvedValue({
    expiresAt: null,
    kind: "generic",
  });
  getInitializationInfoMock.mockResolvedValue({
    success: true,
    initInfo: null,
  });
});

it("uses hydrated servers when a child requests readiness in its first effect", async () => {
  const outcome = vi.fn();
  const hydrated = createAppState();
  hydrated.projects.default.servers["demo-server"].connectionStatus = "connected";
  hydrated.servers["demo-server"].connectionStatus = "connected";
  const empty = { ...hydrated, projects: { default: { ...hydrated.projects.default, servers: {} } }, servers: {} };
  function Child({ ready, ensure }: { ready: boolean; ensure: ReturnType<typeof useServerState>["ensureServersReady"] }) {
    useEffect(() => {
      if (ready) void ensure(["demo-server"]).then(outcome);
    }, [ready, ensure]);
    return null;
  }
  function Parent({ ready }: { ready: boolean }) {
    const appState = ready ? hydrated : empty;
    const state = useServerState({
      appState, dispatch: vi.fn(), isLoading: false, isAuthenticated: false,
      hasSignedInUser: false, currentUserId: null, oauthProjectIds: new Set<string>(),
      isAuthLoading: false, isLoadingProjects: false,
      effectiveProjects: appState.projects, effectiveActiveProjectId: "default",
      logger: createTestLogger(),
    });
    return <Child ready={ready} ensure={state.ensureServersReady} />;
  }
  const view = render(<Parent ready={false} />);
  view.rerender(<Parent ready />);
  await waitFor(() => expect(outcome).toHaveBeenCalledWith({
    readyServerNames: ["demo-server"], missingServerNames: [],
    failedServerNames: [], reauthServerNames: [],
  }));
});

describe("ensureHostedServerIdsForNames (hosted harness preflight)", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, "", "/");
    mockCreateServer.mockReset();
    mockCreateServerIfMissing.mockReset();
    mockConvexQuery.mockReset();
    getStoredTokensMock.mockReturnValue(null);
    readStoredOAuthConfigMock.mockReturnValue({});
    testConnectionMock.mockResolvedValue({ success: true, initInfo: null });
  });

  it("returns existing Convex ids without persisting when names already resolve", async () => {
    tryResolveProjectServerMock.mockReturnValue({
      projectId: "default",
      serverId: "srv_existing",
    });
    const appState = createAppState();
    const { result } = renderUseServerState(vi.fn(), appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
    });

    let resolved: Array<{ serverName: string; serverId: string }> = [];
    await act(async () => {
      resolved = await result.current.ensureHostedServerIdsForNames([
        "demo-server",
      ]);
    });

    expect(resolved).toEqual([
      { serverName: "demo-server", serverId: "srv_existing" },
    ]);
    // Already resolved → no persistence side effect.
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(mockCreateServer).not.toHaveBeenCalled();
  });

  it("fails closed (throws) when a selected name is neither mapped nor connected", async () => {
    tryResolveProjectServerMock.mockReturnValue(null);
    const appState = createAppState(); // top-level servers has only "demo-server"
    const { result } = renderUseServerState(vi.fn(), appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
    });

    await expect(
      result.current.ensureHostedServerIdsForNames(["ghost-server"])
    ).rejects.toThrow(/ghost-server/);
  });
});

describe("useServerState CLI config import", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, "", "/");
    mockCreateServerIfMissing.mockReset();
    mockUpdateServer.mockReset();
    mockConvexQuery.mockResolvedValue([]);
    testConnectionMock.mockResolvedValue({ success: true, initInfo: null });
    getInitializationInfoMock.mockResolvedValue({
      success: true,
      initInfo: null,
    });
    vi.mocked(authFetch).mockReset();
    vi.mocked(authFetch).mockResolvedValue({
      json: async () => ({}),
    } as Response);
  });

  it("deletes the row from the eager mapping when the snapshot doesn't list it yet", async () => {
    vi.clearAllMocks();
    mockUseDbUserReady.mockReset();
    mockUseDbUserReady.mockReturnValue(true);
    mockConvexQuery.mockResolvedValue([]);
    vi.mocked(authFetch).mockReset();
    vi.mocked(authFetch).mockResolvedValue({
      json: async () => ({}),
    } as Response);
    mockDeleteServer.mockReset();
    mockDeleteServer.mockResolvedValue(undefined);
    tryResolveProjectServerMock.mockReturnValue({
      projectId: "proj_cloud",
      serverId: "srv_just_saved",
    });
    const appState = createCloudCliAppState();
    const { result } = renderHook(() =>
      useServerState({
        appState,
        dispatch: vi.fn(),
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: [],
        logger: createTestLogger(),
      }),
    );

    await act(async () => {
      await result.current.handleRemoveServer("acme");
    });

    expect(mockDeleteServer).toHaveBeenCalledWith({
      serverId: "srv_just_saved",
    });
  });

  it("does not ask for sign-in when there is no CLI server payload", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce({
      json: async () => ({ config: { servers: [] } }),
    } as Response);
    const requestSignIn = vi.fn();

    renderUseServerState(vi.fn(), createCloudCliAppState(), {
      isAuthenticated: true,
      hasSignedInUser: false,
      effectiveProjects: createCloudCliAppState().projects,
      effectiveActiveProjectId: "proj_cloud",
      activeProjectServersFlat: [],
      requestSignIn,
    });

    await waitFor(() => {
      expect(authFetch).toHaveBeenCalledWith("/api/mcp-cli-config");
    });

    expect(requestSignIn).not.toHaveBeenCalled();
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
  });

  it("requests WorkOS sign-in for guest auth and waits to inject until a signed-in project is available", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce({
      json: async () => ({
        config: {
          servers: [
            {
              name: "cli-stdio",
              type: "stdio",
              command: "node",
              args: ["server.js"],
              env: { API_TOKEN: "token" },
            },
          ],
        },
      }),
    } as Response);
    mockCreateServerWithClientSecret.mockResolvedValue("srv_cli");
    const appState = createCloudCliAppState();
    const dispatch = vi.fn();
    const requestSignIn = vi.fn();
    window.history.replaceState({}, "", "/tools?view=cli");

    const { rerender } = renderHook(
      (props: { hasSignedInUser: boolean }) =>
        useServerState({
          appState,
          dispatch,
          isLoading: false,
          isAuthenticated: true,
          hasSignedInUser: props.hasSignedInUser,
          isAuthLoading: false,
          isLoadingProjects: false,
          effectiveProjects: appState.projects,
          effectiveActiveProjectId: "proj_cloud",
          activeProjectServersFlat: [],
          requestSignIn,
          logger: {
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
          },
        }),
      { initialProps: { hasSignedInUser: false } }
    );

    await waitFor(() => {
      expect(requestSignIn).toHaveBeenCalledTimes(1);
    });
    expect(readCliSignInReturnPath()).toBe("/tools?view=cli");
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "UPSERT_SERVER" })
    );

    rerender({ hasSignedInUser: true });

    await waitFor(() => {
      expect(mockCreateServerWithClientSecret).toHaveBeenCalledTimes(1);
    });
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(mockCreateServerWithClientSecret).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj_cloud",
        name: "cli-stdio",
        enabled: true,
        transportType: "stdio",
        command: "node",
        args: ["server.js"],
        env: { API_TOKEN: "token" },
      })
    );
  });

  it("persists all CLI config servers and only connects the selected auto-connect server", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce({
      json: async () => ({
        config: {
          autoConnectServer: "cli-http",
          servers: [
            {
              name: "cli-stdio",
              type: "stdio",
              command: "node",
              args: ["server.js"],
              env: { API_TOKEN: "token" },
            },
            {
              name: "cli-http",
              type: "http",
              url: "https://example.com/mcp",
              headers: { Authorization: "Bearer secret" },
            },
          ],
        },
      }),
    } as Response);
    mockCreateServerWithClientSecret.mockImplementation(
      async (payload: any) => {
        return `srv_${payload.name}`;
      }
    );
    const appState = createCloudCliAppState();
    const dispatch = vi.fn();
    const logger = createTestLogger();

    renderHook(() =>
      useServerState({
        appState,
        dispatch,
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: [],
        logger,
      })
    );

    await waitFor(() => {
      expect(authFetch).toHaveBeenCalled();
    });

    await waitFor(() => {
      expect(mockCreateServerWithClientSecret).toHaveBeenCalledTimes(2);
    });
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();

    const payloads = mockCreateServerWithClientSecret.mock.calls.map(
      ([payload]) => payload
    );
    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId: "proj_cloud",
          name: "cli-stdio",
          enabled: false,
          transportType: "stdio",
          command: "node",
          args: ["server.js"],
          env: { API_TOKEN: "token" },
        }),
        expect.objectContaining({
          projectId: "proj_cloud",
          name: "cli-http",
          enabled: true,
          transportType: "http",
          url: "https://example.com/mcp",
          headers: { Authorization: "Bearer secret" },
          hasBearerToken: true,
        }),
      ])
    );
    expect(testConnectionMock).toHaveBeenCalledTimes(1);
    expect(testConnectionMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        url: "https://example.com/mcp",
      })
    );
  });

  // `servers:getProjectServers` is workspace-wide, so a row owned by a sibling
  // project comes back in this project's list. It is not ours to write, and on
  // the secret path `servers:createServerWithClientSecret` resolves the
  // workspace name clash back to that row and returns its id with this payload
  // never applied — which is how one CLI re-import re-attempted the same doomed
  // create on every launch (Sentry CONVEX-1R / CONVEX-1NG).
  //
  // Both branches that can spot the twin are covered: the local snapshot, which
  // is all the resolver has until the workspace user is ready, and the fresh
  // `servers:getProjectServers` query it falls back to once it is.
  describe.each([
    {
      label: "from the local snapshot, before the workspace user is ready",
      isUserReady: false,
      snapshotHasTwin: true,
      queryHasTwin: false,
    },
    {
      label: "from the fresh workspace query",
      isUserReady: true,
      snapshotHasTwin: false,
      queryHasTwin: true,
    },
  ])(
    "a same-name server owned by a sibling project ($label)",
    ({ isUserReady, snapshotHasTwin, queryHasTwin }) => {
      it("fails the save instead of binding this project to the sibling row", async () => {
        mockUseDbUserReady.mockReturnValue(isUserReady);
        vi.mocked(authFetch).mockResolvedValueOnce({
          json: async () => ({
            config: {
              servers: [
                {
                  name: "cli-http",
                  type: "http",
                  url: "https://example.com/mcp",
                  // Headers route the save through the client-secret action,
                  // the only create that resolves back to the twin.
                  headers: { Authorization: "Bearer secret" },
                },
              ],
            },
          }),
        } as Response);
        const siblingRow = {
          _id: "srv_sibling",
          projectId: "proj_sibling",
          name: "cli-http",
          enabled: true,
          transportType: "http" as const,
          url: "https://example.com/mcp",
        };
        mockConvexQuery.mockResolvedValue(queryHasTwin ? [siblingRow] : []);
        const appState = createCloudCliAppState();
        const logger = createTestLogger();

        renderHook(() =>
          useServerState({
            appState,
            dispatch: vi.fn(),
            isLoading: false,
            isAuthenticated: true,
            hasSignedInUser: true,
            isAuthLoading: false,
            isLoadingProjects: false,
            effectiveProjects: appState.projects,
            effectiveActiveProjectId: "proj_cloud",
            activeProjectServersFlat: snapshotHasTwin ? [siblingRow] : [],
            logger,
          })
        );

        await waitFor(() => {
          expect(logger.warn).toHaveBeenCalledWith(
            "Server name already belongs to another project in this workspace",
            expect.objectContaining({
              serverName: "cli-http",
              existingServerId: "srv_sibling",
              existingProjectId: "proj_sibling",
            })
          );
        });
        if (!isUserReady) {
          // Proof the twin came from the snapshot: the resolver never reached
          // the workspace query, which here would have reported no twin.
          expect(mockConvexQuery).not.toHaveBeenCalledWith(
            "servers:getProjectServers",
            expect.anything()
          );
        }
        // The sibling's id must never reach the caller as this project's saved
        // server. It would become the hosted send mapping and the pinned OAuth
        // redirect target, and `servers:updateServer` authorizes by workspace
        // role, so a pinned re-sync would write this payload onto the sibling
        // row.
        expect(injectHostedServerMapping).not.toHaveBeenCalled();
        expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();
        expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
        expect(mockUpdateServerWithClientSecret).not.toHaveBeenCalled();
        expect(mockUpdateServer).not.toHaveBeenCalled();
      });
    }
  );

  // `servers:createServerIfMissing` matches by project, not workspace, so
  // without secrets the create still makes this project its own row. Skipping
  // it would strand the import on a server the project does not have.
  it("still creates its own row when a sibling project holds the name and the save carries no secrets", async () => {
    mockUseDbUserReady.mockReturnValue(true);
    vi.mocked(authFetch).mockResolvedValueOnce({
      json: async () => ({
        config: {
          servers: [
            { name: "cli-http", type: "http", url: "https://example.com/mcp" },
          ],
        },
      }),
    } as Response);
    mockConvexQuery.mockResolvedValue([
      {
        _id: "srv_sibling",
        projectId: "proj_sibling",
        name: "cli-http",
        enabled: true,
        transportType: "http" as const,
        url: "https://example.com/mcp",
      },
    ]);
    mockCreateServerIfMissing.mockResolvedValue("srv_own");
    const appState = createCloudCliAppState();
    const logger = createTestLogger();

    renderHook(() =>
      useServerState({
        appState,
        dispatch: vi.fn(),
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: [],
        logger,
      })
    );

    await waitFor(() => {
      expect(mockCreateServerIfMissing).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "proj_cloud",
          name: "cli-http",
          url: "https://example.com/mcp",
        })
      );
    });
    expect(mockUpdateServer).not.toHaveBeenCalled();
    expect(mockUpdateServerWithClientSecret).not.toHaveBeenCalled();
  });

  it("does not retry the create when the twin only appears after the first attempt fails", async () => {
    // A sibling project can win the name between the resolve and the write.
    // The retry re-resolves, so it sees the twin the first pass missed — and on
    // the secret path a second create would resolve to that same row.
    mockUseDbUserReady.mockReturnValue(true);
    vi.mocked(authFetch).mockResolvedValueOnce({
      json: async () => ({
        config: {
          servers: [
            {
              name: "cli-http",
              type: "http",
              url: "https://example.com/mcp",
              headers: { Authorization: "Bearer secret" },
            },
          ],
        },
      }),
    } as Response);
    const siblingRow = {
      _id: "srv_sibling",
      projectId: "proj_sibling",
      name: "cli-http",
      enabled: true,
      transportType: "http" as const,
      url: "https://example.com/mcp",
    };
    mockConvexQuery.mockResolvedValueOnce([]).mockResolvedValue([siblingRow]);
    mockCreateServerWithClientSecret.mockRejectedValueOnce(
      new Error("Network error")
    );
    const appState = createCloudCliAppState();
    const logger = createTestLogger();

    renderHook(() =>
      useServerState({
        appState,
        dispatch: vi.fn(),
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: [],
        logger,
      })
    );

    await waitFor(() => {
      expect(logger.warn).toHaveBeenCalledWith(
        "Server name already belongs to another project in this workspace",
        expect.objectContaining({ existingServerId: "srv_sibling" })
      );
    });
    // The failed first attempt only.
    expect(mockCreateServerWithClientSecret).toHaveBeenCalledTimes(1);
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(mockUpdateServer).not.toHaveBeenCalled();
    expect(mockUpdateServerWithClientSecret).not.toHaveBeenCalled();
  });

  it("refuses the save when the create resolves the name back to a sibling row the resolve never saw", async () => {
    // Nothing shows the twin before the write: the snapshot is empty and the
    // fresh query misses it. The create still resolves the workspace clash to
    // the sibling's row and hands back its id, so only reading the row back
    // separates that from a create of our own.
    mockUseDbUserReady.mockReturnValue(true);
    vi.mocked(authFetch).mockResolvedValueOnce({
      json: async () => ({
        config: {
          servers: [
            {
              name: "cli-http",
              type: "http",
              url: "https://example.com/mcp",
              headers: { Authorization: "Bearer secret" },
            },
          ],
        },
      }),
    } as Response);
    mockConvexQuery.mockResolvedValueOnce([]).mockResolvedValue([
      {
        _id: "srv_sibling",
        projectId: "proj_sibling",
        name: "cli-http",
        enabled: true,
        transportType: "http" as const,
        url: "https://example.com/mcp",
      },
    ]);
    mockCreateServerWithClientSecret.mockResolvedValue("srv_sibling");
    const appState = createCloudCliAppState();
    const logger = createTestLogger();

    renderHook(() =>
      useServerState({
        appState,
        dispatch: vi.fn(),
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: [],
        logger,
      })
    );

    await waitFor(() => {
      expect(logger.warn).toHaveBeenCalledWith(
        "Server name already belongs to another project in this workspace",
        expect.objectContaining({
          serverName: "cli-http",
          existingServerId: "srv_sibling",
          existingProjectId: "proj_sibling",
        })
      );
    });
    expect(injectHostedServerMapping).not.toHaveBeenCalled();
  });

  it("keeps the created server when the read-back shows it belongs to this project", async () => {
    // The same read-back must not turn an ordinary create into a conflict.
    mockUseDbUserReady.mockReturnValue(true);
    vi.mocked(authFetch).mockResolvedValueOnce({
      json: async () => ({
        config: {
          servers: [
            {
              name: "cli-http",
              type: "http",
              url: "https://example.com/mcp",
              headers: { Authorization: "Bearer secret" },
            },
          ],
        },
      }),
    } as Response);
    mockConvexQuery.mockResolvedValueOnce([]).mockResolvedValue([
      {
        _id: "srv_own",
        projectId: "proj_cloud",
        name: "cli-http",
        enabled: true,
        transportType: "http" as const,
        url: "https://example.com/mcp",
      },
    ]);
    mockCreateServerWithClientSecret.mockResolvedValue("srv_own");
    const appState = createCloudCliAppState();
    const logger = createTestLogger();

    renderHook(() =>
      useServerState({
        appState,
        dispatch: vi.fn(),
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: [],
        logger,
      })
    );

    await waitFor(() => {
      expect(injectHostedServerMapping).toHaveBeenCalledWith(
        "cli-http",
        "srv_own",
        "proj_cloud",
      );
    });
    expect(logger.warn).not.toHaveBeenCalledWith(
      "Server name already belongs to another project in this workspace",
      expect.anything()
    );
  });

  it("does not create after a failed update when the row it resolved is gone and a sibling holds the name", async () => {
    // The row resolved on the first pass is not proof it still exists — that is
    // what the update failing says. Re-resolving finds a sibling's row instead,
    // and on the secret path a create would resolve back to it, so this project
    // would bind an id it may not write.
    mockUseDbUserReady.mockReturnValue(true);
    vi.mocked(authFetch).mockResolvedValueOnce({
      json: async () => ({
        config: {
          servers: [
            {
              name: "cli-http",
              type: "http",
              url: "https://example.com/mcp",
              headers: { Authorization: "Bearer secret" },
            },
          ],
        },
      }),
    } as Response);
    mockConvexQuery
      .mockResolvedValueOnce([
        {
          _id: "srv_own",
          projectId: "proj_cloud",
          name: "cli-http",
          enabled: true,
          transportType: "http" as const,
          url: "https://example.com/mcp",
        },
      ])
      .mockResolvedValue([
        {
          _id: "srv_sibling",
          projectId: "proj_sibling",
          name: "cli-http",
          enabled: true,
          transportType: "http" as const,
          url: "https://example.com/mcp",
        },
      ]);
    mockUpdateServerWithClientSecret.mockRejectedValueOnce(
      new Error("Server not found")
    );
    const appState = createCloudCliAppState();
    const logger = createTestLogger();

    renderHook(() =>
      useServerState({
        appState,
        dispatch: vi.fn(),
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: [],
        logger,
      })
    );

    await waitFor(() => {
      expect(logger.warn).toHaveBeenCalledWith(
        "Server name already belongs to another project in this workspace",
        expect.objectContaining({ existingServerId: "srv_sibling" })
      );
    });
    // The failed first update only, and no create to resolve onto the sibling.
    expect(mockUpdateServerWithClientSecret).toHaveBeenCalledTimes(1);
    expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(injectHostedServerMapping).not.toHaveBeenCalled();
  });

  it("creates the row after a failed update when only the stale snapshot still lists it", async () => {
    // The snapshot the retry is handed is the one that was live when the update
    // was issued — the subscription has not re-rendered yet. Trusting it would
    // re-resolve the row the update just failed on and re-issue the same write,
    // so the retry must re-read instead.
    mockUseDbUserReady.mockReturnValue(true);
    vi.mocked(authFetch).mockResolvedValueOnce({
      json: async () => ({
        config: {
          servers: [
            { name: "cli-http", type: "http", url: "https://example.com/mcp" },
          ],
        },
      }),
    } as Response);
    // Deleted elsewhere: the fresh read no longer has it.
    mockConvexQuery.mockResolvedValue([]);
    mockUpdateServer.mockRejectedValue(new Error("Server not found"));
    mockCreateServerIfMissing.mockResolvedValue("srv_new");
    const appState = createCloudCliAppState();
    const logger = createTestLogger();

    renderHook(() =>
      useServerState({
        appState,
        dispatch: vi.fn(),
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: [
          {
            _id: "srv_stale",
            projectId: "proj_cloud",
            name: "cli-http",
            enabled: true,
            transportType: "http" as const,
            url: "https://example.com/mcp",
          },
        ],
        logger,
      })
    );

    await waitFor(() => {
      expect(mockCreateServerIfMissing).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "proj_cloud",
          name: "cli-http",
          url: "https://example.com/mcp",
        })
      );
    });
    // The first update only — the retry never re-resolved the dead row.
    expect(mockUpdateServer).toHaveBeenCalledTimes(1);
    expect(mockUpdateServer).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: "srv_stale" })
    );
    expect(injectHostedServerMapping).toHaveBeenCalledWith(
      "cli-http",
      "srv_new",
      "proj_cloud",
    );
  });
});

describe("useServerState effective server projection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  it("surfaces connected or connecting runtime-only servers", () => {
    const appState = createAppState();
    const persistedServer: ServerWithName = {
      name: "persisted-server",
      config: {
        type: "http",
        url: "https://persisted.example.com/mcp",
      } as any,
      lastConnectionTime: new Date(),
      connectionStatus: "disconnected",
      retryCount: 0,
      enabled: true,
    };
    const runtimeConnected: ServerWithName = {
      name: "runtime-connected",
      config: {
        type: "http",
        url: "https://runtime-connected.example.com/mcp",
      } as any,
      lastConnectionTime: new Date(),
      connectionStatus: "connected",
      retryCount: 0,
      enabled: true,
    };
    const runtimeConnecting: ServerWithName = {
      name: "runtime-connecting",
      config: {
        type: "http",
        url: "https://runtime-connecting.example.com/mcp",
      } as any,
      lastConnectionTime: new Date(),
      connectionStatus: "connecting",
      retryCount: 0,
      enabled: true,
    };
    const runtimeFailed: ServerWithName = {
      name: "runtime-failed",
      config: {
        type: "http",
        url: "https://runtime-failed.example.com/mcp",
      } as any,
      lastConnectionTime: new Date(),
      connectionStatus: "failed",
      retryCount: 0,
      enabled: true,
    };

    appState.projects.default.servers = {
      "persisted-server": persistedServer,
    };
    appState.servers = {
      "runtime-connected": runtimeConnected,
      "runtime-connecting": runtimeConnecting,
      "runtime-failed": runtimeFailed,
    };
    appState.selectedServer = "runtime-connected";

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState);

    expect(result.current.projectServers).toEqual(
      expect.objectContaining({
        "persisted-server": expect.any(Object),
        "runtime-connected": runtimeConnected,
        "runtime-connecting": runtimeConnecting,
      })
    );
    expect(result.current.projectServers).not.toHaveProperty("runtime-failed");
    expect(result.current.selectedMCPConfig).toBe(runtimeConnected.config);
    expect(result.current.connectedOrConnectingServerConfigs).toEqual(
      expect.objectContaining({
        "runtime-connected": runtimeConnected,
        "runtime-connecting": runtimeConnecting,
      })
    );
  });

  it("does not surface runtime-only servers for Convex-backed projects", () => {
    const appState = createAppState();
    const persistedServer: ServerWithName = {
      name: "persisted-server",
      config: {
        type: "http",
        url: "https://persisted.example.com/mcp",
      } as any,
      lastConnectionTime: new Date(),
      connectionStatus: "disconnected",
      retryCount: 0,
      enabled: true,
    };
    const runtimeConnected: ServerWithName = {
      name: "runtime-connected",
      config: {
        type: "http",
        url: "https://runtime-connected.example.com/mcp",
      } as any,
      lastConnectionTime: new Date(),
      connectionStatus: "connected",
      retryCount: 0,
      enabled: true,
    };

    appState.projects.default.servers = {
      "persisted-server": persistedServer,
    };
    appState.servers = {
      "runtime-connected": runtimeConnected,
    };
    appState.selectedServer = "runtime-connected";

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "default",
      activeProjectServersFlat: [{ _id: "srv_1", name: "persisted-server" }],
    });

    expect(result.current.projectServers).toEqual({
      "persisted-server": expect.objectContaining({
        name: "persisted-server",
      }),
    });
    expect(result.current.projectServers).not.toHaveProperty(
      "runtime-connected"
    );
    expect(result.current.displayServerConfigs).toEqual({
      "persisted-server": expect.objectContaining({
        name: "persisted-server",
      }),
    });
    expect(result.current.displayServerConfigs).not.toHaveProperty(
      "runtime-connected"
    );
    expect(result.current.selectedMCPConfig).toBeUndefined();
  });

  it("carries the runtime failure reason onto a Convex-backed project row", () => {
    // BB-48: hosted cards read their entry from the Convex project catalog, so
    // a merge that copies `connectionStatus` but not `lastError` renders
    // "Failed" with nothing to explain it — and the toast that carried the
    // reason is already gone.
    const appState = createAppState();
    const persistedServer: ServerWithName = {
      name: "test-bad-url",
      config: {
        type: "http",
        url: "https://no-such-mcp-server.example/mcp",
      } as any,
      lastConnectionTime: new Date(),
      connectionStatus: "disconnected",
      retryCount: 0,
      enabled: true,
    };
    const normalized = {
      slug: "transport/enotfound",
      title: "Couldn't reach the MCP server",
    } as unknown as ServerWithName["lastNormalizedError"];
    // The OAuth trace rides the same projection: the card reads it to label
    // WHICH handshake step failed above the ErrorCard.
    const oauthTrace = {
      steps: [{ id: "discovery", status: "error" }],
    } as unknown as ServerWithName["lastOAuthTrace"];

    appState.projects.default.servers = {
      "test-bad-url": persistedServer,
    };
    appState.servers = {
      "test-bad-url": {
        ...persistedServer,
        connectionStatus: "failed",
        lastError: "Couldn't reach the MCP server (getaddrinfo ENOTFOUND).",
        lastNormalizedError: normalized,
        lastOAuthTrace: oauthTrace,
      },
    };

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "default",
      activeProjectServersFlat: [{ _id: "srv_1", name: "test-bad-url" }],
    });

    expect(result.current.projectServers["test-bad-url"]).toEqual(
      expect.objectContaining({
        connectionStatus: "failed",
        lastError: "Couldn't reach the MCP server (getaddrinfo ENOTFOUND).",
        lastNormalizedError: normalized,
        lastOAuthTrace: oauthTrace,
      })
    );
  });

  it("does not keep a failure reason once the runtime state is gone", () => {
    // The reason follows the runtime status: a reload leaves the row
    // "disconnected", and pairing that with a stale error would misreport a
    // server nobody has tried to reach yet in this session.
    const appState = createAppState();
    const persistedServer: ServerWithName = {
      name: "test-bad-url",
      config: {
        type: "http",
        url: "https://no-such-mcp-server.example/mcp",
      } as any,
      lastConnectionTime: new Date(),
      connectionStatus: "failed",
      retryCount: 0,
      enabled: true,
      lastError: "stale reason from a previous session",
      lastNormalizedError: {
        slug: "transport/enotfound",
        title: "stale normalized block",
      } as unknown as ServerWithName["lastNormalizedError"],
      lastOAuthTrace: {
        steps: [{ id: "discovery", status: "error" }],
      } as unknown as ServerWithName["lastOAuthTrace"],
    };

    appState.projects.default.servers = {
      "test-bad-url": persistedServer,
    };
    appState.servers = {};

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "default",
      activeProjectServersFlat: [{ _id: "srv_1", name: "test-bad-url" }],
    });

    // All three go together: a lingering normalized block or OAuth trace would
    // render the same stale ErrorCard the string was cleared to prevent.
    expect(result.current.projectServers["test-bad-url"]).toEqual(
      expect.objectContaining({
        connectionStatus: "disconnected",
        lastError: undefined,
        lastNormalizedError: undefined,
        lastOAuthTrace: undefined,
      })
    );
  });

  it("preserves runtime bearer-token state over a redacted Convex project row", () => {
    const appState = createAppState();
    const persistedServer: ServerWithName = {
      name: "persisted-server",
      config: {
        type: "http",
        url: "https://persisted.example.com/mcp",
      } as any,
      lastConnectionTime: new Date(),
      connectionStatus: "disconnected",
      retryCount: 0,
      enabled: true,
      hasHeaders: true,
    };
    const runtimeServer: ServerWithName = {
      ...persistedServer,
      connectionStatus: "connected",
      hasBearerToken: true,
    };

    appState.projects.default.servers = {
      "persisted-server": persistedServer,
    };
    appState.servers = {
      "persisted-server": runtimeServer,
    };

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "default",
      activeProjectServersFlat: [
        {
          _id: "srv_1",
          name: "persisted-server",
          hasHeaders: true,
        },
      ],
    });

    expect(
      result.current.projectServers["persisted-server"].hasBearerToken
    ).toBe(true);
  });
});

describe("useServerState OAuth callback failures", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, "", "/");
    window.isElectron = false;
    useClientConfigStore.setState({
      activeProjectId: null,
      defaultConfig: null,
      savedConfig: undefined,
      draftConfig: null,
      connectionDefaultsText: "{}",
      clientCapabilitiesText: "{}",
      clientCapabilitiesError: null,
      connectionDefaultsError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedConfig: undefined,
      isAwaitingRemoteEcho: false,
    });
    useHostContextStore.setState({
      activeProjectId: null,
      defaultHostContext: {},
      savedHostContext: undefined,
      draftHostContext: {},
      hostContextText: "{}",
      hostContextError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedHostContext: undefined,
      isAwaitingRemoteEcho: false,
    });
    getStoredTokensMock.mockReturnValue(undefined);
    testConnectionMock.mockResolvedValue({
      success: true,
      initInfo: null,
    });
    completeHostedOAuthCallbackMock.mockReset();
    completeHostedOAuthCallbackMock.mockResolvedValue({
      success: false,
      error: "Hosted OAuth callback should be mocked per test",
    });
    initiateOAuthMock.mockResolvedValue({ success: true });
    readStoredOAuthConfigMock.mockReturnValue({
      registryServerId: undefined,
      useRegistryOAuthProxy: false,
    });
    mockConvexQuery.mockImplementation(async (path) => path === "servers:getProjectServers" ? [{
      _id: "srv_demo", projectId: "project_default", name: "demo-server", useOAuth: true,
    }] : null);
    mockCreateServer.mockReset();
    mockCreateServerWithClientSecret.mockReset();
    mockUpdateServer.mockReset();
    mockUpdateServerWithClientSecret.mockReset();
    tryResolveProjectServerMock.mockReturnValue({
      projectId: "project_default",
      serverId: "srv_demo",
    });
  });

  it("persists the 2026 wire pin on a first-time OAuth completion with no prior config pin", async () => {
    // Regression: applyTokensFromOAuthFlow must stamp the persisted config from
    // the completed OAuth profile, or hosted connects (which read config pins,
    // not the OAuth profile) keep using the 2025 initialize path.
    reconnectServerMock.mockResolvedValueOnce({
      success: true,
      initInfo: null,
    });
    const appState = createAppState();
    for (const bucket of [
      appState.projects.default.servers,
      appState.servers,
    ]) {
      (bucket["demo-server"] as any).oauthFlowProfile = {
        serverUrl: "https://example.com/mcp",
        clientId: "",
        clientSecret: "",
        scopes: "",
        customHeaders: [],
        protocolVersion: "2026-07-28",
      };
    }
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState);

    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server",
        { accessToken: "access-token", clientId: "client-id" },
        "https://example.com/mcp"
      );
    });

    const successCall = dispatch.mock.calls.find(
      ([action]) => action?.type === "CONNECT_SUCCESS"
    );
    expect(successCall?.[0]?.config?.mcpProtocolVersion).toBe("2026-07-28");
  });

  it("records one connect outcome when the attempt ends", async () => {
    reconnectServerMock.mockResolvedValueOnce({ success: true, initInfo: null });
    analyticsTrackMock.mockClear();
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, createAppState());

    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server",
        { accessToken: "access-token", clientId: "client-id" },
        "https://example.com/mcp"
      );
    });

    const outcomes = analyticsTrackMock.mock.calls.filter(
      ([event]) => event === "server_connect_outcome"
    );
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0][1]).toMatchObject({ outcome: "success" });
  });

  it("imports debugger-applied OAuth tokens before reconnecting a synced server", async () => {
    reconnectServerMock.mockResolvedValueOnce({
      success: true,
      initInfo: null,
    });
    readStoredOAuthConfigMock.mockReturnValueOnce({
      registryServerId: "asana",
      useRegistryOAuthProxy: true,
      resourceUrl: "https://mcp.asana.com/sse",
    });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server",
        {
          accessToken: "access-token",
          refreshToken: "refresh-token",
          tokenType: "Bearer",
          expiresIn: 3600,
          clientId: "client-id",
          clientSecret: "client-secret",
        },
        "https://mcp.asana.com/sse"
      );
    });

    expect(importHostedOAuthTokensMock).toHaveBeenCalledWith({
      projectId: "project_default",
      serverId: "srv_demo",
      serverUrl: "https://mcp.asana.com/sse",
      oauthResourceUrl: "https://mcp.asana.com/sse",
      kind: "registry",
      registryServerId: "asana",
      useRegistryOAuthProxy: true,
      clientInformation: {
        clientId: "client-id",
        clientSecret: "client-secret",
      },
      tokens: {
        access_token: "access-token",
        refresh_token: "refresh-token",
        token_type: "Bearer",
        expires_in: 3600,
      },
    });
    expect(reconnectServerMock).toHaveBeenCalledWith(
      "srv_demo",
      expect.objectContaining({
        url: "https://mcp.asana.com/sse",
      }),
      expect.objectContaining({
        projectId: "project_default",
        serverName: "demo-server",
      })
    );
    expect(toastSuccess).toHaveBeenCalledWith("Connected to demo-server!");
    expect(mockUpdateServer).not.toHaveBeenCalled();
  });

  it.each(["none", "bearer", "xaa", "auto"] as const)(
    "persists OAuth before importing debugger tokens for a %s server",
    async (authMethod) => {
      const appState = createAppState();
      appState.servers["demo-server"].authMethod = authMethod;
      appState.servers["demo-server"].useOAuth = authMethod !== "auto";
      mockHostedMode.mockReturnValue(true);
      mockConvexQuery.mockResolvedValue([{ _id: "srv_demo", projectId: "project_default", name: "demo-server", authMethod, useOAuth: authMethod !== "auto" }]);
      const receipt = { expectedUpdatedAt: 10, previous: { authMethod, useOAuth: false, useXaa: false } };
      let finishSave!: () => void;
      mockUpdateServer.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishSave = () => resolve(receipt);
          }),
      );
      reconnectServerMock.mockResolvedValueOnce({
        success: true,
        initInfo: null,
      });
      const { result } = renderUseServerState(vi.fn(), appState);

      let connecting!: Promise<void>;
      act(() => {
        connecting = result.current.handleConnectWithTokensFromOAuthFlow(
          "demo-server",
          { accessToken: "access-token", clientId: "client-id" },
          "https://example.com/mcp",
        );
      });
      await waitFor(() =>
        expect(mockUpdateServer).toHaveBeenCalledWith({
          serverId: "srv_demo",
          projectId: "project_default",
          oauthImportTransition: { kind: "prepare" },
          authMethod: "oauth",
          useOAuth: true,
          useXaa: false,
        }),
      );
      expect(importHostedOAuthTokensMock).not.toHaveBeenCalled();
      expect(reconnectServerMock).not.toHaveBeenCalled();

      await act(async () => {
        finishSave();
        await connecting;
      });
      expect(importHostedOAuthTokensMock).toHaveBeenCalledOnce();
      expect(reconnectServerMock).toHaveBeenCalledOnce();
      expect(toastSuccess).toHaveBeenCalledWith("Connected to demo-server!");
    },
  );

  it("does not import tokens or reconnect if saving the OAuth method fails", async () => {
    const appState = createAppState();
    appState.servers["demo-server"].useOAuth = false;
    mockConvexQuery.mockResolvedValue([{ _id: "srv_demo", projectId: "project_default", useOAuth: false }]);
    mockUpdateServer.mockRejectedValueOnce(
      new Error("Could not save auth method"),
    );
    const { result } = renderUseServerState(vi.fn(), appState);

    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server",
        { accessToken: "access-token", clientId: "client-id" },
        "https://example.com/mcp",
      );
    });

    expect(importHostedOAuthTokensMock).not.toHaveBeenCalled();
    expect(reconnectServerMock).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      errorToastMessage("Connection failed: Could not save auth method"),
      { duration: 8000 },
    );
  });

  it.each([
    "handleConnectWithTokensFromOAuthFlow",
    "handleRefreshTokensFromOAuthFlow",
  ] as const)(
    "%s handles an import failure without an unhandled rejection",
    async (handler) => {
      importHostedOAuthTokensMock.mockRejectedValueOnce(
        new Error("Server does not require OAuth"),
      );
      const { result } = renderUseServerState(vi.fn());

      await act(async () => {
        await result.current[handler](
          "demo-server",
          { accessToken: "access-token", clientId: "client-id" },
          "https://example.com/mcp",
        );
      });

      expect(reconnectServerMock).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledWith(
        errorToastMessage(
          `${handler === "handleConnectWithTokensFromOAuthFlow" ? "Connection failed" : "Token refresh failed"}: Server does not require OAuth`,
        ),
        { duration: 8000 },
      );
      expect(toastSuccess).not.toHaveBeenCalled();
    },
  );

  it("uses the exact saved server even when another project's runtime has the same name", async () => {
    mockConvexQuery.mockResolvedValue([
      { _id: "srv_other", projectId: "other_project", name: "demo-server", useOAuth: true },
      { _id: "srv_demo", projectId: "project_default", name: "demo-server", useOAuth: false },
    ]);
    mockUpdateServer.mockResolvedValueOnce({
      expectedUpdatedAt: 10, previous: { authMethod: null, useOAuth: false, useXaa: null },
    });
    reconnectServerMock.mockResolvedValueOnce({ success: true, initInfo: null });
    const { result } = renderUseServerState(vi.fn());
    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server", { accessToken: "access-token", clientId: "client-id" }, "https://example.com/mcp",
      );
    });
    expect(mockUpdateServer).toHaveBeenCalledWith(expect.objectContaining({
      serverId: "srv_demo", projectId: "project_default", oauthImportTransition: { kind: "prepare" },
    }));
    expect(importHostedOAuthTokensMock).toHaveBeenCalledOnce();
  });

  it("rolls back a failed import with a conditional receipt and never switches local auth", async () => {
    const receipt = {
      expectedUpdatedAt: 10, previous: { authMethod: "none", useOAuth: false, useXaa: null },
    };
    mockConvexQuery.mockResolvedValue([{ _id: "srv_demo", projectId: "project_default", useOAuth: false }]);
    mockUpdateServer.mockResolvedValueOnce(receipt).mockResolvedValueOnce(null);
    importHostedOAuthTokensMock.mockRejectedValueOnce(new Error("Import failed"));
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);
    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server", { accessToken: "access-token", clientId: "client-id" }, "https://example.com/mcp",
      );
    });
    expect(mockUpdateServer).toHaveBeenNthCalledWith(2, {
      serverId: "srv_demo", projectId: "project_default",
      oauthImportTransition: { kind: "rollback", ...receipt },
    });
    expect(dispatch.mock.calls.some(([action]) => action.type === "UPSERT_SERVER")).toBe(false);
    expect(reconnectServerMock).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(errorToastMessage("Connection failed: Import failed"), { duration: 8000 });
  });

  it("refuses a target that is not in the resolved project", async () => {
    mockConvexQuery.mockResolvedValue([{ _id: "srv_demo", projectId: "other_project", useOAuth: false }]);
    const { result } = renderUseServerState(vi.fn());
    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server", { accessToken: "access-token", clientId: "client-id" }, "https://example.com/mcp",
      );
    });
    expect(mockUpdateServer).not.toHaveBeenCalled();
    expect(importHostedOAuthTokensMock).not.toHaveBeenCalled();
    expect(reconnectServerMock).not.toHaveBeenCalled();
  });

  it("preserves the 2026 wire pin through the stored-credential probe and CONNECT_SUCCESS", async () => {
    // Regression: handleConnect must not rebuild a URL-only config that drops
    // the OAuth-derived 2026 pin, and CONNECT_SUCCESS must persist the pinned
    // config (not a slim one) so later reconnects keep the wire era.
    testConnectionMock.mockResolvedValueOnce({ success: true, initInfo: null });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnect({
        name: "demo-server",
        type: "http",
        url: "https://example.com/mcp",
        useOAuth: true,
        oauthProtocolMode: "2026-07-28",
      } as any);
    });

    // Blocker 1: the probe carries the 2026 wire era.
    const probeArgs = testConnectionMock.mock.calls[0];
    expect(probeArgs?.[0]).toEqual(
      expect.objectContaining({ mcpProtocolVersion: "2026-07-28" })
    );
    expect(probeArgs?.[2]?.connectionDefaults?.mcpProtocolVersion).toBe(
      "2026-07-28"
    );

    // Blocker 2: CONNECT_SUCCESS persists the pinned canonical config.
    const successCall = dispatch.mock.calls.find(
      ([action]) => action?.type === "CONNECT_SUCCESS"
    );
    expect(successCall?.[0]?.config).toEqual(
      expect.objectContaining({ mcpProtocolVersion: "2026-07-28" })
    );
  });

  it("does not publish a late connect result after a runtime disconnect", async () => {
    let resolveConnection!: (value: { success: true; initInfo: null }) => void;
    testConnectionMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConnection = resolve;
        })
    );
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    let connectPromise!: Promise<void>;
    act(() => {
      connectPromise = result.current.handleConnect({
        name: "demo-server",
        type: "http",
        url: "https://example.com/mcp",
      } as any);
    });
    await waitFor(() => expect(testConnectionMock).toHaveBeenCalledOnce());

    act(() => result.current.handleRuntimeDisconnect("demo-server"));
    await act(async () => {
      resolveConnection({ success: true, initInfo: null });
      await connectPromise;
    });

    expect(dispatch).toHaveBeenCalledWith({
      type: "DISCONNECT",
      name: "demo-server",
    });
    expect(
      dispatch.mock.calls.some(
        ([action]) =>
          action.type === "CONNECT_SUCCESS" || action.type === "CONNECT_FAILURE"
      )
    ).toBe(false);
  });

  it("clears pending OAuth state when a runtime connect is canceled", () => {
    sessionStorage.setItem(
      "mcp-auto-oauth-escalated",
      JSON.stringify([
        "default::srv_demo",
        "default::name:demo-server",
      ])
    );
    localStorage.setItem("mcp-oauth-pending", "demo-server");
    localStorage.setItem("mcp-oauth-return-hash", "/playground");
    localStorage.setItem(
      "mcp-hosted-oauth-pending",
      JSON.stringify({
        surface: "project",
        projectId: "project_default",
        serverId: "srv_demo",
        serverName: "demo-server",
        serverUrl: "https://example.com/mcp",
        returnPath: "/playground",
        startedAt: Date.now(),
      })
    );
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    act(() => result.current.handleRuntimeDisconnect("demo-server"));

    expect(sessionStorage.getItem("mcp-auto-oauth-escalated")).toBe("[]");
    expect(localStorage.getItem("mcp-oauth-pending")).toBeNull();
    expect(localStorage.getItem("mcp-oauth-return-hash")).toBeNull();
    expect(localStorage.getItem("mcp-hosted-oauth-pending")).toBeNull();
  });

  describe("a sign-in the user cancelled", () => {
    function startSignIn(state: string) {
      localStorage.setItem("mcp-oauth-pending", "demo-server");
      localStorage.setItem("mcp-oauth-issued-state-demo-server", state);
      localStorage.setItem("mcp-verifier-demo-server", `verifier-${state}`);
      localStorage.setItem("mcp-oauth-flow-state-demo-server", "{}");
    }

    function deliverCallback(state: string, rerender: () => void) {
      act(() => {
        window.history.replaceState(
          {},
          "",
          `/oauth/callback?code=late-code&state=${state}`
        );
        captureOAuthCallbackFromUrl();
        rerender();
      });
    }

    it("clears this attempt's key, verifier and flow session", () => {
      startSignIn("cancelled-state");
      const { result } = renderUseServerState(vi.fn());

      act(() => result.current.handleRuntimeDisconnect("demo-server"));

      expect(localStorage.getItem("mcp-oauth-pending")).toBeNull();
      expect(localStorage.getItem("mcp-verifier-demo-server")).toBeNull();
      expect(
        localStorage.getItem("mcp-oauth-issued-state-demo-server")
      ).toBeNull();
      expect(localStorage.getItem("mcp-oauth-flow-state-demo-server")).toBeNull();
    });

    it("keeps no copy of its state in storage", () => {
      startSignIn("cancelled-state");
      const { result } = renderUseServerState(vi.fn());

      act(() => result.current.handleRuntimeDisconnect("demo-server"));

      const record = localStorage.getItem("mcp-oauth-abandoned-sign-in-hashes");
      expect(record).toContain("stateHash");
      expect(JSON.stringify({ ...localStorage })).not.toContain(
        "cancelled-state"
      );
    });

    it("still ends the sign-in when storage is too full to record it", () => {
      startSignIn("cancelled-state");
      const dispatch = vi.fn();
      const { result } = renderUseServerState(dispatch);
      const setItem = vi
        .spyOn(localStorage, "setItem")
        .mockImplementation(() => {
          throw new DOMException("full", "QuotaExceededError");
        });
      try {
        act(() => result.current.handleRuntimeDisconnect("demo-server"));
      } finally {
        setItem.mockRestore();
      }

      expect(localStorage.getItem("mcp-oauth-pending")).toBeNull();
      expect(dispatch).toHaveBeenCalledWith({
        type: "DISCONNECT",
        name: "demo-server",
      });
    });

    it("answers its late callback with a plain message and changes nothing", async () => {
      resetOAuthCallbackInboxForTests();
      startSignIn("cancelled-state");
      const dispatch = vi.fn();
      const { result, rerender } = renderUseServerState(dispatch);
      act(() => result.current.handleRuntimeDisconnect("demo-server"));
      dispatch.mockClear();

      deliverCallback("cancelled-state", rerender);

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          errorToastMessage(
            "This sign-in was canceled or timed out. Reconnect the server to sign in again."
          ),
          { duration: 8000 }
        )
      );
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(handleOAuthCallbackMock).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(window.location.pathname).toBe("/servers");
    });

    it("leaves the newer sign-in alone when the cancelled one's tab finishes", async () => {
      resetOAuthCallbackInboxForTests();
      startSignIn("cancelled-state");
      const dispatch = vi.fn();
      const { result, rerender } = renderUseServerState(dispatch);
      act(() => result.current.handleRuntimeDisconnect("demo-server"));
      startSignIn("newer-state");
      dispatch.mockClear();

      deliverCallback("cancelled-state", rerender);

      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
      expect(handleOAuthCallbackMock).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(localStorage.getItem("mcp-oauth-pending")).toBe("demo-server");
      expect(localStorage.getItem("mcp-oauth-issued-state-demo-server")).toBe(
        "newer-state"
      );
      expect(localStorage.getItem("mcp-oauth-flow-state-demo-server")).toBe(
        "{}"
      );
    });

    it("still answers its late callback after the app reloads", async () => {
      resetOAuthCallbackInboxForTests();
      startSignIn("cancelled-state");
      const first = renderUseServerState(vi.fn());
      act(() => first.result.current.handleRuntimeDisconnect("demo-server"));
      first.unmount();
      const dispatch = vi.fn();
      const { rerender } = renderUseServerState(dispatch);

      deliverCallback("cancelled-state", rerender);

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          errorToastMessage(
            "This sign-in was canceled or timed out. Reconnect the server to sign in again."
          ),
          { duration: 8000 }
        )
      );
      expect(handleOAuthCallbackMock).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    });

    it("answers the late callback of a removed server with the same message", async () => {
      resetOAuthCallbackInboxForTests();
      startSignIn("removed-state");
      const { result, rerender } = renderUseServerState(vi.fn());
      await act(() => result.current.handleRemoveServer("demo-server"));

      deliverCallback("removed-state", rerender);

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          errorToastMessage(
            "This sign-in was canceled or timed out. Reconnect the server to sign in again."
          ),
          { duration: 8000 }
        )
      );
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(handleOAuthCallbackMock).not.toHaveBeenCalled();
    });

    it("does not finish a sign-in cancelled while its code is being exchanged", async () => {
      resetOAuthCallbackInboxForTests();
      startSignIn("current-state");
      let finishExchange!: (value: unknown) => void;
      handleOAuthCallbackMock.mockReturnValueOnce(
        new Promise((resolve) => {
          finishExchange = resolve;
        })
      );
      const dispatch = vi.fn();
      const { result, rerender } = renderUseServerState(dispatch);

      deliverCallback("current-state", rerender);
      await waitFor(() => expect(handleOAuthCallbackMock).toHaveBeenCalled());
      act(() => result.current.handleRuntimeDisconnect("demo-server"));
      await act(async () => {
        finishExchange({
          success: true,
          serverName: "demo-server",
          serverConfig: { url: "https://example.com/mcp" },
        });
        await flushAsyncWork();
      });

      const types = dispatch.mock.calls.map(([action]) => action.type);
      expect(types).not.toContain("CONNECT_SUCCESS");
      expect(types).not.toContain("CONNECT_FAILURE");
    });
  });

  describe("a callback from an older attempt while a newer sign-in waits", () => {
    // Nothing in memory names the older attempt, as after a renderer reload:
    // only the newer attempt's issued state in storage tells them apart.
    function startNewerSignIn() {
      localStorage.setItem("mcp-oauth-pending", "demo-server");
      localStorage.setItem("mcp-oauth-issued-state-demo-server", "newer-state");
      localStorage.setItem("mcp-verifier-demo-server", "verifier-newer");
      localStorage.setItem("mcp-oauth-return-hash", "/playground");
    }

    function deliver(query: string, rerender: () => void) {
      act(() => {
        window.history.replaceState({}, "", `/oauth/callback?${query}`);
        captureOAuthCallbackFromUrl();
        rerender();
      });
    }

    function expectNewerSignInUntouched(dispatch: ReturnType<typeof vi.fn>) {
      expect(dispatch).not.toHaveBeenCalled();
      expect(localStorage.getItem("mcp-oauth-pending")).toBe("demo-server");
      expect(localStorage.getItem("mcp-oauth-issued-state-demo-server")).toBe(
        "newer-state"
      );
      expect(localStorage.getItem("mcp-verifier-demo-server")).toBe(
        "verifier-newer"
      );
      expect(localStorage.getItem("mcp-oauth-return-hash")).toBe("/playground");
    }

    it("ignores the older attempt's code and returns to where the newer one started", async () => {
      resetOAuthCallbackInboxForTests();
      startNewerSignIn();
      const dispatch = vi.fn();
      const { rerender } = renderUseServerState(dispatch);

      deliver("code=older-code&state=older-state", rerender);

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          errorToastMessage(
            "This sign-in was replaced by a newer one. Finish that one in your browser."
          ),
          { duration: 8000 }
        )
      );
      expect(handleOAuthCallbackMock).not.toHaveBeenCalled();
      expectNewerSignInUntouched(dispatch);
      expect(window.location.pathname).toBe("/playground");
    });

    it("does not fail a newer sign-in started while a denial is being read", async () => {
      resetOAuthCallbackInboxForTests();
      startNewerSignIn();
      const dispatch = vi.fn();
      const { result, rerender } = renderUseServerState(dispatch);

      deliver("error=access_denied&state=newer-state", rerender);
      act(() => result.current.handleRuntimeDisconnect("demo-server"));
      localStorage.setItem("mcp-oauth-pending", "demo-server");
      localStorage.setItem("mcp-oauth-issued-state-demo-server", "newest");

      await waitFor(() => expect(window.location.pathname).not.toContain("oauth"));
      expect(dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "CONNECT_FAILURE" })
      );
      expect(toastError).not.toHaveBeenCalled();
      expect(localStorage.getItem("mcp-oauth-pending")).toBe("demo-server");
    });

    it("leaves a newer callback's page alone when an older denial settles", async () => {
      resetOAuthCallbackInboxForTests();
      startNewerSignIn();
      const restoreActiveOrganizationId = vi.fn();
      const { rerender } = renderUseServerState(vi.fn(), createAppState(), {
        restoreActiveOrganizationId,
      });
      handleOAuthCallbackMock.mockReturnValueOnce(new Promise(() => {}));
      let finishDigest!: (digest: ArrayBuffer) => void;
      vi.spyOn(crypto.subtle, "digest").mockReturnValueOnce(
        new Promise((resolve) => {
          finishDigest = resolve;
        })
      );

      deliver("error=access_denied&state=newer-state", rerender);
      localStorage.setItem("mcp-oauth-issued-state-demo-server", "newest");
      deliver("code=newest-code&state=newest", rerender);
      await act(async () => {
        finishDigest(new ArrayBuffer(32));
        await flushAsyncWork();
      });
      vi.mocked(crypto.subtle.digest).mockRestore();

      expect(handleOAuthCallbackMock).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe("/oauth/callback");
      expect(restoreActiveOrganizationId).not.toHaveBeenCalled();
    });

    it("ignores the older attempt's denial", async () => {
      resetOAuthCallbackInboxForTests();
      startNewerSignIn();
      const dispatch = vi.fn();
      const { rerender } = renderUseServerState(dispatch);

      deliver("error=access_denied&state=older-state", rerender);

      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
      expect(toastError).not.toHaveBeenCalledWith(
        expect.stringContaining("access_denied"),
        expect.anything()
      );
      expectNewerSignInUntouched(dispatch);
    });

    it.each([
      [
        "an error, keeping only its code",
        "error=access_denied&error_description=Call+555-0100+to+restore+access",
        "MCPJam couldn't confirm that this response belongs to your sign-in (access_denied). Reconnect to try again.",
      ],
      [
        "an error whose code is a sentence",
        "error=Call+555-0100",
        "MCPJam couldn't confirm that this response belongs to your sign-in. Reconnect to try again.",
      ],
      [
        "a code, which is never redeemed",
        "code=stateless-code",
        "MCPJam couldn't confirm that this response belongs to your sign-in. Reconnect to try again.",
      ],
      [
        "an empty state",
        "code=stateless-code&state=",
        "MCPJam couldn't confirm that this response belongs to your sign-in. Reconnect to try again.",
      ],
      [
        "nothing but the marker, after a reload",
        "oauth_pending=1",
        "The authorization response was no longer available after the page reloaded. Start the connection again.",
      ],
    ])(
      "fails the sign-in when the callback has no state: %s",
      async (_case, query, message) => {
        resetOAuthCallbackInboxForTests();
        startNewerSignIn();
        const dispatch = vi.fn();
        const { rerender } = renderUseServerState(dispatch);

        deliver(query, rerender);

        await waitFor(() =>
          expect(dispatch).toHaveBeenCalledWith(
            expect.objectContaining({
              type: "CONNECT_FAILURE",
              name: "demo-server",
              error: message,
            })
          )
        );
        expect(toastError).toHaveBeenCalledTimes(1);
        expect(toastError).toHaveBeenCalledWith(
          errorToastMessage(`OAuth authorization failed: ${message}`),
          { duration: 8000 }
        );
        expect(handleOAuthCallbackMock).not.toHaveBeenCalled();
      }
    );
  });

  describe("a reconnect while a sign-in exchanges its code", () => {
    type Status = "disconnected" | "failed" | "connected";

    function renderExchange(initial?: "disconnected") {
      resetOAuthCallbackInboxForTests();
      localStorage.setItem("mcp-oauth-pending", "demo-server");
      localStorage.setItem("mcp-oauth-issued-state-demo-server", "the-state");
      let finishExchange!: (value: unknown) => void;
      handleOAuthCallbackMock.mockReturnValueOnce(
        new Promise((resolve) => {
          finishExchange = resolve;
        })
      );
      testConnectionMock.mockResolvedValue({ success: true, initInfo: null });
      const dispatch = vi.fn();
      const appState: AppState = { ...createAppState(), servers: {} };
      const options = { effectiveProjects: {} as AppState["projects"] };
      const list = (status: Status) => {
        const { projects, servers } = createAppState();
        servers["demo-server"].connectionStatus = status;
        appState.servers = servers;
        options.effectiveProjects = projects;
      };
      if (initial) list(initial);
      const { result, rerender } = renderUseServerState(
        dispatch,
        appState,
        options
      );
      return {
        dispatch,
        result,
        deliver: async () => {
          act(() => {
            window.history.replaceState(
              {},
              "",
              "/oauth/callback?code=the-code&state=the-state"
            );
            captureOAuthCallbackFromUrl();
            rerender();
          });
          await waitFor(() =>
            expect(handleOAuthCallbackMock).toHaveBeenCalled()
          );
        },
        list: (status: Status) => {
          list(status);
          act(() => rerender());
        },
        /** What the exchange runs before it saves the tokens. */
        beforeSavingTokens: () =>
          handleOAuthCallbackMock.mock.calls.at(-1)![1].assertProjectAccess(),
        finish: () =>
          act(async () => {
            finishExchange({
              success: true,
              serverName: "demo-server",
              serverConfig: { url: "https://example.com/mcp" },
            });
            await flushAsyncWork();
          }),
      };
    }

    it.each(["disconnected", "failed"] as const)(
      "auto-connect waits for the sign-in when the list arrives with the server %s",
      async (status) => {
        const exchange = renderExchange();
        await exchange.deliver();
        exchange.list(status);

        const ready = exchange.result.current.ensureServersReady(
          ["demo-server"],
          { automatic: true }
        );
        // Longer than a disconnected server is given to start connecting.
        await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
        expect(reconnectServerMock).not.toHaveBeenCalled();
        expect(exchange.beforeSavingTokens).not.toThrow();

        await exchange.finish();
        expect(exchange.dispatch).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "CONNECT_SUCCESS",
            name: "demo-server",
          })
        );
        exchange.list("connected");
        expect((await ready).readyServerNames).toEqual(["demo-server"]);
      }
    );

    it("keeps the sign-in when the check queue drops an earlier auto-connect", async () => {
      reconnectServerMock.mockImplementationOnce(
        (_id: string, _config: unknown, { queueSignal }: any) =>
          new Promise((_resolve, reject) =>
            queueSignal.addEventListener("abort", () =>
              reject(queueSignal.reason)
            )
          )
      );
      const exchange = renderExchange("disconnected");
      const ready = exchange.result.current.ensureServersReady(
        ["demo-server"],
        { automatic: true }
      );
      await waitFor(() => expect(reconnectServerMock).toHaveBeenCalled());

      await exchange.deliver();
      act(() => serverCheckQueue.cancelAll());

      expect(exchange.beforeSavingTokens).not.toThrow();
      await exchange.finish();
      exchange.list("connected");
      expect((await ready).readyServerNames).toEqual(["demo-server"]);
    });

    it("a reconnect the user starts replaces the sign-in", async () => {
      reconnectServerMock.mockResolvedValue({ success: true } as any);
      const exchange = renderExchange();
      await exchange.deliver();
      exchange.list("disconnected");

      await act(() => exchange.result.current.handleReconnect("demo-server"));

      expect(reconnectServerMock).toHaveBeenCalled();
      expect(exchange.beforeSavingTokens).toThrow(
        "OAuth callback was canceled."
      );
    });
  });

  describe("sign-in timeout", () => {
    // Fake timers do not drive AbortSignal.timeout, so each test fires the
    // sign-in clock itself.
    let elapseSignInTimeout: () => void;

    beforeEach(async () => {
      const clock = new AbortController();
      elapseSignInTimeout = () => clock.abort();
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
        ms === SIGN_IN_TIMEOUT_MS ? clock.signal : timeout(ms)
      );
      const { reconnectServer } = await import("@/state/mcp-api");
      vi.mocked(reconnectServer).mockResolvedValueOnce({
        success: false,
        error: "Authorization required",
        oauthRequired: true,
      });
      const { ensureAuthorizedForReconnect } = await import(
        "@/state/oauth-orchestrator"
      );
      vi.mocked(ensureAuthorizedForReconnect).mockImplementationOnce(
        async (_server, options) => {
          localStorage.setItem("mcp-oauth-pending", "demo-server");
          localStorage.setItem(
            "mcp-oauth-issued-state-demo-server",
            "slow-state"
          );
          localStorage.setItem("mcp-verifier-demo-server", "verifier");
          options?.onAuthorizationRedirect?.();
          return { kind: "redirect" };
        }
      );
    });

    afterEach(() => {
      vi.mocked(AbortSignal.timeout).mockRestore();
    });

    async function openSignIn() {
      const dispatch = vi.fn();
      const rendered = renderUseServerState(dispatch);
      await act(() => rendered.result.current.handleReconnect("demo-server"));
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "UPSERT_SERVER",
          server: expect.objectContaining({ connectionStatus: "oauth-flow" }),
        })
      );
      return { dispatch, ...rendered };
    }

    it("fails a sign-in still waiting after 10 minutes and clears its key", async () => {
      const { dispatch } = await openSignIn();

      act(() => elapseSignInTimeout());

      expect(dispatch).toHaveBeenCalledWith({
        type: "CONNECT_FAILURE",
        name: "demo-server",
        error: SIGN_IN_TIMED_OUT_MESSAGE,
        normalized: expect.objectContaining({
          slug: "auth/sign_in_timed_out",
          title: "Sign-in timed out",
        }),
      });
      expect(localStorage.getItem("mcp-oauth-pending")).toBeNull();
      expect(localStorage.getItem("mcp-verifier-demo-server")).toBeNull();
    });

    it("does not time out a sign-in whose callback arrived first", async () => {
      resetOAuthCallbackInboxForTests();
      handleOAuthCallbackMock.mockReturnValueOnce(new Promise(() => {}));
      const { dispatch, rerender } = await openSignIn();

      act(() => {
        window.history.replaceState(
          {},
          "",
          "/oauth/callback?code=slow-code&state=slow-state"
        );
        captureOAuthCallbackFromUrl();
        rerender();
      });
      expect(handleOAuthCallbackMock).toHaveBeenCalled();
      act(() => elapseSignInTimeout());

      expect(dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ error: SIGN_IN_TIMED_OUT_MESSAGE })
      );
      expect(localStorage.getItem("mcp-oauth-pending")).toBe("demo-server");
    });

    it("keeps the error of a sign-in that already failed", async () => {
      const appState = createAppState();
      const dispatch = vi.fn();
      const { result, rerender } = renderUseServerState(dispatch, appState);
      await act(() => result.current.handleReconnect("demo-server"));
      const failed = createAppState().servers;
      failed["demo-server"].connectionStatus = "failed";
      appState.servers = failed;
      rerender();

      act(() => elapseSignInTimeout());

      expect(dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ error: SIGN_IN_TIMED_OUT_MESSAGE })
      );
    });

    it("leaves a server alone that connected without the browser", async () => {
      testConnectionMock
        .mockResolvedValueOnce({
          success: false,
          error: "No hosted OAuth credential found",
        })
        .mockResolvedValueOnce({ success: true, initInfo: null });
      initiateOAuthMock.mockResolvedValueOnce({
        success: true,
        serverConfig: { url: "https://example.com/mcp" },
      });
      const appState = createAppState();
      const dispatch = vi.fn((action: AppAction) => {
        appState.servers = appReducer(appState, action).servers;
      });
      const { result, rerender } = renderUseServerState(dispatch, appState);
      await act(() => result.current.handleReconnect("demo-server"));
      rerender();
      expect(appState.servers["demo-server"].connectionStatus).toBe(
        "oauth-flow"
      );
      await act(() =>
        result.current.handleConnect({
          name: "demo-server",
          type: "http",
          url: "https://example.com/mcp",
          useOAuth: true,
        })
      );
      rerender();
      expect(appState.servers["demo-server"].connectionStatus).toBe(
        "connected"
      );

      act(() => elapseSignInTimeout());

      expect(appState.servers["demo-server"].connectionStatus).toBe(
        "connected"
      );
    });

    it("keeps the error of a callback that had no state", async () => {
      resetOAuthCallbackInboxForTests();
      const appState = createAppState();
      const dispatch = vi.fn((action: AppAction) => {
        appState.servers = appReducer(appState, action).servers;
      });
      const { result, rerender } = renderUseServerState(dispatch, appState);
      await act(() => result.current.handleReconnect("demo-server"));
      rerender();
      act(() => {
        window.history.replaceState({}, "", "/oauth/callback?error=denied");
        captureOAuthCallbackFromUrl();
        rerender();
      });
      await waitFor(() =>
        expect(appState.servers["demo-server"].connectionStatus).toBe("failed")
      );
      rerender();

      act(() => elapseSignInTimeout());

      expect(appState.servers["demo-server"].lastError).toContain(
        "couldn't confirm that this response"
      );
    });

    it("does not time out a sign-in the user canceled", async () => {
      const { dispatch, result } = await openSignIn();

      act(() => result.current.handleRuntimeDisconnect("demo-server"));
      act(() => elapseSignInTimeout());

      expect(dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ error: SIGN_IN_TIMED_OUT_MESSAGE })
      );
    });
  });

  it("clears the Auto escalation marker under the identity the hook writes", () => {
    sessionStorage.setItem(
      "mcp-auto-oauth-escalated",
      JSON.stringify(["default::srv_demo", "default::name:demo-server"]),
    );
    const { result } = renderUseServerState(vi.fn());

    act(() => result.current.clearAutoOAuthEscalation("demo-server"));

    expect(sessionStorage.getItem("mcp-auto-oauth-escalated")).toBe("[]");
  });

  it("does not resurrect a stale 2026 pin when the form downgrades to 2025", async () => {
    // Regression: switching an existing OAuth server from 2026 back to 2025
    // must not recover the stale 2026 pin from the stored server.config /
    // oauthFlowProfile. The authoritative pending form entry (unpinned 2025)
    // wins over stored state.
    const appState = createAppState();
    for (const bucket of [
      appState.projects.default.servers,
      appState.servers,
    ]) {
      bucket["demo-server"].config = {
        type: "http",
        url: "https://example.com/mcp",
        mcpProtocolVersion: "2026-07-28",
      } as any;
      (bucket["demo-server"] as any).oauthFlowProfile = {
        serverUrl: "https://example.com/mcp",
        clientId: "",
        clientSecret: "",
        scopes: "",
        customHeaders: [],
        protocolVersion: "2026-07-28",
      };
    }

    testConnectionMock.mockResolvedValueOnce({ success: true, initInfo: null });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState);

    await act(async () => {
      await result.current.handleConnect({
        name: "demo-server",
        type: "http",
        url: "https://example.com/mcp",
        useOAuth: true,
        oauthProtocolMode: "2025-11-25",
      } as any);
    });

    const probeArgs = testConnectionMock.mock.calls[0];
    expect(probeArgs?.[2]?.connectionDefaults?.mcpProtocolVersion).not.toBe(
      "2026-07-28"
    );
    const successCall = dispatch.mock.calls.find(
      ([action]) => action?.type === "CONNECT_SUCCESS"
    );
    expect(successCall?.[0]?.config?.mcpProtocolVersion).not.toBe("2026-07-28");
    // The profile must also be refreshed so a later reconnect's OAuth-profile
    // fallback doesn't revive 2026 from stale state.
    expect(successCall?.[0]?.oauthFlowProfile?.protocolVersion).not.toBe(
      "2026-07-28"
    );
  });

  it("imports debugger-applied OAuth tokens before reconnecting in hosted mode", async () => {
    mockHostedMode.mockReturnValue(true);
    reconnectServerMock.mockResolvedValueOnce({
      success: true,
      initInfo: null,
    });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server",
        {
          accessToken: "hosted-access-token",
          tokenType: "Bearer",
          expiresIn: 3600,
          clientId: "hosted-client-id",
        },
        "https://hosted.example.com/mcp"
      );
    });

    expect(importHostedOAuthTokensMock).toHaveBeenCalledWith({
      projectId: "project_default",
      serverId: "srv_demo",
      serverUrl: "https://hosted.example.com/mcp",
      kind: "generic",
      clientInformation: {
        clientId: "hosted-client-id",
      },
      tokens: {
        access_token: "hosted-access-token",
        token_type: "Bearer",
        expires_in: 3600,
      },
    });
    expect(reconnectServerMock).toHaveBeenCalledWith(
      "srv_demo",
      expect.objectContaining({ url: "https://hosted.example.com/mcp" }),
      expect.objectContaining({
        projectId: "project_default",
        serverName: "demo-server",
      })
    );
    expect(localStorage.getItem("mcp-client-demo-server")).toBeNull();
    expect(localStorage.getItem("mcp-serverUrl-demo-server")).toBeNull();
    expect(toastSuccess).toHaveBeenCalledWith("Connected to demo-server!");
  });

  it("forwards the discovered authorization server url so the hosted backend can refresh unreachable (e.g. localhost) targets", async () => {
    mockHostedMode.mockReturnValue(true);
    reconnectServerMock.mockResolvedValueOnce({
      success: true,
      initInfo: null,
    });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server",
        {
          accessToken: "hosted-access-token",
          tokenType: "Bearer",
          expiresIn: 300,
          clientId: "hosted-client-id",
          authorizationServerUrl: "http://127.0.0.1:8000",
        },
        "http://127.0.0.1:8000/mcp"
      );
    });

    expect(importHostedOAuthTokensMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverUrl: "http://127.0.0.1:8000/mcp",
        authorizationServerUrl: "http://127.0.0.1:8000",
      })
    );
  });

  it("warns after hosted connect when the authorization server is on a private address", async () => {
    mockHostedMode.mockReturnValue(true);
    reconnectServerMock.mockResolvedValueOnce({
      success: true,
      initInfo: null,
    });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server",
        {
          accessToken: "hosted-access-token",
          tokenType: "Bearer",
          expiresIn: 300,
          clientId: "hosted-client-id",
          authorizationServerUrl: "http://127.0.0.1:8000",
        },
        "http://127.0.0.1:8000/mcp"
      );
    });

    expect(toastSuccess).toHaveBeenCalledWith("Connected to demo-server!");
    expect(toastWarning).toHaveBeenCalledWith(
      expect.stringContaining("hosted web app can’t renew this connection automatically")
    );
  });

  it("does not warn after hosted connect when the authorization server is publicly reachable", async () => {
    mockHostedMode.mockReturnValue(true);
    reconnectServerMock.mockResolvedValueOnce({
      success: true,
      initInfo: null,
    });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server",
        {
          accessToken: "hosted-access-token",
          tokenType: "Bearer",
          expiresIn: 300,
          clientId: "hosted-client-id",
          authorizationServerUrl: "https://auth.example.com",
        },
        "http://127.0.0.1:8000/mcp"
      );
    });

    expect(toastSuccess).toHaveBeenCalledWith("Connected to demo-server!");
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it("does not warn about refresh outside hosted mode even for a localhost authorization server", async () => {
    mockHostedMode.mockReturnValue(false);
    reconnectServerMock.mockResolvedValueOnce({
      success: true,
      initInfo: null,
    });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnectWithTokensFromOAuthFlow(
        "demo-server",
        {
          accessToken: "local-access-token",
          tokenType: "Bearer",
          expiresIn: 300,
          clientId: "local-client-id",
          authorizationServerUrl: "http://127.0.0.1:8000",
        },
        "http://127.0.0.1:8000/mcp"
      );
    });

    expect(toastSuccess).toHaveBeenCalledWith("Connected to demo-server!");
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it("marks the pending server as failed when authorization is denied", async () => {
    localStorage.setItem("mcp-oauth-pending", "demo-server");
    localStorage.setItem("mcp-oauth-return-hash", "#demo-server");
    window.history.replaceState(
      {},
      "",
      "/oauth/callback?error=access_denied&error_description=User%20denied%20access"
    );

    const dispatch = vi.fn();
    renderUseServerState(dispatch);

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "CONNECT_FAILURE",
        name: "demo-server",
        error: "access_denied: User denied access",
        normalized: expect.objectContaining({ slug: expect.any(String) }),
      });
    });

    expect(toastError).toHaveBeenCalledWith(
      errorToastMessage(
        "OAuth authorization failed: access_denied: User denied access"
      ),
      { duration: 8000 }
    );
    expect(localStorage.getItem("mcp-oauth-pending")).toBeNull();
    expect(window.location.pathname).toBe("/servers");
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("");
  });

  it("still leaves a denied callback when settling it fails", async () => {
    localStorage.setItem("mcp-oauth-pending", "demo-server");
    window.history.replaceState(
      {},
      "",
      "/oauth/callback?error=access_denied&error_description=User%20denied%20access",
    );
    hasAuthChallengeAwaitingCallbackMock.mockImplementationOnce(() => {
      throw new Error("ledger unavailable");
    });

    renderUseServerState(vi.fn());

    await waitFor(() => expect(window.location.pathname).toBe("/servers"));
    expect(window.location.search).toBe("");
  });

  it("marks the pending server as failed when token exchange fails after redirect", async () => {
    localStorage.setItem("mcp-oauth-pending", "demo-server");
    localStorage.setItem("mcp-oauth-return-hash", "#demo-server");
    handleOAuthCallbackMock.mockResolvedValue({
      success: false,
      error: "Token exchange failed",
    });
    window.history.replaceState({}, "", "/oauth/callback?code=test-code");

    const dispatch = vi.fn();
    renderUseServerState(dispatch);

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "CONNECT_FAILURE",
        name: "demo-server",
        error: "Token exchange failed",
        normalized: expect.objectContaining({ slug: expect.any(String) }),
      });
    });

    expect(toastError).toHaveBeenCalledWith(
      errorToastMessage("Error completing OAuth flow: Token exchange failed"),
      { duration: 8000 }
    );
    expect(localStorage.getItem("mcp-oauth-pending")).toBeNull();
  });

  it("bounces browser OAuth callbacks back into Electron when the OAuth state is tagged for desktop", async () => {
    window.isElectron = false;
    window.history.replaceState(
      {},
      "",
      "/oauth/callback?code=test-code&state=electron_mcp:test-state"
    );

    expect(buildElectronMcpCallbackUrl()).toBe(
      "mcpjam://oauth/callback?flow=mcp&code=test-code&state=electron_mcp%3Atest-state"
    );
  });

  it("defers Electron-tagged browser callbacks to the App-level desktop return notice", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    window.isElectron = false;
    window.history.replaceState(
      {},
      "",
      "/oauth/callback?code=test-code&state=electron_mcp:test-state"
    );

    try {
      const dispatch = vi.fn();
      renderUseServerState(dispatch);
      await flushAsyncWork();

      expect(handleOAuthCallbackMock).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(consoleErrorSpy).not.toHaveBeenCalledWith(
        "Not implemented: navigation to another Document"
      );
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("completes Electron in-app fallback callbacks in the renderer", async () => {
    window.isElectron = true;
    localStorage.setItem("mcp-oauth-pending", "demo-server");
    localStorage.setItem("mcp-oauth-return-hash", "#demo-server");
    handleOAuthCallbackMock.mockResolvedValue({
      success: true,
      serverName: "demo-server",
      serverConfig: {
        type: "http",
        url: "https://example.com/mcp",
      },
    });
    window.history.replaceState(
      {},
      "",
      "/oauth/callback?code=test-code&state=electron_mcp:test-state"
    );

    expect(buildElectronMcpCallbackUrl()).toBeNull();

    const dispatch = vi.fn();
    renderUseServerState(dispatch);

    await waitFor(() => {
      expect(handleOAuthCallbackMock).toHaveBeenCalledWith(
        "test-code",
        expect.objectContaining({
          onTraceUpdate: expect.any(Function),
        })
      );
    });
    await waitFor(() => {
      expect(toastSuccess).toHaveBeenCalledWith(
        "OAuth connection successful! Connected to demo-server."
      );
    });

    expect(window.location.pathname).toBe("/servers");
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("");
    expect(localStorage.getItem("mcp-oauth-pending")).toBeNull();
  });

  it("ignores regular browser OAuth callbacks that are not tagged for Electron", () => {
    window.isElectron = false;
    window.history.replaceState(
      {},
      "",
      "/oauth/callback?code=test-code&state=test-state"
    );

    expect(buildElectronMcpCallbackUrl()).toBeNull();
  });

  it("detects retryable transport errors after OAuth", () => {
    expect(
      shouldRetryOAuthConnectionFailure(
        "Streamable HTTP error: Request timed out. SSE error: SSE error: Non-200 status code (404)."
      )
    ).toBe(true);
    expect(
      shouldRetryOAuthConnectionFailure(
        "SSE error: Non-200 status code returned by server: 404"
      )
    ).toBe(true);
    expect(
      shouldRetryOAuthConnectionFailure(
        "OAuth failed with invalid_client from the authorization server"
      )
    ).toBe(false);
  });

  it("retries transient connection failures once after a successful OAuth callback", async () => {
    vi.useFakeTimers();

    localStorage.setItem("mcp-oauth-pending", "demo-server");
    localStorage.setItem(
      "mcp-serverUrl-demo-server",
      "https://example.com/mcp"
    );
    localStorage.setItem("mcp-oauth-return-hash", "#demo-server");
    window.history.replaceState({}, "", "/oauth/callback?code=test-code");

    handleOAuthCallbackMock.mockResolvedValue({
      success: true,
      serverName: "demo-server",
      serverConfig: {
        url: "https://example.com/mcp",
        requestInit: {
          headers: {
            Authorization: "Bearer token",
          },
        },
      },
    });
    getStoredTokensMock.mockReturnValue({
      access_token: "token",
    } as any);
    testConnectionMock
      .mockResolvedValueOnce({
        success: false,
        error:
          'Connection failed for server demo-server: Failed to connect to MCP server "demo-server" using HTTP transports. Streamable HTTP error: Request timed out. SSE error: SSE error: Non-200 status code (404).',
      } as any)
      .mockResolvedValueOnce({
        success: true,
        initInfo: null,
      } as any);

    try {
      const dispatch = vi.fn();
      renderUseServerState(dispatch);

      await act(async () => {
        await flushAsyncWork();
      });

      expect(handleOAuthCallbackMock).toHaveBeenCalledWith(
        "test-code",
        expect.objectContaining({
          onTraceUpdate: expect.any(Function),
        })
      );
      expect(testConnectionMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
        await flushAsyncWork();
      });

      expect(testConnectionMock).toHaveBeenCalledTimes(2);

      expect(toastSuccess).toHaveBeenCalledWith(
        "OAuth connection successful! Connected to demo-server."
      );
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_SUCCESS",
          name: "demo-server",
        })
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores the app root after a successful browser OAuth callback", async () => {
    localStorage.setItem("mcp-oauth-pending", "demo-server");
    localStorage.setItem("mcp-oauth-return-hash", "#demo-server");
    handleOAuthCallbackMock.mockResolvedValue({
      success: true,
      serverName: "demo-server",
      serverConfig: {
        type: "http",
        url: "https://example.com/mcp",
      },
    });
    window.history.replaceState({}, "", "/oauth/callback?code=test-code");

    const dispatch = vi.fn();
    renderUseServerState(dispatch);

    await waitFor(() => {
      expect(toastSuccess).toHaveBeenCalledWith(
        "OAuth connection successful! Connected to demo-server."
      );
    });

    expect(window.location.pathname).toBe("/servers");
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("");
  });

  it("completes a callback whose answer main.tsx moved into the inbox, then consumes it", async () => {
    resetOAuthCallbackInboxForTests();
    localStorage.setItem("mcp-oauth-pending", "demo-server");
    localStorage.setItem("mcp-oauth-return-hash", "#demo-server");
    handleOAuthCallbackMock.mockResolvedValue({
      success: true,
      serverName: "demo-server",
      serverConfig: {
        type: "http",
        url: "https://example.com/mcp",
      },
    });
    window.history.replaceState({}, "", "/oauth/callback?code=inbox-code");
    captureOAuthCallbackFromUrl();
    // What the hook sees in production: no code in the address bar.
    expect(window.location.search).toBe("?oauth_pending=1");

    const dispatch = vi.fn();
    renderUseServerState(dispatch);

    await waitFor(() => {
      expect(handleOAuthCallbackMock).toHaveBeenCalledWith(
        "inbox-code",
        expect.objectContaining({
          onTraceUpdate: expect.any(Function),
        })
      );
    });
    await waitFor(() => {
      expect(window.location.pathname).toBe("/servers");
    });
    expect(window.location.search).toBe("");
    // The code was never written to storage.
    expect(
      Array.from({ length: sessionStorage.length }, (_, i) =>
        sessionStorage.getItem(sessionStorage.key(i) ?? ""),
      ).join("\n"),
    ).not.toContain("inbox-code");
    expect(handleOAuthCallbackMock).toHaveBeenCalledTimes(1);
  });

  it("preserves onboarding toast suppression through an OAuth callback", async () => {
    localStorage.setItem("mcp-oauth-pending", "demo-server");
    localStorage.setItem(
      "mcp-hosted-oauth-pending",
      JSON.stringify({
        surface: "project",
        initiatingUserId: null,
        projectId: "project-1",
        serverId: "server-1",
        serverName: "demo-server",
        serverUrl: "https://example.com/mcp",
        returnPath: "/home",
        suppressErrorToast: true,
        suppressSuccessToast: true,
        startedAt: Date.now(),
      }),
    );
    handleOAuthCallbackMock.mockResolvedValue({
      success: true,
      serverName: "demo-server",
      serverConfig: {
        type: "http",
        url: "https://example.com/mcp",
      },
    });
    window.history.replaceState({}, "", "/oauth/callback?code=test-code");

    const dispatch = vi.fn();
    renderUseServerState(dispatch);

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_SUCCESS",
          name: "demo-server",
        }),
      );
    });
    expect(toastSuccess).not.toHaveBeenCalledWith(
      "OAuth connection successful! Connected to demo-server.",
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it("syncs the hosted OAuth profile against the marker-pinned project, not the ambient active project", async () => {
    // Regression: an OAuth server added in org A duplicated into the user's
    // owned org because the post-callback sync resolved by name against the
    // ambient active project (which had flipped to the fallback org's default
    // project during the redirect remount) instead of the pinned target.
    mockHostedMode.mockReturnValue(true);
    localStorage.setItem(
      "mcp-hosted-oauth-pending",
      JSON.stringify({
        surface: "project",
        initiatingUserId: "user_1",
        organizationId: "org_pinned",
        projectId: "project_pinned",
        serverId: "srv_pinned",
        serverName: "bart",
        serverUrl: "https://bart.example.com/mcp",
        accessScope: "project_member",
        returnPath: "/servers",
        startedAt: Date.now(),
      })
    );
    completeHostedOAuthCallbackMock.mockResolvedValue({
      success: true,
      serverName: "bart",
      serverConfig: {
        type: "http",
        url: "https://bart.example.com/mcp",
      },
    });
    mockConvexQuery.mockResolvedValue([
      {
        _id: "srv_pinned",
        projectId: "project_pinned",
        name: "bart",
      },
    ]);
    mockUpdateServer.mockResolvedValue("srv_pinned");
    window.history.replaceState({}, "", "/oauth/callback?code=test-code");

    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_ambient";
    const dispatch = vi.fn();
    const restoreActiveOrganizationId = vi.fn();
    renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      isUserReady: true,
      activeOrganizationId: "org_fallback",
      restoreActiveOrganizationId,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "project_ambient",
      activeProjectServersFlat: [],
    });

    await waitFor(() => {
      expect(mockUpdateServer).toHaveBeenCalled();
    });

    // Existence was decided against the pinned project and the pinned row
    // was updated in place — no create in the ambient project.
    expect(mockConvexQuery).toHaveBeenCalledWith("servers:getProjectServers", {
      projectId: "project_pinned",
    });
    expect(mockUpdateServer).toHaveBeenCalledWith(
      expect.objectContaining({
        serverId: "srv_pinned",
        name: "bart",
      })
    );
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(mockCreateServer).not.toHaveBeenCalled();
    expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();

    // The callback URL is only restored once completion settles, the org
    // selection is restored from the marker, and the return path is the
    // marker's returnPath.
    await waitFor(() => {
      expect(window.location.search).toBe("");
    });
    expect(restoreActiveOrganizationId).toHaveBeenCalledWith("org_pinned");
    expect(window.location.pathname).toBe("/servers");
  });

  it("does not fall back onto a sibling project's row when the pinned server id is stale", async () => {
    // The pinned row was deleted and recreated mid-flow, so the id misses and
    // the resolver falls back to matching by name. `servers:getProjectServers`
    // is workspace-wide, so an unscoped name match there would hand the update
    // to another project's server — the pin says which project, and the
    // fallback has to honor it.
    mockHostedMode.mockReturnValue(true);
    localStorage.setItem(
      "mcp-hosted-oauth-pending",
      JSON.stringify({
        surface: "project",
        initiatingUserId: "user_1",
        organizationId: "org_pinned",
        projectId: "project_pinned",
        serverId: "srv_deleted",
        serverName: "bart",
        serverUrl: "https://bart.example.com/mcp",
        accessScope: "project_member",
        returnPath: "/servers",
        startedAt: Date.now(),
      })
    );
    completeHostedOAuthCallbackMock.mockResolvedValue({
      success: true,
      serverName: "bart",
      serverConfig: {
        type: "http",
        url: "https://bart.example.com/mcp",
      },
    });
    mockConvexQuery.mockResolvedValue([
      {
        _id: "srv_sibling",
        projectId: "project_sibling",
        name: "bart",
      },
    ]);
    mockCreateServerIfMissing.mockResolvedValue("srv_new");
    window.history.replaceState({}, "", "/oauth/callback?code=test-code");

    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_ambient";
    renderUseServerState(vi.fn(), appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      isUserReady: true,
      activeOrganizationId: "org_fallback",
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "project_ambient",
      activeProjectServersFlat: [],
    });

    await waitFor(() => {
      expect(mockCreateServerIfMissing).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "project_pinned", name: "bart" })
      );
    });
    expect(mockUpdateServer).not.toHaveBeenCalled();
    expect(mockUpdateServerWithClientSecret).not.toHaveBeenCalled();
  });

  it("pins the post-callback sync in local (non-hosted) mode too", async () => {
    // Regression: local dev runs with HOSTED_MODE=false, where completion
    // goes through the legacy client-side token exchange. The pending marker
    // is still written before the redirect, and the Convex sync after the
    // callback must honor it — this was the path that kept duplicating the
    // server into the fallback org after the hosted-only fix.
    localStorage.setItem("mcp-oauth-pending", "bart");
    localStorage.setItem(
      "mcp-hosted-oauth-pending",
      JSON.stringify({
        surface: "project",
        initiatingUserId: "user_1",
        organizationId: "org_pinned",
        projectId: "project_pinned",
        serverId: "srv_pinned",
        serverName: "bart",
        serverUrl: "https://bart.example.com/mcp",
        accessScope: "project_member",
        returnPath: "/servers",
        startedAt: Date.now(),
      })
    );
    handleOAuthCallbackMock.mockResolvedValue({
      success: true,
      serverName: "bart",
      serverConfig: {
        type: "http",
        url: "https://bart.example.com/mcp",
      },
    });
    mockConvexQuery.mockResolvedValue([
      {
        _id: "srv_pinned",
        projectId: "project_pinned",
        name: "bart",
      },
    ]);
    mockUpdateServer.mockResolvedValue("srv_pinned");
    window.history.replaceState({}, "", "/oauth/callback?code=test-code");

    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_ambient";
    const dispatch = vi.fn();
    const restoreActiveOrganizationId = vi.fn();
    renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      isUserReady: true,
      activeOrganizationId: "org_fallback",
      restoreActiveOrganizationId,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "project_ambient",
      activeProjectServersFlat: [],
    });

    await waitFor(() => {
      expect(mockUpdateServer).toHaveBeenCalled();
    });

    expect(completeHostedOAuthCallbackMock).not.toHaveBeenCalled();
    expect(handleOAuthCallbackMock).toHaveBeenCalled();
    expect(mockConvexQuery).toHaveBeenCalledWith("servers:getProjectServers", {
      projectId: "project_pinned",
    });
    expect(mockUpdateServer).toHaveBeenCalledWith(
      expect.objectContaining({
        serverId: "srv_pinned",
        name: "bart",
      })
    );
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(mockCreateServer).not.toHaveBeenCalled();
    expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();
    // Marker cleanup applies to the legacy completion path as well.
    await waitFor(() => {
      expect(localStorage.getItem("mcp-hosted-oauth-pending")).toBeNull();
    });
    // The org the flow started in is restored as the explicit selection.
    await waitFor(() => {
      expect(restoreActiveOrganizationId).toHaveBeenCalledWith("org_pinned");
    });
  });

  it("preserves existing HTTP config without keeping the callback bearer token", async () => {
    localStorage.setItem("mcp-oauth-pending", "demo-server");
    localStorage.setItem("mcp-oauth-return-hash", "#demo-server");
    readStoredOAuthConfigMock.mockReturnValue({
      scopes: ["files:read", "files:write"],
      registryServerId: undefined,
      useRegistryOAuthProxy: false,
    });
    handleOAuthCallbackMock.mockResolvedValue({
      success: true,
      serverName: "demo-server",
      serverConfig: {
        url: "https://example.com/mcp",
        requestInit: {
          headers: {
            Authorization: "Bearer access-token",
          },
        },
      },
    });
    window.history.replaceState({}, "", "/oauth/callback?code=test-code");

    const appState = createAppState();
    const existingServer = {
      ...appState.servers["demo-server"],
      config: {
        url: "https://example.com/mcp",
        requestInit: {
          headers: new Headers({
            "X-Existing-Header": "present",
          }),
        },
        timeout: 15000,
        clientCapabilities: {
          roots: {
            listChanged: true,
          },
        },
      } as any,
      oauthFlowProfile: {
        protocolVersion: "2025-11-25",
        registrationStrategy: "dcr",
      },
    };
    appState.servers["demo-server"] = existingServer;
    appState.projects.default.servers["demo-server"] = existingServer;

    const dispatch = vi.fn();
    renderUseServerState(dispatch, appState);

    await waitFor(() => {
      expect(testConnectionMock).toHaveBeenCalled();
    });

    expect(testConnectionMock.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({
        url: "https://example.com/mcp",
        requestInit: expect.objectContaining({
          headers: expect.objectContaining({
            "x-existing-header": "present",
          }),
        }),
        timeout: 15000,
        capabilities: {
          roots: {
            listChanged: true,
          },
        },
        clientCapabilities: {
          roots: {
            listChanged: true,
          },
        },
      })
    );
    expect(
      testConnectionMock.mock.calls.at(-1)?.[0]?.requestInit?.headers
    ).not.toEqual(
      expect.objectContaining({
        Authorization: "Bearer access-token",
      })
    );

    const upsertAction = dispatch.mock.calls.find(
      ([action]) => action.type === "UPSERT_SERVER"
    )?.[0] as AppAction | undefined;
    expect(upsertAction).toMatchObject({
      type: "UPSERT_SERVER",
      name: "demo-server",
      server: {
        oauthFlowProfile: expect.objectContaining({
          scopes: "files:read,files:write",
        }),
      },
    });
  });

  it("replaces a stale stdio config when OAuth callback returns an HTTP config", async () => {
    localStorage.setItem("mcp-oauth-pending", "demo-server");
    localStorage.setItem("mcp-oauth-return-hash", "#demo-server");
    handleOAuthCallbackMock.mockResolvedValue({
      success: true,
      serverName: "demo-server",
      serverConfig: {
        url: "https://example.com/mcp",
        requestInit: {
          headers: {
            Authorization: "Bearer access-token",
          },
        },
      },
    });
    window.history.replaceState({}, "", "/oauth/callback?code=test-code");

    const appState = createAppState();
    const existingServer = {
      ...appState.servers["demo-server"],
      config: {
        command: "node",
        args: ["server.js"],
      } as any,
    };
    appState.servers["demo-server"] = existingServer;
    appState.projects.default.servers["demo-server"] = existingServer;

    const dispatch = vi.fn();
    renderUseServerState(dispatch, appState);

    await waitFor(() => {
      expect(testConnectionMock).toHaveBeenCalled();
    });

    expect(testConnectionMock.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({
        url: "https://example.com/mcp",
      })
    );

    const connectConfig = testConnectionMock.mock.calls.at(-1)?.[0];
    expect(connectConfig?.requestInit?.headers).not.toEqual(
      expect.objectContaining({
        Authorization: "Bearer access-token",
      })
    );
    expect(connectConfig).not.toHaveProperty("command");
    expect(connectConfig).not.toHaveProperty("args");
  });

  it("blocks connect while project client config sync is pending", async () => {
    useClientConfigStore.setState({
      pendingProjectId: "default",
      isAwaitingRemoteEcho: true,
    });

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await result.current.handleConnect({
      name: "new-server",
      type: "http",
      url: "https://example.com/mcp",
    });

    expect(toastError).toHaveBeenCalledWith(
      errorToastMessage(CLIENT_CONFIG_SYNC_PENDING_ERROR_MESSAGE),
      { duration: 8000 }
    );
    expect(
      dispatch.mock.calls.some(([action]) => action.type === "CONNECT_REQUEST")
    ).toBe(false);
  });

  it("suppresses an error toast when an inline surface owns the failure", async () => {
    testConnectionMock.mockResolvedValueOnce({
      success: false,
      error: "Detailed transport failure",
    });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnect(
        {
          name: "new-server",
          type: "http",
          url: "https://example.com/mcp",
        },
        { suppressErrorToast: true }
      );
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CONNECT_FAILURE",
        name: "new-server",
        error: "Detailed transport failure",
      })
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it("suppresses a success toast when an inline surface owns the result", async () => {
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnect(
        {
          name: "new-server",
          type: "http",
          url: "https://example.com/mcp",
        },
        { suppressSuccessToast: true }
      );
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CONNECT_SUCCESS",
        name: "new-server",
      })
    );
    expect(toastSuccess).not.toHaveBeenCalledWith("Connected successfully!");
  });

  it("blocks connect while the active project is still provisioning", async () => {
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, createAppState(), {
      isAuthenticated: true,
    });

    await act(async () => {
      await result.current.handleConnect({
        name: "new-server",
        type: "http",
        url: "https://example.com/mcp",
      });
    });

    expect(toastError).toHaveBeenCalledWith(
      errorToastMessage(PROJECT_NOT_PROVISIONED_ERROR_MESSAGE),
      { duration: 8000 }
    );
    expect(testConnectionMock).not.toHaveBeenCalled();
    expect(mockCreateServer).not.toHaveBeenCalled();
    expect(
      dispatch.mock.calls.some(([action]) => action.type === "CONNECT_REQUEST")
    ).toBe(false);
  });

  it("uses the friendly provisioning message when the resolver mapping is missing", async () => {
    tryResolveProjectServerMock.mockReturnValue(null);
    mockCreateServerIfMissing.mockResolvedValueOnce(undefined);
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      effectiveProjects: appState.projects,
    });

    await act(async () => {
      await result.current.handleConnect({
        name: "new-server",
        type: "http",
        url: "https://example.com/mcp",
      });
    });

    expect(testConnectionMock).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({
      type: "CONNECT_FAILURE",
      name: "new-server",
      error: PROJECT_NOT_PROVISIONED_ERROR_MESSAGE,
      normalized: expect.objectContaining({ slug: expect.any(String) }),
    });
    expect(toastError).toHaveBeenCalledWith(
      errorToastMessage(PROJECT_NOT_PROVISIONED_ERROR_MESSAGE),
      { duration: 8000 }
    );
  });

  it("connects with the server id returned by the first-run sync", async () => {
    tryResolveProjectServerMock.mockReturnValue(null);
    mockCreateServerIfMissing.mockResolvedValue("srv_excalidraw");
    const appState = createCloudCliAppState();
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "proj_cloud",
      activeProjectServersFlat: [],
    });

    await act(async () => {
      await result.current.handleConnect({
        name: "Excalidraw (App)",
        type: "http",
        url: "https://mcp.excalidraw.com/mcp",
      });
    });

    expect(testConnectionMock).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://mcp.excalidraw.com/mcp" }),
      "srv_excalidraw",
      expect.objectContaining({
        projectId: "proj_cloud",
        serverName: "Excalidraw (App)",
      })
    );
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CONNECT_SUCCESS",
        name: "Excalidraw (App)",
      })
    );
  });

  it("does not publish a sync result after a runtime disconnect", async () => {
    let resolveSync!: (serverId: string) => void;
    mockCreateServerIfMissing.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveSync = resolve;
        })
    );
    tryResolveProjectServerMock.mockReturnValue(null);
    const appState = createCloudCliAppState();
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "proj_cloud",
      activeProjectServersFlat: [],
    });

    let connectPromise!: Promise<void>;
    act(() => {
      connectPromise = result.current.handleConnect({
        name: "Excalidraw (App)",
        type: "http",
        url: "https://mcp.excalidraw.com/mcp",
      });
    });
    await waitFor(() => expect(mockCreateServerIfMissing).toHaveBeenCalled());

    act(() => result.current.handleRuntimeDisconnect("Excalidraw (App)"));
    await act(async () => {
      resolveSync("srv_excalidraw");
      await connectPromise;
    });

    expect(testConnectionMock).not.toHaveBeenCalled();
    expect(injectHostedServerMapping).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({
      type: "DISCONNECT",
      name: "Excalidraw (App)",
    });
    expect(
      dispatch.mock.calls.some(
        ([action]) =>
          action.type === "CONNECT_SUCCESS" || action.type === "CONNECT_FAILURE"
      )
    ).toBe(false);
  });

  describe("removing a server while its save is in flight", () => {
    const acme = { name: "Acme", type: "http", url: "https://mcp.acme.dev" };
    const saves: Array<(serverId: string) => void> = [];
    const render = () => {
      saves.length = 0;
      mockDeleteServer.mockReset();
      mockDeleteServer.mockResolvedValue(undefined);
      mockCreateServerIfMissing.mockImplementation(
        () => new Promise<string>((resolve) => saves.push(resolve))
      );
      tryResolveProjectServerMock.mockReturnValue(null);
      const appState = createCloudCliAppState();
      return renderUseServerState(vi.fn(), appState, {
        isAuthenticated: true,
        hasSignedInUser: true,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: [],
      }).result;
    };
    const connect = (result: ReturnType<typeof render>) => {
      let pending!: Promise<void>;
      act(() => {
        pending = result.current.handleConnect(acme as any);
      });
      return pending;
    };

    it("deletes the row the save creates", async () => {
      const result = render();
      const first = connect(result);
      await waitFor(() => expect(saves).toHaveLength(1));
      await act(async () => result.current.handleRemoveServer("Acme"));
      await act(async () => {
        saves[0]("srv_acme");
        await first;
      });
      expect(mockDeleteServer).toHaveBeenCalledWith({ serverId: "srv_acme" });
    });

    it("keeps the row when a same-name connect started after the removal", async () => {
      const result = render();
      const first = connect(result);
      await waitFor(() => expect(saves).toHaveLength(1));
      await act(async () => result.current.handleRemoveServer("Acme"));
      connect(result);
      await waitFor(() => expect(saves).toHaveLength(2));
      await act(async () => {
        saves[0]("srv_acme");
        await first;
      });
      expect(mockDeleteServer).not.toHaveBeenCalledWith({
        serverId: "srv_acme",
      });
    });
  });

  it("applies project connection defaults on local reconnect", async () => {
    const { reconnectServer } = await import("@/state/mcp-api");
    const { ensureAuthorizedForReconnect } = await import(
      "@/state/oauth-orchestrator"
    );
    vi.mocked(reconnectServer).mockResolvedValue({
      success: true,
      initInfo: {
        clientCapabilities: {},
      },
    } as any);

    const appState = createAppState({
      projectClientConfig: {
        version: 1,
        connectionDefaults: {
          headers: {
            "X-Project-Header": "project",
          },
          requestTimeout: 30000,
        },
        clientCapabilities: {
          experimental: {
            projectProfile: {},
          },
        },
        hostContext: {},
      },
      serverCapabilities: {
        sampling: {},
      },
    });

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState);
    vi.mocked(ensureAuthorizedForReconnect).mockResolvedValue({
      kind: "ready",
      serverConfig: appState.projects.default.servers["demo-server"].config,
      tokens: undefined,
    } as any);

    await result.current.handleReconnect("demo-server");

    await waitFor(() => {
      expect(vi.mocked(reconnectServer)).toHaveBeenCalled();
    });

    const [, effectiveConfig] = vi.mocked(reconnectServer).mock.calls[0] ?? [];
    expect(effectiveConfig).toMatchObject({
      requestInit: {
        headers: {
          "X-Project-Header": "project",
        },
      },
      timeout: 30000,
      capabilities: {
        experimental: {
          projectProfile: {},
        },
        sampling: {},
      },
      clientCapabilities: {
        experimental: {
          projectProfile: {},
        },
        sampling: {},
      },
    });
  });

  it.each([
    ["http", { type: "http", url: "https://example.com/mcp", timeout: 120000 }],
    [
      "stdio",
      { type: "stdio", command: "node", args: ["server.js"], timeout: 120000 },
    ],
  ])(
    "prefers a %s server's own timeout over the host-wide connection default",
    async (_transport, serverConfig) => {
      const { reconnectServer } = await import("@/state/mcp-api");
      const { ensureAuthorizedForReconnect } = await import(
        "@/state/oauth-orchestrator"
      );
      vi.mocked(reconnectServer).mockResolvedValue({
        success: true,
        initInfo: { clientCapabilities: {} },
      } as any);

      const appState = createAppState();
      appState.projects.default.servers["demo-server"].config =
        serverConfig as any;
      appState.servers["demo-server"].config = serverConfig as any;

      const dispatch = vi.fn();
      const { result } = renderUseServerState(dispatch, appState, {
        activeHostConfig: {
          id: "host-id",
          schemaVersion: 2,
          connectionDefaults: { headers: {}, requestTimeout: 10000 },
          clientCapabilities: {},
          hostContext: {},
        },
      });
      vi.mocked(ensureAuthorizedForReconnect).mockResolvedValue({
        kind: "ready",
        serverConfig: appState.projects.default.servers["demo-server"].config,
        tokens: undefined,
      } as any);

      await result.current.handleReconnect("demo-server");

      await waitFor(() => {
        expect(vi.mocked(reconnectServer)).toHaveBeenCalled();
      });

      const [, effectiveConfig] =
        vi.mocked(reconnectServer).mock.calls.at(-1) ?? [];
      expect(effectiveConfig).toMatchObject({ timeout: 120000 });
    }
  );

  // Third distinct value on purpose: 45000 is neither the server row's 120000
  // nor the host's 10000, so this fails if the override lookup is dropped OR
  // if either lower-precedence value leaks through.
  it.each([
    ["http", { type: "http", url: "https://example.com/mcp", timeout: 120000 }],
    [
      "stdio",
      { type: "stdio", command: "node", args: ["server.js"], timeout: 120000 },
    ],
  ])(
    "prefers a %s server's requestTimeoutOverride over its own timeout",
    async (_transport, serverConfig) => {
      const { reconnectServer } = await import("@/state/mcp-api");
      const { ensureAuthorizedForReconnect } = await import(
        "@/state/oauth-orchestrator"
      );
      vi.mocked(reconnectServer).mockResolvedValue({
        success: true,
        initInfo: { clientCapabilities: {} },
      } as any);

      const appState = createAppState();
      appState.projects.default.servers["demo-server"].config =
        serverConfig as any;
      appState.servers["demo-server"].config = serverConfig as any;

      const dispatch = vi.fn();
      const { result } = renderUseServerState(dispatch, appState, {
        activeHostConfig: {
          id: "host-id",
          schemaVersion: 2,
          connectionDefaults: { headers: {}, requestTimeout: 10000 },
          clientCapabilities: {},
          hostContext: {},
          // Keyed by the Convex serverId `tryResolveProjectServer` returns,
          // not the display name.
          serverConnectionOverrides: {
            srv_demo: { requestTimeoutOverride: 45000 },
          },
        },
      });
      vi.mocked(ensureAuthorizedForReconnect).mockResolvedValue({
        kind: "ready",
        serverConfig: appState.projects.default.servers["demo-server"].config,
        tokens: undefined,
      } as any);

      await result.current.handleReconnect("demo-server");

      await waitFor(() => {
        expect(vi.mocked(reconnectServer)).toHaveBeenCalled();
      });

      const [, effectiveConfig] =
        vi.mocked(reconnectServer).mock.calls.at(-1) ?? [];
      expect(effectiveConfig).toMatchObject({ timeout: 45000 });
    }
  );

  // The initial connect probe resolves its config through the SAME precedence
  // as a reconnect. It used to lose the per-server override: callers applied
  // `withProjectConnectionDefaults` without a serverId (they only know the
  // display name), so the `serverConnectionOverrides` lookup was skipped and
  // the override only took effect on the *second* connection.
  it.each([
    [
      "http",
      {
        name: "demo-server",
        type: "http",
        url: "https://example.com/mcp",
      },
    ],
    [
      "stdio",
      {
        name: "demo-server",
        type: "stdio",
        command: "node",
        args: ["server.js"],
      },
    ],
  ])(
    "applies a %s server's requestTimeoutOverride on the initial connect probe",
    async (_transport, formData) => {
      testConnectionMock.mockResolvedValueOnce({
        success: true,
        initInfo: null,
      });
      const dispatch = vi.fn();
      const { result } = renderUseServerState(dispatch, createAppState(), {
        activeHostConfig: {
          id: "host-id",
          schemaVersion: 2,
          connectionDefaults: { headers: {}, requestTimeout: 10000 },
          clientCapabilities: {},
          hostContext: {},
          serverConnectionOverrides: {
            srv_demo: { requestTimeoutOverride: 45000 },
          },
        },
      });

      await act(async () => {
        await result.current.handleConnect(formData as any);
      });

      expect(testConnectionMock.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({ timeout: 45000 })
      );
    }
  );

  it("reports superseded when a stale reconnect ends in reauth_required", async () => {
    // The first-run recovery reconnect runs non-interactively, which is what
    // yields reauth_required. If a newer op took the server meanwhile, the
    // result must be "superseded" so callers leave the newer op alone.
    const { ensureAuthorizedForReconnect } =
      await import("@/state/oauth-orchestrator");
    let resolveAuth: (value: unknown) => void = () => {};
    vi.mocked(ensureAuthorizedForReconnect)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveAuth = resolve;
        }) as any,
      )
      .mockResolvedValue({
        kind: "ready",
        serverConfig:
          createAppState().projects.default.servers["demo-server"].config,
        tokens: undefined,
      } as any);
    reconnectServerMock.mockResolvedValue({
      success: true,
      initInfo: { clientCapabilities: {} },
    } as any);
    const appState = createAppState();
    for (const bucket of [
      appState.projects.default.servers,
      appState.servers,
    ]) {
      (bucket["demo-server"] as any).useOAuth = false;
    }
    const { result } = renderUseServerState(vi.fn(), appState);

    let outcome: unknown = null;
    await act(async () => {
      const recovery = result.current
        .reconnectServerWithResult("demo-server", {
          allowInteractiveOAuthFlow: false,
          suppressErrors: true,
        })
        .then((value) => {
          outcome = value;
        });
      await flushAsyncWork();
      // A newer reconnect takes the server while authorization is resolving.
      const newer = result.current.handleReconnect("demo-server");
      await flushAsyncWork();
      resolveAuth({ kind: "reauth_required", error: "Sign in again" });
      await recovery;
      await newer;
    });

    expect(outcome).toMatchObject({ status: "superseded" });
  });

  it("stops a reconnect's sign-in cancelled while OAuth is still preparing", async () => {
    const { ensureAuthorizedForReconnect } = await import(
      "@/state/oauth-orchestrator"
    );
    let finishDiscovery!: () => void;
    let continuedAfterCancel: boolean | undefined;
    let options: any;
    vi.mocked(ensureAuthorizedForReconnect).mockImplementationOnce(
      async (_server, reconnectOptions) => {
        options = reconnectOptions;
        await new Promise<void>((resolve) => {
          finishDiscovery = resolve;
        });
        continuedAfterCancel = options.shouldContinue();
        return { kind: "error", error: "OAuth authorization was canceled." };
      },
    );
    reconnectServerMock.mockResolvedValue({
      success: false,
      error: "requires OAuth authentication",
    } as any);
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    let outcome: unknown;
    await act(async () => {
      const reconnect = result.current
        .reconnectServerWithResult("demo-server")
        .then((value) => {
          outcome = value;
        });
      await vi.waitFor(() => expect(options).toBeDefined());
      result.current.handleRuntimeDisconnect("demo-server");
      finishDiscovery();
      await reconnect;
    });

    expect(continuedAfterCancel).toBe(false);
    expect(outcome).toMatchObject({ status: "superseded" });
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE" }),
    );
  });

  it("treats a superseded client-switch reconnect as in-progress, not a failure", async () => {
    // Repro of the client-switch toast bug: when the user switches clients
    // faster than a reconnect completes, the in-flight reconnect's op token
    // goes stale (a newer op now owns the server). That must NOT surface as a
    // reconnect failure — `reconnectServerForClientSwitch` should resolve, so
    // the auto-connect recycle never toasts "Failed to reconnect".
    const { ensureAuthorizedForReconnect } = await import(
      "@/state/oauth-orchestrator"
    );
    vi.mocked(ensureAuthorizedForReconnect).mockResolvedValue({
      kind: "ready",
      serverConfig:
        createAppState().projects.default.servers["demo-server"].config,
      tokens: undefined,
    } as any);

    // The first reconnect hangs inside guardedReconnectServer so a second op
    // can bump the per-server op token and mark the first one stale.
    let releaseFirst: (value: unknown) => void = () => {};
    const firstReconnect = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    reconnectServerMock.mockReturnValueOnce(firstReconnect).mockResolvedValue({
      success: true,
      initInfo: { clientCapabilities: {} },
    } as any);

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, createAppState());

    let firstOpOutcome: unknown = "pending";
    await act(async () => {
      // op1: starts, calls reconnectServer, then blocks on `firstReconnect`.
      const firstOp = result.current
        .reconnectServerForClientSwitch("demo-server")
        .then(() => {
          firstOpOutcome = "resolved";
        })
        .catch((error) => {
          firstOpOutcome = error;
        });
      await flushAsyncWork();

      // op2: an interactive manual reconnect bumps the op token, which
      // makes op1 stale. It completes on its own success path.
      await result.current.handleReconnect("demo-server");

      // Let op1 resume; it observes the stale token and returns "superseded".
      releaseFirst({ success: true, initInfo: { clientCapabilities: {} } });
      await firstOp;
    });

    // Superseded is not a failure: op1 resolves (does not reject), so the
    // caller has nothing to aggregate into a "Failed to reconnect" toast.
    expect(firstOpOutcome).toBe("resolved");
  });

  it("allows a send to proceed when its reconnect is superseded by a successful newer one", async () => {
    // The Playground send path gates on `readyServerNames`. When a background
    // reconnect (e.g. the host-switch recycle) takes the op pin mid-send, the
    // send's own connect returns "superseded" — which used to land in NO
    // bucket at all: absent from ready, failed, missing AND reauth, so callers
    // could neither send nor explain why. `ensureServersReady` now follows the
    // newer op to its real outcome, so a successful replacement still lets
    // the original send proceed immediately.
    const { ensureAuthorizedForReconnect } = await import(
      "@/state/oauth-orchestrator"
    );
    vi.mocked(ensureAuthorizedForReconnect).mockResolvedValue({
      kind: "ready",
      serverConfig:
        createAppState().projects.default.servers["demo-server"].config,
      tokens: undefined,
    } as any);

    // `ensureServersReady` only takes the reconnect branch for a server that
    // is not already connected/connecting/in OAuth.
    const appState = createAppState();
    appState.projects.default.servers["demo-server"].connectionStatus =
      "disconnected";
    appState.servers["demo-server"].connectionStatus = "disconnected";

    let releaseFirst: (value: unknown) => void = () => {};
    const firstReconnect = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    reconnectServerMock.mockReturnValueOnce(firstReconnect).mockResolvedValue({
      success: true,
      initInfo: { clientCapabilities: {} },
    } as any);

    const dispatch = vi.fn();
    const { result, rerender } = renderUseServerState(dispatch, appState);

    let outcome: Awaited<
      ReturnType<typeof result.current.ensureServersReady>
    > | null = null;
    await act(async () => {
      // op1: the "send" path's connect. Blocks inside guardedReconnectServer.
      const sendConnect = result.current
        .ensureServersReady(["demo-server"])
        .then((value) => {
          outcome = value;
        });
      await flushAsyncWork();

      // op2: an interactive manual reconnect bumps the op token, staling op1.
      await result.current.handleReconnect("demo-server");

      // op2 drove the server to connected — publish that to the hook so the
      // superseded follow-up observes the newer op's real outcome.
      appState.projects = {
        ...appState.projects,
        default: {
          ...appState.projects.default,
          servers: {
            "demo-server": {
              ...appState.projects.default.servers["demo-server"],
              connectionStatus: "connected",
            },
          },
        },
      } as any;
      appState.servers = {
        ...appState.servers,
        "demo-server": {
          ...appState.servers["demo-server"],
          connectionStatus: "connected",
        },
      } as any;
      flushSync(() => rerender());
      // Let the effect that republishes `effectiveServers` run, so the
      // superseded follow-up polls against the connected state.
      await flushAsyncWork();

      releaseFirst({ success: true, initInfo: { clientCapabilities: {} } });
      await sendConnect;
    });

    expect(outcome).toEqual({
      readyServerNames: ["demo-server"],
      missingServerNames: [],
      failedServerNames: [],
      reauthServerNames: [],
    });
  });

  it("strips OAuth bearer headers from reconnect fallback configs", async () => {
    const { reconnectServer } = await import("@/state/mcp-api");
    const { ensureAuthorizedForReconnect } = await import(
      "@/state/oauth-orchestrator"
    );
    vi.mocked(reconnectServer)
      .mockResolvedValueOnce({
        success: false,
        error: "Requires OAuth authentication",
      } as any)
      .mockResolvedValueOnce({
        success: true,
        initInfo: {
          clientCapabilities: {},
        },
      } as any);

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);
    vi.mocked(ensureAuthorizedForReconnect).mockResolvedValue({
      kind: "ready",
      serverConfig: {
        url: "https://example.com/mcp",
        requestInit: {
          headers: {
            Authorization: "Bearer access-token",
            "X-Keep": "yes",
          },
        },
      },
      tokens: undefined,
    } as any);

    await result.current.handleReconnect("demo-server");

    await waitFor(() => {
      expect(vi.mocked(reconnectServer)).toHaveBeenCalledTimes(2);
    });

    const [, effectiveConfig] =
      vi.mocked(reconnectServer).mock.calls.at(-1) ?? [];
    expect(effectiveConfig?.requestInit?.headers).toEqual({
      "X-Keep": "yes",
    });

    const successAction = dispatch.mock.calls.find(
      ([action]) => action.type === "CONNECT_SUCCESS"
    )?.[0] as AppAction | undefined;
    expect(successAction?.config).toMatchObject({
      url: "https://example.com/mcp",
      requestInit: {
        headers: {
          "X-Keep": "yes",
        },
      },
    });
    expect((successAction?.config as any)?.requestInit?.headers).not.toEqual(
      expect.objectContaining({
        Authorization: "Bearer access-token",
      })
    );
  });

  it("prefers an exact per-server clientCapabilities override over project capability merging", async () => {
    const { reconnectServer } = await import("@/state/mcp-api");
    const { ensureAuthorizedForReconnect } = await import(
      "@/state/oauth-orchestrator"
    );
    vi.mocked(reconnectServer).mockResolvedValue({
      success: true,
      initInfo: {
        clientCapabilities: {},
      },
    } as any);

    const appState = createAppState({
      projectClientConfig: {
        version: 1,
        connectionDefaults: {
          headers: {},
          requestTimeout: 10000,
        },
        clientCapabilities: {
          experimental: {
            projectProfile: {},
          },
        },
        hostContext: {},
      },
      serverCapabilities: {
        sampling: {},
      },
    });

    appState.projects.default.servers["demo-server"].config = {
      url: "https://example.com/mcp",
      capabilities: {
        sampling: {},
      },
      clientCapabilities: {
        roots: {
          listChanged: true,
        },
      },
    } as any;
    appState.servers["demo-server"].config =
      appState.projects.default.servers["demo-server"].config;

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState);
    vi.mocked(ensureAuthorizedForReconnect).mockResolvedValue({
      kind: "ready",
      serverConfig: appState.projects.default.servers["demo-server"].config,
      tokens: undefined,
    } as any);

    await result.current.handleReconnect("demo-server");

    await waitFor(() => {
      expect(vi.mocked(reconnectServer)).toHaveBeenCalled();
    });

    const [, effectiveConfig] = vi.mocked(reconnectServer).mock.calls[0] ?? [];
    expect(effectiveConfig).toMatchObject({
      capabilities: {
        roots: {
          listChanged: true,
        },
      },
      clientCapabilities: {
        roots: {
          listChanged: true,
        },
      },
    });
  });

  it("resolves preregistered registry OAuth config before initiating Asana connect", async () => {
    testConnectionMock.mockResolvedValueOnce({
      success: false,
      error: "Requires OAuth authentication",
    });
    mockConvexQuery.mockResolvedValueOnce({
      clientId: "asana-client-id",
      scopes: ["default"],
    });

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnect({
        name: "Asana",
        type: "http",
        url: "https://mcp.asana.com/v2/mcp",
        useOAuth: true,
        registryServerId: "registry-asana",
        oauthScopes: ["fallback-scope"],
      });
    });

    expect(mockConvexQuery).toHaveBeenCalledWith(
      "registryServers:getRegistryServerOAuthConfig",
      { registryServerId: "registry-asana" }
    );
    expect(initiateOAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverName: "Asana",
        serverUrl: "https://mcp.asana.com/v2/mcp",
        clientId: "asana-client-id",
        clientSecret: undefined,
        registryServerId: "registry-asana",
        useRegistryOAuthProxy: true,
        scopes: ["default"],
      }),
      expect.objectContaining({ shouldContinue: expect.any(Function) })
    );
  });

  it("starts a fresh OAuth flow when no synced OAuth credential exists yet", async () => {
    testConnectionMock.mockResolvedValueOnce({
      success: false,
      error: "No hosted OAuth credential found",
    });
    initiateOAuthMock.mockResolvedValueOnce({ success: true });

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnect({
        name: "New OAuth Server",
        type: "http",
        url: "https://oauth.example.com/mcp",
        useOAuth: true,
      });
    });

    expect(initiateOAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverName: "New OAuth Server",
        serverUrl: "https://oauth.example.com/mcp",
      }),
      expect.objectContaining({ shouldContinue: expect.any(Function) })
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "UPSERT_SERVER",
      name: "New OAuth Server",
      server: expect.objectContaining({
        connectionStatus: "oauth-flow",
        useOAuth: true,
      }),
    });
    expect(toastError).not.toHaveBeenCalledWith(
      errorToastMessage("No hosted OAuth credential found")
    );
  });

  it("stops Connect when a saved secret has no project binding", async () => {
    testConnectionMock.mockResolvedValueOnce({
      success: false,
      error: "Requires OAuth authentication",
    });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnect({
        name: "Saved OAuth Server",
        type: "http",
        url: "https://oauth.example.com/mcp",
        useOAuth: true,
        hasClientSecret: true,
      });
    });

    expect(initiateOAuthMock).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CONNECT_FAILURE",
        error: "Could not load the saved OAuth settings. Reopen the project and try again.",
      }),
    );
  });

  it("keeps Linear registry OAuth on the generic path when no preregistered client ID is returned", async () => {
    testConnectionMock.mockResolvedValueOnce({
      success: false,
      error: "Requires OAuth authentication",
    });
    mockConvexQuery.mockResolvedValueOnce({
      scopes: ["read", "write"],
    });

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnect({
        name: "Linear",
        type: "http",
        url: "https://mcp.linear.app/mcp",
        useOAuth: true,
        registryServerId: "registry-linear",
        oauthScopes: ["fallback-scope"],
      });
    });

    expect(initiateOAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverName: "Linear",
        serverUrl: "https://mcp.linear.app/mcp",
        clientId: undefined,
        clientSecret: undefined,
        registryServerId: "registry-linear",
        useRegistryOAuthProxy: false,
        scopes: ["read", "write"],
      }),
      expect.objectContaining({ shouldContinue: expect.any(Function) })
    );
  });

  it("fails registry OAuth initiation when the dedicated OAuth config query fails", async () => {
    testConnectionMock.mockResolvedValueOnce({
      success: false,
      error: "Requires OAuth authentication",
    });
    mockConvexQuery.mockRejectedValueOnce(new Error("registry lookup failed"));

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnect({
        name: "Asana",
        type: "http",
        url: "https://mcp.asana.com/v2/mcp",
        useOAuth: true,
        registryServerId: "registry-asana",
      });
    });

    expect(initiateOAuthMock).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({
      type: "CONNECT_FAILURE",
      name: "Asana",
      error: "Failed to resolve registry OAuth config: registry lookup failed",
      normalized: expect.objectContaining({ slug: expect.any(String) }),
    });
    expect(toastError).toHaveBeenCalledWith(
      errorToastMessage(
        "Network error: Failed to resolve registry OAuth config: registry lookup failed"
      ),
      { duration: 8000 }
    );
  });

  it("replaces the default hosted account without clearing the active server", async () => {
    listOAuthConnectionsMock.mockResolvedValue({
      connections: [{ connectionId: "default-account", isDefault: true }],
      shared: false,
    });
    const { deleteServer } = await import("@/state/mcp-api");
    const { result } = renderUseServerState();
    await act(async () => {
      await result.current.handleReconnect("demo-server", {
        forceOAuthFlow: true,
      });
    });
    expect(listOAuthConnectionsMock).toHaveBeenCalledWith(
      "project_default",
      "srv_demo"
    );
    expect(initiateOAuthMock).toHaveBeenCalled();
    expect(clearOAuthDataMock).not.toHaveBeenCalled();
    expect(deleteServer).not.toHaveBeenCalled();
  });

  it("can force onboarding OAuth without replacing the default account", async () => {
    const { deleteServer } = await import("@/state/mcp-api");
    listOAuthConnectionsMock.mockResolvedValue({
      connections: [{ connectionId: "default-account", isDefault: true }],
      shared: false,
    });
    const { result } = renderUseServerState(vi.fn());

    await act(async () => {
      await result.current.handleReconnect("demo-server", {
        forceOAuthFlow: true,
        replaceExistingOAuthConnection: false,
      });
    });

    expect(listOAuthConnectionsMock).not.toHaveBeenCalled();
    expect(initiateOAuthMock).toHaveBeenCalled();
    expect(clearOAuthDataMock).not.toHaveBeenCalled();
    expect(deleteServer).not.toHaveBeenCalled();
  });

  it("keeps saved registry OAuth settings when forcing a fresh reconnect", async () => {
    localStorage.setItem(
      "mcp-oauth-config-demo-server",
      JSON.stringify({
        scopes: ["default"],
        customHeaders: { "X-MCPJam": "yes" },
        registryServerId: "registry-asana",
        useRegistryOAuthProxy: true,
        protocolVersion: "2025-11-25",
        registrationStrategy: "preregistered",
      })
    );
    readStoredOAuthConfigMock.mockReturnValueOnce({
      scopes: ["default"],
      customHeaders: { "X-MCPJam": "yes" },
      registryServerId: "registry-asana",
      useRegistryOAuthProxy: true,
      protocolVersion: "2025-11-25",
      registrationStrategy: "preregistered",
    });
    localStorage.setItem(
      "mcp-client-demo-server",
      JSON.stringify({
        client_id: "asana-client-id",
      })
    );
    clearOAuthDataMock.mockImplementationOnce((serverName: string) => {
      localStorage.removeItem(`mcp-oauth-config-${serverName}`);
      localStorage.removeItem(`mcp-client-${serverName}`);
    });
    initiateOAuthMock.mockResolvedValueOnce({ success: true });

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleReconnect("demo-server", {
        forceOAuthFlow: true,
      });
    });

    expect(clearOAuthDataMock).toHaveBeenCalledWith("demo-server");
    expect(initiateOAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverName: "demo-server",
        serverUrl: "https://example.com/mcp",
        scopes: ["default"],
        customHeaders: { "X-MCPJam": "yes" },
        clientId: "asana-client-id",
        clientSecret: undefined,
        hasClientSecret: false,
        registryServerId: "registry-asana",
        useRegistryOAuthProxy: true,
        protocolVersion: "2025-11-25",
        registrationStrategy: "preregistered",
      }),
      expect.objectContaining({ shouldContinue: expect.any(Function) })
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "UPSERT_SERVER",
      name: "demo-server",
      server: expect.objectContaining({
        connectionStatus: "oauth-flow",
        useOAuth: true,
      }),
    });
  });

  it("prefers the current OAuth profile over stale stored config when forcing a fresh reconnect", async () => {
    readStoredOAuthConfigMock.mockReturnValueOnce({
      scopes: ["stale-scope"],
      customHeaders: { "X-Stale": "browser" },
      resourceUrl: "https://stale.example.com",
      registryServerId: "registry-asana",
      useRegistryOAuthProxy: true,
      protocolMode: "2025-03-26",
      protocolVersion: "2025-03-26",
      registrationMode: "dcr",
      registrationStrategy: "dcr",
    });
    localStorage.setItem(
      "mcp-client-demo-server",
      JSON.stringify({
        client_id: "stored-client-id",
      })
    );
    initiateOAuthMock.mockResolvedValueOnce({ success: true });

    const appState = createAppState();
    const profiledServer = {
      ...appState.servers["demo-server"],
      oauthFlowProfile: {
        serverUrl: "https://example.com/mcp",
        resourceUrl: "https://example.com/mcp",
        clientId: "fresh-client-id",
        clientSecret: "",
        scopes: "fresh profile",
        customHeaders: [{ key: "X-Fresh", value: "profile" }],
        protocolVersion: "2025-11-25",
        registrationStrategy: "preregistered",
      },
    };
    appState.servers["demo-server"] = profiledServer as any;
    appState.projects.default.servers["demo-server"] = profiledServer as any;

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState);

    await act(async () => {
      await result.current.handleReconnect("demo-server", {
        forceOAuthFlow: true,
      });
    });

    expect(initiateOAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverName: "demo-server",
        serverUrl: "https://example.com/mcp",
        scopes: ["fresh", "profile"],
        resourceUrl: "https://example.com/mcp",
        customHeaders: { "X-Fresh": "profile" },
        clientId: "fresh-client-id",
        clientSecret: undefined,
        hasClientSecret: false,
        registryServerId: "registry-asana",
        useRegistryOAuthProxy: true,
        protocolMode: "2025-11-25",
        protocolVersion: "2025-11-25",
        registrationMode: "preregistered",
        registrationStrategy: "preregistered",
      }),
      expect.objectContaining({ shouldContinue: expect.any(Function) })
    );
  });

  // Invariant: a connect-like intent cannot opt into a foreign resource
  // audience. The shared request builder refuses it BEFORE the redirect, so the
  // user sees a configuration error instead of leaving the page and coming back
  // to an opaque token rejection.
  it("refuses a cross-origin configured resource before redirecting", async () => {
    readStoredOAuthConfigMock.mockReturnValueOnce({});

    const appState = createAppState();
    const profiledServer = {
      ...appState.servers["demo-server"],
      oauthFlowProfile: {
        serverUrl: "https://example.com/mcp",
        resourceUrl: "https://attacker.example.com/mcp",
        clientId: "fresh-client-id",
        clientSecret: "",
        scopes: "",
        customHeaders: [],
      },
    };
    appState.servers["demo-server"] = profiledServer as any;
    appState.projects.default.servers["demo-server"] = profiledServer as any;

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState);

    await act(async () => {
      await result.current.handleReconnect("demo-server", {
        forceOAuthFlow: true,
      });
    });

    expect(initiateOAuthMock).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CONNECT_FAILURE",
        name: "demo-server",
        error: expect.stringContaining("attacker.example.com"),
      })
    );
  });

  it.each(["reconnect", "connect"] as const)(
    "a %s canceled while it prepares leaves a newer sign-in's context alone",
    async (path) => {
      let finishPreparing!: (value: any) => void;
      const preparing = new Promise<any>((resolve) => {
        finishPreparing = resolve;
      });
      const { deleteServer } = await import("@/state/mcp-api");
      if (path === "reconnect") {
        vi.mocked(deleteServer).mockReturnValueOnce(preparing);
        readStoredOAuthConfigMock.mockReturnValueOnce({});
      }
      mockCreateServerIfMissing.mockResolvedValue("srv_demo");
      mockUpdateServer.mockResolvedValue("srv_demo");
      listOAuthConnectionsMock.mockResolvedValue({
        connections: [],
        shared: false,
      });
      testConnectionMock.mockResolvedValueOnce({
        success: false,
        error: "No hosted OAuth credential found",
      });
      const isRegistryLookup = (query: unknown) =>
        query === "registryServers:getRegistryServerOAuthConfig";
      mockConvexQuery.mockImplementation((query: unknown) =>
        isRegistryLookup(query) ? preparing : Promise.resolve([])
      );
      const appState = createAppState();
      appState.projects.default.sharedProjectId = "default";
      const { result } = renderUseServerState(vi.fn(), appState, {
        isAuthenticated: true,
        hasSignedInUser: true,
        isUserReady: true,
        activeProjectServersFlat: [
          { _id: "srv_demo", projectId: "default", name: "demo-server" },
        ],
      });

      let settled!: Promise<unknown>;
      act(() => {
        settled =
          path === "reconnect"
            ? result.current.handleReconnect("demo-server", {
                forceOAuthFlow: true,
              })
            : result.current.handleConnect({
                name: "demo-server",
                type: "http",
                url: "https://example.com/mcp",
                useOAuth: true,
                registryServerId: "registry_1",
              });
      });
      await waitFor(() =>
        path === "reconnect"
          ? expect(deleteServer).toHaveBeenCalled()
          : expect(
              mockConvexQuery.mock.calls.some(([q]) => isRegistryLookup(q))
            ).toBe(true)
      );
      act(() => result.current.handleRuntimeDisconnect("demo-server"));
      localStorage.setItem("mcp-hosted-oauth-pending", "newer-context");
      localStorage.setItem("mcp-oauth-return-hash", "/newer");
      await act(async () => {
        finishPreparing(null);
        await settled;
      });

      expect(localStorage.getItem("mcp-hosted-oauth-pending")).toBe(
        "newer-context"
      );
      expect(localStorage.getItem("mcp-oauth-return-hash")).toBe("/newer");
      expect(initiateOAuthMock).not.toHaveBeenCalled();
    }
  );

  it("marks reconnect failed if server cleanup fails before OAuth redirect", async () => {
    const { deleteServer } = await import("@/state/mcp-api");
    vi.mocked(deleteServer).mockRejectedValueOnce(new Error("cleanup failed"));
    readStoredOAuthConfigMock.mockReturnValueOnce({});

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleReconnect("demo-server", {
        forceOAuthFlow: true,
      });
    });

    expect(initiateOAuthMock).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({
      type: "CONNECT_FAILURE",
      name: "demo-server",
      error: "cleanup failed",
      normalized: expect.objectContaining({ slug: expect.any(String) }),
    });
  });

  it("preserves backend normalized error when an OAuth reconnect fails without requiring re-auth", async () => {
    const normalized = {
      slug: "server/http_error",
      title: "Server returned an HTTP error",
      oneLine: "The MCP server responded with HTTP 502 Bad Gateway.",
      docsAnchor: "/troubleshooting/error-codes#server-http-error",
      severity: "error" as const,
      origin: "remote" as const,
      rawMessage: "HTTP 502 Bad Gateway",
      rawCode: 502,
      likelyCauses: ["The upstream MCP server is temporarily unavailable."],
      nextSteps: ["Check the server logs and try reconnecting."],
    };
    reconnectServerMock.mockResolvedValue({
      success: false,
      error: "The MCP server responded with HTTP 502 Bad Gateway.",
      normalized,
    });

    const appState = createAppState();
    appState.servers["demo-server"] = {
      name: "demo-server",
      config: {
        url: new URL("https://example.com/mcp"),
      },
      lastConnectionTime: new Date(),
      connectionStatus: "connected",
      retryCount: 0,
      enabled: true,
      useOAuth: true,
    };
    appState.projects.default.servers["demo-server"] =
      appState.servers["demo-server"];

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState);

    await act(async () => {
      await result.current.handleReconnect("demo-server");
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CONNECT_FAILURE",
        name: "demo-server",
        error: "The MCP server responded with HTTP 502 Bad Gateway.",
        normalized,
      }),
    );
  });
});

describe("useServerState auth mode regressions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, "", "/");
    useClientConfigStore.setState({
      activeProjectId: null,
      defaultConfig: null,
      savedConfig: undefined,
      draftConfig: null,
      connectionDefaultsText: "{}",
      clientCapabilitiesText: "{}",
      clientCapabilitiesError: null,
      connectionDefaultsError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedConfig: undefined,
      isAwaitingRemoteEcho: false,
    });
    useHostContextStore.setState({
      activeProjectId: null,
      defaultHostContext: {},
      savedHostContext: undefined,
      draftHostContext: {},
      hostContextText: "{}",
      hostContextError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedHostContext: undefined,
      isAwaitingRemoteEcho: false,
    });
    getStoredTokensMock.mockReturnValue(undefined);
    testConnectionMock.mockResolvedValue({
      success: true,
      initInfo: {},
    });
    initiateOAuthMock.mockResolvedValue({ success: true });
    mockConvexQuery.mockResolvedValue(null);
  });

  it.each(["disconnect", "first-connect"])("clears stale reconnect restoration on %s", async (action) => {
    const { deleteServer } = await import("@/state/mcp-api");
    vi.mocked(deleteServer).mockResolvedValue({ success: true } as any);
    reconnectServerMock.mockResolvedValue({ success: true, initInfo: null });
    const appState = createAppState();
    appState.servers["demo-server"].connectionStatus = "connected";
    appState.projects.default.servers["demo-server"].connectionStatus = "connected";
    const dispatch = vi.fn();
    const { result, unmount } = renderUseServerState(dispatch, appState);
    const cancelProbe = async () => {
      const check = serverCheckQueue.run(
        { projectId: "project_default", serverName: "demo-server", identity: "test" },
        async () => "unused",
      );
      const cancelled = expect(check).rejects.toMatchObject({ name: "AbortError" });
      serverCheckQueue.cancelServer("project_default", "demo-server");
      await cancelled;
    };
    await act(async () => { await result.current.handleReconnect("demo-server"); });
    await act(cancelProbe);
    expect(dispatch).toHaveBeenCalledWith({ type: "CONNECT_CANCELLED", name: "demo-server", wasConnected: true });
    dispatch.mockClear();
    await act(async () => {
      if (action === "disconnect") await result.current.handleDisconnect("demo-server");
      else await result.current.handleConnect({ name: "demo-server", type: "http", url: "https://example.com/mcp", useOAuth: false });
    });
    await act(cancelProbe);
    expect(dispatch).toHaveBeenCalledWith({ type: "CONNECT_CANCELLED", name: "demo-server", wasConnected: false });
    unmount();
  });

  it("cancels a pending Auto authorization when the server disconnects", async () => {
    const { deleteServer } = await import("@/state/mcp-api");
    vi.mocked(deleteServer).mockResolvedValue({ success: true });
    testConnectionMock.mockResolvedValueOnce({
      success: false,
      error: "Authorization required",
      oauthRequired: true,
    });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);
    let connect: Promise<void> | undefined;
    act(() => {
      connect = result.current.handleConnect({
        name: "auto-server",
        type: "http",
        url: "https://auto.example.com/mcp",
        useOAuth: true,
        authMethod: "auto",
      });
    });
    await waitFor(() => {
      expect(useAutoOAuthAuthorizationStore.getState().queue).toHaveLength(1);
    });

    await act(async () => {
      await result.current.handleDisconnect("auto-server");
      await connect;
    });

    expect(useAutoOAuthAuthorizationStore.getState().queue).toHaveLength(0);
    expect(initiateOAuthMock).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE" }),
    );
  });

  it("cancels Auto authorization across tabs only for the disconnected saved server", async () => {
    const { deleteServer } = await import("@/state/mcp-api");
    vi.mocked(deleteServer).mockResolvedValue({ success: true });
    reconnectServerMock.mockResolvedValue({
      success: false,
      error: "Authorization required",
      oauthRequired: true,
    });
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    appState.projects.default.servers["demo-server"].authMethod = "auto";
    const server = {
      _id: "srv_demo",
      name: "demo-server",
      projectId: "project_default",
    };
    const sibling = { ...server, _id: "srv_sibling", projectId: "project_sibling" };
    const siblingState = createAppState();
    siblingState.projects.default.sharedProjectId = sibling.projectId;
    siblingState.projects.default.servers["demo-server"].authMethod = "auto";
    const options = { activeProjectServersFlat: [sibling, server] };
    const dispatchA = vi.fn();
    const tabA = renderUseServerState(dispatchA, appState, options);
    const tabB = renderUseServerState(vi.fn(), appState, options);
    const siblingTab = renderUseServerState(vi.fn(), siblingState, options);

    let reconnect!: ReturnType<
      typeof tabA.result.current.reconnectServerWithResult
    >;
    act(() => {
      reconnect = tabA.result.current.reconnectServerWithResult("demo-server");
    });
    await waitFor(() => {
      expect(useAutoOAuthAuthorizationStore.getState().queue).toHaveLength(1);
    });
    act(() => {
      void siblingTab.result.current.reconnectServerWithResult("demo-server");
    });
    await waitFor(() => {
      expect(useAutoOAuthAuthorizationStore.getState().queue).toHaveLength(2);
    });
    const siblingPrompt = useAutoOAuthAuthorizationStore.getState().queue[1];

    const publish = vi.spyOn(BroadcastChannel.prototype, "postMessage");
    await act(async () => {
      await tabB.result.current.handleDisconnect("demo-server");
    });
    const localDisconnectMessages = publish.mock.calls.length;
    publish.mockRestore();
    expect(localDisconnectMessages).toBe(0);

    await act(async () => {
      await tabB.result.current.handleDisconnect("demo-server", {
        notifyOtherTabs: true,
      });
    });

    await waitFor(() => {
      expect(useAutoOAuthAuthorizationStore.getState().queue).toEqual([
        siblingPrompt,
      ]);
    });
    await expect(reconnect).resolves.toMatchObject({ status: "superseded" });
    expect(dispatchA).toHaveBeenCalledWith({
      type: "DISCONNECT",
      name: "demo-server",
    });
    expect(initiateOAuthMock).not.toHaveBeenCalled();
    expect(deleteServer).toHaveBeenCalledTimes(2);
  });

  it("does not ask for Auto authorization when a probe finishes after unmount", async () => {
    type ProbeResult = {
      success: false;
      error: string;
      oauthRequired: true;
    };
    let resolveProbe!: (result: ProbeResult) => void;
    reconnectServerMock.mockReturnValueOnce(
      new Promise<ProbeResult>((resolve) => {
        resolveProbe = resolve;
      }),
    );
    const appState = createAppState();
    appState.projects.default.servers["demo-server"].authMethod = "auto";
    const { result, unmount } = renderUseServerState(vi.fn(), appState);

    let reconnect:
      | ReturnType<typeof result.current.reconnectServerWithResult>
      | undefined;
    act(() => {
      reconnect = result.current.reconnectServerWithResult("demo-server");
    });
    await waitFor(() => expect(reconnectServerMock).toHaveBeenCalledOnce());

    unmount();
    await act(async () => {
      resolveProbe({
        success: false,
        error: "Authorization required",
        oauthRequired: true,
      });
    });

    expect(useAutoOAuthAuthorizationStore.getState().queue).toHaveLength(0);
    await expect(reconnect).resolves.toMatchObject({ status: "superseded" });
    expect(initiateOAuthMock).not.toHaveBeenCalled();
  });

  it("cancels Auto authorization only when the displayed server disappears from the catalog", async () => {
    reconnectServerMock.mockResolvedValueOnce({
      success: false,
      error: "Authorization required",
      oauthRequired: true,
    });
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    appState.projects.default.servers["demo-server"].authMethod = "auto";
    const server = {
      _id: "srv_demo",
      name: "demo-server",
      projectId: "project_default",
    };
    const sibling = { ...server, _id: "srv_sibling", projectId: "project_sibling" };
    const options = {
      activeProjectServersFlat: [sibling, server],
    };
    const dispatch = vi.fn();
    const { result, rerender } = renderUseServerState(
      dispatch,
      appState,
      options,
    );
    let reconnect:
      | ReturnType<typeof result.current.reconnectServerWithResult>
      | undefined;
    act(() => {
      reconnect = result.current.reconnectServerWithResult("demo-server");
    });
    await waitFor(() => {
      expect(useAutoOAuthAuthorizationStore.getState().queue).toHaveLength(1);
    });

    options.activeProjectServersFlat = [server];
    rerender();
    expect(useAutoOAuthAuthorizationStore.getState().queue).toHaveLength(1);

    options.activeProjectServersFlat = [sibling, server];
    rerender();
    options.activeProjectServersFlat = [sibling];
    rerender();

    expect(useAutoOAuthAuthorizationStore.getState().queue).toHaveLength(0);
    await expect(reconnect).resolves.toMatchObject({ status: "superseded" });
    expect(initiateOAuthMock).not.toHaveBeenCalled();
  });

  it("lets an inline surface own Auto's OAuth authorization prompt", async () => {
    testConnectionMock.mockResolvedValueOnce({
      success: false,
      error: "Authorization required",
      oauthRequired: true,
    });
    initiateOAuthMock.mockResolvedValueOnce({ success: true });
    const requestOAuthAuthorization = vi.fn().mockResolvedValue(true);
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnect(
        {
          name: "auto-server",
          type: "http",
          url: "https://auto.example.com/mcp",
          useOAuth: true,
          authMethod: "auto",
        },
        {
          suppressErrorToast: true,
          suppressSuccessToast: true,
          requestOAuthAuthorization,
        },
      );
    });

    expect(requestOAuthAuthorization).toHaveBeenCalledOnce();
    expect(requestOAuthAuthorization).toHaveBeenCalledWith("auto-server");
    expect(initiateOAuthMock).toHaveBeenCalledOnce();
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("does not let a marker from an abandoned redirect block the next authorization", async () => {
    // Keyed the way a redirect-surviving identity would key it. The user left
    // at the provider (Back), so no callback ever cleared it.
    sessionStorage.setItem(
      "mcp-auto-oauth-escalated",
      JSON.stringify(["project_default::name:auto-server"]),
    );
    testConnectionMock.mockResolvedValueOnce({
      success: false,
      error: "Authorization required",
      oauthRequired: true,
    });
    initiateOAuthMock.mockResolvedValueOnce({ success: true });
    const requestOAuthAuthorization = vi.fn().mockResolvedValue(true);
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const { result } = renderUseServerState(vi.fn(), appState);

    await act(async () => {
      await result.current.handleConnect(
        {
          name: "auto-server",
          type: "http",
          url: "https://auto.example.com/mcp",
          useOAuth: true,
          authMethod: "auto",
        },
        { suppressErrorToast: true, requestOAuthAuthorization },
      );
    });

    // Re-prompts instead of failing with "still returns 401 after OAuth".
    expect(requestOAuthAuthorization).toHaveBeenCalledWith("auto-server");
    expect(initiateOAuthMock).toHaveBeenCalledOnce();
  });

  it("clears Auto's pending marker when OAuth init throws after confirmation", async () => {
    testConnectionMock.mockResolvedValueOnce({
      success: false,
      error: "Authorization required",
      oauthRequired: true,
    });
    initiateOAuthMock.mockRejectedValueOnce(new Error("network down"));
    const requestOAuthAuthorization = vi.fn().mockResolvedValue(true);
    const { result } = renderUseServerState(vi.fn());

    await act(async () => {
      await result.current.handleConnect(
        {
          name: "auto-server",
          type: "http",
          url: "https://auto.example.com/mcp",
          useOAuth: true,
          authMethod: "auto",
        },
        { suppressErrorToast: true, requestOAuthAuthorization },
      );
    });

    expect(requestOAuthAuthorization).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem("mcp-auto-oauth-escalated")).toBe("[]");
  });

  it("clears Auto's pending marker on disconnect", async () => {
    sessionStorage.setItem(
      "mcp-auto-oauth-escalated",
      JSON.stringify(["default::name:auto-server"]),
    );
    const { result } = renderUseServerState(vi.fn());

    await act(async () => {
      await result.current.handleDisconnect("auto-server");
    });

    expect(sessionStorage.getItem("mcp-auto-oauth-escalated")).toBe("[]");
  });

  it("persists authorization edits before starting Auto's OAuth redirect", async () => {
    testConnectionMock.mockResolvedValueOnce({
      success: false,
      error: "Authorization required",
      oauthRequired: true,
    });
    initiateOAuthMock.mockResolvedValueOnce({ success: true });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch);

    await act(async () => {
      await result.current.handleConnect(
        {
          name: "auto-server",
          type: "http",
          url: "https://auto.example.com/mcp",
          useOAuth: true,
          authMethod: "auto",
        },
        {
          requestOAuthAuthorization: vi.fn().mockResolvedValue({
            oauthProtocolMode: "2025-06-18",
            registrationMode: "preregistered",
            clientId: "test-client-id",
            oauthScopes: ["read", "write"],
          }),
        },
      );
    });

    expect(initiateOAuthMock).toHaveBeenCalledOnce();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "UPSERT_SERVER",
        name: "auto-server",
        server: expect.objectContaining({
          oauthProtocolMode: "2025-06-18",
          registrationMode: "preregistered",
          oauthFlowProfile: expect.objectContaining({
            clientId: "test-client-id",
            scopes: "read,write",
          }),
        }),
      }),
    );
    expect(JSON.parse(localStorage.getItem("mcp-oauth-config-auto-server") ?? "{}")).toMatchObject({
      protocolMode: "2025-06-18",
      registrationMode: "preregistered",
      scopes: ["read", "write"],
    });
  });

  it("dispatches explicit non-OAuth success when updating an OAuth server to direct auth", async () => {
    const { deleteServer } = await import("@/state/mcp-api");
    vi.mocked(deleteServer).mockResolvedValue({ success: true } as any);

    const appState = createAppState();
    const oauthServer = {
      ...appState.servers["demo-server"],
      connectionStatus: "connected" as const,
      oauthTokens: {
        access_token: "expired-token",
        refresh_token: "refresh-token",
      },
      useOAuth: true,
    };
    appState.servers["demo-server"] = oauthServer as any;
    appState.projects.default.servers["demo-server"] = {
      ...oauthServer,
    } as any;

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState);

    await act(async () => {
      await result.current.handleUpdate("demo-server", {
        name: "demo-server",
        type: "http",
        url: "https://example.com/mcp",
        useOAuth: false,
      });
    });

    const connectSuccessAction = dispatch.mock.calls
      .map(([action]) => action)
      .find(
        (action): action is Extract<AppAction, { type: "CONNECT_SUCCESS" }> =>
          action.type === "CONNECT_SUCCESS"
      );

    expect(connectSuccessAction).toMatchObject({
      type: "CONNECT_SUCCESS",
      name: "demo-server",
      useOAuth: false,
    });
    expect(clearOAuthDataMock).toHaveBeenCalledWith("demo-server");
    expect(initiateOAuthMock).not.toHaveBeenCalled();
  });

  it("keeps reconnects on the direct path once a server is marked non-OAuth", async () => {
    const { reconnectServer } = await import("@/state/mcp-api");
    const { ensureAuthorizedForReconnect } = await import(
      "@/state/oauth-orchestrator"
    );
    vi.mocked(reconnectServer).mockResolvedValue({
      success: true,
      initInfo: {},
    } as any);

    const appState = createAppState();
    const directServer = {
      ...appState.servers["demo-server"],
      connectionStatus: "connected" as const,
      oauthTokens: undefined,
      useOAuth: false,
    };
    appState.servers["demo-server"] = directServer as any;
    appState.projects.default.servers["demo-server"] = {
      ...directServer,
    } as any;

    vi.mocked(ensureAuthorizedForReconnect).mockResolvedValue({
      kind: "ready",
      serverConfig: directServer.config,
      tokens: undefined,
    } as any);

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState);

    await act(async () => {
      await result.current.handleReconnect("demo-server");
    });

    expect(vi.mocked(ensureAuthorizedForReconnect)).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "demo-server",
        useOAuth: false,
      }),
      expect.any(Object)
    );

    const connectSuccessAction = dispatch.mock.calls
      .map(([action]) => action)
      .find(
        (action): action is Extract<AppAction, { type: "CONNECT_SUCCESS" }> =>
          action.type === "CONNECT_SUCCESS"
      );

    expect(connectSuccessAction).toMatchObject({
      type: "CONNECT_SUCCESS",
      name: "demo-server",
      useOAuth: false,
      tokens: undefined,
    });
    expect(initiateOAuthMock).not.toHaveBeenCalled();
  });
});

describe("useServerState authenticated fallback persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, "", "/");
    useClientConfigStore.setState({
      activeProjectId: null,
      defaultConfig: null,
      savedConfig: undefined,
      draftConfig: null,
      connectionDefaultsText: "{}",
      clientCapabilitiesText: "{}",
      clientCapabilitiesError: null,
      connectionDefaultsError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedConfig: undefined,
      isAwaitingRemoteEcho: false,
    });
    useHostContextStore.setState({
      activeProjectId: null,
      defaultHostContext: {},
      savedHostContext: undefined,
      draftHostContext: {},
      hostContextText: "{}",
      hostContextError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedHostContext: undefined,
      isAwaitingRemoteEcho: false,
    });
    getStoredTokensMock.mockReturnValue(undefined);
    testConnectionMock.mockResolvedValue({
      success: true,
      initInfo: null,
    });
    initiateOAuthMock.mockResolvedValue({ success: true });
    mockConvexQuery.mockResolvedValue(null);
  });

  it("persists saved server configs into the local project while signed out", async () => {
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, createAppState(), {
      isAuthenticated: false,
    });

    dispatch.mockClear();

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        name: "saved-fallback",
        type: "http",
        url: "https://fallback.example/mcp",
      });
    });

    const updateProjectAction = dispatch.mock.calls
      .map(([action]) => action)
      .find(
        (action): action is Extract<AppAction, { type: "UPDATE_PROJECT" }> =>
          action.type === "UPDATE_PROJECT"
      );

    expect(updateProjectAction).toMatchObject({
      type: "UPDATE_PROJECT",
      projectId: "default",
    });
    expect(updateProjectAction?.updates.servers).toEqual(
      expect.objectContaining({
        "demo-server": expect.any(Object),
        "saved-fallback": expect.objectContaining({
          name: "saved-fallback",
        }),
      })
    );
    expect(toastSuccess).toHaveBeenCalledWith(
      "Saved configuration for saved-fallback"
    );
  });

  it("preserves cached OAuth custom headers when no header patch is sent", async () => {
    readStoredOAuthConfigMock.mockReturnValue({
      registryServerId: undefined,
      useRegistryOAuthProxy: false,
      customHeaders: { "X-MCPJam": "yes" },
    });

    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, createAppState(), {
      isAuthenticated: false,
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        name: "demo-server",
        type: "http",
        url: "https://example.com/mcp",
        useOAuth: true,
      });
    });

    const stored = JSON.parse(
      localStorage.getItem("mcp-oauth-config-demo-server") ?? "{}"
    );
    expect(stored.customHeaders).toEqual({ "X-MCPJam": "yes" });
  });

  it("persists renamed servers into the local project while signed out", async () => {
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, createAppState(), {
      isAuthenticated: false,
    });

    dispatch.mockClear();

    await act(async () => {
      await result.current.handleUpdate(
        "demo-server",
        {
          name: "renamed-server",
          type: "http",
          url: "https://example.com/mcp",
          useOAuth: true,
        },
        true
      );
    });

    const updateProjectAction = dispatch.mock.calls
      .map(([action]) => action)
      .find(
        (action): action is Extract<AppAction, { type: "UPDATE_PROJECT" }> =>
          action.type === "UPDATE_PROJECT"
      );

    expect(updateProjectAction).toMatchObject({
      type: "UPDATE_PROJECT",
      projectId: "default",
    });
    expect(updateProjectAction?.updates.servers["demo-server"]).toBeUndefined();
    expect(updateProjectAction?.updates.servers["renamed-server"]).toEqual(
      expect.objectContaining({
        name: "renamed-server",
      })
    );
    expect(toastSuccess).toHaveBeenCalledWith("Server configuration updated");
  });
});

describe("useServerState OAuth callback in-flight dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, "", "/");
    useClientConfigStore.setState({
      activeProjectId: null,
      defaultConfig: null,
      savedConfig: undefined,
      draftConfig: null,
      connectionDefaultsText: "{}",
      clientCapabilitiesText: "{}",
      clientCapabilitiesError: null,
      connectionDefaultsError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedConfig: undefined,
      isAwaitingRemoteEcho: false,
    });
    useHostContextStore.setState({
      activeProjectId: null,
      defaultHostContext: {},
      savedHostContext: undefined,
      draftHostContext: {},
      hostContextText: "{}",
      hostContextError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedHostContext: undefined,
      isAwaitingRemoteEcho: false,
    });
    // This block is not nested under "OAuth callback failures"; restore defaults
    // so readStoredOAuthConfig is not a bare vi.fn() returning undefined.
    getStoredTokensMock.mockReturnValue(undefined);
    testConnectionMock.mockResolvedValue({
      success: true,
      initInfo: null,
    });
    readStoredOAuthConfigMock.mockReturnValue({
      registryServerId: undefined,
      useRegistryOAuthProxy: false,
    });
    completeHostedOAuthCallbackMock.mockReset();
    completeHostedOAuthCallbackMock.mockResolvedValue({
      success: false,
      error: "Hosted OAuth callback should be mocked per test",
    });
    mockConvexQuery.mockResolvedValue(null);
    mockCreateServer.mockReset();
    mockUpdateServer.mockReset();
  });

  it("dispatches CONNECT_REQUEST for the pending server before token exchange completes", async () => {
    const { listServers } = await import("@/state/mcp-api");
    vi.mocked(listServers).mockResolvedValue({
      success: true,
      servers: [],
    } as any);

    localStorage.setItem("mcp-oauth-pending", "demo-server");
    localStorage.setItem("mcp-oauth-return-hash", "#demo-server");
    localStorage.setItem(
      "mcp-serverUrl-demo-server",
      "https://example.com/mcp"
    );

    // Slow token exchange — controllable promise so we can assert before it resolves
    let resolveTokenExchange!: (value: unknown) => void;
    handleOAuthCallbackMock.mockReturnValue(
      new Promise((resolve) => {
        resolveTokenExchange = resolve;
      })
    );

    window.history.replaceState({}, "", "/oauth/callback?code=test-code");

    const dispatch = vi.fn();
    renderUseServerState(dispatch);

    // The early CONNECT_REQUEST must fire before the token exchange resolves
    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_REQUEST",
          name: "demo-server",
        })
      );
    });

    // Token exchange hasn't finished yet — no CONNECT_SUCCESS dispatched
    expect(
      dispatch.mock.calls.some(([a]) => a.type === "CONNECT_SUCCESS")
    ).toBe(false);

    // Now let the token exchange complete and verify the full happy path
    resolveTokenExchange({
      success: true,
      serverName: "demo-server",
      serverConfig: { type: "http", url: "https://example.com/mcp" },
    });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_SUCCESS",
          name: "demo-server",
          useOAuth: true,
        })
      );
    });
  });
});

describe("syncServerToConvex name-collision recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, "", "/");
    mockCreateServer.mockReset();
    mockCreateServerIfMissing.mockReset();
    mockCreateServerWithClientSecret.mockReset();
    mockUpdateServer.mockReset();
    mockUpdateServerWithClientSecret.mockReset();
    mockDeleteServer.mockReset();
    mockConvexQuery.mockReset();
    getStoredTokensMock.mockReturnValue(null);
    readStoredOAuthConfigMock.mockReturnValue({});
    testConnectionMock.mockResolvedValue({ success: true, initInfo: null });
    tryResolveProjectServerMock.mockReturnValue({
      projectId: "project_default",
      serverId: "srv_demo",
    });
    useClientConfigStore.setState({
      activeProjectId: null,
      defaultConfig: null,
      savedConfig: undefined,
      draftConfig: null,
      connectionDefaultsText: "{}",
      clientCapabilitiesText: "{}",
      clientCapabilitiesError: null,
      connectionDefaultsError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedConfig: undefined,
      isAwaitingRemoteEcho: false,
    });
    useHostContextStore.setState({
      activeProjectId: null,
      defaultHostContext: {},
      savedHostContext: undefined,
      draftHostContext: {},
      hostContextText: "{}",
      hostContextError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedHostContext: undefined,
      isAwaitingRemoteEcho: false,
    });
  });

  // A refused save resolves; it does not throw. Callers that only checked for
  // an id could not tell it from a write that happened, so each of these
  // covers a caller that used to report success — or nothing at all — for a
  // server that never reached Convex.
  const siblingRow = {
    _id: "srv_sibling",
    projectId: "project_sibling",
    name: "demo-server",
    enabled: true,
    transportType: "http" as const,
    url: "https://example.com/mcp",
  };

  it.each([false, true])(
    "saves a published plugin ID to the active project's row (save-only=%s)",
    async (saveOnly) => {
      const appState = createAppState();
      appState.projects.default.sharedProjectId = "project_default";
      const { result } = renderUseServerState(vi.fn(), appState, {
        isAuthenticated: true,
        hasSignedInUser: true,
        activeProjectServersFlat: [
          siblingRow,
          { ...siblingRow, _id: "srv_demo", projectId: "project_default" },
        ],
      });

      await act(async () => {
        const outcome = await result.current.handleUpdate(
          "demo-server",
          {
            name: "demo-server",
            type: "http",
            url: "https://example.com/mcp",
            publishedPluginId: "plugin_parts",
          },
          saveOnly,
        );
        expect(outcome.ok).toBe(true);
      });

      expect(mockUpdateServer).toHaveBeenCalledWith(
        expect.objectContaining({
          serverId: "srv_demo",
          projectId: "project_default",
          publishedPluginId: "plugin_parts",
        }),
      );
      expect(mockUpdateServer).not.toHaveBeenCalledWith(
        expect.objectContaining({ serverId: "srv_sibling" }),
      );
      expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
      if (!saveOnly) {
        expect(injectHostedServerMapping).toHaveBeenCalledWith(
          "demo-server",
          "srv_demo",
          "project_default",
        );
      }
    },
  );

  it("refuses a published plugin ID edit when only a sibling project owns the name", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const { result } = renderUseServerState(vi.fn(), appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      activeProjectServersFlat: [siblingRow],
    });

    await act(async () => {
      const outcome = await result.current.handleUpdate("demo-server", {
        name: "Renamed",
        type: "http",
        url: "https://example.com/mcp",
        publishedPluginId: "plugin_parts",
      });
      expect(outcome).toEqual({ ok: false, serverName: "demo-server" });
    });

    expect(mockUpdateServer).not.toHaveBeenCalled();
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(mockDeleteServer).not.toHaveBeenCalled();
  });

  it.each([true, false])("does not confirm or publish a rename when configuration saving rejects (save-only=%s)", async (saveOnly) => {
    mockHostedMode.mockReturnValue(true);
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const row = { ...siblingRow, _id: "srv_demo", projectId: "project_default" };
    mockUpdateServer.mockRejectedValueOnce(new Error("Save rejected"));
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true, hasSignedInUser: true,
      activeProjectServersFlat: [row],
    });
    let outcome: ServerUpdateResult | undefined;
    await act(async () => {
      try {
        outcome = await result.current.handleUpdate("demo-server", {
          name: "Renamed", type: "http", url: "https://example.com/mcp", useOAuth: false,
        }, saveOnly);
      } catch (error) {
        expect(error).toEqual(new Error("Save rejected"));
      }
    });
    if (!saveOnly) expect(outcome).toEqual({ ok: false, serverName: "demo-server" });
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "REMOVE_SERVER", name: "demo-server" }));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "UPSERT_SERVER", name: "Renamed" }));
    expect(toastSuccess).not.toHaveBeenCalledWith("Server configuration updated");
  });

  it("confirms a saved rename even when the subsequent connection fails", async () => {
    mockHostedMode.mockReturnValue(true);
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    mockUpdateServer.mockResolvedValueOnce("srv_demo");
    testConnectionMock.mockResolvedValueOnce({ success: false, error: "MCP unavailable" });
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true, hasSignedInUser: true,
      activeProjectServersFlat: [{ ...siblingRow, _id: "srv_demo", projectId: "project_default" }],
    });
    let outcome: ServerUpdateResult | undefined;
    await act(async () => {
      outcome = await result.current.handleUpdate("demo-server", {
        name: "Renamed", type: "http", url: "https://example.com/mcp", useOAuth: false,
      });
    });
    expect(mockUpdateServer).toHaveBeenCalledWith(expect.objectContaining({ serverId: "srv_demo", name: "Renamed" }));
    expect(outcome).toEqual({ ok: true, serverName: "Renamed" });
    expect(dispatch).toHaveBeenCalledWith({ type: "REMOVE_SERVER", name: "demo-server" });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "CONNECT_FAILURE", name: "Renamed" }));
  });

  it("reports imported configuration saves independently of connection success", async () => {
    const onConfigSaved = vi.fn();
    testConnectionMock.mockResolvedValueOnce({ success: false, error: "MCP unavailable" });
    const { result } = renderUseServerState(vi.fn());
    await act(async () => {
      await result.current.handleConnect({ name: "Imported", type: "http", url: "https://example.com/mcp", useOAuth: false }, { onConfigSaved });
    });
    expect(onConfigSaved).toHaveBeenCalledTimes(1);
    mockHostedMode.mockReturnValue(true);
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    mockCreateServerIfMissing.mockRejectedValueOnce(new Error("Save rejected"));
    const hosted = renderUseServerState(vi.fn(), appState, { isAuthenticated: true, hasSignedInUser: true });
    onConfigSaved.mockClear();
    await act(async () => {
      await hosted.result.current.handleConnect({ name: "Imported", type: "http", url: "https://example.com/mcp", useOAuth: false }, { onConfigSaved });
    });
    expect(onConfigSaved).not.toHaveBeenCalled();
  });

  it("replaces the old local project member on a full reconnect rename", async () => {
    const dispatch = vi.fn();
    const initial = createAppState();
    const { result } = renderUseServerState(dispatch, initial);
    await act(async () => {
      await result.current.handleUpdate("demo-server", { name: "Renamed", type: "http", url: "https://example.com/mcp", useOAuth: false });
    });
    const final = dispatch.mock.calls.reduce((state, [action]) => appReducer(state, action), initial);
    expect(final.projects.default.servers).toHaveProperty("Renamed");
    expect(final.projects.default.servers).not.toHaveProperty("demo-server");
  });

  it("retains every local imported server when independent saves share the same render snapshot", async () => {
    const dispatch = vi.fn();
    const initial = createAppState();
    const { result } = renderUseServerState(dispatch, initial);
    await act(async () => {
      await Promise.all(["X", "Y"].map((name) => result.current.handleConnect({ name, type: "http", url: "https://example.com/mcp", useOAuth: false })));
    });
    const final = dispatch.mock.calls.reduce((state, [action]) => appReducer(state, action), initial);
    expect(Object.keys(final.projects.default.servers)).toEqual(["demo-server", "X", "Y"]);
  });

  it("handleUpdate reports the refusal instead of toasting a save that never happened", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    mockConvexQuery.mockResolvedValue([siblingRow]);

    const { result } = renderUseServerState(vi.fn(), appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      isUserReady: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [siblingRow],
    });

    let outcome: ServerUpdateResult | undefined;
    await act(async () => {
      outcome = await result.current.handleUpdate(
        "demo-server",
        {
          name: "demo-server",
          type: "http",
          url: "https://example.com/mcp",
          // Headers put the save on the secret path — the only create that
          // resolves a workspace name clash back to the sibling row.
          headers: { Authorization: "Bearer secret" },
        },
        true
      );
    });

    expect(outcome).toEqual({ ok: false, serverName: "demo-server" });
    expect(toastSuccess).not.toHaveBeenCalledWith(
      "Server configuration updated"
    );
    expect(toastError).toHaveBeenCalledWith(
      errorToastMessage(
        'A server named "demo-server" already exists in this workspace. Choose a different name.'
      ),
      expect.anything()
    );
    expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();
  });

  it("ensureHostedServerIdsForNames fails the send closed on a taken workspace name", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    appState.servers["demo-server"] = {
      ...appState.servers["demo-server"],
      config: {
        url: new URL("https://example.com/mcp"),
        requestInit: { headers: { Authorization: "Bearer secret" } },
      } as any,
    };
    mockConvexQuery.mockResolvedValue([siblingRow]);
    // No persisted id yet, so the name has to be saved before the send.
    tryResolveProjectServerMock.mockReturnValue(undefined);

    const { result } = renderUseServerState(vi.fn(), appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      isUserReady: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [siblingRow],
    });

    await expect(
      result.current.ensureHostedServerIdsForNames(["demo-server"])
    ).rejects.toThrow(/already exists in this workspace/);
    expect(injectHostedServerMapping).not.toHaveBeenCalled();
  });

  it("primary path: uses Convex query to recover when snapshot is still loading", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockConvexQuery.mockResolvedValue([
      { _id: "srv_existing", name: "Excalidraw (App)" },
    ]);
    mockUpdateServer.mockResolvedValue(undefined);

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: undefined,
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        name: "Excalidraw (App)",
        type: "http",
        url: "https://mcp.excalidraw.com/mcp",
      });
    });

    expect(mockConvexQuery).toHaveBeenCalledWith("servers:getProjectServers", {
      projectId: "default",
    });
    expect(mockUpdateServer).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: "srv_existing" })
    );
    expect(mockCreateServer).not.toHaveBeenCalled();
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
  });

  it("renames in place instead of forking a duplicate row", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockCreateServerIfMissing.mockResolvedValue("srv_renamed");

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: undefined,
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting(
        {
          name: "demo-server-renamed",
          type: "http",
          url: "https://example.com/mcp",
        },
        { originalServerName: "demo-server" }
      );
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "REMOVE_SERVER", name: "demo-server" })
    );
    // enabled carries over from demo-server, so the pre-rename lookup resolved
    // against the original name rather than building a fresh entry.
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "UPSERT_SERVER",
        name: "demo-server-renamed",
        server: expect.objectContaining({ enabled: true }),
      })
    );
  });

  it("keeps the original server when a rename's sync fails", async () => {
    // The old row used to be removed before the write, so a failed sync left
    // the rename with neither row and nothing to retry from.
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockCreateServerIfMissing.mockRejectedValue(new Error("network down"));

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: undefined,
    });

    let saved: boolean | void;
    await act(async () => {
      saved = await result.current.saveServerConfigWithoutConnecting(
        {
          name: "demo-server-renamed",
          type: "http",
          url: "https://example.com/mcp",
        },
        { originalServerName: "demo-server" }
      );
    });

    expect(saved).toBe(false);
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "REMOVE_SERVER", name: "demo-server" })
    );
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "UPSERT_SERVER" })
    );
  });

  describe("renames the saved row by id, keeping its stored client secret", () => {
    // A rename used to delete this row and create a new one. The edit form
    // never holds a stored secret, so the new row had none and the next OAuth
    // token request went out without it.
    const savedRow = {
      _id: "srv_saved",
      projectId: "project_default",
      name: "demo-server",
      enabled: true,
      transportType: "http",
      url: "https://example.com/mcp",
    };
    const renamedForm = {
      name: "demo-server-renamed",
      type: "http" as const,
      url: "https://example.com/mcp",
    };

    function renderSignedIn(dispatch = vi.fn()) {
      const appState = createAppState();
      appState.projects.default.sharedProjectId = "project_default";
      const rendered = renderUseServerState(dispatch, appState, {
        isAuthenticated: true,
        hasSignedInUser: true,
        effectiveProjects: appState.projects,
        activeProjectServersFlat: [siblingRow, savedRow],
      });
      return { dispatch, ...rendered };
    }

    function expectRenamedInPlace() {
      expect(mockUpdateServer).toHaveBeenCalledWith(
        expect.objectContaining({
          serverId: "srv_saved",
          name: "demo-server-renamed",
        })
      );
      expect(mockDeleteServer).not.toHaveBeenCalled();
      expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
      expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();
    }

    it("from the Servers tab's Update server", async () => {
      const { dispatch, result } = renderSignedIn();

      await act(async () => {
        await result.current.handleUpdate("demo-server", renamedForm);
      });

      expectRenamedInPlace();
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "REMOVE_SERVER", name: "demo-server" })
      );
    });

    it("from the Servers tab's Update server without connecting", async () => {
      const { dispatch, result } = renderSignedIn();

      await act(async () => {
        await result.current.handleUpdate("demo-server", renamedForm, true);
      });

      expectRenamedInPlace();
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "REMOVE_SERVER", name: "demo-server" })
      );
    });

    it("from the OAuth debugger's server modal, which passes no target", async () => {
      const { dispatch, result } = renderSignedIn();

      await act(async () => {
        await result.current.saveServerConfigWithoutConnecting(renamedForm, {
          originalServerName: "demo-server",
        });
      });

      expectRenamedInPlace();
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "REMOVE_SERVER", name: "demo-server" })
      );
    });

    it("writes a newly typed secret to the same row", async () => {
      const { result } = renderSignedIn();

      await act(async () => {
        await result.current.handleUpdate("demo-server", {
          ...renamedForm,
          useOAuth: true,
          clientId: "client-1",
          clientSecret: "new-secret",
        });
      });

      expect(mockUpdateServerWithClientSecret).toHaveBeenCalledWith(
        expect.objectContaining({
          serverId: "srv_saved",
          name: "demo-server-renamed",
          clientSecret: "new-secret",
        })
      );
      expect(mockDeleteServer).not.toHaveBeenCalled();
      expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();
    });
  });

  it("rejects a rename onto another server's name", async () => {
    const appState = createAppState();
    appState.projects.default.servers["taken-name"] = {
      ...appState.projects.default.servers["demo-server"],
      name: "taken-name",
    } as ServerWithName;
    const dispatch = vi.fn();

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: undefined,
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting(
        { name: "taken-name", type: "http", url: "https://example.com/mcp" },
        { originalServerName: "demo-server" }
      );
    });

    expect(toastError).toHaveBeenCalledWith(
      errorToastMessage(
        'A server named "taken-name" already exists. Choose a different name.'
      ),
      { duration: 8000 }
    );
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "REMOVE_SERVER" })
    );
  });

  it("skips the loading-window project servers query until the user row is ready", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockCreateServerIfMissing.mockResolvedValue("srv_created");

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      isUserReady: false,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: undefined,
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        name: "Excalidraw (App)",
        type: "http",
        url: "https://mcp.excalidraw.com/mcp",
      });
    });

    expect(mockConvexQuery).not.toHaveBeenCalled();
    expect(mockCreateServerIfMissing).toHaveBeenCalled();
  });

  it("queries again and updates when a stale-loaded snapshot misses the row", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockConvexQuery.mockResolvedValue([
      { _id: "srv_existing", name: "Excalidraw (App)" },
    ]);
    mockUpdateServer.mockResolvedValue(undefined);

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [],
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        name: "Excalidraw (App)",
        type: "http",
        url: "https://mcp.excalidraw.com/mcp",
      });
    });

    expect(mockConvexQuery).toHaveBeenCalledWith("servers:getProjectServers", {
      projectId: "default",
    });
    expect(mockUpdateServer).toHaveBeenCalledWith(
      expect.objectContaining({
        serverId: "srv_existing",
        name: "Excalidraw (App)",
      })
    );
    expect(mockCreateServer).not.toHaveBeenCalled();
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
  });

  it("updates the exact hosted row when a stale snapshot would otherwise restore DCR", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockUpdateServer.mockResolvedValue(undefined);

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [],
    });

    let saved: boolean | void;
    await act(async () => {
      saved = await result.current.saveServerConfigWithoutConnecting(
        {
          name: "demo-server",
          type: "http",
          url: "https://example.com/mcp",
          useXaa: true,
          useOAuth: false,
          authServerMode: "mcpjam",
          registrationMode: "cimd",
          xaaClientAuth: "private_key_jwt",
        },
        {
          originalServerName: "demo-server",
          hostedWriteTarget: {
            projectId: "project_default",
            serverId: "srv_demo",
          },
        }
      );
    });

    expect(saved).toBe(true);
    expect(mockConvexQuery).not.toHaveBeenCalled();
    expect(mockUpdateServer).toHaveBeenCalledWith(
      expect.objectContaining({
        serverId: "srv_demo",
        name: "demo-server",
        registrationMode: "cimd",
        xaaClientAuth: "private_key_jwt",
      })
    );
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "UPSERT_SERVER",
        name: "demo-server",
        server: expect.objectContaining({
          registrationMode: "cimd",
          xaaClientAuth: "private_key_jwt",
        }),
      })
    );
  });

  it("does not write an exact hosted edit into a different active project's state", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_fallback";
    const dispatch = vi.fn();

    mockUpdateServer.mockResolvedValue(undefined);

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [],
    });

    let saved: boolean | void;
    await act(async () => {
      saved = await result.current.saveServerConfigWithoutConnecting(
        {
          name: "demo-server",
          type: "http",
          url: "https://example.com/mcp",
          useXaa: true,
          useOAuth: false,
          registrationMode: "cimd",
          xaaClientAuth: "private_key_jwt",
        },
        {
          originalServerName: "demo-server",
          hostedWriteTarget: {
            projectId: "project_pinned",
            serverId: "srv_pinned",
          },
        }
      );
    });

    expect(saved).toBe(true);
    expect(mockUpdateServer).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: "srv_pinned" })
    );
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "UPSERT_SERVER" })
    );
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "REMOVE_SERVER" })
    );
  });

  it("renames an exact hosted row without deleting it through a stale name snapshot", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockUpdateServer.mockResolvedValue(undefined);

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [
        {
          _id: "srv_demo",
          projectId: "project_default",
          name: "demo-server",
        },
      ],
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting(
        {
          name: "renamed-server",
          type: "http",
          url: "https://example.com/mcp",
          useXaa: true,
          useOAuth: false,
          registrationMode: "cimd",
          xaaClientAuth: "private_key_jwt",
        },
        {
          originalServerName: "demo-server",
          hostedWriteTarget: {
            projectId: "project_default",
            serverId: "srv_demo",
          },
        }
      );
    });

    expect(mockUpdateServer).toHaveBeenCalledWith(
      expect.objectContaining({
        serverId: "srv_demo",
        name: "renamed-server",
      })
    );
    expect(mockDeleteServer).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "REMOVE_SERVER", name: "demo-server" })
    );
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "UPSERT_SERVER", name: "renamed-server" })
    );
  });

  it("fails an exact hosted update without falling back to creation", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockUpdateServer.mockRejectedValue(new Error("update unavailable"));

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [],
    });

    let saved: boolean | void;
    await act(async () => {
      saved = await result.current.saveServerConfigWithoutConnecting(
        {
          name: "demo-server",
          type: "http",
          url: "https://example.com/mcp",
          useXaa: true,
          useOAuth: false,
          registrationMode: "cimd",
          xaaClientAuth: "private_key_jwt",
        },
        {
          originalServerName: "demo-server",
          hostedWriteTarget: {
            projectId: "project_default",
            serverId: "srv_demo",
          },
        }
      );
    });

    expect(saved).toBe(false);
    expect(mockUpdateServer).toHaveBeenCalledTimes(1);
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "UPSERT_SERVER" })
    );
  });

  it("uses the secret-aware update action for an exact hosted row", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockUpdateServerWithClientSecret.mockResolvedValue(undefined);

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [],
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting(
        {
          name: "demo-server",
          type: "http",
          url: "https://example.com/mcp",
          useOAuth: true,
          clientId: "client-id",
          clientSecret: "new-secret",
        },
        {
          originalServerName: "demo-server",
          hostedWriteTarget: {
            projectId: "project_default",
            serverId: "srv_demo",
          },
        }
      );
    });

    expect(mockUpdateServerWithClientSecret).toHaveBeenCalledWith(
      expect.objectContaining({
        serverId: "srv_demo",
        clientSecret: "new-secret",
      })
    );
    expect(mockUpdateServer).not.toHaveBeenCalled();
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();
  });

  it("ignores stale snapshot rows from another project when saving", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockCreateServerIfMissing.mockResolvedValue("srv_current_project");

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [
        {
          _id: "srv_other_project",
          projectId: "other-project",
          name: "Excalidraw (App)",
        },
      ],
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        name: "Excalidraw (App)",
        type: "http",
        url: "https://mcp.excalidraw.com/mcp",
      });
    });

    expect(mockUpdateServer).not.toHaveBeenCalled();
    expect(mockCreateServerIfMissing).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "default",
        name: "Excalidraw (App)",
      })
    );
    expect(mockConvexQuery).toHaveBeenCalledWith("servers:getProjectServers", {
      projectId: "default",
    });
  });

  it("names the taken workspace name instead of telling the user to try again", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockConvexQuery.mockResolvedValue([
      {
        _id: "srv_sibling",
        projectId: "other-project",
        name: "Excalidraw (App)",
      },
    ]);

    const logger = createTestLogger();
    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [],
      logger,
    });

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.saveServerConfigWithoutConnecting({
        name: "Excalidraw (App)",
        type: "http",
        url: "https://mcp.excalidraw.com/mcp",
        // Header secrets route the save through the path whose create resolves
        // back to the sibling's row, which is the one that fails on a twin.
        secretPatch: { headers: { authorization: "bearer token" } },
      });
    });

    expect(saved).toBe(false);
    expect(toastError).toHaveBeenCalledWith(
      errorToastMessage(
        'A server named "Excalidraw (App)" already exists in this workspace. Choose a different name.'
      ),
      { duration: 8000 }
    );
    // Retrying cannot clear a name the workspace has given away.
    expect(toastError).not.toHaveBeenCalledWith(
      errorToastMessage("Could not save the server. Please try again."),
      { duration: 8000 }
    );
    // The toast cannot name the project that holds it — a user may not even be
    // able to see it — so the log has to carry the owner for support to follow.
    expect(logger.warn).toHaveBeenCalledWith(
      "Server name already belongs to another project in this workspace",
      expect.objectContaining({
        serverName: "Excalidraw (App)",
        existingServerId: "srv_sibling",
        existingProjectId: "other-project",
      })
    );
    expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();
  });

  it("refuses to save when the active project belongs to another organization", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    appState.projects.default.organizationId = "org_a";
    const dispatch = vi.fn();

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      activeOrganizationId: "org_b",
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [],
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        name: "Cross Org Server",
        type: "http",
        url: "https://example.com/mcp",
      });
    });

    expect(mockUpdateServer).not.toHaveBeenCalled();
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(mockCreateServerWithClientSecret).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "UPSERT_SERVER" })
    );
    expect(toastError.mock.calls[0]?.[0]).toEqual(
      errorToastMessage(
        "Cannot save server: the selected project is not in the active organization. Refresh and try again."
      )
    );
  });

  it("does not start a hosted runtime connection when scoped Convex save is refused", async () => {
    mockHostedMode.mockReturnValue(true);
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    appState.projects.default.organizationId = "org_a";
    const dispatch = vi.fn();

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      activeOrganizationId: "org_b",
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [],
    });

    await act(async () => {
      await result.current.handleConnect({
        name: "Cross Org Server",
        type: "http",
        url: "https://example.com/mcp",
      });
    });

    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
    expect(testConnectionMock).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CONNECT_FAILURE",
        name: "Cross Org Server",
        error: expect.stringContaining(
          "selected project is not in the active organization"
        ),
      })
    );
  });

  it("syncs bearer-token metadata when saving header secrets", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockCreateServerWithClientSecret.mockResolvedValue("srv_bearer");

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: [],
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        name: "Bearer Server",
        type: "http",
        url: "https://bearer.example.com/mcp",
        secretPatch: {
          headers: { authorization: "bearer saved-token" },
        },
      });
    });

    expect(mockCreateServerWithClientSecret).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "default",
        name: "Bearer Server",
        headers: { authorization: "bearer saved-token" },
        hasBearerToken: true,
      })
    );
  });

  it("uses create-if-missing when the loading-window query misses the existing row", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockConvexQuery.mockResolvedValue([]);
    mockCreateServerIfMissing.mockResolvedValue("srv_existing");

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: undefined,
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        name: "Excalidraw (App)",
        type: "http",
        url: "https://mcp.excalidraw.com/mcp",
      });
    });

    expect(mockConvexQuery).toHaveBeenCalledWith("servers:getProjectServers", {
      projectId: "default",
    });
    expect(mockCreateServerIfMissing).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "default",
        name: "Excalidraw (App)",
      })
    );
    expect(mockCreateServer).not.toHaveBeenCalled();
  });

  it("keeps OAuth client-secret creates on the existing secret action", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockConvexQuery.mockResolvedValue([]);
    mockCreateServerWithClientSecret.mockResolvedValue("srv_oauth");

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: undefined,
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        name: "OAuth Server",
        type: "http",
        url: "https://oauth.example.com/mcp",
        useOAuth: true,
        clientId: "client-id",
        clientSecret: "client-secret",
      });
    });

    expect(mockCreateServerWithClientSecret).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "default",
        name: "OAuth Server",
        clientSecret: "client-secret",
      })
    );
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
  });

  it("preserves leading/trailing whitespace in the saved client secret", async () => {
    const appState = createAppState();
    appState.projects.default.sharedProjectId = "project_default";
    const dispatch = vi.fn();

    mockConvexQuery.mockResolvedValue([]);
    mockCreateServerWithClientSecret.mockResolvedValue("srv_oauth");

    const { result } = renderUseServerState(dispatch, appState, {
      isAuthenticated: true,
      hasSignedInUser: true,
      effectiveProjects: appState.projects,
      activeProjectServersFlat: undefined,
    });

    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        name: "OAuth Server",
        type: "http",
        url: "https://oauth.example.com/mcp",
        useOAuth: true,
        clientId: "client-id",
        clientSecret: " secret ",
      });
    });

    // The secret must reach the backend exactly as typed. Trimming it here
    // would silently change a secret that legitimately has surrounding
    // whitespace.
    expect(mockCreateServerWithClientSecret).toHaveBeenCalledWith(
      expect.objectContaining({
        clientSecret: " secret ",
      })
    );
  });
});

// NOTE: keep this describe BEFORE "persistRuntimeServerToProjectIfNeeded" —
// its dedupe test intentionally overlaps act() scopes (a pending act promise
// awaited later), which leaves React's act queue unable to flush effects for
// hooks rendered afterwards in this file.
describe("useServerState XAA identity pair — shared save semantics across all three save paths", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    // Earlier describes install hanging mockImplementations on the server
    // mutations (e.g. the persist-dedupe test's never-resolving
    // createServerIfMissing) — clearAllMocks keeps implementations, so
    // reset these fully.
    mockCreateServer.mockReset();
    mockCreateServerIfMissing.mockReset();
    mockCreateServerWithClientSecret.mockReset();
    mockUpdateServer.mockReset();
    mockUpdateServerWithClientSecret.mockReset();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, "", "/");
    useClientConfigStore.setState({
      activeProjectId: null,
      defaultConfig: null,
      savedConfig: undefined,
      draftConfig: null,
      connectionDefaultsText: "{}",
      clientCapabilitiesText: "{}",
      clientCapabilitiesError: null,
      connectionDefaultsError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedConfig: undefined,
      isAwaitingRemoteEcho: false,
    });
    useHostContextStore.setState({
      activeProjectId: null,
      defaultHostContext: {},
      savedHostContext: undefined,
      draftHostContext: {},
      hostContextText: "{}",
      hostContextError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedHostContext: undefined,
      isAwaitingRemoteEcho: false,
    });
    getStoredTokensMock.mockReturnValue(undefined);
    testConnectionMock.mockResolvedValue({ success: true, initInfo: null });
    readStoredOAuthConfigMock.mockReturnValue({
      registryServerId: undefined,
      useRegistryOAuthProxy: false,
    });
    mockConvexQuery.mockResolvedValue(null);
  });

  function createXaaAppState(): AppState {
    const xaaServer: ServerWithName = {
      name: "xaa-server",
      config: { url: "https://xaa.example.com/mcp" } as any,
      lastConnectionTime: new Date(),
      connectionStatus: "disconnected",
      retryCount: 0,
      enabled: true,
      useOAuth: false,
      useXaa: true,
      authServerMode: "mcpjam",
      xaaSubject: "stored-sub",
      xaaEmail: "stored@example.com",
    } as unknown as ServerWithName;
    return {
      projects: {
        default: {
          id: "default",
          name: "Default",
          servers: { "xaa-server": xaaServer },
          createdAt: new Date(),
          updatedAt: new Date(),
          isDefault: true,
        },
      },
      activeProjectId: "default",
      servers: { "xaa-server": xaaServer },
      selectedServer: "xaa-server",
      selectedMultipleServers: [],
      isMultiSelectMode: false,
    };
  }

  const baseXaaFormData = {
    name: "xaa-server",
    type: "http" as const,
    url: "https://xaa.example.com/mcp",
    useXaa: true,
    useOAuth: false,
    authServerMode: "mcpjam" as const,
    clientId: "xaa-client",
  };

  function findUpsertedServer(dispatch: ReturnType<typeof vi.fn>) {
    const action = dispatch.mock.calls
      .map(([a]) => a)
      .find(
        (a): a is Extract<AppAction, { type: "UPSERT_SERVER" }> =>
          a.type === "UPSERT_SERVER"
      );
    expect(action).toBeDefined();
    return action!.server as ServerWithName;
  }

  it("saveServerConfigWithoutConnecting preserves the stored pair when the form omits it and clears on explicit empty strings", async () => {
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, createXaaAppState());

    // Omitted pair → preserve.
    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting(baseXaaFormData);
    });
    let saved = findUpsertedServer(dispatch);
    expect(saved.xaaSubject).toBe("stored-sub");
    expect(saved.xaaEmail).toBe("stored@example.com");
    expect(saved.authServerMode).toBe("mcpjam");

    // Explicit "" pair → clear reaches the persisted entry (and the wire).
    dispatch.mockClear();
    await act(async () => {
      await result.current.saveServerConfigWithoutConnecting({
        ...baseXaaFormData,
        xaaSubject: "",
        xaaEmail: "",
      });
    });
    saved = findUpsertedServer(dispatch);
    expect(saved.xaaSubject).toBe("");
    expect(saved.xaaEmail).toBe("");
    expect(saved.authServerMode).toBe("mcpjam");
  });

  it("handleUpdate (skipAutoConnect) preserves the stored pair when omitted and clears on explicit empty strings", async () => {
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, createXaaAppState());

    await act(async () => {
      await result.current.handleUpdate("xaa-server", baseXaaFormData, true);
    });
    let updated = findUpsertedServer(dispatch);
    expect(updated.xaaSubject).toBe("stored-sub");
    expect(updated.xaaEmail).toBe("stored@example.com");
    expect(updated.authServerMode).toBe("mcpjam");

    dispatch.mockClear();
    await act(async () => {
      await result.current.handleUpdate(
        "xaa-server",
        { ...baseXaaFormData, xaaSubject: "", xaaEmail: "" },
        true
      );
    });
    updated = findUpsertedServer(dispatch);
    expect(updated.xaaSubject).toBe("");
    expect(updated.xaaEmail).toBe("");
  });

  it("handleConnect preserves the stored pair when omitted and clears on explicit empty strings", async () => {
    const dispatch = vi.fn();
    const { result } = renderUseServerState(dispatch, createXaaAppState());

    const findProjectServerEntry = () => {
      const action = dispatch.mock.calls
        .map(([a]) => a)
        .find(
          (a): a is Extract<AppAction, { type: "UPDATE_PROJECT_SERVER" }> =>
            a.type === "UPDATE_PROJECT_SERVER"
        );
      expect(action).toBeDefined();
      return action!.server;
    };

    await act(async () => {
      await result.current.handleConnect(baseXaaFormData);
    });
    let entry = findProjectServerEntry();
    expect(entry.xaaSubject).toBe("stored-sub");
    expect(entry.xaaEmail).toBe("stored@example.com");
    expect(entry.authServerMode).toBe("mcpjam");

    dispatch.mockClear();
    await act(async () => {
      await result.current.handleConnect({
        ...baseXaaFormData,
        xaaSubject: "",
        xaaEmail: "",
      });
    });
    entry = findProjectServerEntry();
    expect(entry.xaaSubject).toBe("");
    expect(entry.xaaEmail).toBe("");
  });
});

// A stdio server's command is approved from a MANUAL check: the
// check queue flags a job automatic from a one-shot mark the auto-connect hook
// sets, and a mark left behind (the hook marked a server `ensureServersReady`
// found already connected) made the next explicit connect silent — Save &
// Connect answered "Connection failed" instead of asking. User-initiated
// paths assert manual intent themselves.
describe("manual connect intent", () => {
  let markManual: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    markManual = vi.spyOn(serverCheckQueue, "markManual");
    reconnectServerMock.mockResolvedValue({
      success: true,
      initInfo: null,
    } as any);
  });

  afterEach(() => {
    markManual.mockRestore();
  });

  function disconnectedAppState() {
    const appState = createAppState();
    appState.projects.default.servers["demo-server"].connectionStatus =
      "disconnected";
    appState.servers["demo-server"].connectionStatus = "disconnected";
    return appState;
  }

  it("ensureServersReady promotes a project server to a manual check", async () => {
    const { result } = renderUseServerState(vi.fn(), disconnectedAppState());

    await act(async () => {
      await result.current.ensureServersReady(["demo-server"]);
    });

    expect(markManual).toHaveBeenCalledWith("project_default", "demo-server");
  });

  it("ensureServersReady leaves an automatic check automatic", async () => {
    const { result } = renderUseServerState(vi.fn(), disconnectedAppState());

    await act(async () => {
      await result.current.ensureServersReady(["demo-server"], {
        automatic: true,
      });
    });

    expect(markManual).not.toHaveBeenCalled();
  });

  it("handleReconnect promotes the server to a manual check", async () => {
    const { result } = renderUseServerState(vi.fn(), disconnectedAppState());

    await act(async () => {
      await result.current.handleReconnect("demo-server");
    });

    expect(markManual).toHaveBeenCalledWith("project_default", "demo-server");
  });

  it("handleConnect promotes the server to a manual check", async () => {
    testConnectionMock.mockResolvedValueOnce({ success: true, initInfo: null });
    const { result } = renderUseServerState(vi.fn());

    await act(async () => {
      await result.current.handleConnect({
        name: "demo-server",
        type: "http",
        url: "https://example.com/mcp",
      } as any);
    });

    expect(markManual).toHaveBeenCalledWith("project_default", "demo-server");
  });
});

describe("persistRuntimeServerToProjectIfNeeded", () => {
  function buildCloudPersistState(
    connectionStatus: ServerWithName["connectionStatus"] = "connected"
  ): AppState {
    const projects: AppState["projects"] = {
      proj_cloud: {
        id: "proj_cloud",
        name: "Cloud",
        servers: {},
        createdAt: new Date(),
        updatedAt: new Date(),
        isDefault: true,
      },
    };
    return {
      projects,
      activeProjectId: "proj_cloud",
      servers: {
        "rt-server": {
          name: "rt-server",
          config: { url: "https://runtime.example/mcp" } as any,
          lastConnectionTime: new Date(),
          connectionStatus,
          retryCount: 0,
          enabled: true,
          useOAuth: false,
        },
      },
      selectedServer: "rt-server",
      selectedMultipleServers: [],
      isMultiSelectMode: false,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateServer.mockReset();
    mockCreateServerIfMissing.mockReset();
    mockCreateServerWithClientSecret.mockReset();
    mockUpdateServer.mockReset();
    mockUpdateServerWithClientSecret.mockReset();
    useClientConfigStore.setState({
      activeProjectId: null,
      defaultConfig: null,
      savedConfig: undefined,
      draftConfig: null,
      connectionDefaultsText: "{}",
      clientCapabilitiesText: "{}",
      clientCapabilitiesError: null,
      connectionDefaultsError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedConfig: undefined,
      isAwaitingRemoteEcho: false,
    });
    useHostContextStore.setState({
      activeProjectId: null,
      defaultHostContext: {},
      savedHostContext: undefined,
      draftHostContext: {},
      hostContextText: "{}",
      hostContextError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedHostContext: undefined,
      isAwaitingRemoteEcho: false,
    });
    mockConvexQuery.mockResolvedValue(null);
  });

  it("persists selected runtime-only connected server", async () => {
    const dispatch = vi.fn();
    const appState = buildCloudPersistState("connected");
    const flatRef: { current: { _id: string; name: string }[] | undefined } = {
      current: [],
    };

    const { result, rerender } = renderHook(() =>
      useServerState({
        appState,
        dispatch,
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: flatRef.current,
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      })
    );

    mockCreateServerIfMissing.mockImplementation(async () => {
      flatRef.current = [{ _id: "new_srv_id", name: "rt-server" }];
      flushSync(() => {
        rerender();
      });
      return "new_srv_id";
    });

    await act(async () => {
      const out = await result.current.persistRuntimeServerToProjectIfNeeded(
        "rt-server"
      );
      expect(out).toBe("persisted");
    });

    expect(mockCreateServerIfMissing).toHaveBeenCalledTimes(1);
    expect(mockUpdateServer).not.toHaveBeenCalled();
  });

  it("does nothing for guest-like or unsigned state", async () => {
    mockCreateServerIfMissing.mockResolvedValue("id");
    const dispatch = vi.fn();
    const appState = buildCloudPersistState();
    const { result } = renderUseServerState(dispatch, appState, {
      hasSignedInUser: false,
      isAuthenticated: true,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "proj_cloud",
      activeProjectServersFlat: [],
    });

    await act(async () => {
      expect(
        await result.current.persistRuntimeServerToProjectIfNeeded("rt-server")
      ).toBe("noop");
    });

    const { result: r2 } = renderUseServerState(dispatch, appState, {
      hasSignedInUser: true,
      isAuthenticated: false,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "proj_cloud",
      activeProjectServersFlat: [],
    });
    await act(async () => {
      expect(
        await r2.current.persistRuntimeServerToProjectIfNeeded("rt-server")
      ).toBe("noop");
    });

    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
  });

  it("does nothing for missing or non-connected runtime server", async () => {
    mockCreateServerIfMissing.mockResolvedValue("id");
    const dispatch = vi.fn();
    const appState = buildCloudPersistState("connecting");
    const { result } = renderUseServerState(dispatch, appState, {
      hasSignedInUser: true,
      isAuthenticated: true,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: "proj_cloud",
      activeProjectServersFlat: [],
    });

    await act(async () => {
      expect(
        await result.current.persistRuntimeServerToProjectIfNeeded("rt-server")
      ).toBe("noop");
    });

    for (const status of ["failed", "disconnected", "oauth-flow"] as const) {
      const st = buildCloudPersistState(status);
      const { result: r } = renderUseServerState(dispatch, st, {
        hasSignedInUser: true,
        isAuthenticated: true,
        effectiveProjects: st.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: [],
      });
      await act(async () => {
        expect(
          await r.current.persistRuntimeServerToProjectIfNeeded("rt-server")
        ).toBe("noop");
      });
    }

    const missing = buildCloudPersistState();
    const { result: rm } = renderUseServerState(dispatch, missing, {
      hasSignedInUser: true,
      isAuthenticated: true,
      effectiveProjects: missing.projects,
      effectiveActiveProjectId: "proj_cloud",
      activeProjectServersFlat: [],
    });
    await act(async () => {
      expect(
        await rm.current.persistRuntimeServerToProjectIfNeeded("nope")
      ).toBe("noop");
    });

    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
  });

  it("waits for project server snapshot before deciding collision", async () => {
    const dispatch = vi.fn();
    const appState = buildCloudPersistState();
    const flatRef: { current: { _id: string; name: string }[] | undefined } = {
      current: undefined,
    };

    mockCreateServerIfMissing.mockImplementation(async () => {
      flatRef.current = [{ _id: "new", name: "rt-server" }];
      flushSync(() => {
        rerender();
      });
      return "new";
    });

    const { result, rerender } = renderHook(() =>
      useServerState({
        appState,
        dispatch,
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: flatRef.current,
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      })
    );

    const done = act(async () => {
      await result.current.persistRuntimeServerToProjectIfNeeded("rt-server");
    });

    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();

    flatRef.current = [];
    flushSync(() => {
      rerender();
    });

    await done;

    expect(mockCreateServerIfMissing).toHaveBeenCalledTimes(1);
  });

  it("skips write when same-name saved server appears after waiting", async () => {
    const dispatch = vi.fn();
    const appState = buildCloudPersistState();
    const flatRef: { current: { _id: string; name: string }[] | undefined } = {
      current: undefined,
    };

    const { result, rerender } = renderHook(() =>
      useServerState({
        appState,
        dispatch,
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: flatRef.current,
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      })
    );

    const done = act(async () => {
      const out = await result.current.persistRuntimeServerToProjectIfNeeded(
        "rt-server"
      );
      expect(out).toBe("skipped_existing_name");
    });

    flatRef.current = [{ _id: "existing", name: "rt-server" }];
    flushSync(() => {
      rerender();
    });

    await done;
    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();
  });

  it("clears pending key on failed mutation", async () => {
    const dispatch = vi.fn();
    const appState = buildCloudPersistState();
    const flatRef: { current: { _id: string; name: string }[] | undefined } = {
      current: [],
    };

    mockCreateServerIfMissing.mockResolvedValueOnce(undefined);

    const { result, rerender } = renderHook(() =>
      useServerState({
        appState,
        dispatch,
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: flatRef.current,
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      })
    );

    await act(async () => {
      expect(
        await result.current.persistRuntimeServerToProjectIfNeeded("rt-server")
      ).toBe("failed");
    });

    mockCreateServerIfMissing.mockReset();
    mockCreateServerIfMissing.mockImplementation(async () => {
      flatRef.current = [{ _id: "n2", name: "rt-server" }];
      flushSync(() => {
        rerender();
      });
      return "n2";
    });

    await act(async () => {
      expect(
        await result.current.persistRuntimeServerToProjectIfNeeded("rt-server")
      ).toBe("persisted");
    });

    expect(mockCreateServerIfMissing).toHaveBeenCalledTimes(1);
  });

  it("clears pending key when Convex echo lands", async () => {
    const dispatch = vi.fn();
    const appState = buildCloudPersistState();
    const flatRef: { current: { _id: string; name: string }[] | undefined } = {
      current: [],
    };

    const { result, rerender } = renderHook(() =>
      useServerState({
        appState,
        dispatch,
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: flatRef.current,
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      })
    );

    mockCreateServerIfMissing.mockImplementation(async () => {
      flatRef.current = [{ _id: "echo", name: "rt-server" }];
      flushSync(() => {
        rerender();
      });
      return "echo";
    });

    await act(async () => {
      expect(
        await result.current.persistRuntimeServerToProjectIfNeeded("rt-server")
      ).toBe("persisted");
    });

    await act(async () => {
      const followUp =
        await result.current.persistRuntimeServerToProjectIfNeeded("rt-server");
      expect(followUp).toBe("skipped_existing_name");
    });
  });

  it("dedupes repeated calls while first persist is in flight", async () => {
    const dispatch = vi.fn();
    const appState = buildCloudPersistState();
    const flatRef: { current: { _id: string; name: string }[] | undefined } = {
      current: [],
    };
    let resolveCreate!: (v: string) => void;
    mockCreateServerIfMissing.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveCreate = resolve;
        })
    );

    const { result, rerender } = renderHook(() =>
      useServerState({
        appState,
        dispatch,
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: "proj_cloud",
        activeProjectServersFlat: flatRef.current,
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      })
    );

    const p1 = act(async () =>
      result.current.persistRuntimeServerToProjectIfNeeded("rt-server")
    );

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      const second = await result.current.persistRuntimeServerToProjectIfNeeded(
        "rt-server"
      );
      expect(second).toBe("pending");
    });

    expect(mockCreateServerIfMissing).toHaveBeenCalledTimes(1);

    resolveCreate!("srv1");
    flatRef.current = [{ _id: "srv1", name: "rt-server" }];
    flushSync(() => {
      rerender();
    });

    await act(async () => {
      await p1;
    });
    await act(async () => {
      const again = await result.current.persistRuntimeServerToProjectIfNeeded(
        "rt-server"
      );
      expect(again).toBe("skipped_existing_name");
    });
    expect(mockCreateServerIfMissing).toHaveBeenCalledTimes(1);
  });

  it("waits for auth and project readiness before persisting", async () => {
    const dispatch = vi.fn();
    const appState = buildCloudPersistState();
    const flatRef: { current: { _id: string; name: string }[] | undefined } = {
      current: undefined,
    };

    const readiness = {
      isAuthenticated: false,
      hasSignedInUser: true,
      isAuthLoading: true,
      isLoadingProjects: true,
      effectiveActiveProjectId: "none",
    };
    mockUseDbUserReady.mockImplementation(() => readiness.isAuthenticated);

    const { result, rerender } = renderHook(() =>
      useServerState({
        appState,
        dispatch,
        isLoading: false,
        isAuthenticated: readiness.isAuthenticated,
        hasSignedInUser: readiness.hasSignedInUser,
        isAuthLoading: readiness.isAuthLoading,
        isLoadingProjects: readiness.isLoadingProjects,
        effectiveProjects: appState.projects,
        effectiveActiveProjectId: readiness.effectiveActiveProjectId,
        activeProjectServersFlat: flatRef.current,
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      })
    );

    flushSync(() => {
      rerender();
    });

    mockCreateServerIfMissing.mockImplementation(async () => {
      flatRef.current = [{ _id: "late_srv", name: "rt-server" }];
      flushSync(() => {
        rerender();
      });
      return "late_srv";
    });

    const done = act(async () => {
      const out = await result.current.persistRuntimeServerToProjectIfNeeded(
        "rt-server"
      );
      expect(out).toBe("persisted");
    });

    expect(mockCreateServerIfMissing).not.toHaveBeenCalled();

    readiness.isAuthenticated = true;
    readiness.isAuthLoading = false;
    readiness.isLoadingProjects = false;
    readiness.effectiveActiveProjectId = "proj_cloud";
    flatRef.current = [];
    flushSync(() => {
      rerender();
    });

    await done;

    expect(mockCreateServerIfMissing).toHaveBeenCalledTimes(1);
  });
});
