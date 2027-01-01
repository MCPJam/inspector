import { describe, expect, it, vi } from "vitest";
import {
  localSendFailures,
  localSendWaitLine,
  RELAY_WAIT_MS,
  STATUS_POLL_MS,
  waitUntilSendable,
  type LocalSendWait,
} from "../local-send-gate";
import type { LocalWebClientStatus } from "../local-sign-in";

const status = (
  change: Partial<LocalWebClientStatus> = {},
): LocalWebClientStatus => ({
  signIn: "signed_in",
  browser: { state: "ready" },
  relay: "ready",
  ...change,
});

/** Statuses answered in order; the last one repeats. */
function gate(
  answers: LocalWebClientStatus[],
  options: {
    signIn?: () => Promise<LocalWebClientStatus>;
    signInFirst?: boolean;
    signal?: AbortSignal;
  } = {},
) {
  let clock = 0;
  const waits: LocalSendWait[] = [];
  const queue = [...answers];
  const readStatus = vi.fn(async () =>
    queue.length > 1 ? queue.shift()! : queue[0],
  );
  const signIn = vi.fn(options.signIn ?? (async () => status()));
  const outcome = waitUntilSendable({
    vendor: "claude",
    readStatus,
    signIn,
    onWait: (wait) => waits.push(wait),
    signal: options.signal ?? new AbortController().signal,
    signInFirst: options.signInFirst,
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
  });
  return { outcome, waits, readStatus, signIn, elapsed: () => clock };
}

describe("waitUntilSendable", () => {
  it("sends at once when signed in and the relay is ready", async () => {
    const run = gate([status()]);
    await expect(run.outcome).resolves.toEqual({ kind: "send" });
    expect(run.waits).toEqual([]);
    expect(run.signIn).not.toHaveBeenCalled();
  });

  it("waits out a sign-in check, then sends", async () => {
    const run = gate([status({ signIn: "checking" }), status()]);
    await expect(run.outcome).resolves.toEqual({ kind: "send" });
    expect(run.waits).toEqual([{ phase: "checking" }]);
  });

  it("opens the sign-in window when signed out and sends once signed in", async () => {
    const run = gate([status({ signIn: "signed_out" })]);
    await expect(run.outcome).resolves.toEqual({ kind: "send" });
    expect(run.signIn).toHaveBeenCalledOnce();
    expect(run.waits).toEqual([{ phase: "signing_in" }]);
  });

  it("hands the prompt back when the window closed without a sign-in", async () => {
    const run = gate([status({ signIn: "signed_out" })], {
      signIn: async () => status({ signIn: "signed_out" }),
    });
    await expect(run.outcome).resolves.toEqual({
      kind: "failed",
      message: localSendFailures.closedWithoutSignIn("claude"),
    });
    expect(run.signIn).toHaveBeenCalledOnce();
  });

  it("says why when the sign-in window couldn't open", async () => {
    const run = gate([status({ signIn: "signed_out" })], {
      signIn: async () => {
        throw new Error(
          "Another window or turn is using the Claude web browser.",
        );
      },
    });
    await expect(run.outcome).resolves.toEqual({
      kind: "failed",
      message: "Another window or turn is using the Claude web browser.",
    });
  });

  it("hands the prompt back while another chat uses the profile", async () => {
    const run = gate([status({ signIn: "in_use" })]);
    await expect(run.outcome).resolves.toEqual({
      kind: "failed",
      message: localSendFailures.inUse("claude"),
    });
  });

  it("waits for the browser to install, then sends", async () => {
    const run = gate([
      status({
        signIn: "browser_missing",
        browser: { state: "installing", percent: 40 },
      }),
      status(),
    ]);
    await expect(run.outcome).resolves.toEqual({ kind: "send" });
    expect(run.waits).toEqual([{ phase: "installing", percent: 40 }]);
  });

  it.each(["missing", "failed"] as const)(
    "hands the prompt back when the browser is %s",
    async (state) => {
      const run = gate([
        status({ signIn: "browser_missing", browser: { state } }),
      ]);
      await expect(run.outcome).resolves.toEqual({
        kind: "failed",
        message: localSendFailures.browserMissing("claude"),
      });
    },
  );

  it("points to the pane's install button when Chromium is missing", () => {
    expect(localSendFailures.browserMissing("chatgpt")).toBe(
      "ChatGPT web needs Chromium. Install it from the browser pane, then send again.",
    );
  });

  it("waits for the relay to connect, then sends", async () => {
    const run = gate([
      status({ relay: "connecting" }),
      status({ relay: "unreachable" }),
      status(),
    ]);
    await expect(run.outcome).resolves.toEqual({ kind: "send" });
    expect(run.waits).toEqual([
      { phase: "connecting" },
      { phase: "connecting" },
    ]);
  });

  it("hands the prompt back after two minutes without the relay", async () => {
    const run = gate([status({ relay: "unreachable" })]);
    await expect(run.outcome).resolves.toEqual({
      kind: "failed",
      message: localSendFailures.relayUnreachable("claude"),
    });
    expect(run.elapsed()).toBe(RELAY_WAIT_MS);
    expect(run.readStatus).toHaveBeenCalledTimes(
      RELAY_WAIT_MS / STATUS_POLL_MS + 1,
    );
  });

  it.each(["signed_in", "signed_out"] as const)(
    "hands a %s prompt back at once when another Inspector took the relay",
    async (signIn) => {
      const run = gate([status({ relay: "replaced", signIn })]);
      await expect(run.outcome).resolves.toEqual({
        kind: "failed",
        message: localSendFailures.relayReplaced("claude"),
      });
      expect(run.elapsed()).toBe(0);
      expect(run.signIn).not.toHaveBeenCalled();
    },
  );

  it("says what the status route said when it fails", async () => {
    const outcome = waitUntilSendable({
      vendor: "claude",
      readStatus: async () => {
        throw new Error(
          "Claude web and ChatGPT web are off for this Inspector.",
        );
      },
      signIn: async () => status(),
      onWait: () => undefined,
      signal: new AbortController().signal,
    });
    await expect(outcome).resolves.toEqual({
      kind: "failed",
      message: "Claude web and ChatGPT web are off for this Inspector.",
    });
  });

  it("opens the window first after the site signed out mid-turn", async () => {
    const run = gate([status()], { signInFirst: true });
    await expect(run.outcome).resolves.toEqual({ kind: "send" });
    expect(run.signIn).toHaveBeenCalledOnce();
    // The window's answer is the status: nothing is read before it.
    expect(run.readStatus).not.toHaveBeenCalled();
  });

  it("stops when cancelled", async () => {
    const controller = new AbortController();
    let close: (value: LocalWebClientStatus) => void = () => undefined;
    const run = gate([status({ signIn: "signed_out" })], {
      signal: controller.signal,
      signIn: () => new Promise((resolve) => (close = resolve)),
    });
    await vi.waitFor(() => expect(run.signIn).toHaveBeenCalled());
    controller.abort();
    close(status());
    await expect(run.outcome).resolves.toEqual({ kind: "cancelled" });
  });
});

describe("localSendWaitLine", () => {
  it("says what the prompt waits for", () => {
    expect(localSendWaitLine("chatgpt", { phase: "signing_in" })).toBe(
      "Sign in to chatgpt.com in the window that opened, then close it. Your message sends after.",
    );
    expect(
      localSendWaitLine("claude", { phase: "installing", percent: 42 }),
    ).toBe(
      "Installing the browser for Claude web (42%). Your message sends when it finishes.",
    );
    expect(localSendWaitLine("claude", { phase: "installing" })).toBe(
      "Installing the browser for Claude web. Your message sends when it finishes.",
    );
  });
});
