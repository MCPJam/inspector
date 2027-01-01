/**
 * The local sign-in routes: status, the sign-in window and raising it.
 * Evidence: fixture (a fake saved session and window launcher; no browser
 * starts).
 */
import { describe, expect, it, vi } from "vitest";
import { claimLocalProfile, releaseLocalProfile } from "../local-web-client-environment.js";
import {
  createLocalSignInRoutes,
  localBrowserState,
  localRelayState,
  SIGN_IN_CHECK_TTL_MS,
  type LocalSignInDeps,
} from "../local-sign-in.js";
import type { WebClientsRelay, WebClientsRelayState } from "../public-origin.js";

function setup(overrides: Partial<LocalSignInDeps> = {}) {
  const profileDir = `/profiles/${Math.random().toString(36).slice(2)}`;
  const hasSession = vi.fn(overrides.hasSession ?? (async () => true));
  let closeWindow: () => void = () => undefined;
  const openWindow = vi.fn(async () => ({
    executablePath: "/chromium",
    closed: new Promise<void>((done) => {
      closeWindow = done;
    }),
  }));
  const raiseWindow = vi.fn(async () => undefined);
  let clock = 1_000;
  const deps: LocalSignInDeps = {
    isEnabled: async () => true,
    profileDir: () => profileDir,
    profileInUse: async () => false,
    openWindow,
    raiseWindow,
    browserState: async () => ({ state: "ready" }),
    relayState: async () => "unreachable",
    now: () => clock,
    ...overrides,
    hasSession,
  };
  const app = createLocalSignInRoutes(deps);
  return {
    app,
    profileDir,
    hasSession,
    openWindow,
    raiseWindow,
    closeWindow: () => closeWindow(),
    advance: (ms: number) => {
      clock += ms;
    },
    status: async (vendor = "claude") => {
      const response = await app.request(`/${vendor}/status`);
      return { code: response.status, body: (await response.json()) as Record<string, unknown> };
    },
  };
}

/** The status once the background check has finished. */
async function settledStatus(t: ReturnType<typeof setup>) {
  const first = await t.status();
  expect(first.body.signIn).toBe("checking");
  await vi.waitFor(() => expect(t.hasSession).toHaveBeenCalled());
  return t.status();
}

describe("GET /:vendor/status", () => {
  it("says checking, then signed in, and keeps it for a minute", async () => {
    const t = setup();
    expect((await settledStatus(t)).body).toEqual({
      signIn: "signed_in",
      browser: { state: "ready" },
      relay: "unreachable",
    });
    t.advance(SIGN_IN_CHECK_TTL_MS - 1);
    expect((await t.status()).body.signIn).toBe("signed_in");
    expect(t.hasSession).toHaveBeenCalledExactlyOnceWith(t.profileDir, "claude");
    t.advance(1);
    expect((await t.status()).body.signIn).toBe("checking");
  });

  it("says signed out when the profile holds no session", async () => {
    const t = setup({ hasSession: async () => false });
    expect((await settledStatus(t)).body.signIn).toBe("signed_out");
  });

  it("says in use without opening the profile when another browser holds it", async () => {
    const t = setup({ profileInUse: async () => true });
    await t.status();
    await vi.waitFor(async () => expect((await t.status()).body.signIn).toBe("in_use"));
    expect(t.hasSession).not.toHaveBeenCalled();
  });

  it("says in use while a turn in this process has the profile", async () => {
    const t = setup();
    expect(claimLocalProfile(t.profileDir)).toBe(true);
    try {
      await t.status();
      await vi.waitFor(async () => expect((await t.status()).body.signIn).toBe("in_use"));
      expect(t.hasSession).not.toHaveBeenCalled();
    } finally {
      releaseLocalProfile(t.profileDir);
    }
  });

  it("says browser missing, with the install's progress, before Chromium is ready", async () => {
    const t = setup({ browserState: async () => ({ state: "installing", percent: 40 }) });
    expect((await t.status()).body).toEqual({
      signIn: "browser_missing",
      browser: { state: "installing", percent: 40 },
      relay: "unreachable",
    });
    expect(t.hasSession).not.toHaveBeenCalled();
  });

  it("reports the relay's state, opened with the member's bearer", async () => {
    const relayState = vi.fn(async () => "ready" as const);
    const t = setup({ relayState });
    const response = await t.app.request("/claude/status", { headers: { authorization: "Bearer member-token" } });
    expect(((await response.json()) as Record<string, unknown>).relay).toBe("ready");
    expect(relayState).toHaveBeenCalledWith("member-token");
  });

  it("says once that the profile couldn't be read, then checks again", async () => {
    const t = setup({
      hasSession: async () => {
        throw new Error("The browser didn't start.");
      },
    });
    await t.status();
    await vi.waitFor(() => expect(t.hasSession).toHaveBeenCalled());
    const failed = await t.status();
    expect(failed.code).toBe(502);
    expect(failed.body.error).toMatch(/^Couldn't check the Claude web sign-in: The browser didn't start\./);
    expect((await t.status()).body.signIn).toBe("checking");
  });

  it("refuses an unknown vendor", async () => {
    expect((await setup().status("gemini")).code).toBe(404);
  });
});

describe("POST /:vendor/sign-in", () => {
  it("opens the vendor's sign-in page and answers with a fresh check once the window closes", async () => {
    const t = setup();
    const answer = t.app.request("/chatgpt/sign-in", { method: "POST" });
    await vi.waitFor(() => expect(t.openWindow).toHaveBeenCalled());
    expect(t.openWindow).toHaveBeenCalledWith({ profileDir: t.profileDir, url: "https://chatgpt.com/auth/login" });
    expect((await t.status("chatgpt")).body.signIn).toBe("in_use");
    // A turn waits for the window rather than opening the profile beside it.
    expect(claimLocalProfile(t.profileDir)).toBe(false);
    expect(t.hasSession).not.toHaveBeenCalled();

    t.closeWindow();
    const response = await answer;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ signIn: "signed_in" });
    expect(t.hasSession).toHaveBeenCalledTimes(1);
    expect(claimLocalProfile(t.profileDir)).toBe(true);
    releaseLocalProfile(t.profileDir);
  });

  it("refuses with in use when another browser has the profile open", async () => {
    const t = setup({ profileInUse: async () => true });
    const response = await t.app.request("/claude/sign-in", { method: "POST" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ status: { signIn: "in_use" } });
    expect(t.openWindow).not.toHaveBeenCalled();
    expect(claimLocalProfile(t.profileDir)).toBe(true);
    releaseLocalProfile(t.profileDir);
  });

  it("refuses a second window while the first is open", async () => {
    const t = setup();
    const first = t.app.request("/claude/sign-in", { method: "POST" });
    await vi.waitFor(() => expect(t.openWindow).toHaveBeenCalled());
    const second = await t.app.request("/claude/sign-in", { method: "POST" });
    expect(second.status).toBe(409);
    expect(t.openWindow).toHaveBeenCalledTimes(1);
    t.closeWindow();
    await first;
  });

  it("refuses before Chromium is installed", async () => {
    const t = setup({ browserState: async () => ({ state: "missing" }) });
    const response = await t.app.request("/claude/sign-in", { method: "POST" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ status: { signIn: "browser_missing" } });
    expect(t.openWindow).not.toHaveBeenCalled();
  });
});

describe("POST /:vendor/sign-in/show", () => {
  it("relaunches the same browser on the same profile to raise the open window", async () => {
    const t = setup();
    const answer = t.app.request("/claude/sign-in", { method: "POST" });
    await vi.waitFor(() => expect(t.openWindow).toHaveBeenCalled());
    const shown = await t.app.request("/claude/sign-in/show", { method: "POST" });
    expect(shown.status).toBe(204);
    expect(t.raiseWindow).toHaveBeenCalledWith({
      executablePath: "/chromium",
      profileDir: t.profileDir,
      url: "https://claude.ai/login",
    });
    t.closeWindow();
    await answer;
  });

  it("says no window is open when there is none", async () => {
    const t = setup();
    const shown = await t.app.request("/claude/sign-in/show", { method: "POST" });
    expect(shown.status).toBe(409);
    expect(t.raiseWindow).not.toHaveBeenCalled();
  });
});

describe("the web-clients-enabled flag", () => {
  it("hides every route when the flag is off for the member", async () => {
    const t = setup({ isEnabled: async () => false });
    for (const [method, path] of [
      ["GET", "/claude/status"],
      ["POST", "/claude/sign-in"],
      ["POST", "/claude/sign-in/show"],
      ["POST", "/browser/install"],
    ] as const) {
      expect((await t.app.request(path, { method })).status).toBe(404);
    }
    expect(t.hasSession).not.toHaveBeenCalled();
    expect(t.openWindow).not.toHaveBeenCalled();
  });
});

describe("POST /browser/install", () => {
  it("starts the install and answers with the browser's progress", async () => {
    const installBrowser = vi.fn(async () => undefined);
    const t = setup({ installBrowser, browserState: async () => ({ state: "installing", percent: 12 }) });
    const response = await t.app.request("/browser/install", { method: "POST" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ browser: { state: "installing", percent: 12 } });
    expect(installBrowser).toHaveBeenCalledOnce();
  });

  it("answers ready when Chromium was already there", async () => {
    const t = setup({ installBrowser: async () => undefined });
    const response = await t.app.request("/browser/install", { method: "POST" });
    expect(await response.json()).toEqual({ browser: { state: "ready" } });
  });
});

describe("localBrowserState", () => {
  const failed = { status: "failed", error: "Download failed", attempts: 4 } as const;

  it("is ready once the browser is there, though the Inspector's own install failed", async () => {
    expect(await localBrowserState(failed, async () => true)).toEqual({ state: "ready" });
    expect(await localBrowserState(failed, async () => false)).toEqual({ state: "failed", error: "Download failed" });
    expect(await localBrowserState({ status: "idle" }, async () => false)).toEqual({ state: "missing" });
  });
});

describe("localRelayState", () => {
  function fakeRelay(state: WebClientsRelayState, origin?: string) {
    let current = state;
    const relay: WebClientsRelay = {
      origin: () => origin,
      state: () => current,
      ensureOrigin: vi.fn(async () => {
        current = "connecting";
        return "https://qa-abc.tunnels.mcpjam.com";
      }),
    };
    return relay;
  }

  it("opens the tunnel with the bearer when it isn't up", async () => {
    const relay = fakeRelay("unreachable");
    expect(await localRelayState(relay)("member-token")).toBe("connecting");
    expect(relay.ensureOrigin).toHaveBeenCalledWith("member-token");
  });

  it.each(["ready", "replaced"] as const)("says %s without opening it again", async (state) => {
    const relay = fakeRelay(state, "https://qa-abc.tunnels.mcpjam.com");
    expect(await localRelayState(relay)("member-token")).toBe(state);
    expect(relay.ensureOrigin).not.toHaveBeenCalled();
  });

  it("leaves a tunnel that is reconnecting to the relay client", async () => {
    const relay = fakeRelay("connecting", "https://qa-abc.tunnels.mcpjam.com");
    expect(await localRelayState(relay)("member-token")).toBe("connecting");
    expect(relay.ensureOrigin).not.toHaveBeenCalled();
  });
});
