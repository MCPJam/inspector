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
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    act(() => notifySignInPending("calendar"));

    expect(screen.getByRole("alertdialog")).toHaveTextContent("calendar");
    expect(info).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
    info.mockRestore();
  });
});

describe("Cancel and retry", () => {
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
