/// <reference path="./forge.env.d.ts" />
// MUST stay the first import: it sets WS_NO_BUFFER_UTIL, which `ws` reads at
// module-eval time, and the bundled `ws` is otherwise handed an empty stub for
// its optional `bufferutil` dep. See the file for the full story (#4208).
import "./ws-native-fallback.js";
import { writeInspectorRuntime } from "../server/services/inspector-runtime";
import { OAuthCallbackDelivery } from "./oauth-callback-delivery.js";
// Must stay below that guard: it reaches into `server/`, which can pull in
// `ws`. Hoisted above it, `ws` evaluates before WS_NO_BUFFER_UTIL is set --
// the #4208 path `ws-native-fallback.test.ts` pins.
import { setAgentBrowserRendererOrigin } from "./ipc/agent-browser/agent-browser-listeners.js";
import {
  captureDesktopStartup,
  initDesktopSentry,
  reportDesktopStartupFailure,
} from "./strict-sentry.js";
import { createDesktopOperations } from "./desktop-operations.js";
import { recordUpdateShutdown } from "./ipc/update/update-shutdown.js";
import { installDesktopDiagnostics } from "./desktop-diagnostics-electron.js";
import { app, BrowserWindow, shell, Menu, dialog, session, ipcMain, clipboard } from "electron";
import { release } from "node:os";
import { buildHelpMenu } from "./desktop-help-menu.js";
import {
  registerMainProcessCrashHandlers,
} from "./crash-reporting.js";
import { retireConsoleOnStreamError } from "./log-console-safety.js";
import { trustSystemCertificates } from "./system-ca.js";
import { loadSentryInstallationId } from "./sentry-installation.js";
import { initializeDesktopSentryIdentity } from "../shared/desktop-sentry-state.js";
import { installDesktopSentryIdentity } from "./sentry-identity-electron.js";
import { SENTRY_INSTALLATION_ARGUMENT } from "../shared/sentry-identity.js";

const installationIdentity = initializeDesktopSentryIdentity(
  loadSentryInstallationId(app.getPath("userData")),
);

initDesktopSentry({ release: app.getVersion(), packaged: app.isPackaged, root: app.getAppPath() });

declare const __MCPJAM_RELEASE_DESKTOP__: boolean;
const officialBuild = typeof __MCPJAM_RELEASE_DESKTOP__ !== "undefined" && __MCPJAM_RELEASE_DESKTOP__;
const operations = createDesktopOperations(app.isPackaged && officialBuild, app.getVersion(), process.platform,
  row => captureDesktopStartup(row));
const startup = operations.begin("desktop.start");
let initialLaunch = true;

const desktopDiagnostics = installDesktopDiagnostics();
const desktopSentryIdentity = installDesktopSentryIdentity();

import type { BrowserWindowConstructorOptions } from "electron";
import { serve } from "@hono/node-server";
import path from "path";
import fs from "fs";
// IMPORTANT: do NOT statically import "../server/app.js" or anything that
// transitively reads server/config.ts at module-load time. `SERVER_PORT`
// in that config is a top-level const computed from `process.env`, so we
// have to set `process.env.SERVER_PORT` (after probing for a free port)
// BEFORE the server module graph is first evaluated. The dynamic import
// in `startHonoServer()` enforces that ordering.
import {
  describeStartupFailure,
  PORT_RETRY_ARG,
  probeFreePort,
  resolveServerPortAttempts,
  resolveServerStartPort,
  shouldRestartForPortConflict,
  waitForListening,
} from "./server-port-fallback.js";
import { computeInstanceEnv } from "../bin/runtime-profile.mjs";
import log from "electron-log";
import { registerListeners } from "./ipc/listeners-register.js";
import { createSafeStorageKeyStore } from "./ipc/local-harness/local-harness-listeners.js";
import {
  installUpdateOnQuit,
  setTrustedUpdateWindow,
  setupAutoUpdaterEvents,
  startUpdatePolling,
} from "./ipc/update/update-listeners.js";
import {
  buildProtocolOAuthCallbackUrl,
  buildRendererCallbackUrl,
  ELECTRON_HOSTED_AUTH_STATE_KEY,
  isElectronMcpCallbackUrl,
} from "./oauth-callback-routing.js";
import {
  evaluateWindowOpen,
  isSafeExternalUrl,
  lockDownDefaultSession,
  lockDownDenyAllSession,
  OAUTH_POPUP_PARTITION,
  OAuthPopupAuthorizationStore,
  registerOAuthPopupAuthHandler,
} from "./electron-security.js";
// The one string the renderer's `<webview partition>`, this process's
// `will-attach-webview` guard, and the server provider's ownership check all
// have to agree on exactly. Three literals would drift; one constant cannot.
import { WEBMCP_BROWSER_PARTITION } from "../shared/webmcp-inspector-protocol.js";
// Safe to import statically, unlike the server graph below: this module is
// deliberately import-free — reaching it through `electron-context.ts` would
// drag in `utils/logger.ts`, which initialises Sentry and Axiom as a side
// effect of being loaded. See that file's header.
import {
  agentBrowserWindowCount,
  isAgentBrowserWindow,
} from "../server/services/browserd/electron/agent-windows.js";

// Configure logging
log.transports.file.level = "info";
log.transports.console.level = "debug";
// ...and make a dead console survivable. On Windows a packaged build's stdout
// is a pipe; once nothing reads it, every write fails with EPIPE, delivered as
// an `'error'` event on the stream — which, unhandled, is an uncaught exception
// that ends the app (INSPECTOR-ELECTRON-WE, three seconds into launch). Both
// streams: warn and error lines go to stderr.
retireConsoleOnStreamError(
  log.transports.console,
  [process.stdout, process.stderr],
  (error) =>
    // Already retired when this runs, so it reaches the file transport only.
    log.warn(
      "[main] console output disabled: stdout/stderr is no longer readable",
      error,
    ),
);

// Sentry's default integrations capture these; this puts them in the log file
// the user actually attaches to a bug report (and is the only diagnostic when
// reporting is offline or opted out).
registerMainProcessCrashHandlers(log);

// Before the embedded server makes any request: on a network that re-signs
// HTTPS, Node rejects the company root the OS (and so the window) trusts, and a
// first launch never gets past the loading screen. See the file.
trustSystemCertificates(log);

// Wire autoUpdater event handlers BEFORE polling starts, otherwise an early
// `update-available` event could fire before our listener exists.
setupAutoUpdaterEvents();

// Set app user model ID for Windows
if (process.platform === "win32") {
  app.setAppUserModelId("com.mcpjam.inspector");
}

/**
 * Make `document.modelContext` exist in this app's renderers.
 *
 * UNCONDITIONAL, and it has to be: command-line switches are frozen before
 * `whenReady`, so there is no later moment at which a user opening the WebMCP
 * tab could turn this on. The flag lives in the RENDERER — a page cannot
 * register a WebMCP tool in a Chromium where the feature is off — so gating it
 * on anything would mean the embedded surface silently discovers no tools.
 *
 * Inert in our own UI renderer. The switch only makes the page API EXIST; the
 * only code we load there is first-party, and the CDP domain that reads the
 * registry is reachable only through a debugger something deliberately
 * attaches. Nothing here opens the app's own renderer to third-party content.
 *
 * `appendSwitch` REPLACES the value for a key rather than appending to it — a
 * second `appendSwitch("enable-features", …)` anywhere in this file would drop
 * WebMCP on the floor. A future feature must comma-join it into this one call.
 */
app.commandLine.appendSwitch("enable-features", "WebMCP");
// Chromium 150 (Electron 43) also needs the explicit Blink feature override.
app.commandLine.appendSwitch("enable-blink-features", "WebMCP");

// Register custom protocol for OAuth callbacks
if (!app.isDefaultProtocolClient("mcpjam")) {
  app.setAsDefaultProtocolClient("mcpjam");
}

let mainWindow: BrowserWindow | null = null;
let server: any = null;
let serverPort: number = 0;
/** Session token for the local-harness IPC picker; re-read on every server start. */
let localHarnessSessionToken: string | null = null;
let shutdownLocalTerminals: (() => void) | null = null;
let killLocalTerminals: (() => void) | null = null;
/**
 * The agent's own browser, held for teardown for the same reason as the PTYs:
 * it is a real Chromium this process started, and nothing else closes it.
 * Async, unlike the PTY pair — closing the browser context is what makes
 * Chromium release the profile's singleton lock.
 */
let shutdownLocalBrowsers: (() => Promise<void>) | null = null;
let killLocalBrowsers: (() => Promise<void>) | null = null;
/**
 * The browser teardown currently running, if any.
 *
 * Closing Chromium is what makes it write out and RELEASE the profile's
 * singleton lock, and that close is asynchronous. Whoever needs the profile
 * next — a dock re-activation, or the quit itself — has to wait for this
 * rather than racing the dying process for the lock and being told the profile
 * is in use.
 */
let browserTeardown: Promise<void> | null = null;
let quittingAfterBrowserTeardown = false;
/**
 * The activation currently being handled.
 *
 * `activate` now awaits the browser teardown, and two dock clicks can both
 * pass the zero-window check before either has recreated the window — which
 * would build two windows, or race two server starts. They queue instead.
 */
let activating: Promise<void> | null = null;
let shutdownLocalBrowserFrames: (() => void) | null = null;
let killLocalBrowserFrames: (() => void) | null = null;
let shutdownWebMcpFrames: (() => void) | null = null;
let shutdownMrtrStreams: (() => void) | null = null;
let killMrtrStreams: (() => void) | null = null;
let killWebMcpFrames: (() => void) | null = null;
let pendingProtocolUrl: string | null = null;
let appBootstrapped = false;

/**
 * The renderer dev server forge is serving this run, or `null` when there
 * isn't one.
 *
 * Dev mode is derived from this rather than from `NODE_ENV`, which made the
 * blank-window failure depend on the environment instead of on whether a
 * renderer actually exists to load. `MAIN_WINDOW_VITE_DEV_SERVER_URL` is a
 * compile-time define that forge's vite plugin fills in only for
 * `command === 'serve'`, so a non-empty value means "this bundle was built by
 * `electron-forge start` and a renderer dev server is listening" — exactly
 * and only the condition under which loading it can succeed.
 *
 * The `NODE_ENV === "development"` read this replaces was a trap. Vite's
 * `resolveConfig` sets `NODE_ENV=production` in the forge process whenever it
 * isn't already set; the spawned Electron inherits that, so `isDev` came out
 * false during `electron:dev`. `createMainWindow` then loaded the embedded
 * server instead of the renderer, and that server — unpackaged — 307s every
 * UI route to the hardcoded `http://localhost:8080` of
 * `getInspectorFrontendUrl`, where nothing listens. A blank white window, no
 * error in any log. `startHonoServer` does set `NODE_ENV=development` for
 * unpackaged runs, but that assignment runs long after this module-load-time
 * read, so it could never have helped.
 *
 * `typeof` is mandatory, not defensive styling: for a packaging build the
 * define's value is `undefined`, which can leave the identifier free, and a
 * bare reference would throw ReferenceError at module load. See
 * `src/forge.env.d.ts`.
 *
 * Folding `!app.isPackaged` in here keeps the two halves from disagreeing and
 * lets the type carry the invariant, so every use site is a plain
 * `rendererDevServerUrl ?? <production url>`.
 */
const rendererDevServerUrl =
  !app.isPackaged &&
  typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === "string" &&
  MAIN_WINDOW_VITE_DEV_SERVER_URL.length > 0
    ? MAIN_WINDOW_VITE_DEV_SERVER_URL
    : null;
const isDev = rendererDevServerUrl !== null;

function shouldForceElectronOAuthFallback(): boolean {
  return (
    !app.isPackaged &&
    process.env.MCPJAM_FORCE_ELECTRON_OAUTH_FALLBACK === "true"
  );
}

/** Packaged builds bind IPv4 loopback; dev binds `localhost`, often `::1`. */
function serverBindHost(): string {
  return app.isPackaged ? "127.0.0.1" : "localhost";
}

function getServerUrl(): string {
  return `http://127.0.0.1:${serverPort}`;
}

function getRendererBaseUrl(): string {
  return rendererDevServerUrl ?? getServerUrl();
}

function findOAuthCallbackUrl(args: string[]): string | undefined {
  return args.find((arg) => arg.startsWith("mcpjam://oauth/callback"));
}

function isHostedAuthNavigation(url: string): boolean {
  try {
    const urlObj = new URL(url);
    return (
      (urlObj.protocol === "http:" || urlObj.protocol === "https:") &&
      urlObj.pathname.endsWith("/user_management/authorize") &&
      urlObj.searchParams.has("client_id") &&
      urlObj.searchParams.has("redirect_uri") &&
      urlObj.searchParams.get("response_type") === "code"
    );
  } catch {
    return false;
  }
}

function isRendererAppNavigation(url: string): boolean {
  try {
    return new URL(url).origin === new URL(getRendererBaseUrl()).origin;
  } catch {
    return false;
  }
}

function createElectronHostedAuthNavigationUrl(url: string): string {
  try {
    const urlObj = new URL(url);
    const rawState = urlObj.searchParams.get("state");
    let parsedState: unknown = undefined;

    if (rawState) {
      try {
        parsedState = JSON.parse(rawState);
      } catch {
        parsedState = rawState;
      }
    }

    const nextState =
      parsedState &&
      typeof parsedState === "object" &&
      !Array.isArray(parsedState)
        ? {
            ...(parsedState as Record<string, unknown>),
            [ELECTRON_HOSTED_AUTH_STATE_KEY]: true,
          }
        : parsedState === undefined
        ? {
            [ELECTRON_HOSTED_AUTH_STATE_KEY]: true,
          }
        : {
            [ELECTRON_HOSTED_AUTH_STATE_KEY]: true,
            originalState: parsedState,
          };

    urlObj.searchParams.set("state", JSON.stringify(nextState));
    return urlObj.toString();
  } catch {
    return url;
  }
}

function installSafeOAuthCallbackRouting(
  authWindow: BrowserWindow,
  source: string,
): void {
  const routeIfOAuthCallback = (
    event: { preventDefault: () => void },
    url: string,
    isMainFrame?: boolean,
  ) => {
    if (isMainFrame === false) {
      return;
    }

    const protocolCallbackUrl = buildProtocolOAuthCallbackUrl(
      url,
      getRendererBaseUrl(),
    );
    if (!protocolCallbackUrl) {
      return;
    }

    event.preventDefault();
    log.info(`Routing ${source} OAuth callback back to MCPJam Desktop`);
    void handleOAuthCallbackUrl(protocolCallbackUrl).finally(() => {
      if (!authWindow.isDestroyed()) {
        authWindow.close();
      }
    });
  };

  authWindow.webContents.on(
    "will-navigate",
    (event, url, _isInPlace, isMainFrame) => {
      routeIfOAuthCallback(event, url, isMainFrame);
    },
  );

  authWindow.webContents.on(
    "will-redirect",
    (event, url, _isInPlace, isMainFrame) => {
      routeIfOAuthCallback(event, url, isMainFrame);
    },
  );
}

/**
 * Deny every permission the embedded WebMCP surface can ask for.
 *
 * DENY-ALL in v1, deliberately. The guest renders a developer's own page, but
 * "their own page" is not a security boundary — it navigates, it embeds
 * third-party frames, and an inspector that granted the camera because the
 * first page seemed trustworthy would grant it to whatever the page navigated
 * to next. Loosening any single permission (clipboard read is the obvious
 * candidate) is a deliberate follow-up with its own reasoning, not a default.
 *
 * Both handlers, because they answer different questions: `Request` is "the
 * page is asking now", `Check` is "does the page already have it" — a page that
 * only consults `navigator.permissions` would otherwise be told yes by the
 * default handler and go on to use an API it never actually got.
 */
const oauthPopupAuthorizations = new OAuthPopupAuthorizationStore();

function lockDownSessions(): void {
  lockDownDefaultSession(session.defaultSession, {
    getMainWindowContents: () =>
      mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null,
    getRendererBaseUrl: () =>
      serverPort > 0 || rendererDevServerUrl ? getRendererBaseUrl() : null,
  });
  lockDownDenyAllSession(session.fromPartition(WEBMCP_BROWSER_PARTITION));
  lockDownDenyAllSession(session.fromPartition(OAUTH_POPUP_PARTITION));
}

function createSafeOAuthWindow(
  options: BrowserWindowConstructorOptions = {},
  source = "Electron fallback",
  { isolateSession = false }: { isolateSession?: boolean } = {},
): BrowserWindow {
  const { webPreferences: _unsafeWebPreferences, ...safeOptions } = options;
  const authWindow = new BrowserWindow({
    width: 600,
    height: 760,
    ...safeOptions,
    parent: safeOptions.parent ?? mainWindow ?? undefined,
    modal: false,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      ...(isolateSession ? { partition: OAUTH_POPUP_PARTITION } : {}),
    },
  });

  installSafeOAuthCallbackRouting(authWindow, source);

  authWindow.once("ready-to-show", () => {
    authWindow.show();
  });

  return authWindow;
}

function openSafeOAuthWindow(
  url: string,
  parent: BrowserWindow | null,
  source: string,
): void {
  const authWindow = createSafeOAuthWindow(
    {
      parent: parent ?? undefined,
    },
    source,
    { isolateSession: true },
  );

  void authWindow.loadURL(url).catch((error) => {
    log.error(`Failed to load ${source} OAuth fallback window:`, error);
    if (!authWindow.isDestroyed()) {
      authWindow.close();
    }
  });
}

const DEFAULT_SERVER_PORT = 6274;
const SERVER_PORT_FALLBACK_ATTEMPTS = 10;

// Cache the port we successfully probed on first launch so subsequent
// startHonoServer() invocations (macOS dock activation after
// window-all-closed) reuse it. The server/config.ts module is in Node's
// module cache after the first dynamic import, so its SERVER_PORT /
// LOCAL_SERVER_ADDR / CORS_ORIGINS were frozen to the first effective
// port. If we probed again and the result differed, the renderer would
// load from the new port while origin-validation/CORS/ngrok all still
// reference the old one — same fallback-port-not-synced class of bug we
// fixed at first launch.
let cachedProbedPort: number | null = null;

async function startHonoServer(): Promise<number> {
  const start = operations.begin("embedded.start", initialLaunch ? startup : undefined);
  try {
    // Set environment variables to tell the server it's running in Electron
    process.env.ELECTRON_APP = "true";
    process.env.IS_PACKAGED = app.isPackaged ? "true" : "false";
    // In dev mode, use app path (project root), in packaged mode use resourcesPath
    process.env.ELECTRON_RESOURCES_PATH = app.isPackaged
      ? process.resourcesPath
      : app.getAppPath();
    process.env.NODE_ENV = app.isPackaged ? "production" : "development";
    // The server reads its version from here when it loads (/health, User-Agent).
    if (!process.env.MCPJAM_INSPECTOR_VERSION?.trim()) {
      process.env.MCPJAM_INSPECTOR_VERSION = app.getVersion();
    }

    // Bind to 127.0.0.1 when packaged to avoid IPv6-only localhost issues
    const hostname = serverBindHost();

    let port: number;
    if (cachedProbedPort !== null) {
      // Re-use the port from first launch — server/config.ts is already
      // module-cached against this value; probing again would risk
      // picking a different free port and silently desyncing CORS,
      // origin validation, and LOCAL_SERVER_ADDR from the bound port.
      port = cachedProbedPort;
      log.info(`Reusing previously-probed port ${port} for server restart`);
    } else {
      // Probe for a free port BEFORE loading server modules. server/config.ts
      // reads SERVER_PORT from process.env once, at module-init time, and that
      // value flows into LOCAL_SERVER_ADDR, CORS_ORIGINS, and the
      // origin-validation allowlist. If we bound the server before setting
      // this, the renderer (loading from the fallback port) would 403 on its
      // own API calls and ngrok would target the wrong local address.
      // Start from SERVER_PORT when the launcher set it: `electron:dev` picks
      // the free port the renderer's proxy already points at, so main and
      // renderer agree on which server this window talks to. When it pinned
      // the renderer to that port, main may not fall forward: the window
      // would keep calling whoever owns SERVER_PORT.
      port = await probeFreePort(
        hostname,
        resolveServerStartPort(process.env, DEFAULT_SERVER_PORT),
        resolveServerPortAttempts(process.env, SERVER_PORT_FALLBACK_ATTEMPTS),
        {
          onAttemptFailed: (failedPort, err) => {
            log.warn(
              `Port ${failedPort} unavailable (${
                err.code ?? err.message
              }); trying next port`,
            );
          },
        },
      );
      process.env.SERVER_PORT = String(port);
      cachedProbedPort = port;
    }

    // This instance's own addresses, the same way `bin/start.js` and
    // `dev:worktree` set them. The browser port names the session namespace
    // (`server/utils/local-session-namespace.ts`), so two desktop apps, or a
    // desktop app next to `npm run dev`, never share a WorkOS or guest cookie;
    // the public callback origins (CLI login, Slack/Discord linking) follow it.
    // In development the window loads from forge's renderer dev server, so
    // that is the browser port; packaged, the embedded server serves the app.
    const browserPort =
      (rendererDevServerUrl
        ? Number(new URL(rendererDevServerUrl).port)
        : undefined) || port;
    const instanceEnv = computeInstanceEnv({
      ports: { server: port },
      browserPort,
      host: hostname,
      profile: process.env,
    });
    for (const key of [
      "MCPJAM_BROWSER_PORT",
      "CLI_AUTH_PUBLIC_ORIGIN",
      "SLACK_LINK_PUBLIC_ORIGIN",
      "DISCORD_LINK_PUBLIC_ORIGIN",
    ] as const) {
      process.env[key] = instanceEnv[key];
    }

    // Where the local-harness runtime pack installs. A packaged app keeps its
    // runtime with the rest of its own state rather than in `~/.mcpjam`, which
    // is where the npx server falls back to. Set BEFORE the server module
    // loads, for the same reason SERVER_PORT is.
    process.env.MCPJAM_RUNTIME_ROOT = path.join(
      app.getPath("userData"),
      "local-harness",
      "runtime",
    );

    // Dynamic import so server/config.ts evaluates with the env var we just
    // set, not the build-time default. After the first call the module is in
    // Node's cache; subsequent calls just return the cached exports, which
    // is exactly what we want now that we're reusing the same port.
    const { createHonoApp } = await import("../server/app.js");
    const { registerBrowserController } =
      await import("../server/services/browserd/local/security-policy.js");

    // Seal the local-harness instance key with the OS keychain. Injected
    // rather than imported by the server, which has to stay loadable under
    // `npx` where there is no Electron and no keychain at all.
    try {
      const { setInstanceKeyStore } = await import(
        "../server/utils/harness/local/instance-key.js"
      );
      setInstanceKeyStore(createSafeStorageKeyStore());
    } catch (err) {
      log.warn(
        "Local harness instance key will fall back to an owner-only file",
        err,
      );
    }
    const {
      app: honoApp,
      injectWebSocket,
      shutdownLocalMrtrStreams,
      killLocalMrtrStreams,
      shutdownLocalComputerTerminals,
      killLocalComputerTerminals,
      shutdownWebMcpFrameSockets,
      killWebMcpFrameSockets,
      shutdownLocalBrowserSessions,
      killLocalBrowserSessions,
      shutdownLocalBrowserFrameSockets,
      killLocalBrowserFrameSockets,
    } = await createHonoApp();
    // The session token the local-harness picker presents when it registers a
    // workspace grant through the server's own route. Read here, after the
    // server module has generated it, and re-read on every restart.
    try {
      const { getSessionToken } = await import(
        "../server/services/session-token.js"
      );
      localHarnessSessionToken = getSessionToken();
    } catch {
      localHarnessSessionToken = null;
    }

    // Held for teardown: killing live local PTYs is the ONLY thing that stops
    // them — `server.close()` does not tear down established sockets. The
    // latching variant is for a real quit; the plain kill is for
    // `window-all-closed`, after which macOS may restart this same server.
    shutdownLocalTerminals = shutdownLocalComputerTerminals;
    killLocalTerminals = killLocalComputerTerminals;
    // The WebMCP frame sockets are the same story: established WebSockets that
    // `server.close()` leaves attached, with a latching variant for a real quit
    // and a non-latching one for `window-all-closed`.
    shutdownMrtrStreams = shutdownLocalMrtrStreams;
    killMrtrStreams = killLocalMrtrStreams;
    shutdownWebMcpFrames = shutdownWebMcpFrameSockets;
    killWebMcpFrames = killWebMcpFrameSockets;
    // The agent's browser is a real Chromium this process started. Quitting the
    // app without closing it leaves an orphan holding the profile lock, which
    // the next launch then has to refuse.
    shutdownLocalBrowsers = shutdownLocalBrowserSessions;
    killLocalBrowsers = killLocalBrowserSessions;
    // The viewport sockets are established WebSockets that `server.close()`
    // leaves attached, with the same latching/non-latching split.
    shutdownLocalBrowserFrames = shutdownLocalBrowserFrameSockets;
    killLocalBrowserFrames = killLocalBrowserFrameSockets;

    server = serve(
      {
        fetch: honoApp.fetch,
        port,
        hostname,
      },
      (info) => {
        const cleanup = writeInspectorRuntime(info.port, {
          hosted: process.env.VITE_MCPJAM_HOSTED_MODE === "true",
          warn: (message) => log.warn(message),
        });
        server?.once("close", cleanup);
      },
    );
    try {
      // Without this, a port taken after the probe (see `probeFreePort`)
      // surfaces as an uncaught EADDRINUSE that kills the app instead of
      // reaching the startup failure dialog.
      await waitForListening(server);
    } catch (error) {
      server = null;
      throw error;
    }
    registerBrowserController(`http://127.0.0.1:${port}`);
    // Attach the computer terminal WebSocket upgrade handler (mirror of
    // server/index.ts). Without this the Computer tab's Shell can't upgrade.
    injectWebSocket(server);

    if (port !== DEFAULT_SERVER_PORT) {
      log.warn(
        `🚀 MCPJam Server started on fallback port ${port} (default ${DEFAULT_SERVER_PORT} was unavailable)`,
      );
    } else {
      log.info(`🚀 MCPJam Server started on port ${port}`);
    }
    start.end("ok");
    return port;
  } catch (error) {
    start.end("failed");
    log.error("Failed to start Hono server:", error);
    throw error;
  }
}

function createMainWindow(serverUrl: string): BrowserWindow {
  const window = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    icon: path.join(__dirname, "../assets/icon.png"), // You can add an icon later
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // Vite plugin outputs main.js and preload.js into the same directory (.vite/build)
      preload: path.join(__dirname, "preload.js"),
      // Lets the WebMCP tab mount a real Chromium surface for the page it is
      // inspecting. Opt-in per window, and this is the only window that gets
      // it; `will-attach-webview` below is what makes that permission narrow —
      // only a guest on our own partition, with no preload and no node access,
      // is allowed to attach at all.

      // Read from `process.argv` by the sandboxed preload, which cannot see
      // `process.env` or call into the main process synchronously. The renderer
      // needs to know it is PACKAGED, not merely in Electron: `isElectron` is
      // true in dev too, and the two differ on whether a Playwright browser can
      // be launched at all (forge packages `.vite` only, so `import("playwright")`
      // always rejects in the shipped app).
      additionalArguments: [
        ...(app.isPackaged ? ["--mcpjam-packaged"] : []),
        `${SENTRY_INSTALLATION_ARGUMENT}${installationIdentity.id}`,
      ],
    },
    show: false, // Don't show until ready
  });

  const load = operations.begin(
    "renderer.load",
    initialLaunch ? startup : undefined,
  );
  desktopDiagnostics.bind(
    window,
    rendererDevServerUrl ?? serverUrl,
    initialLaunch ? operations.firstRenderer(load) : undefined,
  );
  desktopSentryIdentity.bind(window, rendererDevServerUrl ?? serverUrl);

  // Load the app
  setAgentBrowserRendererOrigin(rendererDevServerUrl ?? serverUrl);
  window.on("closed", () => {
    mcpCallbackDelivery.setReady(false);
    oauthPopupAuthorizations.clear();
  });
  const accessUrl = new URL(rendererDevServerUrl ?? serverUrl);
  if (localHarnessSessionToken)
    accessUrl.hash = new URLSearchParams({
      token: localHarnessSessionToken,
    }).toString();
  window.webContents.once("did-finish-load", () => load.end("ok"));
  window.webContents.on("did-fail-load", (_event, code, _description, _url, mainFrame) => {
    if (mainFrame) load.end(code === -3 ? "cancelled" : "failed");
  });
  window.once("closed", () => load.end("cancelled"));
  window.loadURL(accessUrl.href);

  if (isDev) {
    window.webContents.openDevTools();
  }

  const maybeOpenExternalNavigation = (
    event: { preventDefault: () => void },
    url: string,
    isMainFrame: boolean,
  ) => {
    if (!isMainFrame) {
      return;
    }

    if (isHostedAuthNavigation(url)) {
      log.info("Opening hosted auth in system browser");
      event.preventDefault();
      const hostedAuthUrl = createElectronHostedAuthNavigationUrl(url);
      const openExternalPromise = shouldForceElectronOAuthFallback()
        ? Promise.reject(
            new Error("Forced open-external failure for OAuth fallback test"),
          )
        : shell.openExternal(hostedAuthUrl);

      void openExternalPromise.catch((error) => {
        log.warn(
          "Failed to open hosted auth in system browser; continuing in a safe Electron auth window:",
          error,
        );
        openSafeOAuthWindow(hostedAuthUrl, window, "hosted auth");
      });
      return;
    }

    if (isRendererAppNavigation(url)) {
      return;
    }

    if (!isSafeExternalUrl(url)) {
      log.warn("Blocking unsafe navigation from main window");
      event.preventDefault();
      return;
    }

    log.info("Opening external navigation in system browser");
    event.preventDefault();
    const openExternalPromise = shouldForceElectronOAuthFallback()
      ? Promise.reject(
          new Error("Forced open-external failure for OAuth fallback test"),
        )
      : shell.openExternal(url);

    void openExternalPromise.catch((error) => {
      log.warn(
        "Failed to open external navigation in system browser; continuing in a safe Electron window:",
        error,
      );
      openSafeOAuthWindow(url, window, "external navigation");
    });
  };

  window.webContents.on(
    "will-navigate",
    (event, url, _isInPlace, isMainFrame) => {
      maybeOpenExternalNavigation(event, url, isMainFrame);
    },
  );

  window.webContents.on(
    "will-redirect",
    (event, url, _isInPlace, isMainFrame) => {
      maybeOpenExternalNavigation(event, url, isMainFrame);
    },
  );

  // Show window when ready
  window.once("ready-to-show", () => {
    window.show();

    if (isDev) {
      window.webContents.openDevTools();
    }
  });

  // Handle window closed
  window.on("closed", () => {
    mainWindow = null;
    // The agent's hidden windows are windows too, so leaving them open means
    // `window-all-closed` NEVER FIRES: on Windows and Linux the app would never
    // quit, and on macOS the server would never be torn down.
    //
    // Which makes this call the thing that unblocks that event, not a tidy-up
    // it will do anyway — do not read it as redundant and remove it. The pane
    // watching these windows has gone with the UI regardless.
    if (agentBrowserWindowCount() > 0) {
      browserTeardown = (killLocalBrowsers?.() ?? Promise.resolve()).catch(
        () => {},
      );
    }
  });

  return window;
}

const mcpCallbackDelivery = new OAuthCallbackDelivery((url) => {
  mainWindow?.webContents.send("oauth-callback", url);
  log.info("MCP OAuth callback delivered", {
    deliveryMode: "ipc",
    appVersion: app.getVersion(),
  });
});
ipcMain.on("oauth:listener-ready", (event, ready: unknown) => {
  if (
    !mainWindow ||
    event.sender !== mainWindow.webContents ||
    event.senderFrame !== mainWindow.webContents.mainFrame
  )
    return;
  mcpCallbackDelivery.setReady(ready === true);
});
async function handleOAuthCallbackUrl(url: string): Promise<void> {
  if (!url.startsWith("mcpjam://oauth/callback")) {
    return;
  }

  if (!appBootstrapped) {
    pendingProtocolUrl = url;
    return;
  }

  try {
    log.info("OAuth callback received");

    const parsed = new URL(url);
    const callbackFlow = parsed.searchParams.get("flow");
    const isMcpCallback = isElectronMcpCallbackUrl(parsed);
    const hadMainWindow = Boolean(mainWindow);

    if (serverPort === 0) {
      serverPort = await startHonoServer();
    }

    const baseUrl = getRendererBaseUrl();
    if (isMcpCallback && callbackFlow !== "debug") {
      if (!mainWindow) {
        mainWindow = createMainWindow(baseUrl);
        setTrustedUpdateWindow(mainWindow);
      }
      mcpCallbackDelivery.enqueue(url);
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      return;
    }
    const rendererCallbackUrl = buildRendererCallbackUrl(parsed, baseUrl);

    if (!mainWindow) {
      if (rendererCallbackUrl) {
        mainWindow = createMainWindow(baseUrl);
        setTrustedUpdateWindow(mainWindow);
        mainWindow.loadURL(rendererCallbackUrl.toString());
      } else {
        const debugCallbackUrl = new URL("/oauth/callback/debug", baseUrl);
        for (const [key, value] of parsed.searchParams.entries()) {
          if (key === "flow") continue;
          debugCallbackUrl.searchParams.append(key, value);
        }
        mainWindow = createMainWindow(baseUrl);
        setTrustedUpdateWindow(mainWindow);
        mainWindow.loadURL(debugCallbackUrl.toString());
      }
    } else if (rendererCallbackUrl) {
      mainWindow.loadURL(rendererCallbackUrl.toString());
    }

    if (mainWindow?.webContents && callbackFlow === "debug" && hadMainWindow) {
      mainWindow.webContents.send("oauth-callback", url);
    } else if (
      mainWindow?.webContents &&
      !isMcpCallback &&
      callbackFlow !== "debug"
    ) {
      mainWindow.webContents.send("oauth-callback", url);
    }

    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  } catch {
    log.error("Failed processing OAuth callback", {
      failureStage: "delivery", deliveryMode: "ipc", appVersion: app.getVersion(),
    });
  }
}

function createAppMenu(): void {
  const isMac = process.platform === "darwin";

  const template: any[] = [
    ...(isMac
      ? [
          {
            label: app.getName(),
            submenu: [
              { role: "about" },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideothers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [isMac ? { role: "close" } : { role: "quit" }],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        ...(isMac
          ? [
              { role: "pasteAndMatchStyle" },
              { role: "delete" },
              { role: "selectAll" },
              { type: "separator" },
              {
                label: "Speech",
                submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }],
              },
            ]
          : [{ role: "delete" }, { type: "separator" }, { role: "selectAll" }]),
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "close" },
        ...(isMac
          ? [
              { type: "separator" },
              { role: "front" },
              { type: "separator" },
              { role: "window" },
            ]
          : []),
      ],
    },
    buildHelpMenu({
      snapshot: desktopDiagnostics.snapshot,
      // Probe the host the server is bound to, not getServerUrl's 127.0.0.1.
      serverUrl: () =>
        serverPort > 0 ? `http://${serverBindHost()}:${serverPort}` : null,
      appVersion: () => app.getVersion(),
      electronVersion: process.versions.electron,
      os: `${process.platform}-${release()}`,
      writeClipboard: (text) => clipboard.writeText(text),
      confirm: (message) =>
        void dialog.showMessageBox({ type: "info", message }),
    }),
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function pruneStaleCachesOnVersionChange(): void {
  // Dev launches change app version constantly with HMR/refresh; skip there.
  if (!app.isPackaged) return;

  const userData = app.getPath("userData");
  const versionFile = path.join(userData, ".last-launched-version");
  const currentVersion = app.getVersion();

  let previousVersion: string | null = null;
  try {
    previousVersion = fs.readFileSync(versionFile, "utf8").trim();
  } catch {
    previousVersion = null;
  }

  if (previousVersion === currentVersion) {
    return;
  }

  log.info(
    `App version changed (${
      previousVersion ?? "<none>"
    } → ${currentVersion}); pruning stale GPU/HTTP caches`,
  );

  for (const sub of ["Cache", "Code Cache", "GPUCache"]) {
    try {
      fs.rmSync(path.join(userData, sub), { recursive: true, force: true });
    } catch (err) {
      log.warn(`Failed to prune ${sub} during version-change cleanup:`, err);
    }
  }

  try {
    fs.writeFileSync(versionFile, currentVersion);
  } catch (err) {
    log.warn("Failed to persist .last-launched-version marker:", err);
  }
}

function summarizeInitError(error: unknown): {
  message: string;
  detail: string;
} {
  const err =
    error instanceof Error
      ? error
      : new Error(String(error ?? "Unknown error"));

  const failure = describeStartupFailure(error);
  const isServerStartFailure = /bind server|EADDRINUSE|Hono/i.test(err.message);
  const message =
    failure.code === "port_taken"
      ? `Another app is using ${
          failure.port === undefined ? "MCPJam's port" : `port ${failure.port}`
        }.`
      : isServerStartFailure
        ? "Couldn't start the internal server."
        : "Initialization failed.";

  const logsPath = (() => {
    try {
      return app.getPath("logs");
    } catch {
      return "(logs path unavailable)";
    }
  })();

  const advice =
    failure.code === "port_taken"
      ? "Quit and reopen MCPJam to pick a free port."
      : err.message;
  const detail = `${advice}\n\nLogs: ${logsPath}`;
  return { message, detail };
}

function showStartupFailureDialog(error: unknown): void {
  const { message, detail } = summarizeInitError(error);

  const choice = dialog.showMessageBoxSync({
    type: "error",
    title: "MCPJam Inspector failed to start",
    message,
    detail,
    buttons: ["Reset app data and quit", "Open logs folder", "Quit"],
    defaultId: 2,
    cancelId: 2,
    noLink: true,
  });

  if (choice === 0) {
    const userData = app.getPath("userData");
    for (const sub of ["Cache", "Code Cache", "GPUCache", "Local Storage"]) {
      try {
        fs.rmSync(path.join(userData, sub), { recursive: true, force: true });
        log.info(`Removed ${sub} during recovery reset`);
      } catch (rmErr) {
        log.warn(`Failed to remove ${sub} during recovery reset:`, rmErr);
      }
    }
    // Also clear the version marker so the next launch always re-runs
    // pruneStaleCachesOnVersionChange(). Otherwise a partial reset (some
    // rmSync above failed and threw) plus an unchanged version string
    // means the version-based prune is skipped — the next launch sees
    // exactly the broken state that brought us here.
    try {
      fs.rmSync(path.join(userData, ".last-launched-version"), { force: true });
    } catch (rmErr) {
      log.warn(
        "Failed to remove .last-launched-version during recovery reset:",
        rmErr,
      );
    }
    app.relaunch();
    app.quit();
    return;
  }

  if (choice === 1) {
    // Don't fire-and-forget: shutdown can finish before Finder/Explorer
    // gets the openPath message, making the recovery action appear to do
    // nothing. Chain the quit so it runs only after openPath settles.
    // Electron's shell.openPath resolves with an empty string on success
    // and a non-empty error message on logical failure — `.catch()` only
    // catches sync/promise throws, so check the resolved value too.
    shell
      .openPath(app.getPath("logs"))
      .then((result) => {
        if (result) {
          log.warn(
            `shell.openPath reported error opening logs folder: ${result}`,
          );
        }
      })
      .catch((openErr) => log.warn("Failed to open logs folder:", openErr))
      .finally(() => app.quit());
    return;
  }

  app.quit();
}

/**
 * The one place a failed start ends up: restart once for a lost port race,
 * otherwise the startup dialog.
 *
 * The restart is how the app "switches" ports: this process cannot rebind,
 * because server config froze to the first port at module load, but a fresh
 * one probes again and lands on a free port. It mirrors the dialog's Reset
 * (`relaunch` + `quit`, so normal quit cleanup runs) and keeps the original
 * arguments, so a Windows `mcpjam://` launch URL survives it.
 *
 * `alreadyRetried` is the loop guard. When the restarted copy fails too, the
 * user gets the dialog and #mcpjam-alerts gets paged.
 */
async function handleServerStartFailure(
  error: unknown,
  { alreadyRetried }: { alreadyRetried: boolean },
): Promise<void> {
  if (
    shouldRestartForPortConflict(error, { alreadyRetried, env: process.env })
  ) {
    log.warn(
      "Server port was taken after the free-port check; restarting once to pick a free port",
    );
    app.relaunch({
      args: [
        ...process.argv.slice(1).filter((arg) => arg !== PORT_RETRY_ARG),
        PORT_RETRY_ARG,
      ],
    });
    app.quit();
    return;
  }
  if (alreadyRetried) {
    try {
      await reportDesktopStartupFailure(describeStartupFailure(error));
    } catch (reportErr) {
      log.warn("Failed to report startup failure to Sentry:", reportErr);
    }
  }
  try {
    showStartupFailureDialog(error);
  } catch (dialogErr) {
    log.error(
      "Failed to show startup failure dialog; quitting silently:",
      dialogErr,
    );
    app.quit();
  }
}

// App event handlers
app.whenReady().then(async () => {
  if (!gotTheLock) return; // A quitting second instance still gets `ready`.
  // Loaded only in smoke mode: it imports server modules, and server/config.ts
  // must not load before startHonoServer picks the port (see there).
  if (process.env.MCPJAM_PACKAGED_SMOKE) {
    const { runPackagedSmokeIfRequested } = await import("./packaged-smoke.js");
    if (await runPackagedSmokeIfRequested()) return;
  }
  try {
    operations.observe();
    // The first check skips when Electron isn't ready, leaving only the ten-minute timer.
    startUpdatePolling();

    // Best-effort cleanup of GPU/HTTP caches when the app version changes.
    // Stale caches from a previous build can crash the renderer/GPU process
    // on launch after an auto-update.
    try {
      pruneStaleCachesOnVersionChange();
    } catch (err) {
      log.warn("pruneStaleCachesOnVersionChange threw; continuing:", err);
    }

    // Lock down default, WebMCP, and OAuth sessions before any window or guest exists.
    lockDownSessions();

    // Start the embedded Hono server
    serverPort = await startHonoServer();
    const serverUrl = getServerUrl();

    // Create the main window
    createAppMenu();
    mainWindow = createMainWindow(serverUrl);

    // Register IPC listeners. The local-harness accessors are read at CALL
    // time, not captured: both the bound port and the session token change
    // across a server restart.
    registerListeners(mainWindow, () => mainWindow, {
      getServerOrigin: () => (serverPort === null ? null : getServerUrl()),
      getSessionToken: () => localHarnessSessionToken,
    });

    appBootstrapped = true;

    if (pendingProtocolUrl) {
      const protocolUrl = pendingProtocolUrl;
      pendingProtocolUrl = null;
      await handleOAuthCallbackUrl(protocolUrl);
    }

    if (process.platform !== "darwin") {
      const protocolUrl = findOAuthCallbackUrl(process.argv);
      if (protocolUrl) {
        await handleOAuthCallbackUrl(protocolUrl);
      }
    }

    startup.end("ok");
    initialLaunch = false;
    log.info("MCPJam Electron app ready");
  } catch (error) {
    startup.end("failed");
    initialLaunch = false;
    void operations.flush();
    log.error("Failed to initialize app:", error);
    await handleServerStartFailure(error, {
      alreadyRetried: process.argv.includes(PORT_RETRY_ARG),
    });
  }
});

app.on("window-all-closed", () => {
  // Close the server when all windows are closed. On macOS the app stays alive
  // here, so this is NOT a quit — the server restarts on dock activation. Kill
  // live PTYs (a destroyed renderer's socket usually closes and the WS teardown
  // does it anyway; this makes it unconditional) but do NOT latch shutdown, or
  // every terminal handshake after reopening would be refused.
  killLocalTerminals?.();
  // Same non-latching kill for the agent's browser: on macOS this is not a
  // quit, and latching would refuse every browser the user opened after
  // reopening the window from the dock. Kept rather than dropped, because
  // `activate` may need to wait for it.
  browserTeardown = (killLocalBrowsers?.() ?? Promise.resolve()).catch(
    () => {},
  );
  killLocalBrowserFrames?.();
  // Same non-latching kill: latching here would 4503 every frame handshake
  // after the user reopened the window from the dock.
  killWebMcpFrames?.();
  killMrtrStreams?.();
  if (server) {
    server.close?.();
    serverPort = 0;
  }

  // On macOS, keep the app running even when all windows are closed
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  // Serialized: the body awaits a teardown, and a second click arriving inside
  // that await would otherwise pass the same zero-window check.
  // The tail catch is what keeps this queue usable: a `handleActivate` that
  // throws would otherwise leave `activating` REJECTED — an unhandled
  // rejection now, and a link the next dock click has to swallow before it can
  // do anything. Logged and absorbed here, so the chain always resolves and
  // the next click starts from a clean one.
  activating = (activating ?? Promise.resolve())
    .then(() => handleActivate())
    .catch((error) => {
      log.error("Failed to handle dock activation:", error);
    });
});

/**
 * Windows a PERSON has, ignoring the agent's hidden ones.
 *
 * The agent browser opens real `BrowserWindow`s — hidden, but windows all the
 * same — so `getAllWindows()` counts them. An open agent tab therefore made the
 * dock click below find a non-zero count and rebuild nothing: the app was
 * running, in the tray, with no way to get its UI back.
 */
function visibleWindows(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter(
    (window) => !isAgentBrowserWindow(window),
  );
}

async function handleActivate(): Promise<void> {
  if (!appBootstrapped) return; // Launch emits it too; bootstrap opens that window.
  // On macOS, re-create window when the dock icon is clicked
  if (visibleWindows().length === 0) {
    // A quick reopen can arrive while the browser closed by
    // `window-all-closed` is still shutting down. Starting the server (and
    // with it the next browser) now would hit the profile lock the dying
    // Chromium has not released yet.
    if (browserTeardown) {
      await browserTeardown;
      browserTeardown = null;
    }
    // Re-asked after the await: the teardown is long enough for a window to
    // have appeared, and building a second one is worse than doing nothing.
    if (visibleWindows().length > 0) return;
    if (serverPort > 0) {
      mainWindow = createMainWindow(getServerUrl());
      setTrustedUpdateWindow(mainWindow);
    } else {
      // Restart server if needed
      try {
        serverPort = await startHonoServer();
        mainWindow = createMainWindow(getServerUrl());
        setTrustedUpdateWindow(mainWindow);
      } catch (error) {
        log.error("Failed to restart server:", error);
        // No server means no window, and every retry here reuses the same
        // cached port: restart the app instead, or show the dialog. Never
        // `alreadyRetried`: this process may have been started by a restart
        // hours ago, and the restart this triggers is the guarded launch.
        await handleServerStartFailure(error, { alreadyRetried: false });
      }
    }
  }
}

// Handle OAuth callback URLs
app.on("open-url", (event, url) => {
  event.preventDefault();
  void handleOAuthCallbackUrl(url);
});

registerOAuthPopupAuthHandler(ipcMain, oauthPopupAuthorizations, {
  getMainWindowContents: () =>
    mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null,
  getRendererBaseUrl: () =>
    serverPort > 0 || rendererDevServerUrl ? getRendererBaseUrl() : null,
  onRejected: () =>
    log.warn("Refusing OAuth popup authorization from untrusted frame"),
});

// Security: Prevent new window creation, allowing only main-frame-authorized OAuth popups
app.on("web-contents-created", (_, contents) => {
  contents.setWindowOpenHandler(({ url, frameName }) => {
    try {
      const decision = evaluateWindowOpen({
        contentsId: contents.id,
        mainWindowContentsId:
          mainWindow && !mainWindow.isDestroyed()
            ? mainWindow.webContents.id
            : null,
        url,
        frameName,
        consumeOAuthGrant: (name, targetUrl) =>
          oauthPopupAuthorizations.consume(name, targetUrl),
      });

      if (decision.kind === "allow-oauth-popup") {
        return {
          action: "allow",
          createWindow: (options) => {
            const popup = createSafeOAuthWindow(
              {
                ...options,
                parent: mainWindow || undefined,
              },
              "OAuth popup",
            );

            return popup.webContents;
          },
        };
      }

      if (decision.kind === "open-external") {
        void shell.openExternal(decision.url);
      } else {
        log.warn(`Refusing window.open (${decision.reason})`);
      }
      return { action: "deny" };
    } catch (error) {
      // Invalid URLs are denied to avoid passing unsafe schemes to the shell.
      log.error("Failed handling window.open URL:", error);
      return { action: "deny" };
    }
  });
});

app.on("web-contents-created", (_event, contents) => {
  contents.on("will-prevent-unload", () =>
    recordUpdateShutdown("window_close_blocked"),
  );
});
app.on("will-quit", () => recordUpdateShutdown("will_quit"));

// Handle app shutdown
app.on("before-quit", (event) => {
  recordUpdateShutdown("before_quit");
  // Safety net: if a new build has been downloaded but the user never clicked the
  // button, install it during quit so the next launch is on the new version.
  // quitAndInstall() re-fires before-quit; the helper guards with isQuittingForUpdate
  // so the second pass falls through and we still close the server.
  if (installUpdateOnQuit()) {
    event.preventDefault();
    return;
  }
  const cleanup = operations.begin("desktop.shutdown");
  recordUpdateShutdown("local_cleanup_started");
  shutdownLocalTerminals?.();
  shutdownWebMcpFrames?.();
  shutdownMrtrStreams?.();
  shutdownLocalBrowserFrames?.();
  if (server) {
    server.close?.();
  }
  recordUpdateShutdown("local_cleanup_finished");
  // Synchronous local cleanup only. Never hold an update or quit for network I/O.
  if (!quittingAfterBrowserTeardown && gotTheLock) {
    cleanup.end("ok");
    void operations.flush();
  }
  // The one asynchronous step in quitting. Electron will exit as soon as this
  // handler returns, so a fire-and-forget teardown loses the race with the
  // process: Chromium never releases the profile's singleton lock, and the
  // NEXT launch refuses the profile as in use. Hold the quit for exactly one
  // teardown — the re-fired `before-quit` falls through this branch.
  if (!quittingAfterBrowserTeardown && shutdownLocalBrowsers) {
    event.preventDefault();
    quittingAfterBrowserTeardown = true;
    recordUpdateShutdown("browser_cleanup_started");
    browserTeardown = (browserTeardown ?? Promise.resolve())
      .catch(() => {})
      .then(() => shutdownLocalBrowsers?.())
      .then(() => recordUpdateShutdown("browser_cleanup_finished"))
      .catch(() => recordUpdateShutdown("browser_cleanup_failed"));
    void browserTeardown.finally(() => app.quit());
  }
});

// Single instance lock
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  // Observe the primary process even if whenReady or embedded startup stalls.
  startup.attempt();
  app.on("second-instance", (_event, argv) => {
    const protocolUrl = findOAuthCallbackUrl(argv);
    if (protocolUrl) {
      void handleOAuthCallbackUrl(protocolUrl);
    }

    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}
