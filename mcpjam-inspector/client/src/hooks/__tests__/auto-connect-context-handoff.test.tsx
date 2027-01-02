import { act, renderHook } from "@testing-library/react";
import { checkProperty, type Property } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import { expect, it, vi } from "vitest";
import {
  getApiAuthorizationHeader,
  getHostedProjectId,
} from "@/lib/apis/web/context";
import { serverCheckQueue } from "@/lib/server-check-queue";
import { appReducer } from "@/state/app-reducer";
import { createMockAppStateWithServers } from "@/test/mocks/stores";
import type { AppAction, ServerWithName } from "@/state/app-types";
import { createServer } from "@/test/factories";
import { useApiContext } from "../hosted/use-hosted-api-context";
import { useServerConnectionOperations } from "../use-server-connection-operations";
import {
  resetAutoConnectAttempts,
  useAutoConnectProjectServers,
} from "../useAutoConnectProjectServers";

vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/hooks/use-logger", () => ({ useLogger: () => ({}) }));
vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: () => true,
}));
const state = vi.hoisted(() => ({
  servers: {} as Record<string, ServerWithName>,
  ensureServersReady: vi.fn(),
}));
vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => state,
}));
vi.mock("@/state/server-actions-context", () => ({
  useServerActions: () => state,
}));

it("restarts only interrupted project auto-connects after scenario chat", async () => {
  const run: Property = async (draw) => {
    const phase = draw.pick([
      "queued",
      "connecting",
      "promoted",
      "disconnected",
      "settled",
    ]);
    const account = draw.pick(["same", "changed"]);
    resetAutoConnectAttempts();
    const names = ["pending", "finished"];
    let appState = createMockAppStateWithServers(
      names.map((name) => createServer({ name })),
    );
    const projectId = appState.activeProjectId;
    state.servers = appState.servers;
    const ref = { current: state.servers };
    const settled = deferred<void>();
    const checks: string[] = [];
    const actors: string[] = [];
    const holds =
      phase === "queued"
        ? Array.from({ length: 10 }, (_, i) =>
            serverCheckQueue.run(
              { projectId, serverName: "slot-" + i, identity: "hold" },
              () => settled.promise,
            ),
          )
        : [];
    const dispatch = (action: AppAction) => {
      appState = appReducer(appState, action);
      state.servers = appState.servers;
      ref.current = state.servers;
    };
    const previous = { current: new Map<string, boolean>() };
    state.ensureServersReady
      .mockReset()
      .mockImplementation(async (requested: string[]) => {
        if (!requested.includes("pending")) return;
        await serverCheckQueue.run(
          {
            projectId,
            serverName: "pending",
            identity: "connection-operation",
          },
          async (signal) => {
            await getApiAuthorizationHeader(async () => null);
            signal.throwIfAborted();
            checks.push(getHostedProjectId());
            if (checks.length > 1 || phase === "settled") return;
            dispatch({
              type: "RECONNECT_REQUEST",
              name: "pending",
              config: state.servers.pending.config,
            });
            await new Promise<void>((resolve) =>
              signal.addEventListener("abort", () => resolve(), { once: true }),
            );
          },
        );
      });
    const mounted = renderHook(
      ({ chat, user }) => {
        const getAccessToken = async () => {
          actors.push(user);
          return "synthetic";
        };
        useServerConnectionOperations(
          projectId,
          undefined,
          "host",
          previous,
          dispatch,
          ref,
        );
        const actor = {
          getAccessToken,
          isAuthenticated: true,
          hasSession: true,
          sessionUserId: user,
        };
        useApiContext({
          ...actor,
          projectId,
          serverIdsByName: { pending: "p" },
          enabled: !chat,
        });
        useApiContext({
          ...actor,
          projectId: "scenario",
          serverIdsByName: { pending: "s" },
          enabled: chat,
        });
        useAutoConnectProjectServers({
          projectId,
          hostScopeKey: "host",
          serverNames: names,
          catalogLoaded: false,
          suspendAutoConnect: chat,
        });
      },
      { initialProps: { chat: false, user: "first" } },
    );
    try {
      await act(() => Promise.resolve());
      expect(checks).toEqual(phase === "queued" ? [] : [projectId]);
      if (phase === "promoted")
        serverCheckQueue.markManual(projectId, "pending");
      if (phase === "disconnected")
        serverCheckQueue.cancelServer(projectId, "pending");
      mounted.rerender({ chat: true, user: "first" });
      const user = account === "same" ? "first" : "second";
      mounted.rerender({ chat: true, user });
      settled.resolve();
      await act(async () => {
        await Promise.all(holds);
      });
      expect(serverCheckQueue.state(projectId, "pending")).toBeUndefined();
      expect(state.ensureServersReady).toHaveBeenCalledOnce();
      expect(state.servers.pending.connectionStatus).toBe("disconnected");
      mounted.rerender({ chat: false, user });
      await act(() => Promise.resolve());
      const restart = phase === "queued" || phase === "connecting";
      expect(
        state.ensureServersReady.mock.calls.map(([batch]) => batch),
      ).toEqual(
        restart
          ? [["finished", "pending"], ["pending"]]
          : [["finished", "pending"]],
      );
      expect(checks).toEqual(
        phase === "connecting" ? [projectId, projectId] : [projectId],
      );
      expect(actors).toEqual([
        ...(phase === "queued" ? [] : ["first"]),
        ...(restart ? [user] : []),
      ]);
      draw.saw(restart ? "restarted" : "kept");
      draw.saw(account);
    } finally {
      settled.resolve();
      mounted.unmount();
      serverCheckQueue.cancelAll();
      for (const name of names) serverCheckQueue.markManual(projectId, name);
      await Promise.allSettled(holds);
      resetAutoConnectAttempts();
    }
  };
  for (const phase of [1, 0]) {
    const result = await checkProperty(run, { replay: [phase, 0] });
    expect(result.saw.restarted).toBe(1);
  }
  const result = await checkProperty(run, { everyCase: true, maxCases: 10 });
  expect(result.cases).toBe(10);
  expect(result.saw).toEqual({ restarted: 4, kept: 6, same: 5, changed: 5 });
});
