/**
 * Connecting a mock row that asks for sign-in, from Servers or Playground:
 * the row's own address is a placeholder, so the hosted connect answers
 * `oauthRequired` with the mock's hosted address, and MCPJam's hosted OAuth
 * flow runs there with no saved profile (so it asks for every scope).
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useServerState } from "../use-server-state";
import type { RemoteServer } from "../useProjects";
import type { AppState, Project, ServerWithName } from "@/state/app-types";

const {
  mockListServers,
  mockReconnectServer,
  mockEnsureAuthorizedForReconnect,
  mockTryResolveProjectServer,
  readStoredOAuthConfigMock,
} = vi.hoisted(() => ({
  mockListServers: vi.fn(),
  mockReconnectServer: vi.fn(),
  mockEnsureAuthorizedForReconnect: vi.fn(),
  mockTryResolveProjectServer: vi.fn(),
  readStoredOAuthConfigMock: vi.fn(),
}));

vi.mock("convex/react", () => ({ useConvex: () => ({ query: vi.fn() }) }));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/state/mcp-api", () => ({
  testConnection: vi.fn(),
  deleteServer: vi.fn(),
  listServers: mockListServers,
  reconnectServer: mockReconnectServer,
  getInitializationInfo: vi.fn(),
}));
vi.mock("@/state/oauth-orchestrator", () => ({
  ensureAuthorizedForReconnect: mockEnsureAuthorizedForReconnect,
  markAuthChallengeSignedIn: vi.fn(() => 0),
  hasAuthChallengeAwaitingCallback: vi.fn(() => false),
}));
vi.mock("@/lib/oauth/mcp-oauth", () => ({
  OAUTH_PENDING_STORAGE_KEY: "mcp-oauth-pending",
  completeHostedOAuthCallback: vi.fn(),
  handleOAuthCallback: vi.fn(),
  getStoredTokens: vi.fn(),
  clearOAuthData: vi.fn(),
  clearPendingOAuthAttempt: vi.fn(),
  initiateOAuth: vi.fn(),
  isElectronMcpCallbackState: () => false,
  readStoredOAuthConfig: readStoredOAuthConfigMock,
  resolveOAuthCustomHeaders: vi.fn(async () => undefined),
}));
vi.mock("@/lib/apis/web/context", () => ({
  injectHostedServerMapping: vi.fn(),
  tryGetHostedServerDisplayName: vi.fn(),
  tryResolveProjectServer: mockTryResolveProjectServer,
}));
vi.mock("@/lib/session-token", () => ({ authFetch: vi.fn() }));
vi.mock("@/stores/ui-playground-store", () => ({
  useUIPlaygroundStore: {
    getState: () => ({ setCspMode: vi.fn(), setMcpAppsCspMode: vi.fn() }),
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../useProjects", () => ({
  useServerMutations: () => ({
    createServer: vi.fn(),
    updateServer: vi.fn(),
    deleteServer: vi.fn(),
  }),
}));

describe("useServerState connecting a mock that asks for sign-in", () => {
  const HOSTED = "https://app.mcpjam.com/api/web/mock-mcp/mock1";
  const mockRow: ServerWithName = {
    name: "Acme Orders (mock)",
    config: { url: "https://mock.mcpjam.invalid/mock1" },
    lastConnectionTime: new Date(),
    connectionStatus: "disconnected",
    retryCount: 0,
    enabled: true,
  };
  const project: Project = {
    id: "ws_1",
    name: "Project",
    sharedProjectId: "ws_1",
    servers: { [mockRow.name]: mockRow },
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockServerRow: RemoteServer = {
    _id: "srv_mock",
    projectId: "ws_1",
    name: mockRow.name,
    enabled: true,
    transportType: "http",
    url: "https://mock.mcpjam.invalid/mock1",
  };

  let dispatch: ReturnType<typeof vi.fn>;

  function renderWithMockRow() {
    return renderHook(() =>
      useServerState({
        appState: {
          activeProjectId: "ws_1",
          projects: { ws_1: project },
          servers: { [mockRow.name]: mockRow },
          selectedServer: mockRow.name,
          selectedMultipleServers: [],
          isMultiSelectMode: false,
        } satisfies AppState,
        dispatch,
        isLoading: false,
        isAuthenticated: true,
        hasSignedInUser: true,
        currentUserId: "user_1",
        oauthProjectIds: new Set(["ws_1"]),
        isAuthLoading: false,
        isLoadingProjects: false,
        useLocalFallback: false,
        effectiveProjects: { ws_1: project },
        effectiveActiveProjectId: "ws_1",
        activeProjectServersFlat: [mockServerRow],
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      }),
    );
  }

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, "", "/servers");
    dispatch = vi.fn();
    mockReconnectServer.mockReset();
    mockEnsureAuthorizedForReconnect.mockReset();
    mockListServers.mockResolvedValue({ success: true, servers: [] });
    mockTryResolveProjectServer.mockReturnValue({
      projectId: "ws_1",
      serverId: "srv_mock",
    });
    readStoredOAuthConfigMock.mockReturnValue({});
    // The row asks for nothing on its own; connecting it answers that sign-in is needed, and where.
    mockEnsureAuthorizedForReconnect.mockResolvedValueOnce({
      kind: "ready",
      serverConfig: mockRow.config,
    });
    mockReconnectServer.mockResolvedValueOnce({
      success: false,
      error:
        'Server "Acme Orders (mock)" requires OAuth authentication. Please complete the OAuth flow first.',
      oauthRequired: true,
      oauthServerUrl: HOSTED,
    });
    mockEnsureAuthorizedForReconnect.mockResolvedValueOnce({
      kind: "redirect",
    });
  });

  const expectHostedSignIn = (allowInteractiveOAuthFlow: boolean) => {
    expect(mockEnsureAuthorizedForReconnect).toHaveBeenCalledTimes(2);
    expect(mockEnsureAuthorizedForReconnect).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: mockRow.name,
        useOAuth: true,
        oauthFlowProfile: undefined,
        config: expect.objectContaining({ url: HOSTED }),
      }),
      expect.objectContaining({
        forceInteractiveFlow: true,
        allowInteractiveOAuthFlow,
        beforeRedirect: expect.any(Function),
      }),
    );
  };

  it("from Servers, runs hosted OAuth at the mock's hosted address", async () => {
    const { result } = renderWithMockRow();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.reconnectServerWithResult(mockRow.name);
    });
    expectHostedSignIn(true);
    expect(outcome).toEqual({
      status: "reauth",
      error: `Reauthenticate ${mockRow.name} to continue.`,
    });
  });

  it("from Playground, runs the same sign-in when the person asks for the server", async () => {
    const { result } = renderWithMockRow();
    let readiness:
      Awaited<ReturnType<typeof result.current.ensureServersReady>> | undefined;
    await act(async () => {
      readiness = await result.current.ensureServersReady([mockRow.name], {
        allowInteractiveOAuthFlow: true,
      });
    });
    expectHostedSignIn(true);
    expect(readiness?.reauthServerNames).toEqual([mockRow.name]);
  });

  /** The hosted sign-in answers `signedIn` instead of redirecting. */
  const signInAnswers = (signedIn: object) => {
    mockEnsureAuthorizedForReconnect.mockReset();
    mockEnsureAuthorizedForReconnect
      .mockResolvedValueOnce({ kind: "ready", serverConfig: mockRow.config })
      .mockResolvedValueOnce(signedIn);
  };

  it("connects the row when the sign-in completes without a redirect", async () => {
    signInAnswers({
      kind: "ready",
      serverConfig: { url: HOSTED },
      tokens: undefined,
    });
    mockReconnectServer.mockResolvedValueOnce({ success: true });
    const { result } = renderWithMockRow();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.reconnectServerWithResult(mockRow.name);
    });
    expect(outcome).toEqual({ status: "connected" });
    expect(mockReconnectServer).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CONNECT_SUCCESS",
        name: mockRow.name,
        config: mockRow.config,
      }),
    );
  });

  it("asks for sign-in when the flow may not be interactive", async () => {
    const normalized = { slug: "auth/consent_required" };
    signInAnswers({
      kind: "reauth_required",
      error: `OAuth consent is required for ${mockRow.name}. Click Reconnect to continue.`,
      normalized,
    });
    const { result } = renderWithMockRow();
    let readiness:
      Awaited<ReturnType<typeof result.current.ensureServersReady>> | undefined;
    await act(async () => {
      readiness = await result.current.ensureServersReady([mockRow.name], {
        allowInteractiveOAuthFlow: false,
      });
    });
    expectHostedSignIn(false);
    expect(readiness?.reauthServerNames).toEqual([mockRow.name]);
    expect(readiness?.failedServerNames).toEqual([]);
  });
});
