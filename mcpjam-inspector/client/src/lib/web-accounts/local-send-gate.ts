import { delay } from "@/lib/delay";
import type { WebClientVendor } from "@/shared/web-clients";
import { webClientName, webClientSite } from "./clients";
import {
  LOCAL_BROWSER_INSTALL_COMMAND,
  type LocalWebClientStatus,
} from "./local-sign-in";

/*
 * Whether a prompt to Claude web or ChatGPT web on this computer can go now,
 * and what it waits for when it can't. A held prompt sends by itself once the
 * Inspector sees the sign-in and the relay is up; anything a person has to
 * fix first hands the prompt back with the reason.
 */

/** What a held prompt waits for, for the line above the composer. */
export type LocalSendWait =
  | { phase: "checking" | "signing_in" | "connecting" }
  | { phase: "installing"; percent?: number };

export type LocalSendOutcome =
  | { kind: "send" }
  | { kind: "failed"; message: string }
  | { kind: "cancelled" };

/** How long a prompt waits for the relay before it is handed back. */
export const RELAY_WAIT_MS = 120_000;
export const STATUS_POLL_MS = 1_000;

export function readyToSend(status: LocalWebClientStatus): boolean {
  return (
    status.browser.state === "ready" &&
    status.signIn === "signed_in" &&
    status.relay === "ready"
  );
}

export function failureText(
  error: unknown,
  fallback = "Couldn't check the sign-in on this computer. Send again.",
): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function localSendWaitLine(
  vendor: WebClientVendor,
  wait: LocalSendWait,
): string {
  const site = webClientSite(vendor);
  switch (wait.phase) {
    case "checking":
      return `Checking your ${site} sign-in. Your message sends next.`;
    case "signing_in":
      return `Sign in to ${site} in the window that opened, then close it. Your message sends after.`;
    case "installing":
      return `Installing the browser for ${webClientName(vendor)}${
        wait.percent === undefined ? "" : ` (${wait.percent}%)`
      }. Your message sends when it finishes.`;
    case "connecting":
      return `Connecting ${site} to this Inspector. Your message sends when it connects.`;
  }
}

export const localSendFailures = {
  closedWithoutSignIn: (vendor: WebClientVendor) =>
    `The ${webClientSite(vendor)} window closed before you signed in, so your message wasn't sent. Send it again to sign in.`,
  inUse: (vendor: WebClientVendor) =>
    `${webClientName(vendor)} is busy with another chat on this computer. Send again when that chat finishes.`,
  browserMissing: (vendor: WebClientVendor) =>
    `${webClientName(vendor)} needs a browser that isn't installed. Run ${LOCAL_BROWSER_INSTALL_COMMAND}, then send again.`,
  relayReplaced: (vendor: WebClientVendor) =>
    `Another MCPJam Inspector on this computer is using ${webClientName(vendor)}, so your message wasn't sent. Close it, restart this one, then send again.`,
  relayUnreachable: (vendor: WebClientVendor) =>
    `${webClientSite(vendor)} can't reach this Inspector, so your message wasn't sent. Check your internet connection, then send again.`,
};

export interface LocalSendGateDeps {
  vendor: WebClientVendor;
  readStatus: () => Promise<LocalWebClientStatus>;
  /** Opens the sign-in window; answers when it closes. */
  signIn: () => Promise<LocalWebClientStatus>;
  onWait: (wait: LocalSendWait) => void;
  signal: AbortSignal;
  /** Open the sign-in window first, as after a turn the site signed out. */
  signInFirst?: boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Waits until the prompt can go, it can't, or the person cancels. */
export async function waitUntilSendable(
  deps: LocalSendGateDeps,
): Promise<LocalSendOutcome> {
  const { vendor, signal } = deps;
  const sleep = deps.sleep ?? delay;
  const now = deps.now ?? Date.now;
  const failed = (message: string): LocalSendOutcome => ({
    kind: "failed",
    message,
  });
  let relaySince: number | undefined;
  let windowOpened = false;
  let next: LocalWebClientStatus | undefined;

  for (let first = true; ; first = false) {
    if (signal.aborted) return { kind: "cancelled" };
    let status: LocalWebClientStatus;
    try {
      // A window that closed signed out already said no; another one would loop.
      if (
        (first && deps.signInFirst) ||
        (next?.signIn === "signed_out" && !windowOpened)
      ) {
        deps.onWait({ phase: "signing_in" });
        windowOpened = true;
        status = await deps.signIn();
        if (status.signIn === "signed_out" && !signal.aborted)
          return failed(localSendFailures.closedWithoutSignIn(vendor));
      } else {
        status = next ?? (await deps.readStatus());
      }
    } catch (error) {
      return signal.aborted
        ? { kind: "cancelled" }
        : failed(failureText(error));
    }
    if (signal.aborted) return { kind: "cancelled" };
    next = undefined;

    if (status.browser.state === "installing") {
      deps.onWait({ phase: "installing", percent: status.browser.percent });
    } else if (
      status.browser.state !== "ready" ||
      status.signIn === "browser_missing"
    ) {
      return failed(localSendFailures.browserMissing(vendor));
    } else if (status.relay === "replaced") {
      // It stays taken until this Inspector restarts, so waiting won't help.
      return failed(localSendFailures.relayReplaced(vendor));
    } else if (status.signIn === "in_use") {
      return failed(localSendFailures.inUse(vendor));
    } else if (status.signIn === "signed_out") {
      if (windowOpened)
        return failed(localSendFailures.closedWithoutSignIn(vendor));
      next = status;
      continue;
    } else if (status.signIn === "checking") {
      deps.onWait({ phase: "checking" });
    } else if (status.relay === "ready") {
      return { kind: "send" };
    } else {
      relaySince ??= now();
      if (now() - relaySince >= RELAY_WAIT_MS)
        return failed(localSendFailures.relayUnreachable(vendor));
      deps.onWait({ phase: "connecting" });
    }
    await sleep(STATUS_POLL_MS);
  }
}
