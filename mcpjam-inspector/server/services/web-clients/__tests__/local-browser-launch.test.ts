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

import {
  PROFILE_IN_USE_MESSAGE,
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
  it("drops Playwright's automation flag on the profile", async () => {
    const page = {};
    const close = vi.fn();
    launchPersistentContext.mockResolvedValueOnce({ pages: () => [page], close });
    const browser = await launchTurnBrowser("/home/p", { headless: true });
    expect(launchPersistentContext).toHaveBeenCalledWith("/home/p", {
      headless: true,
      ignoreDefaultArgs: ["--enable-automation"],
      args: ["--disable-blink-features=AutomationControlled"],
    });
    expect(browser.page).toBe(page);
    await browser.close();
    expect(close).toHaveBeenCalled();
  });
});
