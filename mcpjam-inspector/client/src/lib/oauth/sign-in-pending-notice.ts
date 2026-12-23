import { toast } from "@/lib/toast";
import {
  getPendingSignIn,
  showSignInDialog,
  type PendingSignIn,
} from "./sign-in-claims";

type PendingServer = Parameters<typeof getPendingSignIn>[0];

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
  const pending = getPendingSignIn(server);
  if (pending?.fromAnotherTab) {
    return "Sign-in already in progress in another tab.";
  }
  return pending?.phase === "browser"
    ? `Sign-in for ${name} is already open. Finish it in your browser.`
    : `${name} is still connecting. Try again when it finishes.`;
}

/** Answer a refused second sign-in with the dialog of the one under way. */
export function notifySignInPending(server: PendingServer): void {
  if (!showSignInDialog(server)) toast.info(signInPendingMessage(server));
}
