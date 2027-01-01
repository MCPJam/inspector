/**
 * Removing a server while something else is happening to it. Drives the real
 * hook and the real reducer for one signed-out project against a fake local
 * server, which holds every reply until the case releases it.
 */
import { useReducer } from "react";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { MCPServerConfig } from "@mcpjam/sdk/browser";
import type { ServerFormData } from "@/shared/types.js";
import { checkProperty } from "@mcpjam/testing/property";
import type { AppState } from "@/state/app-types";
import { appReducer } from "@/state/app-reducer";
import { useServerState } from "../use-server-state";

type Answer = () => Promise<unknown>;

// Plain functions, not vi.fn(): thousands of cases would pile up call records.
const { api, noop } = vi.hoisted(() => {
  const unset: Answer = () => Promise.reject(new Error("No case is running"));
  return {
    api: { connect: unset, deleteServer: unset },
    noop: () => {},
  };
});

vi.mock("sonner", () => ({
  toast: { error: noop, success: noop, info: noop },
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
    servers: [{ id: "demo", status: "connected", config: {} }],
  }),
  reconnectServer: () => api.connect(),
  testConnection: () => api.connect(),
  deleteServer: () => api.deleteServer(),
  getInitializationInfo: async () => ({ success: true, initInfo: null }),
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

const form = (url: string): ServerFormData => ({
  name: NAME,
  type: "http",
  url,
  useOAuth: false,
});
const EDITED = "https://example.com/edited";
const ADDED = "https://example.com/added";

type Step = "switch it off" | "switch it on" | "save an edit";
type AddAgain = "never" | "after it is removed" | "while it is being removed";

/**
 * The person does up to two of `steps`, removes the server, and may then add
 * one with the same name. Replies land in any order.
 */
const checkRemoving = (steps: readonly Step[], addAgain: AddAgain) =>
  checkProperty(
    async (draw) => {
      const replies: { what: string; land: () => void }[] = [];
      const hold = (what: string, body: object) =>
        new Promise((resolve) => {
          replies.push({ what, land: () => resolve(body) });
        });
      api.connect = () => hold("connect", { success: true, initInfo: null });
      api.deleteServer = () => hold("disconnect", { success: true });

      const view = renderServerState();
      const actions = () => view.result.current.actions;
      const land = async () => {
        const reply = draw.pick(replies);
        replies.splice(replies.indexOf(reply), 1);
        await settle(reply.land);
        draw.note(`a ${reply.what} finishes`);
      };
      const landSome = async () => {
        while (replies.length > 0 && draw.choice(1) === 1) await land();
      };
      const landAll = async () => {
        while (replies.length > 0) await land();
      };

      try {
        await settle(() => {});
        for (const step of draw.many(2, () => draw.pick(steps))) {
          draw.note(`the person chooses to ${step}`);
          await settle(() => {
            if (step === "switch it off") void actions().handleDisconnect(NAME);
            else if (step === "switch it on")
              void actions().handleReconnect(NAME);
            else void actions().handleUpdate(NAME, form(EDITED));
          });
          await landSome();
        }
        if (replies.length > 0) draw.saw("removed during something else");
        draw.note("the person removes the server");
        await settle(() => void actions().handleRemoveServer(NAME));
        if (addAgain === "after it is removed") await landAll();
        if (addAgain === "while it is being removed") {
          await landSome();
          if (replies.length === 0) return draw.skip();
        }
        if (addAgain !== "never") {
          draw.note("the person adds a server with the same name");
          await settle(() => void actions().handleConnect(form(ADDED)));
        }
        await landAll();

        const left = view.result.current.appState.servers[NAME];
        if (addAgain === "never")
          return left && "nothing started before a removal brings it back";
        const url = left && "url" in left.config && String(left.config.url);
        if (left?.connectionStatus !== "connected" || url !== ADDED)
          return "a server added after a removal stays";
      } finally {
        view.unmount();
      }
    },
    { everyCase: true, maxCases: 5_000, shrinkBudget: 300 },
  );

const SWITCHES = ["switch it off", "switch it on"] as const;

it("stays removed, whatever switch-offs and switch-ons were under way", async () => {
  const { saw } = await checkRemoving(SWITCHES, "never");
  expect(saw["removed during something else"]).toBeGreaterThan(30);
}, 30_000);

it("can be added again once it is removed", async () => {
  await checkRemoving(SWITCHES, "after it is removed");
}, 30_000);

// Expected failures until the fixes land (PP-447). Remove `.fails` with them.
it.fails("disappears as soon as the person removes it", async () => {
  api.deleteServer = () => new Promise(() => {});
  const view = renderServerState();
  await settle(() => {});
  await settle(() => void view.result.current.actions.handleRemoveServer(NAME));
  expect(view.result.current.appState.servers).not.toHaveProperty(NAME);
});

it.fails(
  "stays removed when an edit was still saving",
  async () => {
    await checkRemoving(["save an edit"], "never");
  },
  30_000,
);

it.fails(
  "can be added again while it is being removed",
  async () => {
    await checkRemoving(SWITCHES, "while it is being removed");
  },
  30_000,
);
