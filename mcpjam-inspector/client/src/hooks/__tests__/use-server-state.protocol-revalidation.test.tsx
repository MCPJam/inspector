/**
 * Re-validation effect: when the active host's resolved per-server
 * `mcpProtocolVersion` changes for an already-connected server, the hook
 * should re-test the connection (via the existing reconnect path) and
 * dispatch CONNECT_SUCCESS or CONNECT_FAILURE so the durable toggle
 * reflects whether the server actually speaks the new pin.
 *
 * Lives in its own file because the broader `use-server-state.test.tsx`
 * has `flushSync` + nested `act` patterns in earlier suites that leave
 * RTL's renderHook root in a state where subsequent renders return
 * `result.current === null`. Splitting into a fresh test file keeps the
 * React root clean for these rerender-driven assertions.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState, AppAction } from "@/state/app-types";
import {
  resolveEffectiveWireProtocolVersion,
  useServerState,
} from "../use-server-state";
import { useClientConfigStore } from "@/stores/client-config-store";
import { useHostContextStore } from "@/stores/client-context-store";

const {
  reconnectServerMock,
  tryResolveProjectServerMock,
  getStoredTokensMock,
  getInitializationInfoMock,
  mockUseDbUserReady,
  posthogCaptureMock,
} = vi.hoisted(() => ({
  reconnectServerMock: vi.fn(),
  tryResolveProjectServerMock: vi.fn<
    (serverNameOrId: string) => { projectId: string; serverId: string } | null
  >(() => null),
  getStoredTokensMock: vi.fn(),
  getInitializationInfoMock: vi.fn(),
  mockUseDbUserReady: vi.fn(() => true),
  posthogCaptureMock: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn() }),
}));

vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: mockUseDbUserReady,
}));

vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ capture: posthogCaptureMock }),
}));

vi.mock("@/lib/analytics", () => ({
  track: (...args: unknown[]) => posthogCaptureMock(...args),
}));

vi.mock("@/state/mcp-api", () => ({
  testConnection: vi.fn(),
  deleteServer: vi.fn(),
  listServers: vi.fn(),
  reconnectServer: reconnectServerMock,
  getInitializationInfo: getInitializationInfoMock,
}));

vi.mock("@/state/oauth-orchestrator", () => ({
  ensureAuthorizedForReconnect: vi.fn(),
}));

vi.mock("@/lib/oauth/mcp-oauth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/oauth/mcp-oauth")>();
  return {
    ...actual,
    completeHostedOAuthCallback: vi.fn(),
    handleOAuthCallback: vi.fn(),
    getStoredTokens: getStoredTokensMock,
    clearOAuthData: vi.fn(),
    initiateOAuth: vi.fn(),
    readStoredOAuthConfig: vi.fn(),
  };
});

vi.mock("@/lib/apis/web/context", () => ({
  injectHostedServerMapping: vi.fn(),
  tryGetHostedServerDisplayName: vi.fn(),
  tryResolveProjectServer: tryResolveProjectServerMock,
}));

vi.mock("@/lib/session-token", () => ({
  authFetch: vi.fn(async () => ({ json: async () => ({}) })),
}));

vi.mock("@/stores/ui-playground-store", () => ({
  useUIPlaygroundStore: {
    getState: vi.fn(() => ({ setSelectedToolResult: vi.fn() })),
  },
}));

vi.mock("../useProjects", () => ({
  useServerMutations: () => ({
    createServer: vi.fn(),
    createServerIfMissing: vi.fn(),
    updateServer: vi.fn(),
    deleteServer: vi.fn(),
    createServerWithClientSecret: vi.fn(),
    updateServerWithClientSecret: vi.fn(),
  }),
}));

function buildConnectedAppState(): AppState {
  return {
    projects: {
      default: {
        id: "default",
        name: "Default",
        servers: {
          "demo-server": {
            name: "demo-server",
            config: {
              type: "http",
              url: "https://example.com/mcp",
            } as any,
            lastConnectionTime: new Date(),
            connectionStatus: "connected",
            retryCount: 0,
            enabled: true,
            useOAuth: false,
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
        } as any,
        lastConnectionTime: new Date(),
        connectionStatus: "connected",
        retryCount: 0,
        enabled: true,
        useOAuth: false,
      },
    },
    selectedServer: "demo-server",
    selectedMultipleServers: [],
    isMultiSelectMode: false,
  };
}

type Profile = { mcpProtocolVersion?: string } | undefined;
type HostOverrides =
  | Record<string, { mcpProtocolVersionOverride?: string }>
  | undefined;

function buildHostConfig(overrides?: HostOverrides): any {
  return {
    profileVersion: 1,
    connectionDefaults: { headers: {}, requestTimeout: 30000 },
    clientCapabilities: {},
    ...(overrides ? { serverConnectionOverrides: overrides } : {}),
  };
}

type RevalidationProps = {
  profile: Profile;
  hostConfig: any;
  hostId?: string;
  appState?: AppState;
};

function renderRevalidationHook(
  dispatch: (action: AppAction) => void,
  initial: RevalidationProps,
  appState: AppState = buildConnectedAppState()
) {
  const state = { ...initial, appState };
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  const hook = renderHook(() =>
    useServerState({
      appState: state.appState,
      dispatch,
      isLoading: false,
      isAuthenticated: false,
      hasSignedInUser: false,
      isAuthLoading: false,
      isLoadingProjects: false,
      useLocalFallback: true,
      effectiveProjects: state.appState.projects,
      effectiveActiveProjectId: state.appState.activeProjectId,
      activeProjectServersFlat: undefined,
      activeMcpProfile: state.profile as any,
      activeHostConfig: state.hostConfig,
      activeHostId: state.hostId,
      logger,
    })
  );
  return {
    ...hook,
    rerender: (next: RevalidationProps) => {
      state.profile = next.profile;
      state.hostConfig = next.hostConfig;
      state.hostId = next.hostId;
      state.appState = next.appState ?? state.appState;
      hook.rerender();
    },
  };
}

async function flushAsyncWork(iterations = 5): Promise<void> {
  for (let i = 0; i < iterations; i += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  useClientConfigStore.setState({
    pendingProjectId: null,
    isAwaitingRemoteEcho: false,
  });
  useHostContextStore.setState({
    pendingProjectId: null,
    isAwaitingRemoteEcho: false,
  });
  reconnectServerMock.mockReset();
  tryResolveProjectServerMock.mockReturnValue({
    projectId: "project_default",
    serverId: "srv_demo",
  });
  getStoredTokensMock.mockReturnValue(undefined);
  getInitializationInfoMock.mockResolvedValue({
    success: true,
    initInfo: null,
  });
  mockUseDbUserReady.mockReturnValue(true);
  posthogCaptureMock.mockReset();
});

describe("useServerState mcpProtocolVersion re-validation", () => {
  it("does not re-test a connected server on initial mount", async () => {
    const dispatch = vi.fn();
    renderRevalidationHook(dispatch, {
      profile: { mcpProtocolVersion: "2026-07-28" },
      hostConfig: buildHostConfig(),
    });

    await flushAsyncWork(10);
    expect(reconnectServerMock).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE" })
    );
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_SUCCESS" })
    );
  });

  it("dispatches CONNECT_FAILURE when host pin changes and the server can't speak it", async () => {
    reconnectServerMock.mockResolvedValue({
      success: false,
      error: "-32004 UnsupportedProtocolVersionError",
    });

    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(dispatch, {
      profile: undefined,
      hostConfig: buildHostConfig(),
    });

    await flushAsyncWork(5);
    expect(reconnectServerMock).not.toHaveBeenCalled();

    rerender({
      profile: { mcpProtocolVersion: "2026-07-28" },
      hostConfig: buildHostConfig(),
    });

    await waitFor(() => {
      expect(reconnectServerMock).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_FAILURE",
          name: "demo-server",
          error: expect.stringContaining("UnsupportedProtocolVersionError"),
        })
      );
    });
  });

  it("dispatches CONNECT_SUCCESS when the server speaks the new pin", async () => {
    reconnectServerMock.mockResolvedValue({
      success: true,
      initInfo: { serverCapabilities: {} },
    });

    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(dispatch, {
      profile: undefined,
      hostConfig: buildHostConfig(),
    });

    await flushAsyncWork(5);

    rerender({
      profile: { mcpProtocolVersion: "2026-07-28" },
      hostConfig: buildHostConfig(),
    });

    await waitFor(() => {
      expect(reconnectServerMock).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_SUCCESS",
          name: "demo-server",
        })
      );
    });

    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE" })
    );
  });

  it("captures stateless protocol connect metadata after a successful reconnect", async () => {
    reconnectServerMock.mockResolvedValue({
      success: true,
      initInfo: { serverCapabilities: {} },
    });

    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(dispatch, {
      profile: undefined,
      hostConfig: buildHostConfig(),
    });

    await flushAsyncWork(5);

    rerender({
      profile: { mcpProtocolVersion: "2026-07-28" },
      hostConfig: buildHostConfig(),
    });

    await waitFor(() => {
      expect(posthogCaptureMock).toHaveBeenCalledWith(
        "stateless_protocol_connect",
        expect.objectContaining({
          mcp_protocol_version: "2026-07-28",
          protocol_pin_source: "host_default",
          connection_transport: "http",
          auth_mode: "none",
          hosted_mode: false,
          has_project_context: true,
          has_host_config: true,
          has_mcp_profile: true,
          has_timeout_ms: true,
          connection_defaults_header_count: 0,
          client_capability_count: 0,
          has_client_info: false,
          supported_protocol_version_count: 0,
          reconnect_attempt: "protocol_revalidation",
          reconnect_attempt_index: 1,
          reconnect_select: true,
          reconnect_suppressed_errors: false,
          allow_interactive_oauth_flow: false,
          had_synced_oauth_retry: false,
        })
      );
    });

    expect(posthogCaptureMock.mock.calls[0]?.[1]).not.toHaveProperty(
      "serverName"
    );
    expect(posthogCaptureMock.mock.calls[0]?.[1]).not.toHaveProperty("url");
  });

  it("re-tests when a per-server override moves while the host default stays", async () => {
    reconnectServerMock.mockResolvedValue({ success: true, initInfo: null });

    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(dispatch, {
      profile: undefined,
      hostConfig: buildHostConfig({
        srv_demo: { mcpProtocolVersionOverride: undefined },
      }),
    });

    await flushAsyncWork(5);
    expect(reconnectServerMock).not.toHaveBeenCalled();

    rerender({
      profile: undefined,
      hostConfig: buildHostConfig({
        srv_demo: { mcpProtocolVersionOverride: "2026-07-28" },
      }),
    });

    await waitFor(() => {
      expect(reconnectServerMock).toHaveBeenCalledTimes(1);
    });
  });

  it("skips re-test when the resolved version did not change", async () => {
    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(dispatch, {
      profile: { mcpProtocolVersion: "2026-07-28" },
      hostConfig: buildHostConfig(),
    });

    await flushAsyncWork(5);

    rerender({
      profile: { mcpProtocolVersion: "2026-07-28" },
      hostConfig: buildHostConfig(),
    });

    await flushAsyncWork(10);
    expect(reconnectServerMock).not.toHaveBeenCalled();
  });

  it("ignores typo'd / unknown protocol version strings (treats as undefined)", async () => {
    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(dispatch, {
      profile: undefined,
      hostConfig: buildHostConfig(),
    });

    await flushAsyncWork(5);

    rerender({
      profile: { mcpProtocolVersion: "BOGUS-VERSION" },
      hostConfig: buildHostConfig(),
    });

    await flushAsyncWork(10);
    expect(reconnectServerMock).not.toHaveBeenCalled();
  });

  const PIN_REFUSAL =
    'MCP server "demo-server" doesn\'t support MCP protocol version 2025-06-18, which this client is pinned to. It offers 2026-07-28.';

  it("keeps the server connected when a newly selected client pins a version it does not offer", async () => {
    reconnectServerMock
      .mockResolvedValueOnce({ success: false, error: PIN_REFUSAL })
      .mockResolvedValueOnce({ success: true, initInfo: null });

    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(dispatch, {
      profile: undefined,
      hostConfig: { ...buildHostConfig(), id: "config-opencode" },
      hostId: "host-opencode",
    });
    await flushAsyncWork(5);

    rerender({
      profile: { mcpProtocolVersion: "2025-06-18" },
      hostConfig: { ...buildHostConfig(), id: "config-codex-cli" },
      hostId: "host-codex-cli",
    });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_SUCCESS",
          name: "demo-server",
        }),
      );
    });
    expect(reconnectServerMock).toHaveBeenCalledTimes(2);
    expect(
      reconnectServerMock.mock.calls[0][2].connectionDefaults
        .mcpProtocolVersion,
    ).toBe("2025-06-18");
    expect(
      reconnectServerMock.mock.calls[1][2].connectionDefaults,
    ).not.toHaveProperty("mcpProtocolVersion");
    expect(dispatch).toHaveBeenCalledWith({
      type: "PROTOCOL_PIN_UNSUPPORTED",
      name: "demo-server",
      pin: "2025-06-18",
    });
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE" }),
    );
  });

  it("does not re-test a server after the unpinned fallback recovers it", async () => {
    reconnectServerMock
      .mockResolvedValueOnce({ success: false, error: PIN_REFUSAL })
      .mockResolvedValue({ success: true, initInfo: null });

    const dispatch = vi.fn();
    const opencode = {
      profile: undefined,
      hostConfig: { ...buildHostConfig(), id: "config-opencode" },
      hostId: "host-opencode",
    };
    const codexCli = {
      profile: { mcpProtocolVersion: "2025-06-18" },
      hostConfig: { ...buildHostConfig(), id: "config-codex-cli" },
      hostId: "host-codex-cli",
    };
    const { rerender } = renderRevalidationHook(dispatch, opencode);
    await flushAsyncWork(5);

    rerender(codexCli);
    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_SUCCESS",
          name: "demo-server",
        }),
      );
    });

    // Apply the refusal marker the way the reducer would.
    const marked = buildConnectedAppState();
    marked.servers["demo-server"] = {
      ...marked.servers["demo-server"],
      unsupportedHostProtocolPin: "2025-06-18",
    };
    rerender({ ...codexCli, appState: marked });
    await flushAsyncWork(10);

    expect(reconnectServerMock).toHaveBeenCalledTimes(2);
  });

  it("still fails when the same client is re-pinned to a version the server does not offer", async () => {
    reconnectServerMock.mockResolvedValue({
      success: false,
      error: PIN_REFUSAL,
    });

    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(dispatch, {
      profile: undefined,
      hostConfig: { ...buildHostConfig(), id: "config-codex-cli-1" },
      hostId: "host-codex-cli",
    });
    await flushAsyncWork(5);

    // Saving the pin stores a new config revision under the same client.
    rerender({
      profile: { mcpProtocolVersion: "2025-06-18" },
      hostConfig: { ...buildHostConfig(), id: "config-codex-cli-2" },
      hostId: "host-codex-cli",
    });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_FAILURE",
          name: "demo-server",
        }),
      );
    });
    expect(reconnectServerMock).toHaveBeenCalledTimes(1);
  });

  it("still fails when removing a per-server override exposes a client pin the server does not offer", async () => {
    reconnectServerMock.mockResolvedValue({
      success: false,
      error: PIN_REFUSAL,
    });

    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(dispatch, {
      profile: { mcpProtocolVersion: "2025-06-18" },
      hostConfig: {
        ...buildHostConfig({
          srv_demo: { mcpProtocolVersionOverride: "2026-07-28" },
        }),
        id: "config-codex-cli-1",
      },
      hostId: "host-codex-cli",
    });
    await flushAsyncWork(5);

    rerender({
      profile: { mcpProtocolVersion: "2025-06-18" },
      hostConfig: { ...buildHostConfig(), id: "config-codex-cli-2" },
      hostId: "host-codex-cli",
    });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_FAILURE",
          name: "demo-server",
        }),
      );
    });
    expect(reconnectServerMock).toHaveBeenCalledTimes(1);
  });

  it("reports an already recorded refusal again when removing an override exposes that pin", async () => {
    reconnectServerMock.mockResolvedValue({
      success: false,
      error: PIN_REFUSAL,
    });
    const appState = buildConnectedAppState();
    appState.servers["demo-server"] = {
      ...appState.servers["demo-server"],
      unsupportedHostProtocolPin: "2025-06-18",
    };
    const profile = { mcpProtocolVersion: "2025-06-18" };
    const hostId = "host-codex-cli";

    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(
      dispatch,
      {
        profile,
        hostConfig: buildHostConfig({
          srv_demo: { mcpProtocolVersionOverride: "2026-07-28" },
        }),
        hostId,
      },
      appState,
    );
    await flushAsyncWork(5);

    const overrideRemoved = { profile, hostConfig: buildHostConfig(), hostId };
    rerender(overrideRemoved);
    await flushAsyncWork(5);
    expect(dispatch).toHaveBeenCalledWith({
      type: "PROTOCOL_PIN_UNSUPPORTED",
      name: "demo-server",
      pin: undefined,
    });

    // Drop the refusal marker the way the reducer would.
    rerender({ ...overrideRemoved, appState: buildConnectedAppState() });
    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_FAILURE",
          name: "demo-server",
        }),
      );
    });
    expect(reconnectServerMock).toHaveBeenCalledTimes(1);
    expect(
      reconnectServerMock.mock.calls[0][2].connectionDefaults
        .mcpProtocolVersion,
    ).toBe("2025-06-18");
  });

  it("does not record a refusal from a client switch that a pin edit superseded", async () => {
    let resolveSwitch!: (value: { success: false; error: string }) => void;
    reconnectServerMock
      .mockImplementationOnce(
        () => new Promise((resolve) => (resolveSwitch = resolve)),
      )
      .mockResolvedValue({ success: true, initInfo: null });

    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(dispatch, {
      profile: undefined,
      hostConfig: { ...buildHostConfig(), id: "config-opencode" },
      hostId: "host-opencode",
    });
    await flushAsyncWork(5);

    rerender({
      profile: { mcpProtocolVersion: "2025-06-18" },
      hostConfig: { ...buildHostConfig(), id: "config-codex-cli-1" },
      hostId: "host-codex-cli",
    });
    await flushAsyncWork(5);
    rerender({
      profile: undefined,
      hostConfig: { ...buildHostConfig(), id: "config-codex-cli-2" },
      hostId: "host-codex-cli",
    });
    await flushAsyncWork(5);

    resolveSwitch({ success: false, error: PIN_REFUSAL });
    await flushAsyncWork(10);

    expect(reconnectServerMock).toHaveBeenCalledTimes(2);
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "PROTOCOL_PIN_UNSUPPORTED" }),
    );
  });

  it("drops a turned-down pin once the client's pin is edited", async () => {
    const appState = buildConnectedAppState();
    appState.servers["demo-server"] = {
      ...appState.servers["demo-server"],
      unsupportedHostProtocolPin: "2025-06-18",
    };
    const codexCli = {
      hostConfig: { ...buildHostConfig(), id: "config-codex-cli-1" },
      hostId: "host-codex-cli",
    };

    const dispatch = vi.fn();
    const { rerender } = renderRevalidationHook(
      dispatch,
      { profile: { mcpProtocolVersion: "2025-06-18" }, ...codexCli },
      appState
    );
    await flushAsyncWork(5);

    // An ordinary re-render under the same selection keeps the exemption.
    rerender({ profile: { mcpProtocolVersion: "2025-06-18" }, ...codexCli });
    await flushAsyncWork(5);
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "PROTOCOL_PIN_UNSUPPORTED" })
    );

    rerender({
      profile: undefined,
      hostConfig: { ...buildHostConfig(), id: "config-codex-cli-2" },
      hostId: "host-codex-cli",
    });
    await flushAsyncWork(5);
    expect(dispatch).toHaveBeenCalledWith({
      type: "PROTOCOL_PIN_UNSUPPORTED",
      name: "demo-server",
      pin: undefined,
    });
  });
});

function buildDisconnectedAppState(): AppState {
  const state = buildConnectedAppState();
  for (const servers of [state.servers, state.projects.default.servers]) {
    servers["demo-server"] = {
      ...servers["demo-server"],
      connectionStatus: "disconnected",
    };
  }
  return state;
}

describe("connecting as a lead client whose pin the server does not offer", () => {
  const PIN_REFUSAL =
    'MCP server "demo-server" doesn\'t support MCP protocol version 2025-06-18, which this client is pinned to. It offers 2026-07-28.';
  const codexCli = {
    profile: { mcpProtocolVersion: "2025-06-18" },
    hostConfig: { ...buildHostConfig(), id: "config-codex-cli" },
    hostId: "host-codex-cli",
  };

  beforeEach(async () => {
    const { ensureAuthorizedForReconnect } = await import(
      "@/state/oauth-orchestrator"
    );
    vi.mocked(ensureAuthorizedForReconnect).mockResolvedValue({
      kind: "ready",
      serverConfig: buildConnectedAppState().servers["demo-server"].config,
      tokens: undefined,
    } as any);
  });

  it("negotiates on the page-load auto-connect", async () => {
    reconnectServerMock
      .mockResolvedValueOnce({ success: false, error: PIN_REFUSAL })
      .mockResolvedValue({ success: true, initInfo: null });
    const dispatch = vi.fn();
    const { result } = renderRevalidationHook(
      dispatch,
      codexCli,
      buildDisconnectedAppState(),
    );

    let readiness: Awaited<
      ReturnType<typeof result.current.ensureServersReady>
    >;
    await act(async () => {
      readiness = await result.current.ensureServersReady(["demo-server"], {
        automatic: true,
      });
    });

    expect(readiness!.readyServerNames).toEqual(["demo-server"]);
    expect(reconnectServerMock).toHaveBeenCalledTimes(2);
    expect(
      reconnectServerMock.mock.calls[1][2].connectionDefaults,
    ).not.toHaveProperty("mcpProtocolVersion");
    expect(dispatch).toHaveBeenCalledWith({
      type: "PROTOCOL_PIN_UNSUPPORTED",
      name: "demo-server",
      pin: "2025-06-18",
    });
  });

  it("still fails an explicit connect", async () => {
    reconnectServerMock.mockResolvedValue({
      success: false,
      error: PIN_REFUSAL,
    });
    const dispatch = vi.fn();
    const { result } = renderRevalidationHook(
      dispatch,
      codexCli,
      buildDisconnectedAppState(),
    );

    await act(async () => {
      await result.current.ensureServersReady(["demo-server"]);
    });

    expect(reconnectServerMock).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "PROTOCOL_PIN_UNSUPPORTED" }),
    );
  });

  it("re-tests a server that connected before the client's profile loaded", async () => {
    let finishConnect: (value: unknown) => void = () => {};
    reconnectServerMock
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishConnect = resolve;
        }),
      )
      .mockResolvedValueOnce({ success: false, error: PIN_REFUSAL })
      .mockResolvedValue({ success: true, initInfo: null });
    const dispatch = vi.fn();
    const { result, rerender } = renderRevalidationHook(
      dispatch,
      { ...codexCli, profile: undefined },
      buildDisconnectedAppState(),
    );

    let connecting: Promise<unknown> = Promise.resolve();
    act(() => {
      connecting = result.current.ensureServersReady(["demo-server"], {
        automatic: true,
      });
    });
    await waitFor(() => expect(reconnectServerMock).toHaveBeenCalledOnce());
    expect(
      reconnectServerMock.mock.calls[0][2].connectionDefaults,
    ).not.toHaveProperty("mcpProtocolVersion");

    rerender(codexCli);
    await act(async () => {
      finishConnect({ success: true, initInfo: null });
      await connecting;
    });
    rerender({ ...codexCli, appState: buildConnectedAppState() });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "PROTOCOL_PIN_UNSUPPORTED",
        name: "demo-server",
        pin: "2025-06-18",
      });
    });
    expect(
      reconnectServerMock.mock.calls[1][2].connectionDefaults
        .mcpProtocolVersion,
    ).toBe("2025-06-18");
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE" }),
    );
  });

  it("reports the refusal when an override is removed while the auto-connect is in flight", async () => {
    let finishConnect: (value: unknown) => void = () => {};
    reconnectServerMock
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishConnect = resolve;
        }),
      )
      .mockResolvedValue({ success: false, error: PIN_REFUSAL });
    const connectingState = buildDisconnectedAppState();
    connectingState.servers["demo-server"] = {
      ...connectingState.servers["demo-server"],
      connectionStatus: "connecting",
    };
    const overridden = {
      ...codexCli,
      hostConfig: buildHostConfig({
        srv_demo: { mcpProtocolVersionOverride: "2026-07-28" },
      }),
    };
    const dispatch = vi.fn();
    const { result, rerender } = renderRevalidationHook(
      dispatch,
      overridden,
      buildDisconnectedAppState(),
    );

    let connecting: Promise<unknown> = Promise.resolve();
    act(() => {
      connecting = result.current.ensureServersReady(["demo-server"], {
        automatic: true,
      });
    });
    await waitFor(() => expect(reconnectServerMock).toHaveBeenCalledOnce());
    rerender({ ...overridden, appState: connectingState });
    rerender(codexCli);
    await act(async () => {
      finishConnect({ success: true, initInfo: null });
      await connecting;
    });
    rerender({ ...codexCli, appState: buildConnectedAppState() });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_FAILURE",
          name: "demo-server",
        }),
      );
    });
    expect(reconnectServerMock).toHaveBeenCalledTimes(2);
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "PROTOCOL_PIN_UNSUPPORTED" }),
    );
  });

  it("reports the refusal when the client's pin is edited while the auto-connect is in flight", async () => {
    let finishConnect: (value: unknown) => void = () => {};
    reconnectServerMock
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishConnect = resolve;
        }),
      )
      .mockResolvedValue({ success: false, error: PIN_REFUSAL });
    const connectingState = buildDisconnectedAppState();
    connectingState.servers["demo-server"] = {
      ...connectingState.servers["demo-server"],
      connectionStatus: "connecting",
    };
    const beforeEdit = {
      ...codexCli,
      profile: { mcpProtocolVersion: "2026-07-28" },
    };
    const dispatch = vi.fn();
    const { result, rerender } = renderRevalidationHook(
      dispatch,
      beforeEdit,
      buildDisconnectedAppState(),
    );

    let connecting: Promise<unknown> = Promise.resolve();
    act(() => {
      connecting = result.current.ensureServersReady(["demo-server"], {
        automatic: true,
      });
    });
    await waitFor(() => expect(reconnectServerMock).toHaveBeenCalledOnce());
    rerender({ ...beforeEdit, appState: connectingState });
    rerender(codexCli);
    await act(async () => {
      finishConnect({ success: true, initInfo: null });
      await connecting;
    });
    rerender({ ...codexCli, appState: buildConnectedAppState() });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CONNECT_FAILURE",
          name: "demo-server",
        }),
      );
    });
    expect(reconnectServerMock).toHaveBeenCalledTimes(2);
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "PROTOCOL_PIN_UNSUPPORTED" }),
    );
  });

  it("negotiates when the client is switched after a pin edit made while connecting", async () => {
    let finishConnect: (value: unknown) => void = () => {};
    reconnectServerMock
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishConnect = resolve;
        }),
      )
      .mockResolvedValueOnce({ success: false, error: PIN_REFUSAL })
      .mockResolvedValue({ success: true, initInfo: null });
    const connectingState = buildDisconnectedAppState();
    connectingState.servers["demo-server"] = {
      ...connectingState.servers["demo-server"],
      connectionStatus: "connecting",
    };
    const beforeEdit = {
      ...codexCli,
      profile: { mcpProtocolVersion: "2026-07-28" },
    };
    const dispatch = vi.fn();
    const { result, rerender } = renderRevalidationHook(
      dispatch,
      beforeEdit,
      buildDisconnectedAppState(),
    );

    let connecting: Promise<unknown> = Promise.resolve();
    act(() => {
      connecting = result.current.ensureServersReady(["demo-server"], {
        automatic: true,
      });
    });
    await waitFor(() => expect(reconnectServerMock).toHaveBeenCalledOnce());
    rerender({ ...beforeEdit, appState: connectingState });
    rerender(codexCli);
    const otherClient = { ...codexCli, hostId: "host-other" };
    rerender(otherClient);
    await act(async () => {
      finishConnect({ success: true, initInfo: null });
      await connecting;
    });
    rerender({ ...otherClient, appState: buildConnectedAppState() });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "PROTOCOL_PIN_UNSUPPORTED",
        name: "demo-server",
        pin: "2025-06-18",
      });
    });
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE" }),
    );
  });

  it("negotiates when the project default client loads after its server connected", async () => {
    reconnectServerMock
      .mockResolvedValueOnce({ success: true, initInfo: null })
      .mockResolvedValueOnce({ success: false, error: PIN_REFUSAL })
      .mockResolvedValue({ success: true, initInfo: null });
    const dispatch = vi.fn();
    const projectDefault = { ...codexCli, hostId: undefined };
    const { result, rerender } = renderRevalidationHook(
      dispatch,
      { ...projectDefault, profile: undefined, hostConfig: undefined },
      buildDisconnectedAppState(),
    );

    await act(async () => {
      await result.current.ensureServersReady(["demo-server"], {
        automatic: true,
      });
    });
    rerender({
      profile: undefined,
      hostConfig: undefined,
      hostId: undefined,
      appState: buildConnectedAppState(),
    });
    rerender(projectDefault);

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "PROTOCOL_PIN_UNSUPPORTED",
        name: "demo-server",
        pin: "2025-06-18",
      });
    });
    expect(
      reconnectServerMock.mock.calls[1][2].connectionDefaults
        .mcpProtocolVersion,
    ).toBe("2025-06-18");
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE" }),
    );
  });
});

describe("resolveEffectiveWireProtocolVersion", () => {
  const server = buildConnectedAppState().servers["demo-server"];

  it("skips only the client pin the server turned down", () => {
    const turnedDown = {
      ...server,
      unsupportedHostProtocolPin: "2025-06-18" as const,
    };
    expect(
      resolveEffectiveWireProtocolVersion({
        serverConfig: server.config,
        server: turnedDown,
        serverOverride: undefined,
        hostPin: "2025-06-18",
      }),
    ).toBeUndefined();
    expect(
      resolveEffectiveWireProtocolVersion({
        serverConfig: server.config,
        server: turnedDown,
        serverOverride: undefined,
        hostPin: "2025-11-25",
      }),
    ).toBe("2025-11-25");
  });
});


it("forwards the Forms-enabled client contract on an actual local reconnect", async () => {
  reconnectServerMock.mockResolvedValue({ success: true });
  const hostConfig = { ...buildHostConfig(), hostStyle: "chatgpt", mcpProfile: {
    profileVersion: 1, apps: { pluginExtensions: { enabled: true, capabilities: { forms: true } } },
  } };
  const { rerender } = renderRevalidationHook(vi.fn(), { profile: undefined, hostConfig });
  await flushAsyncWork(5);
  rerender({ profile: { mcpProtocolVersion: "2026-07-28" }, hostConfig });
  await waitFor(() => expect(reconnectServerMock).toHaveBeenCalledOnce());
  const call = reconnectServerMock.mock.calls[0];
  expect(call[1].clientCapabilities).toMatchObject({
    elicitation: { form: {} }, extensions: { "openai/elicitation": { form: {} } },
  });
  expect(call[2].connectionDefaults.clientCapabilities).toMatchObject({
    elicitation: { form: {} }, extensions: { "openai/elicitation": { form: {} } },
  });
});
