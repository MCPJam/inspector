import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  abandonSignIns,
  cancelAndRetrySignIn,
  cancelSignIn,
  finishSignIn,
  getPendingSignIn,
  registerSignInProject,
  resetSignInsForTests,
  showSignInDialog,
  withSignIn,
} from "../sign-in-claims";
import { isCanceledSignIn } from "../canceled-sign-ins";
import { notifySignInPending } from "../sign-in-pending-notice";
import { PendingSignInDialog } from "@/components/connection/AutoOAuthAuthorizationDialog";
import { toast } from "@/lib/toast";

vi.mock("@/lib/apis/web/context", () => ({
  tryResolveProjectServer: () => null,
}));

const clearStored = vi.fn();

/** A sign-in that gets as far as an open browser tab. */
function openBrowser(
  serverName: string,
  state: string,
  overrides: Partial<Parameters<typeof withSignIn>[0]> = {},
) {
  return withSignIn(
    { serverName, restart: vi.fn(), ...overrides },
    () => "refused",
    async ({ control }) => {
      control.onStart?.(clearStored);
      control.onAuthorizationState?.(state);
      control.onBrowserOpened?.();
      return "opened";
    },
  );
}

beforeEach(() => {
  localStorage.clear();
  registerSignInProject(() => "p1");
});
afterEach(resetSignInsForTests);

describe("one sign-in at a time per server", () => {
  it("refuses a second attempt before it runs anything", async () => {
    await openBrowser("mail", "first");
    const run = vi.fn();
    await expect(
      withSignIn({ serverName: "mail", restart: vi.fn() }, () => "refused", run),
    ).resolves.toBe("refused");
    expect(run).not.toHaveBeenCalled();
    expect(isCanceledSignIn("first")).toBe(false);
  });

  it("claims the server before the first await", () => {
    void withSignIn(
      { serverName: "mail", restart: vi.fn() },
      () => undefined,
      () => new Promise<undefined>(() => {}),
    );
    expect(getPendingSignIn("mail")?.phase).toBe("connecting");
  });

  it("leaves other servers and the same name in another project alone", async () => {
    await openBrowser("mail", "first");
    await expect(openBrowser("calendar", "other")).resolves.toBe("opened");
    await expect(
      openBrowser("mail", "elsewhere", { projectId: "p2" }),
    ).resolves.toBe("opened");
  });

  it("matches a renamed server by its id", async () => {
    await openBrowser("mail", "first", { serverId: "srv_1" });
    await expect(
      openBrowser("mail (plugin)", "second", { serverId: "srv_1" }),
    ).resolves.toBe("refused");
    await expect(
      openBrowser("mail", "third", { serverId: "srv_2" }),
    ).resolves.toBe("opened");
  });

  it.each([
    ["returns without a browser", async () => "failed"],
    [
      "throws",
      async () => {
        throw new Error("blocked");
      },
    ],
  ])("releases the server when the attempt %s", async (_, run) => {
    await withSignIn(
      { serverName: "mail", restart: vi.fn() },
      () => "refused",
      async ({ control }) => {
        control.onStart?.(clearStored);
        return run();
      },
    ).catch(() => undefined);
    expect(getPendingSignIn("mail")).toBeUndefined();
  });

  it("lets a save take over a connect, but not an open sign-in", async () => {
    let current: (() => boolean) | undefined;
    void withSignIn(
      { serverName: "mail", restart: vi.fn() },
      () => undefined,
      ({ isCurrent }) => {
        current = isCurrent;
        return new Promise<undefined>(() => {});
      },
    );
    await expect(
      openBrowser("mail", "save", { replacesConnect: true }),
    ).resolves.toBe("opened");
    expect(current?.()).toBe(false);
    await expect(
      openBrowser("mail", "again", { replacesConnect: true }),
    ).resolves.toBe("refused");
  });
});

describe("answering a refused attempt", () => {
  it("reopens the pending sign-in's dialog without a second way to restart", async () => {
    const info = vi.spyOn(toast, "info").mockReturnValue("");
    const restart = vi.fn();
    await openBrowser("mail", "first", { restart });
    await openBrowser("calendar", "other");
    render(createElement(PendingSignInDialog));
    for (const _ of ["mail", "calendar"])
      fireEvent.click(
        screen.getByRole("button", { name: "Finish in browser" }),
      );
    expect(screen.queryByRole("alertdialog")).toBeNull();

    act(() => notifySignInPending("calendar"));

    expect(screen.getByRole("alertdialog")).toHaveTextContent("calendar");
    expect(info).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
    info.mockRestore();
  });
});

describe("Restart sign-in", () => {
  it("drops the old answer and restarts exactly once on a double click", async () => {
    const restart = vi.fn(() => void openBrowser("mail", "second"));
    await openBrowser("mail", "first", { restart });
    cancelAndRetrySignIn("mail");
    // The new sign-in is waiting too, so only its own restart may run now.
    cancelAndRetrySignIn("calendar");
    expect(restart).toHaveBeenCalledTimes(1);
    expect(clearStored).toHaveBeenCalledExactlyOnceWith("first");
    expect(isCanceledSignIn("first")).toBe(true);
    expect(isCanceledSignIn("second")).toBe(false);
    expect(getPendingSignIn("mail")?.phase).toBe("browser");
  });

  it("does nothing while a sign-in is starting or finishing", async () => {
    const restart = vi.fn();
    void withSignIn(
      { serverName: "mail", restart },
      () => undefined,
      ({ control }) => {
        control.onStart?.(clearStored);
        return new Promise<undefined>(() => {});
      },
    );
    cancelAndRetrySignIn("mail");
    await openBrowser("calendar", "answered", { restart });
    finishSignIn("answered");
    cancelAndRetrySignIn("calendar");
    expect(restart).not.toHaveBeenCalled();
  });

  it("tells the restarted sign-in that the person already agreed", async () => {
    const seen: boolean[] = [];
    const restart = () =>
      void withSignIn(
        { serverName: "mail", restart: vi.fn() },
        () => undefined,
        async ({ restarted }) => void seen.push(restarted),
      );
    await openBrowser("mail", "first", { restart });
    cancelAndRetrySignIn("mail");
    expect(seen).toEqual([true]);
  });
});

describe("ending a sign-in", () => {
  it("holds the server until the answer is exchanged", async () => {
    await openBrowser("mail", "first");
    const release = finishSignIn("first");
    expect(getPendingSignIn("mail")?.phase).toBe("finishing");
    release();
    expect(getPendingSignIn("mail")).toBeUndefined();
  });

  it("ignores an answer to some other sign-in", async () => {
    await openBrowser("mail", "first");
    finishSignIn("unknown")();
    expect(getPendingSignIn("mail")?.phase).toBe("browser");
  });

  it("expires, and rejects the late answer only once something replaced it", async () => {
    vi.useFakeTimers();
    const onAbandoned = vi.fn();
    await openBrowser("mail", "first", { onAbandoned });
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(onAbandoned).toHaveBeenCalledExactlyOnceWith("expired");
    expect(getPendingSignIn("mail")).toBeUndefined();
    expect(isCanceledSignIn("first")).toBe(false);
    await openBrowser("mail", "second");
    expect(isCanceledSignIn("first")).toBe(true);
  });

  it("is abandoned by the Back button", async () => {
    const onAbandoned = vi.fn();
    await openBrowser("mail", "first", { onAbandoned });
    abandonSignIns();
    expect(onAbandoned).toHaveBeenCalledExactlyOnceWith("back");
    await expect(openBrowser("mail", "second")).resolves.toBe("opened");
  });

  it("keeps adding an account when its server disconnects, not when it is removed", async () => {
    await openBrowser("mail", "first", { keepsConnection: true });
    cancelSignIn("mail");
    expect(getPendingSignIn("mail")).toBeDefined();
    cancelSignIn("mail", { includeCredentials: true });
    expect(getPendingSignIn("mail")).toBeUndefined();
  });
});

function seedOtherTabSignIn(overrides: {
  serverName?: string;
  projectId?: string | null;
  serverId?: string | null;
  state?: string;
  phase?: "opening" | "browser" | "finishing";
  claimId?: string;
} = {}) {
  const serverName = overrides.serverName ?? "mail";
  const state = overrides.state ?? "tab1-state";
  const now = Date.now();
  localStorage.setItem(
    "mcp-active-sign-ins",
    JSON.stringify([
      {
        claimId: overrides.claimId ?? "other-tab-claim-1",
        tabId: "other-tab-id",
        projectId: overrides.projectId === undefined ? "p1" : overrides.projectId,
        serverId: overrides.serverId ?? null,
        serverName,
        phase: overrides.phase ?? "browser",
        keepsConnection: false,
        state,
        startedAt: now,
        expiresAt: now + 10 * 60 * 1000,
      },
    ]),
  );
  localStorage.setItem(`mcp-oauth-issued-state-${serverName}`, state);
  localStorage.setItem(`mcp-verifier-${serverName}`, "tab1-verifier");
  localStorage.setItem(`mcp-oauth-flow-state-${serverName}`, JSON.stringify({ state }));
  localStorage.setItem("mcp-oauth-pending", serverName);
}

describe("cross-tab sign-in protection", () => {
  it("uses Web Crypto for distinct claim IDs without randomUUID", async () => {
    const getRandomValues = vi.fn(crypto.getRandomValues.bind(crypto));
    vi.stubGlobal("crypto", { getRandomValues });
    try {
      await openBrowser("mail", "first");
      await openBrowser("calendar", "second");
      const claims = JSON.parse(localStorage.getItem("mcp-active-sign-ins") ?? "[]");
      expect(getRandomValues).toHaveBeenCalledTimes(2);
      expect(claims[0].claimId).not.toBe(claims[1].claimId);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows the modal with other-tab copy before starting another OAuth request, and Finish in other tab keeps tab 1 intact", async () => {
    seedOtherTabSignIn({ serverName: "mail", state: "tab1-state" });
    render(createElement(PendingSignInDialog));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    const run = vi.fn();
    const retry = vi.fn();
    await expect(
      withSignIn({ serverName: "mail", restart: retry }, () => {
        notifySignInPending("mail");
        return "refused";
      }, run),
    ).resolves.toBe("refused");

    expect(run).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Sign-in already in progress in another tab.",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Finish in other tab" }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(isCanceledSignIn("tab1-state")).toBe(false);
    expect(localStorage.getItem("mcp-oauth-issued-state-mail")).toBe("tab1-state");
    expect(getPendingSignIn("mail")).toMatchObject({
      phase: "browser",
      fromAnotherTab: true,
    });

    // Tab 1 can still finish signing in on its callback page load.
    const release = finishSignIn("tab1-state", { serverName: "mail" });
    expect(getPendingSignIn("mail")?.phase).toBe("finishing");
    release();
    expect(getPendingSignIn("mail")).toBeUndefined();
  });

  it("Switch to this tab cancels tab 1, starts one new sign-in in tab 2, and rejects late replies from tab 1", async () => {
    seedOtherTabSignIn({ serverName: "mail", state: "tab1-state" });
    render(createElement(PendingSignInDialog));

    const startTab2 = vi.fn(() => void openBrowser("mail", "tab2-state"));
    act(() => {
      expect(showSignInDialog("mail", startTab2)).toBe(true);
    });
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Sign-in already in progress in another tab.",
    );

    fireEvent.click(screen.getByRole("button", { name: /Switch to this tab/ }));

    expect(startTab2).toHaveBeenCalledTimes(1);
    expect(isCanceledSignIn("tab1-state")).toBe(true);
    expect(isCanceledSignIn("tab2-state")).toBe(false);
    expect(localStorage.getItem("mcp-oauth-issued-state-mail")).toBeNull();
    expect(localStorage.getItem("mcp-verifier-mail")).toBeNull();
    expect(localStorage.getItem("mcp-oauth-flow-state-mail")).toBeNull();
    expect(localStorage.getItem("mcp-oauth-pending")).toBeNull();
    expect(getPendingSignIn("mail")).toMatchObject({
      phase: "browser",
      fromAnotherTab: false,
    });
  });

  it("leaves other servers and other projects unaffected", async () => {
    seedOtherTabSignIn({ serverName: "mail", projectId: "p1", state: "tab1-state" });
    await expect(openBrowser("calendar", "cal-state")).resolves.toBe("opened");
    await expect(
      openBrowser("mail", "p2-state", { projectId: "p2" }),
    ).resolves.toBe("opened");
    expect(isCanceledSignIn("tab1-state")).toBe(false);
  });

  it("closes tab 2's open modal when tab 1 finishes in another tab", () => {
    seedOtherTabSignIn({ serverName: "mail", state: "tab1-state" });
    render(createElement(PendingSignInDialog));
    act(() => {
      expect(showSignInDialog("mail", vi.fn())).toBe(true);
    });
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    act(() => {
      localStorage.removeItem("mcp-active-sign-ins");
      window.dispatchEvent(
        new StorageEvent("storage", { key: "mcp-active-sign-ins" }),
      );
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("clears a stored cross-tab claim on a denied callback with only state", () => {
    seedOtherTabSignIn({ serverName: "mail", state: "tab1-state" });
    finishSignIn("tab1-state")();
    expect(getPendingSignIn("mail")).toBeUndefined();
  });

  it("releases a reloaded tab's finishing claim when an expired callback arrives without state", () => {
    seedOtherTabSignIn({
      serverName: "mail",
      state: "reloaded-state",
      phase: "finishing",
    });
    expect(getPendingSignIn("mail")?.phase).toBe("finishing");

    finishSignIn(null, { serverName: "mail" })();
    expect(getPendingSignIn("mail")).toBeUndefined();
  });

  it("does not open a cross-tab retry dialog when no restart action is available", () => {
    seedOtherTabSignIn({ serverName: "mail", state: "tab1-state" });
    expect(showSignInDialog("mail")).toBe(false);
    expect(getPendingSignIn("mail")?.fromAnotherTab).toBe(true);
  });
});
