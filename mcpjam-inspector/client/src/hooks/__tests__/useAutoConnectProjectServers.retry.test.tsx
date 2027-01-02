import { act, renderHook } from "@testing-library/react";
import { checkProperty, type Property } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import { expect, it, vi } from "vitest";
import { invalidateHostedValidations } from "@/lib/hosted-validation-scope";
import { serverCheckQueue } from "@/lib/server-check-queue";
import {
  markQuietClientSwitch,
  resetAutoConnectAttempts,
  useAutoConnectProjectServers,
} from "../useAutoConnectProjectServers";

const state = vi.hoisted(() => ({
  servers: {} as Record<string, { connectionStatus: string }>,
  enabled: true,
  toasts: [] as string[],
  spinners: new Set<string>(),
  reconnectServer: vi.fn(),
  ensureServersReady: vi.fn(async () => {}),
  // Stable, as in the app.
  logger: { error: () => {} },
}));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/hooks/use-logger", () => ({ useLogger: () => state.logger }));
vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: () => state.enabled,
}));
vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => state,
}));
vi.mock("@/state/server-actions-context", () => ({
  useServerActions: () => state,
}));
vi.mock("@/lib/toast", () => {
  type Options = { id?: string };
  const end = (message: string, options?: Options) => {
    state.toasts.push(message);
    if (options?.id) state.spinners.delete(options.id);
  };
  let made = 0;
  const loading = (_message: string, options?: Options) => {
    const id = options?.id ?? `toast-${++made}`;
    state.spinners.add(id);
    return id;
  };
  const dismiss = (id: string) => state.spinners.delete(id);
  return {
    toast: { loading, success: end, error: end, info: end, dismiss },
  };
});

const flush = () =>
  act(async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
  });

const rule: Property = async (draw) => {
  const interrupt = draw.pick(["chat", "account"]);
  const action = draw.pick([
    "none",
    "interrupted again",
    "off",
    "off and on",
    "disconnect",
    "remove",
    "switch",
  ]);
  // Whether the interrupted batch settles before or after the action.
  const settles = draw.pick(["after", "before"]);
  const cancelled = draw.pick(["resolves", "rejects"]);
  const failing = draw.pick([false, true]);
  const quiet = draw.pick([false, true]);
  // These settle the first batch before going on.
  const early =
    action === "interrupted again" ||
    (settles === "before" && interrupt === "chat");

  const projectId = "project";
  const names = ["fast", "slow", ...(failing ? ["bad"] : [])];
  const connected = () => ({ connectionStatus: "connected" });
  resetAutoConnectAttempts();
  state.servers = Object.fromEntries(names.map((n) => [n, connected()]));
  state.enabled = true;
  state.toasts = [];
  state.spinners.clear();
  const props = { host: "a", chat: false, names };
  const calls: string[] = [];
  const handshakes: Record<string, string> = {};
  const drain = deferred();
  let interruptions = action === "interrupted again" ? 2 : 1;
  state.reconnectServer.mockImplementation(async (name: string) => {
    const client = props.host;
    calls.push(name);
    try {
      await serverCheckQueue.run(
        { projectId, serverName: name, identity: "connection-operation" },
        async (signal) => {
          if (name === "bad") throw new Error("refused");
          if (name === "slow" && interruptions > 0) {
            interruptions--;
            await new Promise<void>((resolve) =>
              signal.addEventListener("abort", () => resolve()),
            );
            // Holds the batch open after its owner is gone.
            await drain.promise;
          }
          signal.throwIfAborted();
          handshakes[name] = client;
        },
      );
    } catch (error) {
      // The app's reconnect resolves when cancelled; others reject.
      const aborted = (error as Error).name === "AbortError";
      if (!aborted || cancelled === "rejects") throw error;
    }
  });
  const view = renderHook(() =>
    useAutoConnectProjectServers({
      projectId,
      hostScopeKey: props.host,
      serverNames: props.names,
      suspendAutoConnect: props.chat,
    }),
  );
  const set = async (change: Partial<typeof props> = {}) => {
    Object.assign(props, change);
    view.rerender();
    await flush();
  };
  const server = async (status?: string) => {
    const { slow: _, ...rest } = state.servers;
    state.servers = status
      ? { ...rest, slow: { connectionStatus: status } }
      : rest;
    await set();
  };
  const release = async () => {
    drain.resolve();
    await flush();
  };
  const loseOwner = async () => {
    await act(async () => invalidateHostedValidations());
    await flush();
  };
  try {
    await flush();
    if (quiet) markQuietClientSwitch(projectId, "b");
    await set({ host: "b" });
    if (interrupt === "chat") await set({ chat: true });
    await loseOwner();
    if (early) await release();
    if (action === "interrupted again") {
      await set({ chat: false });
      await loseOwner();
    }
    if (action === "off" || action === "off and on") {
      state.enabled = false;
      await set();
    }
    if (action === "off and on") {
      state.enabled = true;
      await set();
    }
    if (action === "disconnect") {
      await server("disconnected");
      // Reconnected by hand: the old retry no longer applies.
      await server("connected");
    }
    if (action === "remove") {
      await set({ names: names.filter((n) => n !== "slow") });
      await server();
      // A later server of the same name is not the one that was interrupted.
      await set({ names });
      await server("connected");
    }
    if (action === "switch") await set({ host: "c" });
    // A rerender while the batch is unsettled must not start the retry.
    state.servers = { ...state.servers };
    await set();
    await release();
    await set({ chat: false });
    if (action === "off") {
      state.enabled = true;
      await set();
    }

    const dropped = ["off", "off and on", "disconnect", "remove"].includes(
      action,
    );
    // A switch outside chat reconnects every connected server itself.
    const all = action === "switch" && interrupt === "account" && !early;
    const slow = dropped ? 1 : action === "interrupted again" ? 3 : 2;
    const count = (name: string) => calls.filter((c) => c === name).length;
    const last = state.toasts.at(-1);
    const got = [count("slow"), count("fast"), count("bad"), handshakes.slow];
    const want = [
      slow,
      all ? 2 : 1,
      failing ? (all ? 2 : 1) : 0,
      dropped ? undefined : action === "switch" ? "c" : "b",
    ];
    if (String(got) !== String(want)) return `calls ${got}, wanted ${want}`;
    if (state.spinners.size) return "a spinner was left behind";
    if (!quiet && !dropped && !all && last !== "Reconnected 1 server.")
      return `ended on "${last}"`;
    if (state.toasts.slice(0, -1).some((t) => t.startsWith("Reconnected")))
      return "claimed success before the retry";
    const failed = state.toasts.filter((t) => t.startsWith("Failed"));
    if (failing ? failed.length === 0 : failed.length > 0)
      return `failure toasts: ${failed}`;
    if (failed.some((t) => t !== "Failed to reconnect 1 server."))
      return "counted an interruption as a failure";
    if (quiet && action !== "switch" && state.toasts.length > failed.length)
      return "a quiet switch showed a toast";
    draw.saw(dropped ? "left alone" : "retried");
  } finally {
    drain.resolve();
    view.unmount();
    serverCheckQueue.cancelAll();
    await flush();
    resetAutoConnectAttempts();
  }
};

it("rule: only a still-wanted interrupted reconnect runs again", async () => {
  const report = await checkProperty(rule, {
    everyCase: true,
    maxCases: 224,
  });
  expect(report.cases).toBe(224);
  expect(report.saw).toEqual({ "left alone": 128, retried: 96 });
});
