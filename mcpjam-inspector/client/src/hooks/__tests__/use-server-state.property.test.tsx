/**
 * Connection races: replies can land in any order, and the user can act while
 * they are on their way. Drives the real hook and the real reducer against a
 * fake local server that holds every reply until the case releases it, and
 * visits every order up to a bound.
 *
 * The fake handles a request the moment it is sent, so replies can cross but
 * requests cannot. Anything that breaks here can break for a user.
 */
import { useReducer } from "react";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { MCPServerConfig } from "@mcpjam/sdk/browser";
import { deferred } from "@mcpjam/testing/unit";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import type { AppState, ConnectionStatus } from "@/state/app-types";
import { appReducer } from "@/state/app-reducer";
import { useServerState } from "../use-server-state";

type Answer = () => Promise<unknown>;

// Plain functions, not vi.fn(): thousands of cases would pile up call records.
const { api, noop } = vi.hoisted(() => {
  const unset: Answer = () => Promise.reject(new Error("No case is running"));
  return {
    api: { init: unset, listServers: unset, reconnectServer: unset, deleteServer: unset },
    noop: () => {},
  };
});

vi.mock("sonner", () => ({ toast: { error: noop, success: noop } }));
vi.mock("convex/react", () => ({ useConvex: () => ({ query: noop }) }));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
vi.mock("posthog-js/react", () => ({ usePostHog: () => ({ capture: noop }) }));
vi.mock("@/lib/analytics", () => ({ track: noop }));
vi.mock("@/state/mcp-api", () => ({
  listServers: () => api.listServers(),
  reconnectServer: () => api.reconnectServer(),
  deleteServer: () => api.deleteServer(),
  testConnection: noop,
  getInitializationInfo: () => api.init(),
}));
vi.mock("@/state/oauth-orchestrator", () => ({
  ensureAuthorizedForReconnect: async (server: {
    config: MCPServerConfig;
  }) => ({ kind: "ready", serverConfig: server.config }),
}));
vi.mock("@/lib/apis/web/context", () => ({
  injectHostedServerMapping: noop,
  tryGetHostedServerDisplayName: noop,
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
    createServer: noop,
    createServerIfMissing: noop,
    updateServer: noop,
    deleteServer: noop,
    createServerWithClientSecret: noop,
    updateServerWithClientSecret: noop,
  }),
}));

const NAME = "demo";
const CONFIG: MCPServerConfig = { url: "https://example.com/mcp" };

type Card = ConnectionStatus | "gone";

function initialState(): AppState {
  const now = new Date(0);
  const servers: AppState["servers"] = {
    [NAME]: {
      name: NAME,
      config: CONFIG,
      lastConnectionTime: now,
      connectionStatus: "disconnected",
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

type Reply = { what: string; land: () => void };

/**
 * The local server. It handles requests in the order sent, and each reply waits
 * to be released. A connect takes until its reply to finish, so a status list
 * asked for in the meantime does not include it.
 */
function holdReplies(draw: Draw, requestsCanFail: boolean) {
  const waiting: Reply[] = [];
  let connected = draw.choice(1) === 1;
  let lastConnectWorked = false;
  let requests = 0;
  if (connected) draw.note("page loads while the server is connected");

  const hold = <T,>(what: string, body: T, finish = () => {}) =>
    new Promise<T>((resolve) => {
      const land = () => {
        finish();
        resolve(body);
      };
      waiting.push({ what, land });
    });
  const works = () => !requestsCanFail || draw.choice(1) === 0;

  api.listServers = () =>
    hold(`status list (${connected ? "connected" : "not connected"})`, {
      success: true,
      servers: connected
        ? [{ id: NAME, status: "connected", config: CONFIG }]
        : [],
    });
  api.reconnectServer = () => {
    const request = ++requests;
    lastConnectWorked = works();
    if (!lastConnectWorked)
      return hold("connect failed", { success: false, error: "refused" });
    return hold("connect succeeded", { success: true, initInfo: null }, () => {
      if (request === requests) connected = true;
    });
  };
  api.deleteServer = () => {
    requests++;
    if (!works())
      return hold("disconnect failed", { success: false, error: "busy" });
    connected = false;
    return hold("disconnect succeeded", { success: true });
  };
  return {
    waiting,
    startsConnected: connected,
    lastConnectWorked: () => lastConnectWorked,
  };
}

function renderServerState() {
  const logger = { info: noop, warn: noop, error: noop, debug: noop };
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
      isAuthenticated: false,
      hasSignedInUser: false,
      currentUserId: null,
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
  api.init = async () => ({ success: true, initInfo: null });
  localStorage.clear();
  sessionStorage.clear();
});

/** Enough for every guard: removing any one of them fails this test. */
const STEPS = 3;

it("shows the result of the last thing the user did, in whatever order replies land", async () => {
  const report = await checkProperty(
    async (draw) => {
      // A refresh after a failure shows the server's side of it instead of the
      // user's, so a case has one or the other.
      const refreshes = draw.choice(1) === 1;
      const server = holdReplies(draw, !refreshes);
      const view = renderServerState();
      await settle(() => {});
      const status = (): Card =>
        view.result.current.appState.servers[NAME]?.connectionStatus ?? "gone";
      let expected: Card = server.startsConnected
        ? "connected"
        : "disconnected";

      const land = async (reply: Reply) => {
        server.waiting.splice(server.waiting.indexOf(reply), 1);
        await settle(reply.land);
        draw.note(`reply lands: ${reply.what} -> card says ${status()}`);
      };
      const click = async () => {
        const { handleDisconnect, handleReconnect } =
          view.result.current.actions;
        const on = status() === "connected" || status() === "connecting";
        await settle(() => {
          void (on ? handleDisconnect(NAME) : handleReconnect(NAME));
        });
        draw.note(
          `user clicks ${on ? "disconnect" : "connect"} -> card says ${status()}`,
        );
        if (on) expected = "disconnected";
        else expected = server.lastConnectWorked() ? "connected" : "failed";
      };
      const remove = async () => {
        await settle(() => {
          void view.result.current.actions.handleRemoveServer(NAME);
        });
        draw.note("user removes the server");
        expected = "gone";
      };
      const refresh = async () => {
        await settle(() => {
          void view.result.current.actions.syncAgentStatus();
        });
        draw.note("app asks for the status list");
      };

      try {
        for (let step = 0; step < STEPS; step++) {
          const next = draw.pick([
            null,
            ...(expected === "gone" ? [] : [click, remove]),
            ...(refreshes ? [refresh] : []),
            ...server.waiting.map((reply) => () => land(reply)),
          ]);
          if (!next) break;
          await next();
        }
        if (server.waiting.length > 1) draw.saw("replies that can cross");
        while (server.waiting.length > 0) await land(draw.pick(server.waiting));
        if (status() !== expected) {
          draw.note(`everything has landed; expected ${expected}`);
          return "the card shows the result of the user's last action";
        }
      } finally {
        view.unmount();
      }
    },
    { everyCase: true, maxCases: 10_000, shrinkBudget: 300 },
  );
  expect(report.saw["replies that can cross"]).toBeGreaterThan(1_000);
}, 30_000);

it("keeps the new handshake when startup details arrive after reconnect", async () => {
  const old = deferred<unknown>();
  const started = vi.fn(() => old.promise);
  api.init = started;
  api.listServers = async () => ({
    success: true,
    servers: [{ id: NAME, status: "connected", config: CONFIG }],
  });
  api.reconnectServer = async () => ({
    success: true,
    initInfo: { serverVersion: "new" },
  });
  const view = renderServerState();
  try {
    await settle(noop);
    expect(started).toHaveBeenCalled();
    await settle(() => void view.result.current.actions.handleReconnect(NAME));
    const version = () =>
      view.result.current.appState.servers[NAME]?.initializationInfo?.serverVersion;
    expect(version()).toBe("new");
    await settle(() => old.resolve({ success: true, initInfo: { serverVersion: "old" } }));
    expect(version()).toBe("new");
  } finally {
    view.unmount();
  }
});
