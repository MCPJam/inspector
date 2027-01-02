/**
 * Two projects can each have a server with the same name. Drives the real hook
 * and the real reducer against a fake local server that holds every reply until
 * the case releases it, and opens the other project while replies are on their
 * way.
 */
import { useEffect, useReducer, useRef, useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { MCPServerConfig } from "@mcpjam/sdk/browser";
import { deferred } from "@mcpjam/testing/unit";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import type { AppState, ServerWithName } from "@/state/app-types";
import { appReducer } from "@/state/app-reducer";
import { useServerState } from "../use-server-state";

type Config = MCPServerConfig & { url: string };

// Plain functions, not vi.fn(): thousands of cases would pile up call records.
const { api, noop } = vi.hoisted(() => {
  const unset = (..._args: unknown[]): Promise<unknown> =>
    Promise.reject(new Error("No case is running"));
  return {
    api: {
      listServers: unset,
      reconnectServer: unset,
      deleteServer: unset,
      getInitializationInfo: unset,
    },
    noop: () => {},
  };
});

vi.mock("sonner", () => ({
  toast: { error: noop, info: noop, success: noop },
}));
vi.mock("convex/react", () => ({ useConvex: () => ({ query: async () => null }) }));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
vi.mock("posthog-js/react", () => ({ usePostHog: () => ({ capture: noop }) }));
vi.mock("@/lib/analytics", () => ({ track: noop }));
vi.mock("@/state/mcp-api", () => ({
  listServers: () => api.listServers(),
  reconnectServer: (name: string, config: unknown) =>
    api.reconnectServer(name, config),
  deleteServer: () => api.deleteServer(),
  testConnection: noop,
  getInitializationInfo: () => api.getInitializationInfo(),
}));
vi.mock("@/state/oauth-orchestrator", () => ({
  ensureAuthorizedForReconnect: async (server: { config: Config }) => ({
    kind: "ready",
    serverConfig: server.config,
    tokens: tokensFor(server.config.url),
  }),
}));
vi.mock("@/lib/apis/web/context", () => ({
  injectHostedServerMapping: noop,
  tryGetHostedServerDisplayName: noop,
  tryResolveProjectServer: () => ({ projectId: "saved", serverId: "srv_1" }),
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
const tokensFor = (url: string) => ({
  access_token: `sign-in for ${url}`,
  token_type: "Bearer",
});

const savedServer = (projectId: string): ServerWithName => ({
  name: NAME,
  config: { url: `https://${projectId}.example/mcp` },
  lastConnectionTime: new Date(0),
  connectionStatus: "disconnected",
  retryCount: 0,
  enabled: true,
  useOAuth: false,
});

function initialState(): AppState {
  const project = (id: string) => ({
    id,
    name: id,
    servers: { [NAME]: savedServer(id) },
    createdAt: new Date(0),
    updatedAt: new Date(0),
    isDefault: id === "first",
  });
  return {
    projects: { first: project("first"), second: project("second") },
    activeProjectId: "first",
    servers: { [NAME]: savedServer("first") },
    selectedServer: "none",
    selectedMultipleServers: [],
    isMultiSelectMode: false,
  };
}

/** The local server. Each reply waits until the case releases it. */
function holdReplies(draw: Draw) {
  const waiting: { what: string; land: () => void }[] = [];
  const hold = (what: string, body: unknown) =>
    new Promise<unknown>((resolve) =>
      waiting.push({ what, land: () => resolve(body) }),
    );
  const running = {
    id: NAME,
    status: "connected",
    config: savedServer("first").config,
  };
  api.listServers = () =>
    hold("status list", { success: true, servers: [running] });
  api.reconnectServer = (_name, config) => {
    const { url } = config as Config;
    return draw.choice(1) === 0
      ? hold(`connected to ${url}`, { success: true, initInfo: null })
      : hold(`could not connect to ${url}`, { success: false, error: "no" });
  };
  api.deleteServer = () =>
    draw.choice(1) === 0
      ? hold("disconnected", { success: true })
      : hold("could not disconnect", { success: false, error: "busy" });
  api.getInitializationInfo = () =>
    hold("server details", { success: true, initInfo: { from: "first" } });
  return waiting;
}

const logger = { info: noop, warn: noop, error: noop, debug: noop };

/** With no account, the open project is part of the app's own state. */
function renderSignedOut() {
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
    const openSecond = () =>
      dispatch({ type: "SWITCH_PROJECT", projectId: "second" });
    return { appState, actions, openSecond };
  });
}

/**
 * Signed in, or a guest: projects live in the cloud, the app's own state keeps
 * one local project throughout, and a switch clears what was running.
 */
function renderSignedIn(initiallyEmpty = false) {
  const { projects } = initialState();
  const effectiveProjects = {
    first: { ...projects.first!, sharedProjectId: "first" },
    second: { ...projects.second!, sharedProjectId: "second" },
  };
  return renderHook(() => {
    const [appState, dispatch] = useReducer(appReducer, undefined, () => ({
      ...initialState(),
      projects: { local: { ...projects.first!, id: "local", servers: {} } },
      activeProjectId: "local",
      servers: {},
    }));
    const [open, setOpen] = useState<"first" | "second" | "none" | null>(
      initiallyEmpty ? "none" : null,
    );
    const actions = useServerState({
      appState,
      dispatch,
      isLoading: false,
      isAuthenticated: true,
      hasSignedInUser: true,
      currentUserId: "user_1",
      isAuthLoading: false,
      isLoadingProjects: open === null,
      effectiveProjects: open === null ? appState.projects : effectiveProjects,
      effectiveActiveProjectId: open ?? "local",
      activeProjectServersFlat: undefined,
      activeMcpProfile: undefined,
      activeHostConfig: undefined,
      logger,
    });
    // The app's projects arrive just after it opens.
    useEffect(() => setOpen("first"), []);
    // What useAppState does when a signed-in user's project changes.
    const lastOpen = useRef(open);
    useEffect(() => {
      const switched =
        lastOpen.current !== null &&
        lastOpen.current !== "none" &&
        lastOpen.current !== open;
      lastOpen.current = open;
      if (!switched) return;
      for (const name of Object.keys(appState.servers))
        void actions.handleDisconnect(name, { projectClosed: true });
      dispatch({ type: "CLEAR_RUNTIME_STATE", projectClosed: true });
    });
    return {
      appState,
      actions,
      closeProject: () => setOpen("none"),
      openSecond: () => setOpen("second"),
    };
  });
}

/** Runs `work`, then lets every promise it settled reach the reducer. */
const settle = (work: () => void) =>
  act(async () => {
    work();
    await new Promise((resolve) => setImmediate(resolve));
  });

it.each([true, false])(
  "keeps a status reply across an empty list only at startup (startup=%s)",
  async (startup) => {
    const reply = deferred<unknown>();
    api.listServers = () => reply.promise;
    api.getInitializationInfo = async () => ({ success: false });
    const view = renderSignedIn(startup);
    if (!startup) await settle(view.result.current.closeProject);
    const config = savedServer("first").config;
    await settle(() =>
      reply.resolve({
        success: true,
        servers: [{ id: NAME, status: "connected", config }],
      }),
    );
    const server = view.result.current.appState.servers[NAME];
    if (startup) expect(server?.connectionStatus).toBe("connected");
    else expect(server).toBeUndefined();
  },
);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

/**
 * How much happens in the first project before the user opens the second. A
 * signed-in switch adds a reply of its own, so one step keeps every order small.
 */
const STEPS = { signedOut: 2, signedIn: 1 };

it("keeps what was started in one project out of a server with the same name in another", async () => {
  const report = await checkProperty(
    async (draw) => {
      localStorage.removeItem("mcp-oauth-pending");
      const waiting = holdReplies(draw);
      const signedIn = draw.choice(1) === 1;
      if (signedIn) draw.note("signed in");
      const view = signedIn ? renderSignedIn() : renderSignedOut();
      await settle(() => {});
      const app = () => view.result.current.appState;
      const actions = () => view.result.current.actions;
      const land = async (reply: (typeof waiting)[number]) => {
        waiting.splice(waiting.indexOf(reply), 1);
        await settle(reply.land);
        draw.note(`reply lands: ${reply.what}`);
      };

      try {
        let removed = false;
        const steps = signedIn ? STEPS.signedIn : STEPS.signedOut;
        for (let step = 0; step < steps; step++) {
          const next = draw.pick([
            null,
            ...(removed
              ? []
              : [
                  async () => {
                    draw.note("user connects in the first project");
                    await settle(() => void actions().handleReconnect(NAME));
                  },
                  async () => {
                    draw.note("user disconnects in the first project");
                    await settle(() => void actions().handleDisconnect(NAME));
                  },
                  async () => {
                    draw.note("user removes the server in the first project");
                    removed = true;
                    // A rename drops the old name without a cloud delete.
                    const removeFromCloud = draw.choice(1) === 0;
                    localStorage.setItem("mcp-oauth-pending", NAME);
                    await settle(
                      () =>
                        void actions().handleRemoveServer(NAME, {
                          removeFromCloud,
                        }),
                    );
                  },
                ]),
            // A list that lands after a removal in the same project can bring
            // the server back. That is a different bug, so leave it out here.
            ...waiting
              .filter((reply) => !(removed && reply.what === "status list"))
              .map((reply) => () => land(reply)),
          ]);
          if (!next) break;
          await next();
        }
        // The list was asked for while the projects were still loading.
        const listed = !waiting.some((reply) => reply.what === "status list");
        if (signedIn && listed && !app().servers[NAME])
          return "a server that was already running shows in the first project";
        if (waiting.length > 0) draw.saw("opened with replies on their way");
        if (removed && waiting.length > 0) draw.saw("opened during a removal");

        if (removed && localStorage.getItem("mcp-oauth-pending") === NAME)
          return "removal clears the first project's pending sign-in before leaving";
        await settle(() => view.result.current.openSecond());
        draw.note("user opens the second project");

        const connectsHere = draw.choice(1) === 1;
        const late = [...waiting];
        if (connectsHere) {
          draw.note("user connects in the second project");
          await settle(() => void actions().handleReconnect(NAME));
        }
        if (removed) {
          localStorage.setItem("mcp-oauth-pending", NAME);
          draw.saw("second sign-in after removal starts");
        }
        const own = waiting.find((reply) => !late.includes(reply));
        while (waiting.length > 0) await land(draw.pick(waiting));

        if (removed && localStorage.getItem("mcp-oauth-pending") !== NAME)
          return "late removal preserves the second project's pending sign-in";

        // Signed in, the saved server is a cloud row, which is not modeled here.
        if (removed && !signedIn && app().projects.first!.servers[NAME])
          return "a removed server is gone from the project it was removed in";
        const running = app().servers[NAME];
        const here = signedIn
          ? [running]
          : [running, app().projects.second!.servers[NAME]];
        if (!connectsHere && signedIn)
          return running ? "nothing runs in a project just opened" : undefined;
        if (!connectsHere) {
          const same = here.every(
            (server) =>
              JSON.stringify(server) === JSON.stringify(savedServer("second")),
          );
          return same ? undefined : "the second project's server stays as it was";
        }
        const works = own!.what.startsWith("connected");
        if (works)
          draw.saw(signedIn ? "connected, signed in" : "connected, no account");
        const { config } = savedServer("second") as { config: Config };
        const [server] = here;
        if (server?.connectionStatus !== (works ? "connected" : "failed"))
          return "the second project's server shows its own result";
        if (here.some((s) => (s?.config as Config | undefined)?.url !== config.url))
          return "the second project's server keeps its own address";
        if (works && server.oauthTokens?.access_token !== tokensFor(config.url).access_token)
          return "the second project's server keeps its own sign-in";
      } finally {
        view.unmount();
      }
    },
    { everyCase: true, maxCases: 40_000, shrinkBudget: 300 },
  );
  expect(report.saw["opened with replies on their way"]).toBeGreaterThan(100);
  expect(report.saw["second sign-in after removal starts"]).toBeGreaterThan(100);
  expect(report.saw["opened during a removal"]).toBeGreaterThan(100);
  expect(report.saw["connected, signed in"]).toBeGreaterThan(100);
  expect(report.saw["connected, no account"]).toBeGreaterThan(100);
}, 60_000);
