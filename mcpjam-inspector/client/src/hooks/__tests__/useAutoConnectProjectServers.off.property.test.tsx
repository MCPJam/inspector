/**
 * With Auto-connect on, a server the person switches off stays off while they
 * stay on the same client. Drives the real hook. Connecting always succeeds at
 * once here, so only the hook's choices can bring a server back.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { AppStateProvider } from "@/state/app-state-context";
import { initialAppState } from "@/state/app-types";
import { ServerActionsProvider } from "@/state/server-actions-context";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import {
  resetAutoConnectAttempts,
  useAutoConnectProjectServers,
} from "../useAutoConnectProjectServers";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), loading: vi.fn(), success: vi.fn() },
}));

const SERVER = "demo";
type Status = "connected" | "disconnected";
type Actions = ComponentProps<typeof ServerActionsProvider>["actions"];

/** One open page: a server, a client, and the hook deciding what connects. */
async function openPage(status: Status) {
  resetAutoConnectAttempts();
  const page = { status, client: "client A" };
  const connect = () => void (page.status = "connected");
  const actions: Actions = {
    ensureServersReady: async (names) => {
      connect();
      return {
        readyServerNames: names,
        failedServerNames: [],
        missingServerNames: [],
        reauthServerNames: [],
      };
    },
    reconnectServer: async () => connect(),
    ensureHostedServerIdsForNames: async () => [],
    runtimeDisconnectServer: () => {},
    setSelectedServerNames: () => {},
  };
  const view = renderHook(
    () =>
      useAutoConnectProjectServers({
        projectId: "project",
        hostScopeKey: page.client,
        serverNames: [SERVER],
      }),
    {
      wrapper: ({ children }) => (
        <PreferencesStoreProvider themeMode="light" themePreset="default">
          <AppStateProvider
            appState={{
              ...initialAppState,
              servers: {
                [SERVER]: {
                  name: SERVER,
                  config: { url: "https://example.com/mcp" },
                  lastConnectionTime: new Date(0),
                  connectionStatus: page.status,
                  retryCount: 0,
                },
              },
            }}
          >
            <ServerActionsProvider actions={actions}>
              {children}
            </ServerActionsProvider>
          </AppStateProvider>
        </PreferencesStoreProvider>
      ),
    },
  );
  /** Shows the page again until nothing more happens on its own. */
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      view.rerender();
      await act(() => Promise.resolve());
    }
  };
  await settle();
  return { page, settle };
}

const STEPS = 4;

/** Whether a switched-off server comes back while the client stays the same. */
async function staysOff(draw: Draw, start: Status, clients: string[]) {
  const { page, settle } = await openPage(start);
  let off = false;
  for (let step = 0; step < STEPS; step++) {
    const others = clients.filter((client) => client !== page.client);
    const change = draw.pick([
      page.status === "connected" ? "off" : "on",
      ...others,
    ]);
    if (change === "off" || change === "on") {
      off = change === "off";
      page.status = off ? "disconnected" : "connected";
      draw.note(`the person switches the server ${change}`);
    } else {
      // Whether a new client may bring it back isn't decided, so it isn't here.
      off = false;
      page.client = change;
      draw.note(`the person switches to ${change}`);
    }
    await settle();
    if (off) draw.saw("switched off");
    if (off && page.status !== "disconnected")
      return "a server switched off stays off";
  }
  cleanup();
}

const everyOrder = { everyCase: true, maxCases: 100 } as const;

beforeEach(() => localStorage.setItem("mcpjam-auto-connect-servers", "true"));
afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("connects a server by itself when the page opens", async () => {
  expect((await openPage("disconnected")).page.status).toBe("connected");
});

it("keeps a server off that Auto-connect had connected", async () => {
  const report = await checkProperty(
    (draw) => staysOff(draw, "disconnected", ["client A"]),
    everyOrder,
  );
  expect(report.saw["switched off"]).toBeGreaterThan(0);
});

// Expected failures until the fix lands (PP-447). Remove `.fails` with it.
it.fails("keeps a server off that the person had connected", async () => {
  await checkProperty(
    (draw) => staysOff(draw, "connected", ["client A"]),
    everyOrder,
  );
});

it.fails("keeps a server off after an earlier client switch", async () => {
  await checkProperty(
    (draw) => staysOff(draw, "disconnected", ["client A", "client B"]),
    everyOrder,
  );
});
