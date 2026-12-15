/**
 * How a local Inspector starts Chromium on a vendor profile: a plain browser
 * for the person's sign-in, and Playwright for turns. Neither answers a human
 * check; they only keep a person's window from looking automated.
 */
import { execFile, spawn as nodeSpawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright";
import { getChromiumInstallState, type ChromiumInstallState } from "../../utils/browser-rendering-setup.js";
import { RealUiError } from "../../utils/harness/real-ui/page-module.js";
import type { WebClientVendor } from "@/shared/web-clients";

/**
 * Where each vendor's sign-in page is, for a person signing in by hand, and
 * the cookie its site keeps the session in. ChatGPT splits a long one into
 * numbered parts.
 */
export const SIGN_IN_PAGES: Record<WebClientVendor, { url: string; site: string; sessionCookie: RegExp }> = {
  claude: { url: "https://claude.ai/login", site: "claude.ai", sessionCookie: /^sessionKey$/ },
  chatgpt: {
    url: "https://chatgpt.com/auth/login",
    site: "chatgpt.com",
    sessionCookie: /^__Secure-(?:next-auth|authjs)\.session-token(?:\.\d+)?$/,
  },
};

/**
 * Playwright's launch for a turn, minus its automation switch, so the turn can
 * reuse the profile's sign-in and human-check cookies.
 */
export const TURN_LAUNCH_OPTIONS = {
  ignoreDefaultArgs: ["--enable-automation"],
  args: ["--disable-blink-features=AutomationControlled"],
} as const;

const BROWSER_NOT_INSTALLED_MESSAGE =
  "The browser for Claude web and ChatGPT web is not installed. Run npx playwright install chromium in a terminal, then send your message again.";
const BROWSER_INSTALL_FAILED_MESSAGE =
  "The browser for Claude web and ChatGPT web did not install. Run npx playwright install chromium in a terminal, then send your message again.";

/**
 * Why a turn can't start Chromium, or undefined when it can. The install runs
 * in the background from server start and a turn never waits on it: hundreds
 * of megabytes would look like a hung reply. A failed install doesn't matter
 * once the browser is there, as after someone installs it by hand.
 */
export function chromiumUnavailableMessage(
  state: ChromiumInstallState,
  executableFound: boolean,
): string | undefined {
  if (state.status === "installing") {
    const progress = state.percent === undefined ? "" : ` (${Math.round(state.percent)}%)`;
    return `The browser for Claude web and ChatGPT web is still installing${progress}. Send your message again when it finishes.`;
  }
  if (executableFound) return undefined;
  return state.status === "failed" ? BROWSER_INSTALL_FAILED_MESSAGE : BROWSER_NOT_INSTALLED_MESSAGE;
}

function browserNotInstalled(message: string): RealUiError {
  return new RealUiError({ kind: "browser_not_installed", step: "connector", message });
}

export async function launchTurnBrowser(
  profileDir: string,
  options: {
    headless: boolean;
    installState?: () => ChromiumInstallState;
    executableExists?: (path: string) => boolean;
  },
): Promise<{ page: Page; close(): Promise<void> }> {
  const { chromium } = await import("playwright");
  const unavailable = chromiumUnavailableMessage(
    (options.installState ?? getChromiumInstallState)(),
    executableFound(() => chromium.executablePath(), options.executableExists ?? existsSync),
  );
  if (unavailable) throw browserNotInstalled(unavailable);
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>>;
  try {
    context = await chromium.launchPersistentContext(profileDir, {
      headless: options.headless,
      ignoreDefaultArgs: [...TURN_LAUNCH_OPTIONS.ignoreDefaultArgs],
      args: [...TURN_LAUNCH_OPTIONS.args],
    });
  } catch (error) {
    // The executable can vanish between the check and the launch. Only that
    // error: Playwright also says "install" when Linux lacks a library, which
    // installing Chromium again wouldn't fix.
    const message = error instanceof Error ? error.message : String(error);
    if (/Executable doesn't exist/i.test(message)) {
      throw browserNotInstalled(BROWSER_NOT_INSTALLED_MESSAGE);
    }
    throw error;
  }
  const page = context.pages()[0] ?? (await context.newPage());
  return { page, close: () => context.close() };
}

/** Playwright throws from `executablePath()` when it has no build for the host. */
function executableFound(path: () => string, exists: (path: string) => boolean): boolean {
  let executablePath: string;
  try {
    executablePath = path();
  } catch {
    return false;
  }
  return Boolean(executablePath) && exists(executablePath);
}

/**
 * Whether the profile holds the vendor's session, from its saved cookies. The
 * site isn't opened: claude.ai answers a headless page with its human check,
 * which says nothing about the sign-in. A session the site has since ended
 * still reads as saved, and the turn finds that out.
 */
export async function hasSavedSession(
  profileDir: string,
  vendor: WebClientVendor,
  launch: typeof launchTurnBrowser = launchTurnBrowser,
): Promise<boolean> {
  const { url, sessionCookie } = SIGN_IN_PAGES[vendor];
  const browser = await launch(profileDir, { headless: true });
  try {
    const cookies = await browser.page.context().cookies(url);
    return cookies.some((cookie) => sessionCookie.test(cookie.name) && cookie.value !== "");
  } finally {
    await browser.close();
  }
}

/**
 * Arguments for the sign-in window. Playwright stores turn cookies with a mock
 * keychain on macOS and the basic password store on Linux, so the sign-in
 * window must match or turns can't read its cookies.
 */
export function signInBrowserArgs(profileDir: string, url: string, platform: NodeJS.Platform): string[] {
  return [
    `--user-data-dir=${profileDir}`,
    ...cookieStoreArgs(platform),
    "--no-first-run",
    "--no-default-browser-check",
    url,
  ];
}

function cookieStoreArgs(platform: NodeJS.Platform): string[] {
  if (platform === "darwin") return ["--use-mock-keychain"];
  if (platform === "linux") return ["--password-store=basic"];
  return [];
}

type BrowserProcess = {
  pid?: number;
  once(event: "spawn", listener: () => void): unknown;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  kill(signal?: NodeJS.Signals): unknown;
};

type Spawn = (command: string, args: string[], options: { stdio: "ignore" }) => BrowserProcess;

/** The process that started the browser; the browser stops when it is stopped. */
type ParentProcess = {
  pid: number;
  once(event: NodeJS.Signals, listener: () => void): unknown;
  off(event: NodeJS.Signals, listener: () => void): unknown;
  kill(pid: number, signal: NodeJS.Signals): unknown;
};

const STOP_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

export const PROFILE_IN_USE_MESSAGE =
  "Another browser is using this profile. Close that window, then run sign-in again.";

/**
 * Whether a running Chromium holds the profile. Chromium on macOS and Linux
 * links SingletonLock to "<host>-<pid>"; a second launch hands its URL to that
 * process and exits at once, so it would look like a finished sign-in.
 */
export async function isProfileInUse(profileDir: string): Promise<boolean> {
  let target: string;
  try {
    target = await readlink(join(profileDir, "SingletonLock"));
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "EINVAL") return false;
    throw error;
  }
  const pid = Number(target.slice(target.lastIndexOf("-") + 1));
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

const TAB_POLL_MS = 1_000;

/**
 * Whether the browser has a tab open: each one has a renderer process. Only
 * pgrep's "nothing matched" (1) says no, so a pgrep that fails never reads as
 * a closed window.
 */
function hasOpenTab(pid: number): Promise<boolean> {
  return new Promise((answer) => {
    execFile("pgrep", ["-P", String(pid), "-f", "--", "--type=renderer"], (error) => answer(error?.code !== 1));
  });
}

/** Resolves true once tabs that were open are gone, or false when `stopped`. */
async function lastTabClosed(
  pid: number,
  hasTab: (pid: number) => Promise<boolean>,
  pollMs: number,
  stopped: () => boolean,
): Promise<boolean> {
  // Two looks in a row: a tab can swap its process as it navigates.
  for (let seen = false, missed = 0; missed < 2; ) {
    await delay(pollMs, undefined, { ref: false });
    if (stopped()) return false;
    if (await hasTab(pid)) [seen, missed] = [true, 0];
    else if (seen) missed += 1;
  }
  return !stopped();
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

/**
 * Opens Playwright's Chromium as a plain browser, with no automation or
 * remote control. Resolves once the browser has started; `closed` settles
 * when the person closes it. On macOS Chromium runs on after its last window
 * closes, so it is told to quit then. With `parent`, stopping that process stops the
 * browser too and then re-sends the signal to it: only a command line owns
 * its process that way, so a server passes none.
 */
export async function openSignInWindow(options: {
  profileDir: string;
  url: string;
  executablePath?: string;
  platform?: NodeJS.Platform;
  spawn?: Spawn;
  parent?: ParentProcess;
  hasOpenTab?: (pid: number) => Promise<boolean>;
  tabPollMs?: number;
}): Promise<{ closed: Promise<void>; executablePath: string }> {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32" && (await isProfileInUse(options.profileDir))) {
    throw new Error(PROFILE_IN_USE_MESSAGE);
  }
  const executablePath = options.executablePath ?? (await import("playwright")).chromium.executablePath();
  const spawn: Spawn = options.spawn ?? nodeSpawn;
  const parent = options.parent;
  const child = spawn(executablePath, signInBrowserArgs(options.profileDir, options.url, platform), {
    stdio: "ignore",
  });

  const stopHandlers = parent
    ? STOP_SIGNALS.map((signal) => {
        const handler = () => {
          detach();
          child.kill(signal);
          parent.kill(parent.pid, signal);
        };
        parent.once(signal, handler);
        return { signal, handler };
      })
    : [];
  function detach() {
    for (const { signal, handler } of stopHandlers) parent?.off(signal, handler);
  }

  let exited = false;
  let quitting = false;
  const closed = new Promise<void>((done, reject) => {
    child.once("exit", (code, signal) => {
      exited = true;
      detach();
      if (code === 0 || quitting) done();
      else reject(new Error(`Sign-in browser exited with ${signal ? `signal ${signal}` : `code ${code}`}`));
    });
  });
  await new Promise<void>((started, failed) => {
    child.once("spawn", started);
    child.once("error", (error) => {
      detach();
      failed(error);
    });
  });
  if (platform === "darwin" && child.pid !== undefined) {
    void lastTabClosed(
      child.pid,
      options.hasOpenTab ?? hasOpenTab,
      options.tabPollMs ?? TAB_POLL_MS,
      () => exited,
    ).then((windowClosed) => {
      if (!windowClosed) return;
      quitting = true;
      child.kill("SIGTERM");
    });
  }
  return { closed, executablePath };
}

/**
 * Brings an open sign-in window to the front. A second Chromium on the same
 * profile hands its URL to the running one, which raises its window, and
 * exits; so this resolves once that hand-off has finished.
 */
export async function raiseSignInWindow(options: {
  profileDir: string;
  url: string;
  executablePath: string;
  platform?: NodeJS.Platform;
  spawn?: Spawn;
}): Promise<void> {
  const platform = options.platform ?? process.platform;
  const spawn: Spawn = options.spawn ?? nodeSpawn;
  const child = spawn(options.executablePath, signInBrowserArgs(options.profileDir, options.url, platform), {
    stdio: "ignore",
  });
  await new Promise<void>((done, failed) => {
    child.once("exit", () => done());
    child.once("error", failed);
  });
}
