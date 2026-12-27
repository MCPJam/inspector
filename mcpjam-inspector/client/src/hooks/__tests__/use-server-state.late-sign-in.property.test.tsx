/**
 * Switching a server off or removing it while MCPJam finishes its sign-in.
 * Drives the real hook and reducer for one signed-out project against a fake
 * sign-in service and local server, which hold every reply until the case
 * releases it.
 */
import { useReducer } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, it, vi } from "vitest";
import type { MCPServerConfig } from "@mcpjam/sdk/browser";
import { checkProperty } from "@mcpjam/testing/property";
import type { AppState } from "@/state/app-types";
import { appReducer } from "@/state/app-reducer";
import {
  captureOAuthCallbackFromUrl,
  resetOAuthCallbackInboxForTests,
} from "@/lib/oauth-callback-inbox";
import { OAUTH_PENDING_STORAGE_KEY } from "@/lib/oauth/mcp-oauth";
import { resetSignInsForTests } from "@/lib/oauth/sign-in-claims";
import { useServerState } from "../use-server-state";

type Answer = () => Promise<unknown>;

// Plain functions, not vi.fn(): the cases would pile up call records.
const { api, noop } = vi.hoisted(() => {
  const unset: Answer = () => Promise.reject(new Error("No case is running"));
  return {
    api: { exchange: unset, connect: unset, deleteServer: unset },
    noop: () => {},
  };
});

vi.mock("sonner", () => ({
  toast: { error: noop, success: noop, info: noop, warning: noop },
}));
vi.mock("@/lib/oauth/mcp-oauth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/oauth/mcp-oauth")>()),
  handleOAuthCallback: () => api.exchange(),
}));
vi.mock("convex/react", () => ({ useConvex: () => ({ query: noop }) }));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
vi.mock("posthog-js/react", () => ({ usePostHog: () => ({ capture: noop }) }));
vi.mock("@/lib/analytics", () => ({ track: noop }));
vi.mock("@/state/mcp-api", () => ({
  listServers: async () => ({
    success: true,
    servers: [],
  }),
  reconnectServer: () => api.connect(),
  testConnection: () => api.connect(),
  deleteServer: () => api.deleteServer(),
  getInitializationInfo: async () => ({ success: true, initInfo: null }),
}));
vi.mock("@/state/oauth-orchestrator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/oauth-orchestrator")>()),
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
      useOAuth: true,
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
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  resetSignInsForTests();
  resetOAuthCallbackInboxForTests();
});

/** The person approved the sign-in, and the service sent them back. */
function returnFromSignIn() {
  localStorage.setItem(OAUTH_PENDING_STORAGE_KEY, NAME);
  window.history.replaceState({}, "", "/oauth/callback?code=c&state=s");
  captureOAuthCallbackFromUrl();
}

type Choice = "leave it alone" | "switch it off" | "remove it";
type Moment = "its sign-in is being completed" | "it is connecting";
type Connect = "succeeds" | "is cut short";

/**
 * The person makes `choice` at `moment`, and the connect under way or still to
 * come answers with `connect`. Replies land in any order.
 */
const checkFinishing = (
  choice: Choice,
  moment: Moment,
  connect: Connect = "succeeds",
) =>
  checkProperty(
    async (draw) => {
      localStorage.clear();
      sessionStorage.clear();
      resetSignInsForTests();
      resetOAuthCallbackInboxForTests();
      const replies: { what: string; land: () => void }[] = [];
      const hold = (what: string, body: object) =>
        new Promise((resolve) => {
          replies.push({ what, land: () => resolve(body) });
        });
      const land = async (at: number) => {
        const [reply] = replies.splice(at, 1);
        await settle(reply!.land);
        draw.note(`${reply!.what} finishes`);
      };
      api.exchange = () =>
        hold("the sign-in", {
          success: true,
          serverName: NAME,
          serverConfig: CONFIG,
        });
      api.connect = () =>
        hold(
          "a connect",
          connect === "succeeds"
            ? { success: true, initInfo: null }
            : { success: false, error: "Connection closed" },
        );
      api.deleteServer = () => hold("a disconnect", { success: true });

      returnFromSignIn();
      const view = renderServerState();
      const actions = () => view.result.current.actions;
      try {
        await settle(() => {});
        if (moment === "it is connecting") await land(0);
        if (replies.length !== 1) return "one request is under way";
        draw.note(`while ${moment}, the person chooses to ${choice}`);
        await settle(() => {
          if (choice === "switch it off") void actions().handleDisconnect(NAME);
          if (choice === "remove it") void actions().handleRemoveServer(NAME);
        });
        // The newest first, so the shortest case has the disconnect done.
        while (replies.length > 0)
          await land(replies.length - 1 - draw.choice(replies.length - 1));

        const status =
          view.result.current.appState.servers[NAME]?.connectionStatus;
        draw.note(`the server ends ${status ?? "removed"}`);
        const wanted = {
          "leave it alone": "connected",
          "switch it off": "disconnected",
          "remove it": undefined,
        }[choice];
        if (status !== wanted) return "the person's choice is what lasts";
      } finally {
        view.unmount();
      }
    },
    { everyCase: true, maxCases: 200 },
  );

it("connects when left alone", async () => {
  await checkFinishing("leave it alone", "its sign-in is being completed");
});

it("stays removed when that cut its connect short", async () => {
  await checkFinishing("remove it", "it is connecting", "is cut short");
});

// Expected failures until the fixes land (PP-447). Remove `.fails` with them.
it.fails("stays removed while its sign-in was being completed", async () => {
  await checkFinishing("remove it", "its sign-in is being completed");
});

it.fails("stays removed while it was connecting", async () => {
  await checkFinishing("remove it", "it is connecting");
});

it.fails("stays off while its sign-in was being completed", async () => {
  await checkFinishing("switch it off", "its sign-in is being completed");
});

it.fails("stays off while it was connecting", async () => {
  await checkFinishing("switch it off", "it is connecting");
});
