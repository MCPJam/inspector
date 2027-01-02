import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * Drives the real `main.ts` lifecycle against a real `@hono/node-server` bind
 * on a real port, with Electron and the side-effecting modules stubbed. The
 * desktop app must never start a second server when macOS emits `activate`
 * during launch, and never bootstrap in an instance that lost the
 * single-instance lock.
 */
const h = vi.hoisted(() => ({
  version: "0.0.0-test",
  gotLock: true,
  ready: (): void => undefined,
  windows: [] as object[],
  onCreateHonoApp: (): Promise<void> | void => undefined,
  createHonoApp: vi.fn(),
  startUpdatePolling: vi.fn(),
  dialog: vi.fn(() => 2),
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  userData: "",
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    getVersion: () => h.version,
    getPath: () => h.userData,
    getAppPath: () => h.userData,
    getName: () => "MCPJam Inspector",
    commandLine: { appendSwitch: vi.fn() },
    isDefaultProtocolClient: () => true,
    setAsDefaultProtocolClient: vi.fn(),
    setAppUserModelId: vi.fn(),
    requestSingleInstanceLock: () => h.gotLock,
    whenReady: () => new Promise<void>((resolve) => (h.ready = resolve)),
    quit: vi.fn(),
    relaunch: vi.fn(),
  });
  class BrowserWindow extends EventEmitter {
    static getAllWindows = () => h.windows;
    webContents = Object.assign(new EventEmitter(), {
      openDevTools: vi.fn(),
      send: vi.fn(),
    });
    loadURL = vi.fn();
    constructor() {
      super();
      h.windows.push(this);
    }
  }
  const createMockSession = () => ({
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
  });
  const guestSession = createMockSession();
  const defaultSession = createMockSession();
  return {
    app,
    BrowserWindow,
    dialog: { showMessageBoxSync: h.dialog },
    ipcMain: new EventEmitter(),
    Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
    session: { defaultSession, fromPartition: () => guestSession },
    shell: { openPath: vi.fn(async () => ""), openExternal: vi.fn() },
  };
});
vi.mock("electron-log", () => ({
  default: { ...h.log, transports: { file: {}, console: {} } },
}));
vi.mock("./strict-sentry.js", () => ({
  captureDesktopStartup: vi.fn(),
  initDesktopSentry: vi.fn(),
  reportDesktopStartupFailure: vi.fn(),
}));
// Stubbed so an uncaught exception reaches the test instead of a logger.
vi.mock("./crash-reporting.js", () => ({
  registerMainProcessCrashHandlers: vi.fn(),
}));
vi.mock("./log-console-safety.js", () => ({
  retireConsoleOnStreamError: vi.fn(),
}));
vi.mock("./sentry-installation.js", () => ({
  loadSentryInstallationId: () => "installation:test",
}));
vi.mock("../shared/desktop-sentry-state.js", () => ({
  initializeDesktopSentryIdentity: () => ({ id: "installation:test" }),
}));
vi.mock("./sentry-identity-electron.js", () => ({
  installDesktopSentryIdentity: () => ({ bind: vi.fn() }),
}));
vi.mock("./desktop-diagnostics-electron.js", () => ({
  installDesktopDiagnostics: () => ({ bind: vi.fn() }),
}));
vi.mock("./ipc/update/update-shutdown.js", () => ({
  recordUpdateShutdown: vi.fn(),
}));
vi.mock("./ipc/update/update-listeners.js", () => ({
  installUpdateOnQuit: () => false,
  setTrustedUpdateWindow: vi.fn(),
  setupAutoUpdaterEvents: vi.fn(),
  startUpdatePolling: h.startUpdatePolling,
}));
vi.mock("./ipc/listeners-register.js", () => ({ registerListeners: vi.fn() }));
vi.mock("./ipc/local-harness/local-harness-listeners.js", () => ({
  createSafeStorageKeyStore: vi.fn(),
}));
vi.mock("./ipc/agent-browser/agent-browser-listeners.js", () => ({
  setAgentBrowserRendererOrigin: vi.fn(),
}));
// `server/services/browserd/local/security-policy.js` stays real: mocking it
// hid PLB-272, a static import that froze `server/config.ts` on the wrong port.
vi.mock("../server/services/inspector-runtime", () => ({
  writeInspectorRuntime: () => () => undefined,
}));
vi.mock("../server/utils/harness/local/instance-key.js", () => ({
  setInstanceKeyStore: vi.fn(),
}));
vi.mock("../server/services/session-token.js", () => ({
  getSessionToken: () => "session-token",
}));
vi.mock("../server/app.js", () => ({ createHonoApp: h.createHonoApp }));

let env: NodeJS.ProcessEnv;
const uncaught = vi.fn();

async function freePort(): Promise<number> {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port: free } = probe.address() as net.AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return free;
}

async function launch() {
  await import("./main");
  const { app } = await import("electron");
  h.ready();
  return app;
}

const bootstrapped = () =>
  vi.waitFor(() =>
    expect(h.log.info).toHaveBeenCalledWith("MCPJam Electron app ready"),
  );
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

beforeEach(async () => {
  env = { ...process.env };
  vi.resetModules();
  vi.clearAllMocks();
  process.env.SERVER_PORT = String(await freePort());
  h.userData = fs.mkdtempSync(path.join(os.tmpdir(), "plb336-"));
  h.gotLock = true;
  h.version = "0.0.0-test";
  h.windows.length = 0;
  h.onCreateHonoApp = () => undefined;
  h.createHonoApp.mockImplementation(async () => {
    await h.onCreateHonoApp();
    return {
      app: { fetch: () => new Response("ok") },
      injectWebSocket: vi.fn(),
    };
  });
  process.on("uncaughtException", uncaught);
});

afterEach(async () => {
  process.off("uncaughtException", uncaught);
  // The electron mock outlives `vi.resetModules()`: without this, the last
  // test's `main.ts` would answer this test's events too.
  const { app, ipcMain } = await import("electron");
  app.emit("before-quit", { preventDefault: vi.fn() });
  vi.unstubAllGlobals();
  app.removeAllListeners();
  ipcMain.removeAllListeners();
  for (const key of Object.keys(process.env)) {
    if (!(key in env)) delete process.env[key];
  }
  Object.assign(process.env, env);
  fs.rmSync(h.userData, { recursive: true, force: true });
});

it.each([false, true])(
  "counts a primary attempt before Electron is ready (lock %s)",
  async (lock) => {
    h.gotLock = lock;
    h.version = "3.37.1";
    vi.stubGlobal("__MCPJAM_RELEASE_DESKTOP__", true);
    process.env.DO_NOT_TRACK = "0";
    process.env.MCPJAM_TELEMETRY_DISABLED = "0";
    const post = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(null, { status: 202 }),
    );
    vi.stubGlobal("fetch", post);
    await import("./main");
    const rows = post.mock.calls.flatMap(([, init]) =>
      JSON.parse(String(init.body)),
    );
    expect(rows).toEqual(
      lock
        ? [
            expect.objectContaining({
              operation: "desktop.start.begin",
              outcome: "started",
              durationMs: 0,
            }),
          ]
        : [],
    );
  },
);

it.each([false, true])("exports startup only from a release build (%s)", async official => {
  h.version = "3.37.1";
  const post = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, {status: 202}));
  vi.stubGlobal("__MCPJAM_RELEASE_DESKTOP__", official);
  vi.stubGlobal("fetch", post);
  process.env.DO_NOT_TRACK = "0";
  process.env.MCPJAM_TELEMETRY_DISABLED = "0";
  await launch();
  await bootstrapped();
  const window = h.windows[0];
  if (!window || !("webContents" in window) || !(window.webContents instanceof (await import("node:events")).EventEmitter)) {
    throw new Error("missing renderer");
  }
  window.webContents.emit("did-finish-load");
  await new Promise(resolve => setTimeout(resolve, 350));
  const rows = post.mock.calls.flatMap(([,init]) => JSON.parse(String(init.body)));
  expect(rows.map((row) => row.operation)).toEqual(
    official
      ? [
          "desktop.start.begin",
          "embedded.start",
          "desktop.start",
          "renderer.load",
        ]
      : [],
  );
  expect(JSON.stringify(rows)).not.toContain("session-token");
});

it("starts update polling once at readiness, before the server starts", async () => {
  await import("./main");
  expect(h.startUpdatePolling).not.toHaveBeenCalled();

  h.ready();
  await bootstrapped();

  expect(h.startUpdatePolling).toHaveBeenCalledTimes(1);
  expect(h.startUpdatePolling).toHaveBeenCalledBefore(h.createHonoApp);
});

it("starts one server when macOS emits activate during launch", async () => {
  // Mid-bootstrap: after the server modules loaded, before any window exists.
  h.onCreateHonoApp = async () => {
    h.onCreateHonoApp = () => undefined;
    const { app } = await import("electron");
    app.emit("activate");
  };
  await launch();

  await bootstrapped();
  await settle();
  expect(h.createHonoApp).toHaveBeenCalledTimes(1);
  expect(h.windows).toHaveLength(1);
  const { app } = await import("electron");
  expect(app.relaunch).not.toHaveBeenCalled();
  expect(uncaught).not.toHaveBeenCalled();
});

it("accepts its own page's origin after falling back to the next port", async () => {
  // Another process holds the start port, as when a second Inspector runs on
  // 6274; the app binds the next free port and loads its window from there.
  const taken = Number(process.env.SERVER_PORT);
  // An allowlisted 127.0.0.1 would accept any port and hide the bug.
  delete process.env.MCPJAM_ALLOWED_HOSTS;
  delete process.env.ALLOWED_ORIGINS;
  const blocker = net.createServer().listen(taken, "127.0.0.1");
  await once(blocker, "listening");
  try {
    await launch();
    await bootstrapped();

    const bound = Number(process.env.SERVER_PORT);
    expect(bound).not.toBe(taken);
    const { isAllowedRequestOrigin } =
      await import("../server/middleware/origin-validation.js");
    expect(isAllowedRequestOrigin(`http://127.0.0.1:${bound}`)).toBe(true);
    expect(isAllowedRequestOrigin(`http://127.0.0.1:${taken}`)).toBe(false);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
});

it("does not start a server in an instance that lost the single-instance lock", async () => {
  h.gotLock = false;
  await launch();

  await settle();
  // Written synchronously by the bootstrap's first step, so its absence does
  // not depend on how long the rest of the bootstrap would take.
  expect(fs.existsSync(path.join(h.userData, ".last-launched-version"))).toBe(
    false,
  );
  expect(h.createHonoApp).not.toHaveBeenCalled();
  expect(h.startUpdatePolling).not.toHaveBeenCalled();
  expect(h.windows).toHaveLength(0);
});

it("still reopens the window from the dock after launch", async () => {
  const app = await launch();
  await bootstrapped();
  h.windows.length = 0;
  app.emit("window-all-closed");

  app.emit("activate");

  await vi.waitFor(() => expect(h.windows).toHaveLength(1));
  expect(h.createHonoApp).toHaveBeenCalledTimes(2);
  expect(app.relaunch).not.toHaveBeenCalled();
});
