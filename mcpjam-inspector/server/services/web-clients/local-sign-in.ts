/**
 * Sign-in for Claude web and ChatGPT web on a local Inspector. The profile on
 * disk is the account (see `local-web-client-environment.ts`), so these
 * routes look for its saved session and open a plain Chromium window on it for
 * the person to sign in. Local mode only, behind the session token, and gated on
 * the member's `web-clients-enabled` flag.
 *
 * `GET /:vendor/status` answers at once: a check older than a minute starts
 * a new one in the background and reads `checking` until it finishes.
 * `POST /:vendor/sign-in` opens the window and answers, with a fresh check,
 * once the person closes it. `POST /:vendor/sign-in/show` raises that window.
 * `POST /browser/install` installs Playwright's Chromium, or joins the install
 * already running, and answers with the browser's state.
 */
import { Hono, type Context } from "hono";
import {
  WEB_CLIENT_DISPLAY_NAMES,
  WEB_CLIENT_VENDORS,
  type WebClientVendor,
} from "@/shared/web-clients";
import {
  getChromiumInstallState,
  isChromiumInstalled,
  startChromiumInstall,
  type ChromiumInstallState,
} from "../../utils/browser-rendering-setup.js";
import { verifiedFlagSubject } from "../../utils/flag-identity.js";
import { logger } from "../../utils/logger.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import { webClientsEnabledFor } from "./endpoint-auth.js";
import {
  hasSavedSession,
  isProfileInUse,
  openSignInWindow,
  raiseSignInWindow,
  SIGN_IN_PAGES,
} from "./local-browser-launch.js";
import {
  claimLocalProfile,
  isLocalProfileOpen,
  localWebClientProfileDir,
  releaseLocalProfile,
} from "./local-web-client-environment.js";
import { webClientsRelay, type WebClientsRelay, type WebClientsRelayState } from "./public-origin.js";

export type LocalSignInState = "checking" | "signed_in" | "signed_out" | "in_use" | "browser_missing";
/** `error` is the installer's reason, on `failed` only. */
export type LocalBrowserState = {
  state: "ready" | "installing" | "missing" | "failed";
  percent?: number;
  error?: string;
};
/**
 * Whether the vendor's app can reach this Inspector's connectors. `replaced`:
 * another Inspector on this computer took the address, and keeps it until it
 * closes.
 */
export type LocalRelayState = WebClientsRelayState;
export type LocalWebClientStatus = {
  signIn: LocalSignInState;
  browser: LocalBrowserState;
  relay: LocalRelayState;
};

type SignInWindow = { closed: Promise<void>; executablePath: string };

export type LocalSignInDeps = {
  isEnabled?: (c: Context) => Promise<boolean>;
  profileDir?: (vendor: WebClientVendor) => string;
  hasSession?: (profileDir: string, vendor: WebClientVendor) => Promise<boolean>;
  profileInUse?: (profileDir: string) => Promise<boolean>;
  openWindow?: (options: { profileDir: string; url: string }) => Promise<SignInWindow>;
  raiseWindow?: (options: { profileDir: string; url: string; executablePath: string }) => Promise<void>;
  browserState?: () => Promise<LocalBrowserState>;
  /** Starts the install, or joins the one running. */
  installBrowser?: () => Promise<unknown>;
  /** The relay's state, opening it with the member's bearer when it isn't up. */
  relayState?: (bearer: string | undefined) => Promise<LocalRelayState>;
  now?: () => number;
};

export const SIGN_IN_CHECK_TTL_MS = 60_000;
/**
 * A browser that won't start or close is this computer's problem, so only a
 * failure that is clearly MCPJam's raises an alert.
 */
const FAILURE = { source: "web-clients-local-sign-in", hop: "user_server_hop" } as const;

/**
 * The browser a local sign-in uses: Playwright's Chromium, as the Inspector
 * installs it or as someone did by hand after that failed.
 */
export async function localBrowserState(
  install: ChromiumInstallState = getChromiumInstallState(),
  isInstalled: () => Promise<boolean> = isChromiumInstalled,
): Promise<LocalBrowserState> {
  if (install.status === "installing") {
    return install.percent === undefined ? { state: "installing" } : { state: "installing", percent: install.percent };
  }
  if (await isInstalled()) return { state: "ready" };
  return install.status === "failed" ? { state: "failed", error: install.error } : { state: "missing" };
}

/**
 * Whether the vendor's app can reach this Inspector through MCPJam's relay.
 * A status check opens the tunnel when it isn't up, so it is usually ready
 * before the first send.
 */
export function localRelayState(relay: WebClientsRelay = webClientsRelay) {
  return async (bearer: string | undefined): Promise<LocalRelayState> => {
    const state = relay.state();
    if (state === "ready" || state === "replaced" || relay.origin()) return state;
    relay.ensureOrigin(bearer).catch((error: unknown) => {
      logger.warn("[web-clients] the relay tunnel could not open", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return relay.state();
  };
}

const bearerOf = (c: Context) => /^Bearer\s+(\S+)/i.exec(c.req.header("authorization") ?? "")?.[1];

async function memberFlagOn(c: Context): Promise<boolean> {
  const token = bearerOf(c);
  const identity = token ? await verifiedFlagSubject(token) : undefined;
  return webClientsEnabledFor(identity?.kind === "id" ? identity.distinctId : undefined);
}

type CheckResult = { signIn: "signed_in" | "signed_out" | "in_use" };

export function createLocalSignInRoutes(deps: LocalSignInDeps = {}): Hono {
  const isEnabled = deps.isEnabled ?? memberFlagOn;
  const profileDirOf = deps.profileDir ?? ((vendor: WebClientVendor) => localWebClientProfileDir(vendor));
  const hasSession = deps.hasSession ?? hasSavedSession;
  const profileInUse = deps.profileInUse ?? isProfileInUse;
  const openWindow = deps.openWindow ?? openSignInWindow;
  const raiseWindow = deps.raiseWindow ?? raiseSignInWindow;
  const browserState = deps.browserState ?? localBrowserState;
  const installBrowser = deps.installBrowser ?? startChromiumInstall;
  const relayState = deps.relayState ?? localRelayState();
  const now = deps.now ?? Date.now;

  const checked = new Map<WebClientVendor, CheckResult & { at: number }>();
  const checking = new Map<WebClientVendor, Promise<CheckResult>>();
  /** A check that couldn't read the profile, said once on the next status. */
  const failures = new Map<WebClientVendor, Error>();
  const windows = new Map<WebClientVendor, { executablePath: string; profileDir: string }>();

  async function runCheck(vendor: WebClientVendor): Promise<CheckResult> {
    const profileDir = profileDirOf(vendor);
    if (!claimLocalProfile(profileDir)) return { signIn: "in_use" };
    try {
      if (await profileInUse(profileDir)) return { signIn: "in_use" };
      const result: CheckResult = { signIn: (await hasSession(profileDir, vendor)) ? "signed_in" : "signed_out" };
      checked.set(vendor, { ...result, at: now() });
      return result;
    } finally {
      releaseLocalProfile(profileDir);
    }
  }

  /** One check per vendor at a time; every caller shares it. */
  function check(vendor: WebClientVendor): Promise<CheckResult> {
    const running = checking.get(vendor);
    if (running) return running;
    const started = runCheck(vendor).finally(() => checking.delete(vendor));
    checking.set(vendor, started);
    return started;
  }

  async function statusOf(vendor: WebClientVendor, wait: boolean, bearer: string | undefined): Promise<LocalWebClientStatus> {
    const [browser, relay] = await Promise.all([browserState(), relayState(bearer)]);
    const base = { browser, relay };
    if (browser.state !== "ready") return { ...base, signIn: "browser_missing" };
    if (windows.has(vendor)) return { ...base, signIn: "in_use" };
    const failure = failures.get(vendor);
    if (failure) {
      failures.delete(vendor);
      throw failure;
    }
    const kept = checked.get(vendor);
    if (kept && now() - kept.at < SIGN_IN_CHECK_TTL_MS) return { ...base, signIn: kept.signIn };
    const running = checking.get(vendor);
    if (running) return wait ? { ...base, ...(await running) } : { ...base, signIn: "checking" };
    // A turn or another window has the profile: it is checked once it is free.
    const profileDir = profileDirOf(vendor);
    if (isLocalProfileOpen(profileDir) || (await profileInUse(profileDir))) return { ...base, signIn: "in_use" };
    if (wait) return { ...base, ...(await check(vendor)) };
    check(vendor).catch((error: unknown) => {
      failures.set(vendor, error instanceof Error ? error : new Error(String(error)));
    });
    return { ...base, signIn: "checking" };
  }

  const app = new Hono();
  app.use("*", async (c, next) => {
    if (await isEnabled(c)) return next();
    return c.json(
      { error: "Claude web and ChatGPT web are off for this Inspector. Turn on web-clients-enabled, then try again." },
      404,
    );
  });
  app.post("/browser/install", async (c) => {
    await installBrowser();
    return c.json({ browser: await browserState() });
  });

  const vendorOf = (c: Context) => WEB_CLIENT_VENDORS.find((vendor) => vendor === c.req.param("vendor"));
  const unknownVendor = (c: Context) => c.json({ error: "Use claude or chatgpt as the web client." }, 404);
  const checkFailed = (c: Context, vendor: WebClientVendor, error: unknown) => {
    reportRouteFailure(`${WEB_CLIENT_DISPLAY_NAMES[vendor]} sign-in check failed`, error, FAILURE);
    return c.json(
      {
        error: `Couldn't check the ${WEB_CLIENT_DISPLAY_NAMES[vendor]} sign-in: ${error instanceof Error ? error.message : String(error)} Try again.`,
      },
      502,
    );
  };

  app.get("/:vendor/status", async (c) => {
    const vendor = vendorOf(c);
    if (!vendor) return unknownVendor(c);
    try {
      return c.json(await statusOf(vendor, false, bearerOf(c)));
    } catch (error) {
      return checkFailed(c, vendor, error);
    }
  });

  app.post("/:vendor/sign-in", async (c) => {
    const vendor = vendorOf(c);
    if (!vendor) return unknownVendor(c);
    const name = WEB_CLIENT_DISPLAY_NAMES[vendor];
    const [browser, relay] = await Promise.all([browserState(), relayState(bearerOf(c))]);
    if (browser.state !== "ready") {
      return c.json(
        {
          error: `The browser for ${name} isn't installed yet. Wait for it to finish installing, then sign in again.`,
          status: { signIn: "browser_missing", browser, relay },
        },
        409,
      );
    }
    const profileDir = profileDirOf(vendor);
    const inUse = () =>
      c.json(
        {
          error: `Another window or turn is using the ${name} browser. Close it or wait for the turn to finish, then sign in again.`,
          status: { signIn: "in_use", browser, relay },
        },
        409,
      );
    if (windows.has(vendor) || !claimLocalProfile(profileDir)) return inUse();
    let window: SignInWindow;
    try {
      if (await profileInUse(profileDir)) {
        releaseLocalProfile(profileDir);
        return inUse();
      }
      window = await openWindow({ profileDir, url: SIGN_IN_PAGES[vendor].url });
    } catch (error) {
      releaseLocalProfile(profileDir);
      throw error;
    }
    checked.delete(vendor);
    windows.set(vendor, { executablePath: window.executablePath, profileDir });
    try {
      await window.closed;
    } catch (error) {
      // A crashed window still leaves whatever sign-in it saved; the check says.
      reportRouteFailure(`${name} sign-in window closed with an error`, error, FAILURE);
    } finally {
      windows.delete(vendor);
      failures.delete(vendor);
      releaseLocalProfile(profileDir);
    }
    try {
      return c.json(await statusOf(vendor, true, bearerOf(c)));
    } catch (error) {
      return checkFailed(c, vendor, error);
    }
  });

  app.post("/:vendor/sign-in/show", async (c) => {
    const vendor = vendorOf(c);
    if (!vendor) return unknownVendor(c);
    const window = windows.get(vendor);
    if (!window) {
      return c.json(
        { error: `No ${WEB_CLIENT_DISPLAY_NAMES[vendor]} sign-in window is open. Sign in again to open one.` },
        409,
      );
    }
    await raiseWindow({ ...window, url: SIGN_IN_PAGES[vendor].url });
    return c.body(null, 204);
  });

  return app;
}
