/**
 * The sign-in window is a plain browser with no automation switches, and a
 * turn's Playwright launch drops the automation flag.
 * Evidence: fixture (spawn, the parent process and Playwright are mocked; no
 * browser starts). The profile-lock checks use a real temporary directory.
 */
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const launchPersistentContext = vi.fn();
vi.mock("playwright", () => ({
  chromium: { launchPersistentContext, executablePath: () => "/pw/chromium" },
}));

import { RealUiError } from "../../../utils/harness/real-ui/page-module";
import {
  PROFILE_IN_USE_MESSAGE,
  hasSavedSession,
  isProfileInUse,
  launchTurnBrowser,
  openSignInWindow,
  raiseSignInWindow,
  signInBrowserArgs,
} from "../local-browser-launch";

describe("signInBrowserArgs", () => {
  it("uses Playwright's mock keychain on macOS and opens the sign-in page", () => {
    expect(signInBrowserArgs("/home/p", "https://claude.ai/login", "darwin")).toEqual([
      "--user-data-dir=/home/p",
      "--use-mock-keychain",
      "--no-first-run",
      "--no-default-browser-check",
      "https://claude.ai/login",
    ]);
  });

  it("uses Playwright's basic password store on Linux", () => {
    const args = signInBrowserArgs("/home/p", "https://claude.ai/login", "linux");
    expect(args).toContain("--password-store=basic");
    expect(args).not.toContain("--use-mock-keychain");
  });

  it("has no automation or remote-control switch on any platform", () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      const args = signInBrowserArgs("/home/p", "https://claude.ai/login", platform);
      expect(args.join(" ")).not.toMatch(/automation|remote-debugging/);
    }
  });
});

function fakeBrowser() {
  return Object.assign(new EventEmitter(), { kill: vi.fn() });
}

function fakeParent() {
  return Object.assign(new EventEmitter(), { pid: 4242, kill: vi.fn() });
}

const base = { profileDir: "/p", url: "https://x", executablePath: "/c", platform: "linux" as const };

/** Starts a sign-in and waits until the launcher has spawned the browser. */
async function startSignIn() {
  const child = fakeBrowser();
  const parent = fakeParent();
  const spawn = vi.fn(() => child);
  const opened = openSignInWindow({ ...base, spawn, parent });
  await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
  return { child, parent, opened };
}

describe("openSignInWindow", () => {
  it("spawns Playwright's Chromium directly, resolves once it starts, and closes when it exits", async () => {
    const child = fakeBrowser();
    const spawn = vi.fn(() => child);
    let started = false;
    const opened = openSignInWindow({
      profileDir: "/home/p",
      url: "https://claude.ai/login",
      platform: "darwin",
      spawn,
      parent: fakeParent(),
    }).then((window) => {
      started = true;
      return window;
    });
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    expect(spawn).toHaveBeenCalledWith(
      "/pw/chromium",
      signInBrowserArgs("/home/p", "https://claude.ai/login", "darwin"),
      { stdio: "ignore" },
    );
    expect(launchPersistentContext).not.toHaveBeenCalled();
    expect(started).toBe(false);
    child.emit("spawn");
    const window = await opened;
    let closed = false;
    const done = window.closed.then(() => (closed = true));
    await Promise.resolve();
    expect(closed).toBe(false);
    child.emit("exit", 0, null);
    await done;
    expect(closed).toBe(true);
  });

  it("rejects closed when the browser exits with an error code or signal", async () => {
    const { child: failed, opened: byCode } = await startSignIn();
    failed.emit("spawn");
    const codeWindow = await byCode;
    failed.emit("exit", 1, null);
    await expect(codeWindow.closed).rejects.toThrow("code 1");

    const { child: killed, opened: bySignal } = await startSignIn();
    killed.emit("spawn");
    const signalWindow = await bySignal;
    killed.emit("exit", null, "SIGKILL");
    await expect(signalWindow.closed).rejects.toThrow("signal SIGKILL");
  });

  it("rejects before reporting a window when the browser can't start", async () => {
    const { child, parent, opened } = await startSignIn();
    child.emit("error", new Error("ENOENT"));
    await expect(opened).rejects.toThrow("ENOENT");
    expect(parent.listenerCount("SIGTERM")).toBe(0);
  });

  it("stops the browser when this process is stopped, then stops itself", async () => {
    const { child, parent, opened } = await startSignIn();
    child.emit("spawn");
    await opened;
    parent.emit("SIGTERM");
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(parent.kill).toHaveBeenCalledWith(4242, "SIGTERM");
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) expect(parent.listenerCount(signal)).toBe(0);
  });

  it("stops watching this process's signals after the window closes", async () => {
    const { child, parent, opened } = await startSignIn();
    child.emit("spawn");
    const window = await opened;
    child.emit("exit", 0, null);
    await window.closed;
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) expect(parent.listenerCount(signal)).toBe(0);
  });

  it("refuses a profile another running browser holds, without starting a browser", async () => {
    const profileDir = await mkdtemp(join(tmpdir(), "sign-in-profile-"));
    try {
      await symlink(`${hostname()}-${process.pid}`, join(profileDir, "SingletonLock"));
      const spawn = vi.fn(fakeBrowser);
      await expect(openSignInWindow({ ...base, profileDir, spawn, parent: fakeParent() })).rejects.toThrow(
        PROFILE_IN_USE_MESSAGE,
      );
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      await rm(profileDir, { recursive: true, force: true });
    }
  });
});

describe("openSignInWindow without a parent", () => {
  it("watches no signals, so a server's own shutdown stays its own", async () => {
    const child = fakeBrowser();
    const once = vi.spyOn(process, "once");
    const opened = openSignInWindow({ ...base, spawn: vi.fn(() => child) });
    await vi.waitFor(() => expect(child.listenerCount("spawn")).toBe(1));
    child.emit("spawn");
    const window = await opened;
    expect(window.executablePath).toBe("/c");
    expect(once).not.toHaveBeenCalled();
    once.mockRestore();
    child.emit("exit", 0, null);
    await expect(window.closed).resolves.toBeUndefined();
  });
});

describe("openSignInWindow on macOS", () => {
  /** A browser whose process runs on after its window closes; `tabs` is what each look finds. */
  async function openOnMac(tabs: boolean[], platform: NodeJS.Platform = "darwin") {
    const child = Object.assign(fakeBrowser(), { pid: 777 });
    child.kill.mockImplementation((signal) => child.emit("exit", null, signal));
    const hasOpenTab = vi.fn(async () => tabs.shift() ?? false);
    const opened = openSignInWindow({ ...base, platform, spawn: vi.fn(() => child), hasOpenTab, tabPollMs: 1 });
    await vi.waitFor(() => expect(child.listenerCount("spawn")).toBe(1));
    child.emit("spawn");
    return { child, hasOpenTab, window: await opened };
  }

  it("quits the browser once its last tab closes, and closes cleanly", async () => {
    const { child, hasOpenTab, window } = await openOnMac([true, true]);
    await expect(window.closed).resolves.toBeUndefined();
    expect(hasOpenTab).toHaveBeenCalledWith(777);
    expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  });

  it("waits for a tab to open, and through a tab that swaps its process", async () => {
    const { hasOpenTab, window } = await openOnMac([false, false, false, true, false, true]);
    await window.closed;
    expect(hasOpenTab).toHaveBeenCalledTimes(8);
  });

  it("stops looking once the person quits the browser", async () => {
    const { child, hasOpenTab, window } = await openOnMac(Array<boolean>(1_000).fill(true));
    await vi.waitFor(() => expect(hasOpenTab).toHaveBeenCalled());
    child.emit("exit", 0, null);
    await window.closed;
    const looks = hasOpenTab.mock.calls.length;
    await new Promise((done) => setTimeout(done, 20));
    expect(hasOpenTab.mock.calls.length).toBeLessThanOrEqual(looks + 1);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("leaves other platforms alone, where closing the window ends the browser", async () => {
    const { child, hasOpenTab, window } = await openOnMac([true], "linux");
    await new Promise((done) => setTimeout(done, 10));
    expect(hasOpenTab).not.toHaveBeenCalled();
    child.emit("exit", 0, null);
    await window.closed;
  });
});

describe("hasSavedSession", () => {
  /** A headless browser whose profile holds `cookies`. */
  function profileWith(cookies: { name: string; value: string }[]) {
    const read = vi.fn(async () => cookies);
    const goto = vi.fn();
    const close = vi.fn(async () => undefined);
    const launch = vi.fn(async () => ({ page: { context: () => ({ cookies: read }), goto }, close }));
    return { launch: launch as unknown as typeof launchTurnBrowser, read, goto, close };
  }

  it.each([
    ["claude", "sessionKey", true],
    ["claude", "cf_clearance", false],
    ["chatgpt", "__Secure-next-auth.session-token", true],
    ["chatgpt", "__Secure-next-auth.session-token.0", true],
    ["chatgpt", "__Secure-next-auth.callback-url", false],
  ] as const)("for %s, reads %s as signed in: %s", async (vendor, name, expected) => {
    const { launch, close } = profileWith([{ name, value: "v" }]);
    expect(await hasSavedSession("/p", vendor, launch)).toBe(expected);
    expect(close).toHaveBeenCalledOnce();
  });

  it("never opens the site, and reads only its own cookies", async () => {
    const { launch, read, goto } = profileWith([]);
    expect(await hasSavedSession("/p", "claude", launch)).toBe(false);
    expect(read).toHaveBeenCalledWith("https://claude.ai/login");
    expect(goto).not.toHaveBeenCalled();
  });

  it("closes the browser when its cookies can't be read", async () => {
    const { launch, read, close } = profileWith([]);
    read.mockRejectedValueOnce(new Error("gone"));
    await expect(hasSavedSession("/p", "claude", launch)).rejects.toThrow("gone");
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("raiseSignInWindow", () => {
  it("relaunches the same browser on the same profile and resolves when the hand-off exits", async () => {
    const child = fakeBrowser();
    const spawn = vi.fn(() => child);
    const raised = raiseSignInWindow({ ...base, spawn });
    child.emit("exit", 0, null);
    await expect(raised).resolves.toBeUndefined();
    expect(spawn).toHaveBeenCalledWith("/c", signInBrowserArgs("/p", "https://x", "linux"), { stdio: "ignore" });
  });
});

describe("isProfileInUse", () => {
  it("ignores a missing lock and a lock left by a browser that has exited", async () => {
    const profileDir = await mkdtemp(join(tmpdir(), "sign-in-profile-"));
    try {
      expect(await isProfileInUse(profileDir)).toBe(false);
      const { pid: exitedPid } = spawnSync(process.execPath, ["-e", ""]);
      await symlink(`${hostname()}-${exitedPid}`, join(profileDir, "SingletonLock"));
      expect(await isProfileInUse(profileDir)).toBe(false);
    } finally {
      await rm(profileDir, { recursive: true, force: true });
    }
  });
});

describe("launchTurnBrowser", () => {
  const ready = { installState: () => ({ status: "ready" as const }), executableExists: () => true };

  /** The failure a turn stops on, with no browser launched. */
  async function refusal(options: Parameters<typeof launchTurnBrowser>[1]) {
    launchPersistentContext.mockClear();
    const error = await launchTurnBrowser("/home/p", options).catch((caught: unknown) => caught);
    expect(launchPersistentContext).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(RealUiError);
    return (error as RealUiError).failure;
  }

  it("drops Playwright's automation flag on the profile", async () => {
    const page = {};
    const close = vi.fn();
    launchPersistentContext.mockResolvedValueOnce({ pages: () => [page], close });
    const browser = await launchTurnBrowser("/home/p", { headless: true, ...ready });
    expect(launchPersistentContext).toHaveBeenCalledWith("/home/p", {
      headless: true,
      ignoreDefaultArgs: ["--enable-automation"],
      args: ["--disable-blink-features=AutomationControlled"],
    });
    expect(browser.page).toBe(page);
    await browser.close();
    expect(close).toHaveBeenCalled();
  });

  it("checks Playwright's own executable before it launches", async () => {
    const executableExists = vi.fn(() => true);
    launchPersistentContext.mockResolvedValueOnce({ pages: () => [{}], close: vi.fn() });
    await launchTurnBrowser("/home/p", { headless: true, installState: () => ({ status: "idle" }), executableExists });
    expect(executableExists).toHaveBeenCalledWith("/pw/chromium");
    expect(launchPersistentContext).toHaveBeenCalled();
  });

  it("asks for the message again while Chromium is still installing, with its progress", async () => {
    const failure = await refusal({
      headless: true,
      installState: () => ({ status: "installing", percent: 41.6 }),
      executableExists: () => false,
    });
    expect(failure).toEqual({
      kind: "browser_not_installed",
      step: "connector",
      message:
        "The browser for Claude web and ChatGPT web is still installing (42%). Send your message again when it finishes.",
    });
  });

  it("leaves out the progress when the installer has not reported one", async () => {
    const failure = await refusal({
      headless: true,
      installState: () => ({ status: "installing" }),
      executableExists: () => false,
    });
    expect(failure.message).toBe(
      "The browser for Claude web and ChatGPT web is still installing. Send your message again when it finishes.",
    );
  });

  it("names the install command when the background install failed", async () => {
    const failure = await refusal({
      headless: true,
      installState: () => ({ status: "failed", error: "Download failed", attempts: 3 }),
      executableExists: () => false,
    });
    expect(failure.kind).toBe("browser_not_installed");
    expect(failure.message).toBe(
      "The browser for Claude web and ChatGPT web did not install. Run npx playwright install chromium in a terminal, then send your message again.",
    );
  });

  it("launches after a failed install once someone has installed the browser by hand", async () => {
    launchPersistentContext.mockResolvedValueOnce({ pages: () => [{}], close: vi.fn() });
    await expect(
      launchTurnBrowser("/home/p", {
        headless: true,
        installState: () => ({ status: "failed", error: "Download failed", attempts: 4 }),
        executableExists: () => true,
      }),
    ).resolves.toBeDefined();
  });

  it("names the install command when Chromium's executable is missing", async () => {
    const failure = await refusal({
      headless: true,
      installState: () => ({ status: "idle" }),
      executableExists: () => false,
    });
    expect(failure.kind).toBe("browser_not_installed");
    expect(failure.message).toContain("Run npx playwright install chromium in a terminal");
  });

  it("maps Playwright's missing-executable launch error to the same failure", async () => {
    launchPersistentContext.mockRejectedValueOnce(
      new Error("browserType.launchPersistentContext: Executable doesn't exist at /pw/chromium"),
    );
    const error = await launchTurnBrowser("/home/p", { headless: true, ...ready }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RealUiError);
    expect((error as RealUiError).failure.kind).toBe("browser_not_installed");
    expect((error as RealUiError).message).not.toContain("Executable doesn't exist");
  });

  it.each([
    "Target page, context or browser has been closed",
    "Host system is missing dependencies to run browsers. Please install them with: npx playwright install-deps",
  ])("passes any other launch error through: %s", async (message) => {
    const crash = new Error(message);
    launchPersistentContext.mockRejectedValueOnce(crash);
    await expect(launchTurnBrowser("/home/p", { headless: true, ...ready })).rejects.toBe(crash);
  });
});
