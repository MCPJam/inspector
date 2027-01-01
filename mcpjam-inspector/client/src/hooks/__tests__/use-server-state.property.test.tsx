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
import { itWithClock } from "@/test/clock";
import { serverCheckQueue } from "@/lib/server-check-queue";
import { appReducer } from "@/state/app-reducer";
import { useServerState } from "../use-server-state";

type Answer = (queueSignal?: AbortSignal) => Promise<unknown>;

// Plain functions, not vi.fn(): thousands of cases would pile up call records.
const { api, noop } = vi.hoisted(() => {
  const unset: Answer = () => Promise.reject(new Error("No case is running"));
  return {
    api: {
      init: unset,
      listServers: unset,
      reconnectServer: unset,
      deleteServer: unset,
      track: (_event: string, _props: unknown) => {},
    },
    noop: () => {},
  };
});

vi.mock("sonner", () => ({ toast: { error: noop, success: noop } }));
vi.mock("convex/react", () => ({ useConvex: () => ({ query: noop }) }));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
vi.mock("posthog-js/react", () => ({ usePostHog: () => ({ capture: noop }) }));
vi.mock("@/lib/analytics", () => ({
  getAnalyticsOrganizationGroup: () => null,
  track: (event: string, props: unknown) => api.track(event, props),
}));
vi.mock("@/state/mcp-api", () => ({
  listServers: () => api.listServers(),
  reconnectServer: (
    _id: unknown,
    _config: unknown,
    options?: { queueSignal?: AbortSignal },
  ) => api.reconnectServer(options?.queueSignal),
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

itWithClock(
  "times a reconnect across queue retries and starts fresh for the next one",
  async ({ advance }) => {
    const jitter = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      const { cases, saw } = await checkProperty(
        async (draw) => {
          const retries = draw.pick([0, 1, 59]);
          const exhausted = draw.pick([false, true]);
          const outcomes: unknown[] = [];
          api.track = (event, props) => {
            if (event === "server_connect_outcome") outcomes.push(props);
          };
          api.listServers = async () => ({ success: true, servers: [] });
          let calls = 0;
          api.reconnectServer = async () => {
            calls++;
            if (calls <= retries || (exhausted && calls === retries + 1)) {
              throw {
                status: 503,
                details: { reason: "SERVER_CHECK_QUEUE_UNAVAILABLE" },
                retryAfterMs: calls > retries ? 120_000 : 2_000,
              };
            }
            if (calls > retries + 1)
              await new Promise((resolve) => setTimeout(resolve, 80));
            return { success: true, initInfo: null };
          };
          const view = renderServerState();
          try {
            const reconnect = () =>
              view.result.current.actions.reconnectServerWithResult(NAME, {
                allowInteractiveOAuthFlow: false,
                suppressErrors: true,
              });
            await act(async () => {
              const first = reconnect();
              await advance(retries * 2_000 + 100);
              await first;
              await advance(500);
              const second = reconnect();
              await advance(80);
              await second;
            });
            expect(calls).toBe(retries + 2);
            expect(outcomes).toMatchObject([
              {
                flow: "reconnect",
                outcome: exhausted ? "failure" : "success",
                duration_ms: retries * 2_000,
              },
              { flow: "reconnect", outcome: "success", duration_ms: 80 },
            ]);
            draw.saw(exhausted ? "exhausted" : "success");
            draw.saw(retries ? "retried" : "immediate");
          } finally {
            api.track = noop;
            view.unmount();
          }
        },
        { everyCase: true, maxCases: 6, maxMs: 1000 },
      );
      expect(cases).toBe(6);
      expect(saw).toEqual({
        exhausted: 3,
        success: 3,
        retried: 4,
        immediate: 2,
      });
    } finally {
      jitter.mockRestore();
    }
  },
);

itWithClock(
  "releases a waiting reconnect before a replacement joins under load",
  async ({ advance }) => {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const change = draw.pick(["remount", "interactive", "join"]);
        const order = draw.pick(["alone", "peer", "replacement"]);
        const outcomes: unknown[] = [];
        api.track = (event, props) => {
          if (event === "server_connect_outcome") outcomes.push(props);
        };
        api.listServers = async () => ({ success: true, servers: [] });
        const connect = vi.fn(async () => ({ success: true, initInfo: null }));
        api.reconnectServer = connect;
        let view = renderServerState();
        const reconnect = (interactive = false) =>
          view.result.current.actions.reconnectServerWithResult(NAME, {
            allowInteractiveOAuthFlow: interactive,
            suppressErrors: true,
          });
        const gate = deferred<void>();
        const active = Array.from({ length: 10 }, (_, i) =>
          serverCheckQueue.run(
            {
              projectId: "default",
              serverName: `other-${i}`,
              identity: "probe",
            },
            () => gate.promise,
          ),
        );
        try {
          await act(async () => advance(1));
          const previous = order === "replacement" ? reconnect() : undefined;
          if (previous) serverCheckQueue.cancelServer("default", NAME);
          const first = reconnect();
          const joined = order === "peer" ? reconnect() : undefined;
          if (previous) expect((await previous).status).toBe("failed");
          await act(async () => advance(10));
          expect(serverCheckQueue.state("default", NAME)).toBe("queued");
          expect(connect).not.toHaveBeenCalled();
          if (change === "remount") {
            view.unmount();
            view = renderServerState();
          } else if (change === "interactive") {
            await act(async () => {
              expect((await reconnect(true)).status).toBe("connected");
            });
          }
          const last = reconnect();
          await act(async () => {
            gate.resolve();
            await advance(10);
            const result = await first;
            expect(result.status).toBe(
              change === "join" ? "connected" : "superseded",
            );
            if (joined) expect(await joined).toEqual(result);
            expect((await last).status).toBe("connected");
          });
          const count = change === "interactive" ? 2 : 1;
          expect(connect).toHaveBeenCalledTimes(count);
          const expected = Array(count).fill({ outcome: "success" });
          expect(outcomes).toMatchObject(expected);
          expect(serverCheckQueue.state("default", NAME)).toBeUndefined();
          draw.saw(change);
          draw.saw(order);
        } finally {
          api.track = noop;
          gate.resolve();
          await Promise.all(active);
          view.unmount();
        }
      },
      { everyCase: true, maxCases: 9, maxMs: 1500 },
    );
    expect(cases).toBe(9);
    expect(saw).toEqual({
      remount: 3,
      interactive: 3,
      join: 3,
      alone: 3,
      peer: 3,
      replacement: 3,
    });
  },
);

itWithClock(
  "shares one queued reconnect outcome between callers without ending another attempt",
  async ({ advance }) => {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const order = draw.pick([
          "shared",
          "sequential",
          "cancelled",
          "interactive",
        ]);
        const status = draw.pick([429, 503]);
        const outcomes: unknown[] = [];
        api.track = (event, props) => {
          if (event === "server_connect_outcome") outcomes.push(props);
        };
        api.listServers = async () => ({ success: true, servers: [] });
        let calls = 0;
        api.reconnectServer = async () => {
          const interactive = ++calls === 2 && order === "interactive";
          await new Promise((resolve) =>
            setTimeout(resolve, interactive ? 50 : 100),
          );
          if (interactive) return { success: true, initInfo: null };
          throw {
            status,
            details: {
              reason:
                status === 429
                  ? "SERVER_CHECK_QUEUE_TIMEOUT"
                  : "SERVER_CHECK_QUEUE_UNAVAILABLE",
            },
            retryAfterMs: 120_000,
          };
        };
        const view = renderServerState();
        try {
          const reconnect = (allowInteractiveOAuthFlow = false) =>
            view.result.current.actions.reconnectServerWithResult(NAME, {
              allowInteractiveOAuthFlow,
              suppressErrors: true,
            });
          await act(async () => {
            const first = reconnect();
            if (order === "sequential") {
              await advance(200);
              await first;
            } else if (order === "interactive") {
              await advance(25);
            }
            const second = reconnect(order === "interactive");
            if (order === "cancelled")
              serverCheckQueue.cancelServer("default", NAME);
            await advance(150);
            const results = await Promise.all([first, second]);
            if (order === "interactive") {
              expect(results[0].status).toBe("superseded");
              expect(results[1].status).toBe("connected");
            } else {
              expect(results[0]).toMatchObject({
                status: "failed",
                error:
                  order === "cancelled"
                    ? "Server check cancelled"
                    : "Server checks are still busy. Click Connect to retry.",
              });
              expect(results[1]).toEqual(results[0]);
            }
          });
          const failure = {
            flow: "reconnect",
            outcome: "failure",
            inspector_http_status: status,
            duration_ms: 100,
          };
          if (order === "interactive") {
            expect(calls).toBe(2);
            expect(outcomes).toMatchObject([
              { flow: "reconnect", outcome: "success", duration_ms: 50 },
            ]);
            expect(
              view.result.current.appState.servers[NAME]?.connectionStatus,
            ).toBe("connected");
          } else {
            const jobs = order === "cancelled" ? 0 : order === "shared" ? 1 : 2;
            expect(calls).toBe(jobs);
            expect(outcomes).toMatchObject(Array(jobs).fill(failure));
          }
          draw.saw(order);
        } finally {
          api.track = noop;
          view.unmount();
        }
      },
      { everyCase: true, maxCases: 8, maxMs: 1000 },
    );
    expect(cases).toBe(8);
    expect(saw).toEqual({
      shared: 2,
      sequential: 2,
      cancelled: 2,
      interactive: 2,
    });
  },
);

itWithClock(
  "resumes interrupted checks only while the reconnect still owns the server",
  async ({ advance }) => {
    const jitter = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      const { cases, saw } = await checkProperty(
        async (draw) => {
          // A manual check resumes a 409 immediately, without a backoff.
          const click = draw.pick([25, 200, undefined]);
          const status = draw.pick(
            click === 200 ? [429, 503] : [429, 503, 409],
          );
          const joined = draw.pick([false, true]);
          const unmount = click !== undefined && draw.pick([false, true]);
          const outcomes: unknown[] = [];
          api.track = (event, props) => {
            if (event === "server_connect_outcome") outcomes.push(props);
          };
          api.listServers = async () => ({ success: true, servers: [] });
          let calls = 0;
          api.reconnectServer = async () => {
            const call = ++calls;
            await new Promise((resolve) =>
              setTimeout(resolve, call === 1 ? 100 : 50),
            );
            if (call === 1)
              throw {
                status,
                details: {
                  reason:
                    status === 409
                      ? "SERVER_CHECK_PREEMPTED"
                      : status === 429
                        ? "SERVER_CHECK_QUEUE_TIMEOUT"
                        : "SERVER_CHECK_QUEUE_UNAVAILABLE",
                },
                retryAfterMs: 2000,
              };
            return call === 2
              ? { success: true, initInfo: null }
              : { success: false, error: "Connection refused" };
          };
          const view = renderServerState();
          try {
            const reconnect = (interactive = false) =>
              view.result.current.actions.reconnectServerWithResult(NAME, {
                allowInteractiveOAuthFlow: interactive,
                suppressErrors: true,
              });
            await act(async () => {
              const first = reconnect();
              const peer = joined ? reconnect() : undefined;
              if (click !== undefined) await advance(click);
              if (unmount) view.unmount();
              const newer =
                click !== undefined && !unmount ? reconnect(true) : undefined;
              await advance(2500);
              const result = await first;
              if (peer) expect(await peer).toEqual(result);
              if (newer) expect((await newer).status).toBe("connected");
              expect(result.status).toBe(
                click !== undefined ? "superseded" : "connected",
              );
            });
            if (unmount) {
              expect(calls).toBe(1);
              expect(outcomes).toEqual([]);
              draw.saw("unmounted");
              return;
            }
            expect(calls).toBe(2);
            expect(
              view.result.current.appState.servers[NAME]?.connectionStatus,
            ).toBe("connected");
            expect(outcomes).toMatchObject([
              {
                flow: "reconnect",
                outcome: "success",
                duration_ms:
                  click !== undefined ? 50 : status === 409 ? 150 : 2150,
              },
            ]);
            draw.saw(
              click === undefined
                ? "recovered"
                : click === 25
                  ? "inFlight"
                  : "backoff",
            );
            if (joined) draw.saw("joined");
            if (status === 409) draw.saw("preempted");
          } finally {
            api.track = noop;
            if (!unmount) view.unmount();
          }
        },
        { everyCase: true, maxCases: 26, maxMs: 1000 },
      );
      expect(cases).toBe(26);
      expect(saw).toEqual({
        recovered: 6,
        inFlight: 6,
        backoff: 4,
        joined: 8,
        preempted: 4,
        unmounted: 10,
      });
    } finally {
      jitter.mockRestore();
    }
  },
);

itWithClock(
  "keeps the newer reconnect when automatic promotion fails",
  async ({ advance }) => {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const third = draw.pick(["none", "success", "busy"]);
        const outcomes: unknown[] = [];
        api.track = (event, props) => {
          if (event === "server_connect_outcome") outcomes.push(props);
        };
        api.listServers = async () => ({ success: true, servers: [] });
        let calls = 0;
        const promote = vi.fn(async () => {
          throw new Error("Promotion unavailable");
        });
        api.reconnectServer = async (signal) => {
          const call = ++calls;
          if (call === 1 && signal)
            serverCheckQueue.bindPromotion(signal, promote);
          // The old transport returns late even after its signal is aborted.
          await new Promise((resolve) =>
            setTimeout(resolve, call === 1 ? 200 : 50),
          );
          if (call === 1 || (call === 3 && third === "busy"))
            throw {
              status: 429,
              details: { reason: "SERVER_CHECK_QUEUE_TIMEOUT" },
              retryAfterMs: 120_000,
            };
          return { success: true, initInfo: null };
        };
        const view = renderServerState();
        try {
          const { ensureServersReady, reconnectServerWithResult } =
            view.result.current.actions;
          serverCheckQueue.markAutomatic("default", [NAME]);
          const automatic = ensureServersReady([NAME], { automatic: true });
          let manualStatus: string | undefined;
          let latestStatus: string | undefined;
          await act(async () => {
            await advance(25);
            const manual = reconnectServerWithResult(NAME, {
              suppressErrors: true,
            });
            await advance(55);
            manualStatus = (await manual).status;
          });
          if (third !== "none") {
            await act(async () => {
              const latest = reconnectServerWithResult(NAME, {
                allowInteractiveOAuthFlow: false,
                suppressErrors: true,
              });
              await advance(150);
              latestStatus = (await latest).status;
            });
          }
          await act(async () => {
            await advance(16_000);
          });
          const followed = await automatic;
          expect(promote).toHaveBeenCalledOnce();
          expect(manualStatus).toBe("connected");
          if (third !== "none")
            expect(latestStatus).toBe(
              third === "busy" ? "failed" : "connected",
            );
          expect(calls).toBe(third === "none" ? 2 : 3);
          const success = { outcome: "success", duration_ms: 50 };
          expect(outcomes).toMatchObject(
            third === "none"
              ? [success]
              : [
                  success,
                  third === "busy"
                    ? {
                        outcome: "failure",
                        duration_ms: 50,
                        inspector_http_status: 429,
                      }
                    : success,
                ],
          );
          if (third !== "busy")
            expect(followed.readyServerNames).toEqual([NAME]);
          draw.saw(third);
        } finally {
          api.track = noop;
          view.unmount();
        }
      },
      { everyCase: true, maxCases: 3, maxMs: 1000 },
    );
    expect(cases).toBe(3);
    expect(saw).toEqual({ none: 1, success: 1, busy: 1 });
  },
);
