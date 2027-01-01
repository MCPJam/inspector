import { checkProperty } from "@mcpjam/testing/property";
import type { MCPServerConfig } from "@mcpjam/sdk/browser";
import { act, renderHook } from "@testing-library/react";
import { useReducer } from "react";
import { expect, vi } from "vitest";
import { serverCheckQueue } from "@/lib/server-check-queue";
import { appReducer } from "@/state/app-reducer";
import { itWithClock } from "@/test/clock";
import { createServer } from "@/test/factories";
import { createMockAppStateWithServers } from "@/test/mocks/stores";
import { useServerState } from "../use-server-state";

const { track, reconnectServer, noop } = vi.hoisted(() => ({
  track: vi.fn(),
  reconnectServer: vi.fn(),
  noop: () => {},
}));
vi.mock("sonner", () => ({ toast: { success: noop, error: noop } }));
vi.mock("convex/react", () => ({ useConvex: () => ({ query: noop }) }));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
vi.mock("posthog-js/react", () => ({ usePostHog: () => ({ capture: noop }) }));
vi.mock("@/lib/analytics", () => ({
  getAnalyticsOrganizationGroup: () => null,
  track,
}));
vi.mock("@/state/oauth-orchestrator", () => ({
  ensureAuthorizedForReconnect: async (server: {
    config: MCPServerConfig;
  }) => ({ kind: "ready", serverConfig: server.config }),
}));
vi.mock("@/state/mcp-api", () => ({
  listServers: async () => ({ success: true, servers: [] }),
  reconnectServer,
  getInitializationInfo: async () => ({ success: true, initInfo: null }),
  deleteServer: async () => ({ success: true }),
}));
vi.mock("@/lib/apis/web/context", () => ({
  tryResolveProjectServer: () => ({
    projectId: "default-project",
    serverId: "id",
  }),
  tryGetHostedServerDisplayName: noop,
  injectHostedServerMapping: noop,
}));
vi.mock("@/lib/session-token", () => ({
  authFetch: async () => Response.json({}),
}));
vi.mock("../useProjects", () => ({ useServerMutations: () => ({}) }));

const name = "private-name";
const projectId = "default-project";
const logger = { info: noop, warn: noop, error: noop, debug: noop };

function renderConnection() {
  const state = createMockAppStateWithServers([
    createServer({
      name,
      enabled: true,
      useOAuth: false,
      config: { url: "https://private.invalid/mcp" },
    }),
  ]);
  return renderHook(() => {
    const [appState, dispatch] = useReducer(appReducer, state);
    return useServerState({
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
  });
}

itWithClock(
  "ends a stopped automatic retry once without cancelling a replacement",
  async ({ advance }) => {
    const jitter = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      const { cases, saw } = await checkProperty(
        async (draw) => {
          const change = draw.pick([
            "backoff",
            "in-flight",
            "before",
            "resume",
            "promote",
            "replace",
          ]);
          const status = draw.pick([429, 503, 409]);
          const reason =
            status === 429
              ? "SERVER_CHECK_QUEUE_FULL"
              : status === 503
                ? "SERVER_CHECK_QUEUE_UNAVAILABLE"
                : "SERVER_CHECK_PREEMPTED";
          track.mockClear();
          reconnectServer
            .mockReset()
            .mockImplementationOnce(async () => {
              await new Promise((resolve) => setTimeout(resolve, 100));
              throw {
                status,
                details: { reason },
                message: "private diagnostic",
              };
            })
            .mockResolvedValue({ success: true, initInfo: null });
          const view = renderConnection();
          const outcomes = () =>
            track.mock.calls
              .filter(([event]) => event === "server_connect_outcome")
              .map(([, props]) => props);
          try {
            await act(async () => {
              serverCheckQueue.markAutomatic(projectId, [name]);
              const auto = view.result.current.ensureServersReady([name], {
                automatic: true,
              });
              if (change !== "before")
                await advance(change === "in-flight" ? 25 : 300);
              if (change === "backoff")
                expect(serverCheckQueue.state(projectId, name)).toBe("queued");
              if (change === "promote")
                serverCheckQueue.markManual(projectId, name);
              if (change === "replace")
                await view.result.current.reconnectServerWithResult(name);
              if (change !== "resume")
                serverCheckQueue.setAutomaticEnabled(projectId, false);
              await advance(16_000);
              await auto;
            });
            const stopped = change === "backoff" || change === "in-flight";
            const duration =
              change === "backoff"
                ? 300
                : change === "in-flight"
                  ? 100
                  : change === "replace"
                    ? 0
                    : status === 409
                      ? 600
                      : 2100;
            const expected =
              change === "before"
                ? []
                : [
                    {
                      outcome: stopped ? "cancelled" : "success",
                      flow: "reconnect",
                      hosted: false,
                      transport: "http",
                      duration_ms: duration,
                    },
                  ];
            expect(outcomes()).toEqual(expected);
            expect(reconnectServer).toHaveBeenCalledTimes(
              change === "before" ? 0 : stopped ? 1 : 2,
            );
            expect(serverCheckQueue.state(projectId, name)).toBeUndefined();
            await act(async () => view.result.current.handleDisconnect(name));
            expect(outcomes()).toEqual(expected);
            draw.saw(change);
          } finally {
            view.unmount();
            serverCheckQueue.setAutomaticEnabled(projectId, true);
          }
        },
        { everyCase: true, maxCases: 18, maxMs: 1500 },
      );
      expect(cases).toBe(18);
      expect(saw).toEqual({
        backoff: 3,
        "in-flight": 3,
        before: 3,
        resume: 3,
        promote: 3,
        replace: 3,
      });
    } finally {
      jitter.mockRestore();
    }
  },
);
