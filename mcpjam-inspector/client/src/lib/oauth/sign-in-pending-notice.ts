import { toast } from "@/lib/toast";
import {
  cancelAndRetrySignIn,
  getPendingSignIn,
  type PendingSignIn,
} from "./sign-in-claims";

type PendingServer = Parameters<typeof cancelAndRetrySignIn>[0];

export const CANCEL_AND_RETRY_LABEL = "Cancel and retry";

/** A plain connect needs no notice until its sign-in opens. */
export function showsSignInNotice(pending: PendingSignIn): boolean {
  return (
    pending.restarted ||
    pending.phase === "browser" ||
    pending.phase === "finishing"
  );
}

export function signInProgressLabel(pending: PendingSignIn): string {
  return pending.phase === "browser"
    ? "Authorizing in browser..."
    : pending.phase === "finishing"
      ? "Finishing sign-in..."
      : "Connecting...";
}

export function signInPendingMessage(server: PendingServer): string {
  const name = typeof server === "string" ? server : server.serverName;
  return getPendingSignIn(server)?.phase === "browser"
    ? `Sign-in for ${name} is already open. Finish it in your browser.`
    : `${name} is still connecting. Try again when it finishes.`;
}

/** Say why a second sign-in did not start, with the way out when there is one. */
export function notifySignInPending(server: PendingServer): void {
  toast.info(
    signInPendingMessage(server),
    getPendingSignIn(server)?.phase === "browser"
      ? {
          action: {
            label: CANCEL_AND_RETRY_LABEL,
            onClick: () => cancelAndRetrySignIn(server),
          },
        }
      : undefined,
  );
}
