import { toast as sonnerToast } from "sonner";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useServerState } from "../use-server-state";
import {
  readHostedOAuthPendingMarker,
  writeHostedOAuthPendingMarker,
} from "@/lib/hosted-oauth-callback";
import { getScopeStepUpHostBridge } from "@/lib/scope-step-up";
import { requestOnboardingAfterSignIn } from "@/lib/plugin-onboarding-intent";
import { markFirstRunServerChoiceStarted } from "@/lib/onboarding-state";
import { FIRST_RUN_OAUTH_CANCELLED_EVENT } from "@/lib/first-run-oauth-return";
import { captureOAuthCallbackFromUrl } from "@/lib/oauth-callback-inbox";
import { getDefaultClientCapabilities } from "@mcpjam/sdk/browser";

const {
  config,
  mockHandleOAuthCallback,
  mockHandleLocalOAuthCallback,
  mockListServers,
  mockReconnectServer,
  mockEnsureAuthorizedForReconnect,
  mockUseServerMutations,
  mockConvexQuery,
  testConnectionMock,
  mockTryResolveProjectServer,
  readStoredOAuthConfigMock,
  toastSuccess,
  mockUseDbUserReady,
  isStaleChatAuthCallbackMock,
} = vi.hoisted(() => ({
  config: { hostedMode: true },
  mockHandleOAuthCallback: vi.fn(),
  mockHandleLocalOAuthCallback: vi.fn(),
  mockListServers: vi.fn(),
  mockReconnectServer: vi.fn(),
  mockEnsureAuthorizedForReconnect: vi.fn(),
  mockUseServerMutations: vi.fn(() => ({
    createServer: vi.fn(),
    updateServer: vi.fn(),
    deleteServer: vi.fn(),
  })),
  mockConvexQuery: vi.fn(),
  testConnectionMock: vi.fn(),
  mockTryResolveProjectServer: vi.fn<
    (serverNameOrId: string) => { projectId: string; serverId: string } | null
  >(() => ({ projectId: "ws_1", serverId: "srv_asana" })),
  readStoredOAuthConfigMock: vi.fn(),
  toastSuccess: vi.fn(),
  mockUseDbUserReady: vi.fn(() => true),
  isStaleChatAuthCallbackMock: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({
    query: mockConvexQuery,
  }),
}));

vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: mockUseDbUserReady,
}));

vi.mock("@/lib/config", () => ({
  get HOSTED_MODE() {
    return config.hostedMode;
  },
}));

vi.mock("@/state/mcp-api", () => ({
  testConnection: testConnectionMock,
  deleteServer: vi.fn(),
  listServers: mockListServers,
  reconnectServer: mockReconnectServer,
  getInitializationInfo: vi.fn(),
}));

vi.mock("@/state/oauth-orchestrator", () => ({
  ensureAuthorizedForReconnect: mockEnsureAuthorizedForReconnect,
  // The OAuth callback settles the sign-in ledger.
  markAuthChallengeSignedIn: vi.fn(() => 0),
  hasAuthChallengeAwaitingCallback: vi.fn(() => false),
}));

vi.mock("@/lib/oauth/mcp-oauth", () => ({
  // Literal rather than the real export: the module under mock is the one
  // being stubbed out. Drift is caught by the ratchet in
  // lib/oauth/__tests__/oauth-callback-recovery.test.ts, which pins the
  // constant to this exact value.
  OAUTH_PENDING_STORAGE_KEY: "mcp-oauth-pending",
  completeHostedOAuthCallback: mockHandleOAuthCallback,
  handleOAuthCallback: mockHandleLocalOAuthCallback,
  getStoredTokens: vi.fn(),
  clearOAuthData: vi.fn(),
  clearPendingOAuthAttempt: vi.fn(),
  initiateOAuth: vi.fn(),
  isElectronMcpCallbackState: (state: string | null | undefined) =>
    Boolean(state?.startsWith("electron_mcp:")),
  readStoredOAuthConfig: readStoredOAuthConfigMock,
  resolveOAuthCustomHeaders: vi.fn(async () => undefined),
}));

vi.mock("@/lib/scope-step-up-pending", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/scope-step-up-pending")>();
  isStaleChatAuthCallbackMock.mockImplementation(
    actual.isStaleChatAuthCallback,
  );
  return {
    ...actual,
    isStaleChatAuthCallback: (
      ...args: Parameters<typeof actual.isStaleChatAuthCallback>
    ) => isStaleChatAuthCallbackMock(...args),
  };
});

vi.mock("@/lib/apis/web/context", () => ({
  injectHostedServerMapping: vi.fn(),
  tryGetHostedServerDisplayName: vi.fn(),
  tryResolveProjectServer: mockTryResolveProjectServer,
}));

vi.mock("@/lib/session-token", () => ({
  authFetch: vi.fn<typeof import("@/lib/session-token").authFetch>(
    async () => Response.json({}),
  ),
}));

vi.mock("@/stores/ui-playground-store", () => ({
  useUIPlaygroundStore: {
    getState: () => ({
      setCspMode: vi.fn(),
      setMcpAppsCspMode: vi.fn(),
    }),
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccess,
    error: vi.fn(),
  },
}));

vi.mock("../useProjects", () => ({
  useServerMutations: mockUseServerMutations,
}));

function renderHostedServerState(
  dispatch = vi.fn(),
  options?: {
    siblingServerFirst?: boolean;
    initialProjectId?: string;
    projectServersLoading?: { current: boolean };
    localAccountRows?: "unique" | "missing" | "ambiguous";
    projectClientConfig?: {
      version: 1;
      clientCapabilities: Record<string, unknown>;
      hostContext: Record<string, unknown>;
    };
  },
) {
  return renderHook((effectiveActiveProjectId: string) =>
    useServerState({
      appState: {
        activeProjectId: "ws_1",
        projects: {
          ws_1: {
            id: "ws_1",
            name: "Project",
            sharedProjectId: "ws_1",
            clientConfig: options?.projectClientConfig,
            servers: {
              asana: {
                name: "asana",
                config: {
                  type: "http",
                  url: "https://mcp.asana.com/sse",
                },
                lastConnectionTime: new Date(),
                connectionStatus: "disconnected",
                retryCount: 0,
                enabled: true,
                useOAuth: true,
              },
            },
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
        servers: {
          asana: {
            name: "asana",
            hasClientSecret: options?.localAccountRows !== undefined,
            config: {
              type: "http",
              url: "https://mcp.asana.com/sse",
            },
            lastConnectionTime: new Date(),
            connectionStatus: "disconnected",
            retryCount: 0,
            enabled: true,
            useOAuth: true,
          },
        },
        selectedServer: "asana",
        selectedMultipleServers: [],
        isMultiSelectMode: false,
      } as any,
      dispatch,
      isLoading: false,
      isAuthenticated: true,
      hasSignedInUser: true,
      currentUserId: "user_1",
      oauthProjectIds: new Set(["ws_1"]),
      isAuthLoading: false,
      isLoadingProjects: false,
      isLoadingProjectServers: options?.projectServersLoading?.current ?? false,
      effectiveProjects: {
        ws_1: {
          id: "ws_1",
          name: "Project",
          sharedProjectId: "ws_1",
          clientConfig: options?.projectClientConfig,
          servers: {
            asana: {
              name: "asana",
              hasClientSecret: options?.localAccountRows !== undefined,
              config: {
                type: "http",
                url: "https://mcp.asana.com/sse",
              },
              lastConnectionTime: new Date(),
              connectionStatus: "disconnected",
              retryCount: 0,
              enabled: true,
              useOAuth: true,
            },
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      } as any,
      effectiveActiveProjectId,
      activeProjectServersFlat: [
        ...(options?.siblingServerFirst
          ? [
              {
                _id: "srv_other_asana",
                projectId: "ws_2",
                name: "asana",
                transportType: "http" as const,
                enabled: true,
              },
            ]
          : []),
        ...(options?.localAccountRows === "missing"
          ? []
          : (options?.localAccountRows === "ambiguous"
              ? ["srv_asana", "srv_duplicate_asana"]
              : ["srv_asana"]
            ).map((_id) => ({
              _id,
              projectId: "ws_1",
              name: "asana",
              transportType: "http" as const,
              enabled: true,
              hasClientSecret: options?.localAccountRows !== undefined,
            }))),
      ],
      logger: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
      },
    }), { initialProps: options?.initialProjectId ?? "ws_1" },
  );
}

describe("useServerState hosted OAuth callback guards", () => {
  beforeEach(() => {
    config.hostedMode = true;
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, "", "/oauth/callback?code=oauth-code");
    mockHandleOAuthCallback.mockReset();
    mockHandleLocalOAuthCallback.mockReset();
    mockHandleLocalOAuthCallback.mockImplementation(mockHandleOAuthCallback);
    mockListServers.mockReset();
    mockReconnectServer.mockReset();
    mockEnsureAuthorizedForReconnect.mockReset();
    mockConvexQuery.mockReset();
    mockUseDbUserReady.mockReturnValue(true);
    testConnectionMock.mockReset();
    readStoredOAuthConfigMock.mockReset();
    toastSuccess.mockReset();
    mockListServers.mockResolvedValue({ success: true, servers: [] });
    mockReconnectServer.mockResolvedValue({
      success: true,
      initInfo: {},
    });
    testConnectionMock.mockResolvedValue({
      success: true,
      initInfo: {},
    });
    mockTryResolveProjectServer.mockReturnValue({
      projectId: "ws_1",
      serverId: "srv_asana",
    });
    readStoredOAuthConfigMock.mockReturnValue({});
  });

  it.each([true, false])(
    "pins local tool sign-in only for a saved secret (hasClientSecret: %s)",
    async (hasClientSecret) => {
      config.hostedMode = false;
      window.history.replaceState({}, "", "/");
      const { authFetch } = await import("@/lib/session-token");
      vi.mocked(authFetch).mockClear();
      const { result } = renderHostedServerState(vi.fn(), {
        siblingServerFirst: true,
      });
      const server = result.current.activeProject?.servers.asana;
      if (!server) throw new Error("Missing saved server");

      const candidate = { ...server, hasClientSecret };
      const bridge = getScopeStepUpHostBridge();
      await bridge?.resolveCredentialBinding?.(candidate, "existing");
      await bridge?.hasExistingGrant?.(candidate);
      bridge?.prepareRedirect?.(candidate, { kind: "add" });

      const marker = readHostedOAuthPendingMarker();
      if (hasClientSecret) {
        const lookups = vi.mocked(authFetch).mock.calls.filter(
          ([url]) => url === "/api/web/oauth/connections",
        );
        expect(lookups).toHaveLength(2);
        for (const [, init] of lookups) {
          expect(init?.body).toBe(
            JSON.stringify({ projectId: "ws_1", serverId: "srv_asana" }),
          );
        }
        expect(marker).toMatchObject({
          surface: "project",
          projectId: "ws_1",
          serverId: "srv_asana",
          serverName: "asana",
          serverUrl: "https://mcp.asana.com/sse",
          accessScope: "project_member",
          connectionIntent: { kind: "add" },
        });
      } else {
        expect(marker).toBeNull();
      }
    },
  );

  it("rejects a saved-secret redirect started before a project switch", () => {
    config.hostedMode = false;
    window.history.replaceState({}, "", "/");
    const { result, rerender } = renderHostedServerState(vi.fn(), {
      siblingServerFirst: true,
    });
    const server = result.current.activeProject?.servers.asana;
    const prepare = getScopeStepUpHostBridge()?.prepareRedirect;
    if (!server || !prepare) throw new Error("Missing server or redirect bridge");

    rerender("ws_2");

    expect(() => prepare({ ...server, hasClientSecret: true }, undefined))
      .toThrow("The project changed before sign-in");
    expect(readHostedOAuthPendingMarker()).toBeNull();
  });

  it.each(["missing", "ambiguous"] as const)(
    "rejects a local Tools redirect when the project server is %s",
    (localAccountRows) => {
      config.hostedMode = false;
      window.history.replaceState({}, "", "/");
      const { result } = renderHostedServerState(vi.fn(), {
        siblingServerFirst: true,
        localAccountRows,
      });
      const server = result.current.activeProject?.servers.asana;
      const prepare = getScopeStepUpHostBridge()?.prepareRedirect;
      if (!server || !prepare) throw new Error("Missing server or redirect bridge");

      expect(() => prepare(server, { kind: "add" })).toThrow(
        "Could not load the saved OAuth settings",
      );
      expect(readHostedOAuthPendingMarker()).toBeNull();
    },
  );

  it("keeps the base connection intact when adding an account fails", async () => {
    window.history.replaceState({}, "", "/");
    const { initiateOAuth, clearOAuthData } =
      await import("@/lib/oauth/mcp-oauth");
    const { deleteServer } = await import("@/state/mcp-api");
    vi.mocked(initiateOAuth).mockResolvedValue({
      success: false,
      error: "Consent declined",
    } as any);
    vi.mocked(clearOAuthData).mockClear();
    vi.mocked(deleteServer).mockClear();
    const dispatch = vi.fn();
    const { result } = renderHostedServerState(dispatch);
    await act(async () => {
      await result.current.handleReconnect("asana", {
        forceOAuthFlow: true,
        connectionIntent: { kind: "add" },
      });
    });
    expect(clearOAuthData).not.toHaveBeenCalled();
    expect(deleteServer).not.toHaveBeenCalled();
    expect(
      dispatch.mock.calls.some(([action]) =>
        ["RECONNECT_REQUEST", "CONNECT_FAILURE"].includes(action.type),
      ),
    ).toBe(false);
  });

  it.each(["unique", "missing", "ambiguous"] as const)(
    "starts local account sign-in only with a unique active project server (%s)",
    async (localAccountRows) => {
      config.hostedMode = false;
      window.history.replaceState({}, "", "/");
      const { initiateOAuth } = await import("@/lib/oauth/mcp-oauth");
      vi.mocked(initiateOAuth).mockClear().mockResolvedValue({ success: false });
      const { result } = renderHostedServerState(vi.fn(), {
        siblingServerFirst: true,
        localAccountRows,
      });

      await act(async () => {
        await result.current.handleReconnect("asana", {
          forceOAuthFlow: true,
          connectionIntent: { kind: "add" },
        });
      });

      if (localAccountRows === "unique") {
        expect(initiateOAuth).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ hasClientSecret: true }),
          expect.anything(),
        );
        expect(readHostedOAuthPendingMarker()).toMatchObject({
          projectId: "ws_1",
          serverId: "srv_asana",
        });
      } else {
        expect(initiateOAuth).not.toHaveBeenCalled();
        expect(readHostedOAuthPendingMarker()).toBeNull();
      }
    },
  );

  it("stops hosted account sign-in if the project changes during reconnect", async () => {
    window.history.replaceState({}, "", "/");
    const { initiateOAuth } = await import("@/lib/oauth/mcp-oauth");
    const { deleteServer } = await import("@/state/mcp-api");
    vi.mocked(initiateOAuth).mockClear().mockResolvedValue({ success: false });
    let finishDisconnect!: () => void;
    vi.mocked(deleteServer).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishDisconnect = () => resolve({ success: true });
        }),
    );
    const { result, rerender } = renderHostedServerState();

    let reconnect: Promise<unknown>;
    act(() => {
      reconnect = result.current.handleReconnect("asana", {
        forceOAuthFlow: true,
      });
    });
    await waitFor(() => expect(finishDisconnect).toBeTypeOf("function"));
    rerender("ws_2");
    await act(async () => {
      finishDisconnect();
      await reconnect;
    });

    expect(initiateOAuth).not.toHaveBeenCalled();
    expect(readHostedOAuthPendingMarker()).toBeNull();
  });

  it("preserves inline toast suppression through a forced OAuth reconnect", async () => {
    const { initiateOAuth } = await import("@/lib/oauth/mcp-oauth");
    vi.mocked(initiateOAuth).mockResolvedValue({
      success: true,
      serverConfig: { url: "https://mcp.asana.com/sse" },
    } as any);
    const { result } = renderHostedServerState();

    await act(async () => {
      await result.current.handleReconnect("asana", {
        forceOAuthFlow: true,
        connectionIntent: { kind: "add" },
        suppressErrors: true,
        suppressSuccessToast: true,
      });
    });

    expect(
      JSON.parse(localStorage.getItem("mcp-hosted-oauth-pending") ?? "{}"),
    ).toMatchObject({
      serverName: "asana",
      suppressErrorToast: true,
      suppressSuccessToast: true,
    });
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it.each([
    { outcome: "success", result: { success: true, serverName: "asana" } },
    {
      outcome: "failure",
      result: { success: false, error: "Consent declined" },
    },
  ])(
    "honors toast suppression on an add-account callback $outcome",
    async ({ result }) => {
      writeHostedOAuthPendingMarker({
        surface: "project",
        initiatingUserId: "user_1",
        connectionIntent: { kind: "add" },
        projectId: "ws_1",
        serverId: "srv_asana",
        serverName: "asana",
        serverUrl: "https://mcp.asana.com/sse",
        accessScope: "project_member",
        returnPath: "#servers",
        suppressErrorToast: true,
        suppressSuccessToast: true,
      });
      localStorage.setItem("mcp-oauth-pending", "asana");
      mockHandleOAuthCallback.mockResolvedValue(result);
      vi.mocked(sonnerToast.error).mockClear();

      renderHostedServerState();

      await waitFor(() => {
        expect(mockHandleOAuthCallback).toHaveBeenCalled();
      });
      await waitFor(() => {
        expect(window.location.search).toBe("");
      });
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(sonnerToast.error).not.toHaveBeenCalled();
    },
  );

  it("uses the saved project session and reconnects locally without editing the server", async () => {
    config.hostedMode = false;
    window.history.replaceState(
      {},
      "",
      "/oauth/callback?code=oauth-code&state=oauth-state&iss=https://auth.example.com",
    );
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      projectId: "ws_1",
      serverId: "srv_pinned",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      sessionId: "session-1",
      accessScope: "project_member",
      returnPath: "/servers",
    });
    mockHandleOAuthCallback.mockResolvedValue({
      success: true,
      serverName: "asana",
      serverConfig: { type: "http", url: "https://mcp.asana.com/sse" },
    });
    const dispatch = vi.fn();

    renderHostedServerState(dispatch);

    await waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "CONNECT_SUCCESS", name: "asana" }),
      ),
    );
    expect(mockHandleOAuthCallback).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "ws_1",
        serverId: "srv_pinned",
        sessionId: "session-1",
      }),
      "oauth-code",
      expect.objectContaining({
        callbackState: "oauth-state",
        callbackIss: "https://auth.example.com",
      }),
    );
    expect(mockHandleLocalOAuthCallback).not.toHaveBeenCalled();
    expect(testConnectionMock).toHaveBeenCalledWith(
      expect.anything(),
      "srv_pinned",
      expect.objectContaining({ projectId: "ws_1" }),
    );
    for (const { value } of mockUseServerMutations.mock.results) {
      expect(value.updateServer).not.toHaveBeenCalled();
    }
  });

  // A sign-in tied to one login (a lazy sign-in card on a server with 2+
  // logins) only stores the credential. Hosted used to skip the reconnect,
  // leaving the server "connecting", so the call waiting on it never resumed.
  it("reconnects the server after a hosted per-login sign-in", async () => {
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      connectionIntent: { kind: "replace", credentialId: "cred_2" },
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      accessScope: "project_member",
      returnPath: "#servers",
    });
    localStorage.setItem("mcp-oauth-pending", "asana");
    mockHandleOAuthCallback.mockResolvedValue({
      success: true,
      serverName: "asana",
    });
    const dispatch = vi.fn();

    renderHostedServerState(dispatch);

    await waitFor(() => {
      expect(toastSuccess).toHaveBeenCalledWith("Account connected");
    });
    expect(mockReconnectServer).toHaveBeenCalledWith(
      "srv_asana",
      expect.anything(),
      expect.objectContaining({ projectId: "ws_1", serverName: "asana" }),
    );
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_SUCCESS", name: "asana" }),
    );
  });

  it("marks the server failed when the per-login reconnect fails", async () => {
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      connectionIntent: { kind: "replace", credentialId: "cred_2" },
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      accessScope: "project_member",
      returnPath: "#servers",
    });
    localStorage.setItem("mcp-oauth-pending", "asana");
    mockHandleOAuthCallback.mockResolvedValue({
      success: true,
      serverName: "asana",
    });
    mockReconnectServer.mockResolvedValue({
      success: false,
      error: "Server unreachable",
    });
    const dispatch = vi.fn();

    renderHostedServerState(dispatch);

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_FAILURE",
          name: "asana",
          error: "Server unreachable",
        }),
      );
    });
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_SUCCESS", name: "asana" }),
    );
  });

  // A `?code=` on a route this hook does not own must not be claimed. The
  // GitHub App bind returns to `/settings/integrations/github/callback`, and
  // this effect used to complete it as an MCP flow, fail, toast "No pending
  // OAuth flow found", and navigate away — stripping GitHub's `code`/`state`
  // before `GithubInstallCallbackRoute` could read them, so the bind failed
  // 100% in production with a misleading "opened without the details GitHub
  // sends".
  it("leaves a GitHub App bind callback alone when no MCP flow is pending", async () => {
    window.history.replaceState(
      {},
      "",
      "/settings/integrations/github/callback?code=gh-code&state=gh-state",
    );

    renderHostedServerState();

    await waitFor(() => {
      expect(mockListServers).toHaveBeenCalled();
    });

    expect(mockHandleOAuthCallback).not.toHaveBeenCalled();
    // The params must survive for the route that actually owns them.
    const params = new URLSearchParams(window.location.search);
    expect(params.get("code")).toBe("gh-code");
    expect(params.get("state")).toBe("gh-state");
  });

  // Non-vacuity for the guard above: it must refuse only callbacks with no
  // pending MCP flow, never disable the handler outright.
  it("still completes an MCP callback when a flow IS pending", async () => {
    window.history.replaceState({}, "", "/oauth/callback?code=oauth-code");
    localStorage.setItem("mcp-oauth-pending", "asana");
    localStorage.setItem("mcp-serverUrl-asana", "https://mcp.asana.com/sse");
    mockHandleOAuthCallback.mockResolvedValue({
      success: true,
      serverName: "asana",
    });

    renderHostedServerState();

    await waitFor(() => {
      expect(mockHandleOAuthCallback).toHaveBeenCalled();
    });
  });

  it("defers hosted scenario OAuth callbacks to App.tsx", async () => {
    writeHostedOAuthPendingMarker({
      surface: "scenario",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      returnPath: "#asaan",
    });
    localStorage.setItem("mcp-oauth-pending", "asana");
    localStorage.setItem("mcp-serverUrl-asana", "https://mcp.asana.com/sse");

    renderHook(() =>
      useServerState({
        appState: {
          servers: {},
          selectedMultipleServers: [],
        } as any,
        dispatch: vi.fn(),
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        currentUserId: "user_1",
        oauthProjectIds: new Set(["ws_1"]),
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: {
          ws_1: {
            id: "ws_1",
            name: "Project",
            sharedProjectId: "ws_1",
            servers: {},
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        } as any,
        effectiveActiveProjectId: "ws_1",
        activeProjectServersFlat: [],
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      }),
    );

    await waitFor(() => {
      expect(mockHandleOAuthCallback).not.toHaveBeenCalled();
    });
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("reports callback refusal on the pinned server without a legacy pending name", async () => {
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      accessScope: "project_member",
      returnPath: "#servers",
      connectionIntent: { kind: "add" },
    });
    const error =
      "Sign-in could not finish. Reconnect from the server card to try again.";
    mockHandleOAuthCallback.mockResolvedValue({ success: false, error });
    const dispatch = vi.fn();
    const { result } = renderHostedServerState(dispatch);
    await waitFor(() =>
      expect(window.location.pathname).toBe("/servers"),
    );
    act(() => result.current.applyProjectOAuthFailure());
    await waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "CONNECT_FAILURE", name: "asana", error }),
      ),
    );
  });

  it("applies a failed local backend exchange after the return project loads", async () => {
    config.hostedMode = false;
    captureOAuthCallbackFromUrl();
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      sessionId: "saved-secret-session",
      accessScope: "project_member",
      returnPath: "/servers",
    });
    mockHandleOAuthCallback.mockResolvedValue({
      success: false,
      error: "Internal Server Error",
    });
    const dispatch = vi.fn();
    const projectServersLoading = { current: true };
    const { result, rerender } = renderHostedServerState(dispatch, {
      siblingServerFirst: true,
      initialProjectId: "ws_2",
      projectServersLoading,
    });

    await waitFor(() =>
      expect(window.location.pathname).toBe("/servers"),
    );
    act(() => result.current.applyProjectOAuthFailure());
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE" }),
    );

    rerender("ws_1");
    act(() => result.current.applyProjectOAuthFailure());
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE" }),
    );

    projectServersLoading.current = false;
    rerender("ws_1");
    act(() => result.current.applyProjectOAuthFailure());
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CONNECT_FAILURE",
        name: "asana",
        error: "Sign-in could not finish. Reconnect from the server card to try again.",
        server: expect.objectContaining({ name: "asana" }),
      }),
    );
  });

  it("completes hosted project OAuth callbacks through the backend path", async () => {
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      accessScope: "project_member",
      returnPath: "#servers",
    });
    localStorage.setItem("mcp-oauth-pending", "asana");
    localStorage.setItem("mcp-serverUrl-asana", "https://mcp.asana.com/sse");
    mockHandleOAuthCallback.mockResolvedValue({
      success: true,
      serverName: "asana",
      serverConfig: {
        url: "https://mcp.asana.com/sse",
        requestInit: { headers: {} },
      },
    });

    const dispatch = vi.fn();

    renderHook(() =>
      useServerState({
        appState: {
          servers: {},
          selectedMultipleServers: [],
        } as any,
        dispatch,
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        currentUserId: "user_1",
        oauthProjectIds: new Set(["ws_1"]),
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: {
          ws_1: {
            id: "ws_1",
            name: "Project",
            sharedProjectId: "ws_1",
            servers: {},
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        } as any,
        effectiveActiveProjectId: "ws_1",
        activeProjectServersFlat: [],
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      }),
    );

    await waitFor(() => {
      expect(mockHandleOAuthCallback).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: "project",
          initiatingUserId: "user_1",
          projectId: "ws_1",
          serverId: "srv_asana",
          serverName: "asana",
        }),
        "oauth-code",
        expect.objectContaining({
          onTraceUpdate: expect.any(Function),
        }),
      );
    });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_SUCCESS",
          name: "asana",
          useOAuth: true,
          tokens: undefined,
        }),
      );
    });
  });

  it("marks the hosted marker's server connecting when no local flow is pending", async () => {
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      accessScope: "project_member",
      returnPath: "#servers",
    });
    localStorage.setItem("mcp-serverUrl-asana", "https://mcp.asana.com/sse");
    // Still exchanging the code: only the early dispatch can have run.
    mockHandleOAuthCallback.mockReturnValue(new Promise(() => {}));

    const dispatch = vi.fn();

    renderHook(() =>
      useServerState({
        appState: {
          servers: {},
          selectedMultipleServers: [],
        } as any,
        dispatch,
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        currentUserId: "user_1",
        oauthProjectIds: new Set(["ws_1"]),
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: {
          ws_1: {
            id: "ws_1",
            name: "Project",
            sharedProjectId: "ws_1",
            servers: {
              asana: {
                name: "asana",
                config: { url: "https://mcp.asana.com/sse" },
                connectionStatus: "disconnected",
              },
            },
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        } as any,
        effectiveActiveProjectId: "ws_1",
        activeProjectServersFlat: [],
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      }),
    );

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "CONNECT_REQUEST", name: "asana" }),
      );
    });
  });

  // The callback's server list must be the current one, not the empty list
  // from before the projects loaded.
  it("marks the hosted marker's server connecting once the projects load", async () => {
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      accessScope: "project_member",
      returnPath: "#servers",
    });
    localStorage.setItem("mcp-serverUrl-asana", "https://mcp.asana.com/sse");
    mockHandleOAuthCallback.mockReturnValue(new Promise(() => {}));
    const dispatch = vi.fn();
    const stable = {
      appState: { servers: {}, selectedMultipleServers: [] } as any,
      oauthProjectIds: new Set(["ws_1"]),
      activeProjectServersFlat: [],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    };
    const loadedProjects = {
      ws_1: {
        id: "ws_1",
        name: "Project",
        sharedProjectId: "ws_1",
        servers: {
          asana: {
            name: "asana",
            config: { url: "https://mcp.asana.com/sse" },
            connectionStatus: "disconnected",
          },
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    } as any;

    const { rerender } = renderHook(
      ({ loading, projects }: { loading: boolean; projects: any }) =>
        useServerState({
          ...stable,
          dispatch,
          isLoading: false,
          isAuthenticated: true,
          hasSignedInUser: true,
          currentUserId: "user_1",
          isAuthLoading: false,
          isLoadingProjects: loading,
          effectiveProjects: projects,
          effectiveActiveProjectId: "ws_1",
        }),
      { initialProps: { loading: true, projects: {} } },
    );
    rerender({ loading: false, projects: loadedProjects });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "CONNECT_REQUEST", name: "asana" }),
      );
    });
  });

  it("restores the marker's organization when it leaves a stale denied callback", async () => {
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      organizationId: "org_pinned",
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      accessScope: "project_member",
      returnPath: "#servers",
      chatAuthContinuationId: "continuation_1",
    });
    window.history.replaceState(
      {},
      "",
      "/oauth/callback?error=access_denied&state=older-flow",
    );
    // A newer sign-in now owns the chat call this callback was for.
    isStaleChatAuthCallbackMock.mockReturnValueOnce(true);
    const dispatch = vi.fn();
    const restoreActiveOrganizationId = vi.fn();

    renderHook(() =>
      useServerState({
        appState: { servers: {}, selectedMultipleServers: [] } as any,
        dispatch,
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        currentUserId: "user_1",
        oauthProjectIds: new Set(["ws_1"]),
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: {} as any,
        effectiveActiveProjectId: "ws_1",
        activeProjectServersFlat: [],
        restoreActiveOrganizationId,
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      }),
    );

    await waitFor(() => expect(window.location.search).toBe(""));
    expect(isStaleChatAuthCallbackMock).toHaveBeenCalledWith(
      "continuation_1",
      expect.anything(),
    );
    expect(restoreActiveOrganizationId).toHaveBeenCalledWith("org_pinned");
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE" }),
    );
  });

  it("stores a plugin server's credential without adding a project server", async () => {
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      projectId: "ws_1",
      serverId: "srv_plugin_mail",
      serverName: "mail (plugin)",
      serverUrl: "https://mail.example.com/mcp",
      accessScope: "project_member",
      returnPath: "/servers",
      pluginSignIn: { pluginVersionId: "ver_mail", componentKey: "inbox" },
    });
    // A Set up kept for this sign-in resumes only once the callback marks it.
    requestOnboardingAfterSignIn(
      {
        projectId: "ws_1",
        serverIds: ["srv_plugin_mail"],
        pluginId: "plg_mail",
        pluginName: "Mail",
        conversation: "new",
      },
      { pluginVersionId: "ver_mail", componentKey: "inbox" },
    );
    localStorage.setItem("mcp-oauth-pending", "mail (plugin)");
    mockHandleOAuthCallback.mockResolvedValue({
      success: true,
      serverName: "mail (plugin)",
      serverConfig: {
        url: "https://mail.example.com/mcp",
        requestInit: { headers: {} },
      },
    });
    const dispatch = vi.fn();

    renderHostedServerState(dispatch);

    await waitFor(() => {
      expect(toastSuccess).toHaveBeenCalledWith("Account connected");
    });
    expect(mockHandleOAuthCallback).toHaveBeenCalledWith(
      expect.objectContaining({
        serverId: "srv_plugin_mail",
        pluginSignIn: { pluginVersionId: "ver_mail", componentKey: "inbox" },
      }),
      "oauth-code",
      expect.anything(),
    );
    expect(
      dispatch.mock.calls.some(([action]) =>
        ["CONNECT_SUCCESS", "CONNECT_REQUEST"].includes(action.type),
      ),
    ).toBe(false);
    expect(localStorage.getItem("mcp-hosted-oauth-pending")).toBeNull();
    expect(
      JSON.parse(
        sessionStorage.getItem("mcp-plugin-onboarding-resume") ?? "{}",
      ),
    ).toMatchObject({ completed: true });
  });

  it.each(["guest", "changed", "legacy", "membership"])(
    "blocks token completion after %s recovery",
    async (reason) => {
      const requestSignIn = vi.fn();
      writeHostedOAuthPendingMarker({
        surface: "project",
        initiatingUserId: reason === "legacy" ? undefined : "original",
        projectId: "ws_1",
        serverId: "srv_asana",
        serverName: "asana",
        serverUrl: "https://mcp.asana.com/sse",
        returnPath: "/p/abcdefghijklmnop/servers",
      });
      localStorage.setItem("mcp-oauth-pending", "asana");
      window.history.replaceState(
        {},
        "",
        "/oauth/callback?code=secret&state=one",
      );
      renderHook(() =>
        useServerState({
          appState: { servers: {}, selectedMultipleServers: [] } as any,
          dispatch: vi.fn(),
          requestSignIn,
          isLoading: false,
          isAuthenticated: true,
          hasSignedInUser: reason !== "guest",
          currentUserId:
            reason === "guest"
              ? null
              : reason === "changed"
                ? "other"
                : "original",
          oauthProjectIds: new Set(reason === "membership" ? [] : ["ws_1"]),
          isAuthLoading: false,
          isLoadingProjects: false,
          effectiveProjects: {},
          effectiveActiveProjectId: "ws_1",
          activeProjectServersFlat: [],
          logger: {
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
          },
        }),
      );
      expect(mockHandleOAuthCallback).not.toHaveBeenCalled();
      const action = vi.mocked(sonnerToast.error).mock.calls.at(-1)?.[1]
        ?.action as any;
      if (reason === "guest" || reason === "changed") {
        expect(action.label).toBe("Sign in");
        action.onClick();
        expect(requestSignIn).toHaveBeenCalledWith(
          "/p/abcdefghijklmnop/servers",
        );
      } else {
        expect(action).toBeUndefined();
        expect(requestSignIn).not.toHaveBeenCalled();
      }
      expect(window.location.pathname).toBe("/p/abcdefghijklmnop/servers");
      expect(localStorage.getItem("mcp-hosted-oauth-pending")).toBeNull();
    },
  );

  it("waits for auth, completes duplicate delivery once, then completes a new attempt", async () => {
    const prepare = (state: string) => {
      writeHostedOAuthPendingMarker({
        surface: "project",
        initiatingUserId: "user_1",
        projectId: "ws_1",
        serverId: "srv_asana",
        serverName: "asana",
        serverUrl: "https://mcp.asana.com/sse",
        returnPath: "/servers",
      });
      localStorage.setItem("mcp-oauth-pending", "asana");
      window.history.replaceState(
        {},
        "",
        `/oauth/callback?code=${state}&state=${state}`,
      );
      window.dispatchEvent(new PopStateEvent("popstate"));
    };
    prepare("first");
    mockHandleOAuthCallback.mockResolvedValue({
      success: false,
      error: "test failure",
    });
    const { rerender } = renderHook(
      ({ loading }) =>
        useServerState({
          appState: { servers: {}, selectedMultipleServers: [] } as any,
          dispatch: vi.fn(),
          isLoading: false,
          isAuthenticated: true,
          hasSignedInUser: true,
          currentUserId: "user_1",
          oauthProjectIds: new Set(["ws_1"]),
          isAuthLoading: loading,
          isLoadingProjects: false,
          effectiveProjects: {},
          effectiveActiveProjectId: "ws_1",
          activeProjectServersFlat: [],
          logger: {
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
          },
        }),
      { initialProps: { loading: true } },
    );
    expect(mockHandleOAuthCallback).not.toHaveBeenCalled();
    rerender({ loading: false });
    await waitFor(() => expect(window.location.pathname).toBe("/servers"));
    expect(mockHandleOAuthCallback).toHaveBeenCalledTimes(1);
    act(() => prepare("first"));
    expect(mockHandleOAuthCallback).toHaveBeenCalledTimes(1);
    act(() => prepare("second"));
    await waitFor(() =>
      expect(mockHandleOAuthCallback).toHaveBeenCalledTimes(2),
    );
  });
  it("forwards the OAuth callback state parameter to completeHostedOAuthCallback", async () => {
    window.history.replaceState(
      {},
      "",
      "/oauth/callback?code=oauth-code&state=expected-state-token",
    );
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      accessScope: "project_member",
      returnPath: "#servers",
    });
    localStorage.setItem("mcp-oauth-pending", "asana");
    localStorage.setItem("mcp-serverUrl-asana", "https://mcp.asana.com/sse");
    mockHandleOAuthCallback.mockResolvedValue({
      success: true,
      serverName: "asana",
      serverConfig: {
        url: "https://mcp.asana.com/sse",
        requestInit: { headers: {} },
      },
    });

    renderHook(() =>
      useServerState({
        appState: {
          servers: {},
          selectedMultipleServers: [],
        } as any,
        dispatch: vi.fn(),
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        currentUserId: "user_1",
        oauthProjectIds: new Set(["ws_1"]),
        isAuthLoading: false,
        isLoadingProjects: false,
        effectiveProjects: {} as any,
        effectiveActiveProjectId: "ws_1",
        activeProjectServersFlat: [],
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      }),
    );

    await waitFor(() => {
      expect(mockHandleOAuthCallback).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: "project",
          initiatingUserId: "user_1",
          serverName: "asana",
        }),
        "oauth-code",
        expect.objectContaining({
          callbackState: "expected-state-token",
          onTraceUpdate: expect.any(Function),
        }),
      );
    });
  });

  it("discards a late first-run OAuth completion after Cancel", async () => {
    markFirstRunServerChoiceStarted("asana");
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      returnPath: "/servers",
    });
    localStorage.setItem("mcp-oauth-pending", "asana");
    let finishCallback!: (value: {
      success: boolean;
      serverName: string;
      serverConfig: { url: string };
    }) => void;
    mockHandleOAuthCallback.mockReturnValue(
      new Promise((resolve) => {
        finishCallback = resolve;
      }),
    );
    const dispatch = vi.fn();
    renderHostedServerState(dispatch);
    await waitFor(() => expect(mockHandleOAuthCallback).toHaveBeenCalledOnce());

    act(() => {
      window.dispatchEvent(new Event(FIRST_RUN_OAUTH_CANCELLED_EVENT));
      window.history.replaceState({}, "", "/home");
      finishCallback({
        success: true,
        serverName: "asana",
        serverConfig: { url: "https://mcp.asana.com/sse" },
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(window.location.pathname).toBe("/home");
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_SUCCESS" }),
    );
  });

  it("does not publish a successful reconnect after Cancel during the post-OAuth check", async () => {
    markFirstRunServerChoiceStarted("asana");
    writeHostedOAuthPendingMarker({
      surface: "project",
      initiatingUserId: "user_1",
      projectId: "ws_1",
      serverId: "srv_asana",
      serverName: "asana",
      serverUrl: "https://mcp.asana.com/sse",
      returnPath: "/servers",
    });
    localStorage.setItem("mcp-oauth-pending", "asana");
    mockHandleOAuthCallback.mockResolvedValue({
      success: true,
      serverName: "asana",
      serverConfig: { url: "https://mcp.asana.com/sse" },
    });
    let finishConnection!: (value: {
      success: boolean;
      initInfo: object;
    }) => void;
    testConnectionMock.mockReturnValue(
      new Promise((resolve) => {
        finishConnection = resolve;
      }),
    );
    const dispatch = vi.fn();
    renderHostedServerState(dispatch);
    await waitFor(() => expect(testConnectionMock).toHaveBeenCalled());

    act(() => {
      window.dispatchEvent(new Event(FIRST_RUN_OAUTH_CANCELLED_EVENT));
      window.history.replaceState({}, "", "/home");
      finishConnection({ success: true, initInfo: {} });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_SUCCESS" }),
    );
    expect(window.location.pathname).toBe("/home");
  });

  it("reuses hosted stored OAuth credentials on reconnect before falling back to interactive OAuth", async () => {
    const projectClientConfig = {
      version: 1 as const,
      clientCapabilities: {
        ...(getDefaultClientCapabilities() as Record<string, unknown>),
        experimental: {
          projectProfile: {},
        },
      },
      hostContext: {},
    };
    const dispatch = vi.fn();
    const { result } = renderHostedServerState(dispatch, {
      projectClientConfig,
    });

    await act(async () => {
      await result.current.handleReconnect("asana");
    });

    await waitFor(() => {
      expect(mockReconnectServer).toHaveBeenCalledWith(
        "srv_asana",
        expect.objectContaining({
          type: "http",
          url: "https://mcp.asana.com/sse",
          clientCapabilities: expect.objectContaining({
            experimental: {
              projectProfile: {},
            },
          }),
        }),
        expect.objectContaining({
          projectId: "ws_1",
          serverName: "asana",
        }),
      );
    });

    expect(mockEnsureAuthorizedForReconnect).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CONNECT_SUCCESS",
        name: "asana",
        useOAuth: true,
        tokens: undefined,
        config: expect.not.objectContaining({
          clientCapabilities: expect.anything(),
        }),
      }),
    );
  });

  it("falls back to interactive OAuth when hosted stored-auth reconnect says authorization is required", async () => {
    mockReconnectServer.mockResolvedValueOnce({
      success: false,
      error:
        'Server "srv_asana" requires OAuth authentication. Go to the Connect tab to complete the OAuth flow and try again.',
    });
    mockEnsureAuthorizedForReconnect.mockResolvedValueOnce({
      kind: "error",
      error: "OAuth init failed",
    });

    const dispatch = vi.fn();
    const { result } = renderHostedServerState(dispatch);

    await act(async () => {
      await result.current.handleReconnect("asana");
    });

    await waitFor(() => {
      expect(mockEnsureAuthorizedForReconnect).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "asana",
          useOAuth: true,
        }),
        expect.objectContaining({
          allowInteractiveOAuthFlow: true,
          beforeRedirect: expect.any(Function),
        }),
      );
    });
  });

  it("also falls back to interactive OAuth when hosted reconnect throws the same auth error", async () => {
    mockReconnectServer.mockRejectedValueOnce(
      new Error(
        'Server "srv_asana" requires OAuth authentication. Go to the Connect tab to complete the OAuth flow and try again.',
      ),
    );
    mockEnsureAuthorizedForReconnect.mockResolvedValueOnce({
      kind: "error",
      error: "OAuth init failed",
    });

    const dispatch = vi.fn();
    const { result } = renderHostedServerState(dispatch);

    await act(async () => {
      await result.current.handleReconnect("asana");
    });

    await waitFor(() => {
      expect(mockEnsureAuthorizedForReconnect).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "asana",
          useOAuth: true,
        }),
        expect.objectContaining({
          allowInteractiveOAuthFlow: true,
          beforeRedirect: expect.any(Function),
        }),
      );
    });
  });

  it("falls back to interactive OAuth when hosted reconnect reports a missing refresh token", async () => {
    mockReconnectServer.mockResolvedValueOnce({
      success: false,
      error: "Stored hosted OAuth credential is missing refresh_token",
    });
    mockEnsureAuthorizedForReconnect.mockResolvedValueOnce({
      kind: "error",
      error: "OAuth init failed",
    });

    const dispatch = vi.fn();
    const { result } = renderHostedServerState(dispatch);

    await act(async () => {
      await result.current.handleReconnect("asana");
    });

    await waitFor(() => {
      expect(mockEnsureAuthorizedForReconnect).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "asana",
          useOAuth: true,
        }),
        expect.objectContaining({
          allowInteractiveOAuthFlow: true,
          beforeRedirect: expect.any(Function),
        }),
      );
    });
  });

  describe("a reconnect that has to sign in again", () => {
    const signInRequired = {
      success: false,
      error:
        'Server "srv_asana" requires OAuth authentication. Please complete the OAuth flow first.',
    };
    const asanaActions = (dispatch: ReturnType<typeof vi.fn>) =>
      dispatch.mock.calls
        .map(([action]) => action)
        .filter((action) => action.name === "asana");
    const isSignInState = (action: {
      type: string;
      server?: { connectionStatus?: string };
    }) =>
      action.type === "UPSERT_SERVER" &&
      action.server?.connectionStatus === "oauth-flow";

    it("shows the sign-in state once the browser opens, not while OAuth is preparing", async () => {
      mockReconnectServer.mockResolvedValueOnce(signInRequired);
      const dispatch = vi.fn();
      let actionsBeforeBrowser: unknown[] = [];
      mockEnsureAuthorizedForReconnect.mockImplementationOnce(
        async (_server, options) => {
          options.beforeRedirect({ serverUrl: "https://mcp.asana.com/sse" });
          actionsBeforeBrowser = asanaActions(dispatch);
          await options.onAuthorizationRedirect({ state: "issued-state" });
          return { kind: "redirect" };
        },
      );
      const { result } = renderHostedServerState(dispatch);

      await act(async () => {
        await result.current.handleReconnect("asana");
      });

      expect(actionsBeforeBrowser.some(isSignInState)).toBe(false);
      expect(asanaActions(dispatch).at(-1)).toMatchObject({
        type: "UPSERT_SERVER",
        server: { connectionStatus: "oauth-flow" },
      });
    });

    it("fails without showing the sign-in state when OAuth cannot start", async () => {
      mockReconnectServer.mockResolvedValueOnce(signInRequired);
      mockEnsureAuthorizedForReconnect.mockImplementationOnce(
        async (_server, options) => {
          options.beforeRedirect({ serverUrl: "https://mcp.asana.com/sse" });
          return { kind: "error", error: "Discovery failed" };
        },
      );
      const dispatch = vi.fn();
      const { result } = renderHostedServerState(dispatch);

      await act(async () => {
        await result.current.handleReconnect("asana");
      });

      expect(asanaActions(dispatch).some(isSignInState)).toBe(false);
      expect(asanaActions(dispatch).at(-1)).toMatchObject({
        type: "CONNECT_FAILURE",
        error: "Discovery failed",
      });
    });
  });

  it("opens the known server's OAuth flow when a user action requests readiness", async () => {
    mockReconnectServer.mockResolvedValueOnce({
      success: false,
      error:
        'Server "srv_asana" requires OAuth authentication. Go to the Connect tab to complete the OAuth flow and try again.',
    });
    mockEnsureAuthorizedForReconnect.mockResolvedValueOnce({
      kind: "redirect",
    });
    const { result } = renderHostedServerState(vi.fn());
    await act(async () => {
      await result.current.ensureServersReady(["asana"], {
        allowInteractiveOAuthFlow: true,
      });
    });
    expect(mockEnsureAuthorizedForReconnect).toHaveBeenCalledWith(
      expect.objectContaining({ name: "asana", useOAuth: true }),
      expect.objectContaining({
        allowInteractiveOAuthFlow: true,
        beforeRedirect: expect.any(Function),
      }),
    );
  });

  it("reports reauth instead of launching interactive OAuth during automatic readiness checks", async () => {
    mockReconnectServer.mockResolvedValueOnce({
      success: false,
      error:
        'Server "srv_asana" requires OAuth authentication. Go to the Connect tab to complete the OAuth flow and try again.',
    });
    mockEnsureAuthorizedForReconnect.mockResolvedValueOnce({
      kind: "reauth_required",
      error:
        "OAuth consent is required for asana. Click Reconnect to continue.",
    });

    const dispatch = vi.fn();
    const { result } = renderHostedServerState(dispatch);
    let readiness:
      Awaited<ReturnType<typeof result.current.ensureServersReady>> | undefined;

    await act(async () => {
      readiness = await result.current.ensureServersReady(["asana"]);
    });

    expect(mockEnsureAuthorizedForReconnect).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "asana",
        useOAuth: true,
      }),
      expect.objectContaining({
        allowInteractiveOAuthFlow: false,
        beforeRedirect: expect.any(Function),
      }),
    );
    expect(readiness).toEqual({
      readyServerNames: [],
      missingServerNames: [],
      failedServerNames: [],
      reauthServerNames: ["asana"],
    });
  });
});
