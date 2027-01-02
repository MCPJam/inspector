import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { serverCheckQueue } from "@/lib/server-check-queue";
import { appReducer } from "@/state/app-reducer";
import { createMockAppStateWithServers } from "@/test/mocks/stores";
import type { AppAction, ServerWithName } from "@/state/app-types";
import { createServer } from "@/test/factories";
import { useApiContext } from "../hosted/use-hosted-api-context";
import { useServerConnectionOperations } from "../use-server-connection-operations";
import { resetAutoConnectAttempts, useAutoConnectProjectServers } from "../useAutoConnectProjectServers";

vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/hooks/use-logger", () => ({ useLogger: () => ({ error: () => {} }) }));
vi.mock("@/stores/preferences/preferences-provider", () => ({ usePreferencesStore: () => true }));
const state = vi.hoisted(() => ({
  servers: {} as Record<string, ServerWithName>,
  ensureServersReady: vi.fn(),
  reconnectServer: vi.fn(),
}));
vi.mock("@/state/app-state-context", () => ({ useSharedAppState: () => state }));
vi.mock("@/state/server-actions-context", () => ({ useServerActions: () => state }));

const flush = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
let cleanup = () => {};
afterEach(() => { cleanup(); serverCheckQueue.cancelAll(); resetAutoConnectAttempts(); });

async function scenario(initial: "connected" | "disconnected", phase: "queued" | "connecting", interrupt: "none" | "chat" | "chat+account" | "account") {
  resetAutoConnectAttempts();
  let app = createMockAppStateWithServers([createServer({ name: "srv", connectionStatus: initial })]);
  const projectId = app.activeProjectId;
  state.servers = app.servers;
  const ref = { current: state.servers };
  const previous = { current: new Map<string, boolean>() };
  const dispatch = (action: AppAction) => { app = appReducer(app, action); state.servers = app.servers; ref.current = state.servers; };
  // Identity the server last completed a handshake with.
  const handshakes: string[] = initial === "connected" ? ["host-a"] : [];
  let host = "host-a";
  let blockFirst = true;
  const connect = async (name: string) => {
    previous.current.set(name, state.servers[name].connectionStatus === "connected");
    const as = host;
    await serverCheckQueue.run({ projectId, serverName: name, identity: "connection-operation" }, async (signal) => {
      dispatch({ type: "RECONNECT_REQUEST", name, config: state.servers[name].config });
      if (phase === "connecting" && blockFirst && interrupt !== "none") {
        blockFirst = false;
        await new Promise<void>((r) => signal.addEventListener("abort", () => r(), { once: true }));
      }
      signal.throwIfAborted();
      handshakes.push(as);
      dispatch({ type: "CONNECT_SUCCESS", name, config: state.servers[name].config });
    });
  };
  state.reconnectServer = vi.fn(connect);
  state.ensureServersReady = vi.fn(async (names: string[]) => { for (const n of names) await connect(n).catch(() => {}); });
  const names = ["srv"];
  const tokens = { first: async () => "synthetic", second: async () => "synthetic" };
  const ids = { srv: "p" }, scenarioIds = { srv: "s" };
  const view = renderHook(({ h, chat, user }: { h: string; chat: boolean; user: "first" | "second" }) => {
    useServerConnectionOperations(projectId, undefined, h, previous, dispatch, ref);
    const actor = { getAccessToken: tokens[user], isAuthenticated: true, hasSession: true, sessionUserId: user };
    useApiContext({ ...actor, projectId, serverIdsByName: ids, enabled: !chat });
    useApiContext({ ...actor, projectId: "scenario", serverIdsByName: scenarioIds, enabled: chat });
    useAutoConnectProjectServers({ projectId, hostScopeKey: h, serverNames: names, catalogLoaded: false, suspendAutoConnect: chat });
  }, { initialProps: { h: "host-a", chat: initial === "disconnected", user: "first" as "first" | "second" } });
  let release = () => {};
  cleanup = () => { release(); view.unmount(); };
  await flush();
  if (phase === "queued") {
    serverCheckQueue.setScope(projectId, "host-b");
    const gate = new Promise<void>((r) => { release = r; });
    for (let i = 0; i < 10; i++) void serverCheckQueue.run({ projectId, serverName: "slot" + i, identity: "hold" }, () => gate);
    await flush();
  }
  host = "host-b";
  view.rerender({ h: "host-b", chat: false, user: "first" });
  await flush();
  const before = serverCheckQueue.state(projectId, "srv");
  if (interrupt === "chat" || interrupt === "chat+account") {
    view.rerender({ h: "host-b", chat: true, user: "first" });
    const user = interrupt === "chat" ? "first" : "second";
    view.rerender({ h: "host-b", chat: true, user });
    await flush(); release(); await flush();
    view.rerender({ h: "host-b", chat: false, user });
  } else if (interrupt === "account") {
    view.rerender({ h: "host-b", chat: false, user: "second" });
    await flush(); release(); await flush();
    view.rerender({ h: "host-b", chat: false, user: "second" });
  } else { release(); }
  await flush(); view.rerender({ h: "host-b", chat: false, user: interrupt.includes("account") ? "second" : "first" }); await flush();
  return { before, status: state.servers.srv.connectionStatus, lastHandshake: handshakes.at(-1) };
}

const want = { status: "connected", lastHandshake: "host-b" };
it.each(["queued", "connecting"] as const)("control: uninterrupted switch re-handshakes (%s)", async (phase) => {
  expect(await scenario("connected", phase, "none")).toMatchObject(want);
});
it.each(["queued", "connecting"] as const)("control: interrupted fresh connect resumes (%s)", async (phase) => {
  const r = await scenario("disconnected", phase, "chat");
  expect(r.before).toBe(phase);
  expect(r).toMatchObject(want);
});
it.each((["queued", "connecting"] as const).flatMap((p) => (["chat", "chat+account", "account"] as const).map((i) => [p, i] as const)))(
  "rule: interrupted client-switch reconnect ends on the selected client (%s, %s)", async (phase, interrupt) => {
    const r = await scenario("connected", phase, interrupt);
    expect(r.before).toBe(phase);
    expect(r).toMatchObject(want);
  });
