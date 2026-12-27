/**
 * Whether a server's card tells the truth after switching off, removing or
 * saving. Drives the real hook and the real reducer. The local server and the
 * cloud are stand-ins.
 */
import { useReducer } from "react";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { MCPServerConfig } from "@mcpjam/sdk/browser";
import type { AppState } from "@/state/app-types";
import { appReducer } from "@/state/app-reducer";
import { useServerState } from "../use-server-state";

const { api, cloud, message } = vi.hoisted(() => ({
  api: { deleteServer: vi.fn() },
  cloud: { deleteServer: vi.fn() },
  message: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { error: message, success: message, info: message, warning: message },
}));
vi.mock("convex/react", () => ({ useConvex: () => ({ query: vi.fn() }) }));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ capture: vi.fn() }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/state/mcp-api", () => ({
  listServers: async () => ({
    success: true,
    servers: [{ id: "demo", status: "connected", config: {} }],
  }),
  reconnectServer: vi.fn(),
  testConnection: vi.fn(),
  deleteServer: api.deleteServer,
  getInitializationInfo: async () => ({ success: true, initInfo: null }),
}));
vi.mock("@/state/oauth-orchestrator", () => ({
  ensureAuthorizedForReconnect: vi.fn(),
}));
vi.mock("@/lib/apis/web/context", () => ({
  injectHostedServerMapping: vi.fn(),
  tryGetHostedServerDisplayName: vi.fn(),
  tryResolveProjectServer: () => ({
    projectId: "default",
    serverId: "srv_1",
  }),
}));
vi.mock("@/lib/session-token", () => ({
  authFetch: async () => ({ json: async () => ({}) }),
}));
vi.mock("../useProjects", () => ({
  useServerMutations: () => ({
    createServer: vi.fn(),
    createServerIfMissing: vi.fn(),
    updateServer: vi.fn(),
    deleteServer: cloud.deleteServer,
    createServerWithClientSecret: vi.fn(),
    updateServerWithClientSecret: vi.fn(),
  }),
}));

const NAME = "demo";
const CONFIG: MCPServerConfig = { url: "https://example.com/mcp" };

function initialState(): AppState {
  const now = new Date(0);
  const servers: AppState["servers"] = {
    [NAME]: {
      name: NAME,
      config: CONFIG,
      lastConnectionTime: now,
      connectionStatus: "connected",
      retryCount: 0,
      enabled: true,
      useOAuth: false,
    },
  };
  return {
    projects: {
      default: {
        id: "default",
        name: "Default",
        servers,
        createdAt: now,
        updatedAt: now,
        isDefault: true,
      },
    },
    activeProjectId: "default",
    servers,
    selectedServer: "none",
    selectedMultipleServers: [],
    isMultiSelectMode: false,
  };
}

function renderServerState(signedIn: boolean) {
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  return renderHook(() => {
    const [appState, dispatch] = useReducer(
      appReducer,
      undefined,
      initialState,
    );
    const actions = useServerState({
      appState,
      dispatch,
      isLoading: false,
      isAuthenticated: signedIn,
      hasSignedInUser: signedIn,
      currentUserId: signedIn ? "u1" : null,
      isAuthLoading: false,
      isLoadingProjects: false,
      effectiveProjects: appState.projects,
      effectiveActiveProjectId: appState.activeProjectId,
      activeProjectServersFlat: undefined,
      activeMcpProfile: undefined,
      activeHostConfig: undefined,
      logger,
    });
    return { appState, actions };
  });
}

/** Runs `work`, then lets every promise it settled reach the reducer. */
const settle = (work: () => void) =>
  act(async () => {
    work();
    await new Promise((resolve) => setImmediate(resolve));
  });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  message.mockReset();
  api.deleteServer.mockReset().mockResolvedValue({ success: true });
  cloud.deleteServer.mockReset().mockResolvedValue(undefined);
});

/** Opens the page with one connected server, then does one thing to it. */
async function doTo(
  act: (actions: ReturnType<typeof useServerState>) => unknown,
  { signedIn = false } = {},
) {
  const view = renderServerState(signedIn);
  await settle(() => {});
  expect(view.result.current.appState.servers[NAME]).toMatchObject({
    connectionStatus: "connected",
  });
  await settle(() => void act(view.result.current.actions));
  return view.result.current.appState.servers[NAME];
}

it("says nothing more when a server switches off", async () => {
  const card = await doTo((actions) => actions.handleDisconnect(NAME));
  expect(card?.connectionStatus).toBe("disconnected");
  expect(message).not.toHaveBeenCalled();
});

it("says nothing more when a server is removed", async () => {
  const card = await doTo((actions) => actions.handleRemoveServer(NAME), {
    signedIn: true,
  });
  expect(card).toBeUndefined();
  expect(cloud.deleteServer).toHaveBeenCalledWith({ serverId: "srv_1" });
  expect(message).not.toHaveBeenCalled();
});

// Expected failures until the fixes land (PP-447). Remove `.fails` with them.
it.fails("says so when switching a server off fails", async () => {
  api.deleteServer.mockResolvedValue({ success: false, error: "busy" });
  await doTo((actions) => actions.handleDisconnect(NAME));
  expect(message).toHaveBeenCalled();
});

it.fails("says so when removing a saved server fails", async () => {
  cloud.deleteServer.mockRejectedValue(new Error("offline"));
  await doTo((actions) => actions.handleRemoveServer(NAME), { signedIn: true });
  expect(message).toHaveBeenCalled();
});

it.fails("keeps a server connected when its settings are saved", async () => {
  const card = await doTo((actions) =>
    actions.saveServerConfigWithoutConnecting({
      name: NAME,
      type: "http",
      url: "https://example.com/edited",
      useOAuth: false,
    }),
  );
  expect(card?.config).toMatchObject({ url: "https://example.com/edited" });
  expect(card?.connectionStatus).toBe("connected");
});
