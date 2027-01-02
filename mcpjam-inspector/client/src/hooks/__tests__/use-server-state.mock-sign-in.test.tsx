/**
 * Connecting a mock row that asks for sign-in, from Servers or Playground:
 * the row's own address is a placeholder, so the hosted connect answers
 * `oauthRequired` with the mock's hosted address, and MCPJam's hosted OAuth
 * flow runs there with no saved profile (so it asks for every scope).
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelAndRetrySignIn,
  getPendingSignIn,
  resetSignInsForTests,
} from "@/lib/oauth/sign-in-claims";
import { toast } from "@/lib/toast";
import { navigateApp } from "@/lib/app-navigation";
import { useElectronOAuth } from "../useElectronOAuth";
import { useServerState } from "../use-server-state";
import type { RemoteServer } from "../useProjects";
import type { AppState, Project, ServerWithName } from "@/state/app-types";

const {
  mockListServers,
  mockReconnectServer,
  mockEnsureAuthorizedForReconnect,
  mockTryResolveProjectServer,
  readStoredOAuthConfigMock,
  initiateOAuthMock,
} = vi.hoisted(() => ({
  mockListServers: vi.fn(),
  mockReconnectServer: vi.fn(),
  mockEnsureAuthorizedForReconnect: vi.fn(),
  mockTryResolveProjectServer: vi.fn(),
  readStoredOAuthConfigMock: vi.fn(),
  initiateOAuthMock: vi.fn(),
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
vi.mock("@/state/oauth-orchestrator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/oauth-orchestrator")>()),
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
  clearOAuthFlowState: vi.fn(),
  initiateOAuth: initiateOAuthMock,
  readStoredDiscoveryScopes: vi.fn(),
  resolveStoredIssuer: vi.fn(),
  isElectronMcpCallbackState: () => false,
  readStoredOAuthConfig: readStoredOAuthConfigMock,
  resolveOAuthCustomHeaders: vi.fn(async () => undefined),
}));
vi.mock("@/lib/apis/web/context", () => ({
  injectHostedServerMapping: vi.fn(),
  tryGetHostedServerDisplayName: vi.fn(),
  tryResolveProjectServer: mockTryResolveProjectServer,
}));
vi.mock("@/lib/app-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-navigation")>()),
  navigateApp: vi.fn(),
}));
vi.mock("@/lib/session-token", () => ({ authFetch: vi.fn() }));
vi.mock("@/stores/ui-playground-store", () => ({
  useUIPlaygroundStore: {
    getState: () => ({ setCspMode: vi.fn(), setMcpAppsCspMode: vi.fn() }),
  },
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("../useProjects", () => ({
  useServerMutations: () => ({
    createServer: vi.fn(),
    updateServer: vi.fn(),
    deleteServer: vi.fn(),
  }),
}));

afterEach(resetSignInsForTests);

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

  it("shows the sign-in state once the browser opens for the mock", async () => {
    mockEnsureAuthorizedForReconnect.mockReset();
    mockEnsureAuthorizedForReconnect
      .mockResolvedValueOnce({ kind: "ready", serverConfig: mockRow.config })
      .mockImplementationOnce(async (_server, options) => {
        await options.onAuthorizationRedirect({ state: "issued-state" });
        return { kind: "redirect" };
      });
    const { result } = renderWithMockRow();
    await act(async () => {
      await result.current.reconnectServerWithResult(mockRow.name);
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "UPSERT_SERVER",
      name: mockRow.name,
      server: expect.objectContaining({ connectionStatus: "oauth-flow" }),
    });
  });

  describe("one sign-in at a time", () => {
    const openBrowser = vi.fn();
    beforeEach(() => {
      openBrowser.mockReset();
      mockEnsureAuthorizedForReconnect.mockReset();
      mockEnsureAuthorizedForReconnect.mockImplementation(
        async (server, { control }) => {
          if (!server.useOAuth)
            return { kind: "ready", serverConfig: mockRow.config };
          control.onStart(vi.fn());
          control.onAuthorizationState(`s${openBrowser.mock.calls.length}`);
          if (openBrowser() === false)
            return { kind: "error", error: "Could not open the browser." };
          control.onBrowserOpened();
          return { kind: "redirect" };
        },
      );
      mockReconnectServer.mockReset();
      mockReconnectServer.mockResolvedValue({
        success: false,
        error: "Sign in to Acme Orders.",
        oauthRequired: true,
        oauthServerUrl: HOSTED,
      });
    });

    const render = () => {
      const { result } = renderWithMockRow();
      return {
        servers: () => result.current.reconnectServerWithResult(mockRow.name),
        playground: () =>
          result.current.ensureServersReady([mockRow.name], {
            allowInteractiveOAuthFlow: true,
          }),
        mock: () => result.current.signInToMock(mockServerRow._id),
      };
    };

    it.each([
      ["Playground", "playground", "Servers", "servers"],
      ["Servers", "servers", "Playground", "playground"],
    ] as const)(
      "started from %s holds the server against %s",
      async (_from, first, _to, second) => {
        const surfaces = render();
        await act(async () => void (await surfaces[first]()));
        await act(async () => void (await surfaces[second]()));
        expect(openBrowser).toHaveBeenCalledTimes(1);
        expect(mockReconnectServer).toHaveBeenCalledTimes(1);
      },
    );

    it("opens exactly one new browser on Cancel and retry", async () => {
      const { servers } = render();
      await act(async () => void (await servers()));
      await act(async () => {
        cancelAndRetrySignIn(mockRow.name);
        cancelAndRetrySignIn(mockRow.name);
      });
      expect(openBrowser).toHaveBeenCalledTimes(2);
      expect(getPendingSignIn(mockRow.name)?.phase).toBe("browser");
    });

    it.each(["servers", "playground", "mock"] as const)(
      "says why a retry started from %s failed",
      async (surface) => {
        const toastError = vi.spyOn(toast, "error").mockReturnValue("");
        const surfaces = render();
        await act(async () => void (await surfaces[surface]()));
        expect(getPendingSignIn(mockRow.name)?.phase).toBe("browser");
        openBrowser.mockReturnValueOnce(false);
        await act(async () => cancelAndRetrySignIn(mockRow.name));
        expect(openBrowser).toHaveBeenCalledTimes(2);
        expect(toastError).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(toastError.mock.calls[0])).toContain(
          "Could not open the browser.",
        );
        toastError.mockRestore();
      },
    );

    it("Cancel frees the server for a new sign-in and drops the old answer", async () => {
      let answer: (url: string) => void = () => {};
      vi.stubGlobal("isElectron", true);
      vi.stubGlobal("electronAPI", {
        oauth: {
          onCallback: (fn: typeof answer) => {
            answer = fn;
          },
          removeCallback: vi.fn(),
        },
      });
      renderHook(useElectronOAuth);
      const { result } = renderWithMockRow();
      const connect = () =>
        act(
          async () =>
            void (await result.current.reconnectServerWithResult(mockRow.name)),
        );
      const late = (state: string) =>
        act(() =>
          answer(`mcpjam://oauth/callback?flow=mcp&code=c&state=${state}`),
        );

      await connect();
      dispatch.mockClear();
      act(() => result.current.handleRuntimeDisconnect(mockRow.name));
      expect(getPendingSignIn(mockRow.name)).toBeUndefined();
      expect(dispatch.mock.calls).toEqual([
        [{ type: "DISCONNECT", name: mockRow.name }],
      ]);
      late("s0");
      expect(navigateApp).not.toHaveBeenCalled();

      await connect();
      expect(openBrowser).toHaveBeenCalledTimes(2);
      late("s0");
      expect(navigateApp).not.toHaveBeenCalled();
      expect(getPendingSignIn(mockRow.name)?.phase).toBe("browser");
      late("s1");
      expect(navigateApp).toHaveBeenCalledTimes(1);
      vi.unstubAllGlobals();
    });

    it("Cancel while the sign-in is being prepared stops it before the browser", async () => {
      let prepared = () => {};
      let mayOpen: boolean | undefined;
      mockEnsureAuthorizedForReconnect
        .mockResolvedValueOnce({ kind: "ready", serverConfig: mockRow.config })
        .mockImplementationOnce(async (_server, { control }) => {
          control.onStart(vi.fn());
          await new Promise<void>((resolve) => {
            prepared = resolve;
          });
          mayOpen = control.shouldContinue();
          return { kind: "error", error: "Sign-in stopped." };
        });
      const { result } = renderWithMockRow();
      let outcome: Promise<unknown> = Promise.resolve();
      await act(async () => {
        outcome = result.current.reconnectServerWithResult(mockRow.name);
      });
      expect(getPendingSignIn(mockRow.name)?.phase).toBe("opening");
      act(() => result.current.handleRuntimeDisconnect(mockRow.name));
      dispatch.mockClear();
      await act(async () => {
        prepared();
        await outcome;
      });
      expect(mayOpen).toBe(false);
      expect(dispatch).not.toHaveBeenCalled();
    });

    it("can be tried again after the browser fails to open", async () => {
      openBrowser.mockReturnValueOnce(false);
      const { servers } = render();
      await act(async () => void (await servers()));
      expect(getPendingSignIn(mockRow.name)).toBeUndefined();
      await act(async () => void (await servers()));
      expect(openBrowser).toHaveBeenCalledTimes(2);
    });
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

  it("shows the sign-in's own failure, not the challenge it answered", async () => {
    const trace = { steps: [] };
    signInAnswers({
      kind: "error",
      error: "Sign-in failed.",
      oauthTrace: trace,
    });
    mockReconnectServer.mockReset();
    mockReconnectServer.mockResolvedValueOnce({
      success: false,
      error: "Sign in to Acme Orders.",
      oauthRequired: true,
      oauthServerUrl: HOSTED,
      normalized: { slug: "auth/consent_required" },
    });
    const { result } = renderWithMockRow();
    await act(async () => {
      await result.current.reconnectServerWithResult(mockRow.name);
    });
    const failure = dispatch.mock.calls
      .map(([action]) => action)
      .find((action) => action.type === "CONNECT_FAILURE");
    expect(failure).toMatchObject({
      error: "Sign-in failed.",
      oauthTrace: trace,
    });
    expect(failure.normalized).toMatchObject({
      slug: "internal/unknown",
      rawMessage: "Sign-in failed.",
    });
    expect(failure.normalized?.slug).not.toBe("auth/consent_required");
  });

  describe("through the real orchestrator", () => {
    /** A mock row as the backend sends it: its address is a `URL`. */
    const savedRow = (overrides: Partial<ServerWithName> = {}) => {
      Object.assign(mockRow, {
        config: { url: new URL("https://mock.mcpjam.invalid/mock1") },
        useOAuth: false,
        ...overrides,
      });
    };
    const original = { ...mockRow };

    beforeEach(async () => {
      const actual = await vi.importActual<
        typeof import("@/state/oauth-orchestrator")
      >("@/state/oauth-orchestrator");
      mockEnsureAuthorizedForReconnect.mockReset();
      mockEnsureAuthorizedForReconnect.mockImplementation(
        actual.ensureAuthorizedForReconnect,
      );
      // The redirect to the mock's consent page: initiate answers with no config.
      initiateOAuthMock.mockReset();
      initiateOAuthMock.mockResolvedValue({ success: true });
    });
    afterEach(() => {
      for (const key of Object.keys(mockRow)) delete (mockRow as never)[key];
      Object.assign(mockRow, original);
    });

    const expectRedirectToHostedSignIn = (outcome: unknown) => {
      expect(initiateOAuthMock).toHaveBeenCalledTimes(1);
      expect(initiateOAuthMock).toHaveBeenCalledWith(
        expect.objectContaining({
          serverName: mockRow.name,
          serverUrl: HOSTED,
        }),
        expect.anything(),
      );
      expect(outcome).toEqual({
        status: "reauth",
        error: `Reauthenticate ${mockRow.name} to continue.`,
      });
    };

    it("turning the row on redirects to the mock's sign-in", async () => {
      savedRow();
      const { result } = renderWithMockRow();
      let outcome: unknown;
      await act(async () => {
        // What the switch sends for a mock row.
        outcome = await result.current.reconnectServerWithResult(mockRow.name, {
          allowInteractiveOAuthFlow: true,
        });
      });
      expectRedirectToHostedSignIn(outcome);
    });

    it("Reconnect redirects even when the row reads as Auto", async () => {
      savedRow({ authMethod: "auto" });
      const { result } = renderWithMockRow();
      let outcome: unknown;
      await act(async () => {
        outcome = await result.current.reconnectServerWithResult(mockRow.name);
      });
      expectRedirectToHostedSignIn(outcome);
    });

    it("leaves a tokenless Auto server that is not a mock without a redirect", async () => {
      savedRow({
        config: { url: new URL("https://mcp.acme.example/mcp") },
        authMethod: "auto",
      });
      const { result } = renderWithMockRow();
      let outcome: { status: string } | undefined;
      await act(async () => {
        outcome = await result.current.reconnectServerWithResult(mockRow.name);
      });
      expect(initiateOAuthMock).not.toHaveBeenCalled();
      expect(outcome?.status).toBe("failed");
    });
  });
});
