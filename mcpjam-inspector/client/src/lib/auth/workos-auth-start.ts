import { isLoopbackOAuthUrl } from "@mcpjam/sdk/browser";
import { detectInAppBrowser } from "@/shared/in-app-browser";
import { useInAppBrowserSignInStore } from "@/stores/in-app-browser-sign-in-store";
import { useWorkosAuthUnavailableStore } from "@/stores/workos-auth-unavailable-store";
import {
  trackSignInFailedBeforeRedirect,
  trackSignInStarted,
  type SignInAttempt,
} from "./signin-tracking";

export type WorkosAuthStartResult = "started" | "blocked";

export function isUnsupportedWorkosAuthOrigin(origin: string): boolean {
  return (
    origin !== "null" &&
    new URL(origin).protocol === "http:" &&
    !isLoopbackOAuthUrl(origin)
  );
}

export async function startWorkosAuth(
  start: () => void | Promise<void>,
  attempt: SignInAttempt,
  origin = globalThis.location.origin,
  userAgent = globalThis.navigator?.userAgent ?? "",
): Promise<WorkosAuthStartResult> {
  const attemptId = trackSignInStarted(attempt);
  // Production WorkOS only accepts localhost and 127.0.0.1 callbacks, so HTTP
  // elsewhere cannot sign in even when a browser trusts the origin and exposes
  // Web Crypto.
  if (isUnsupportedWorkosAuthOrigin(origin)) {
    trackSignInFailedBeforeRedirect(attemptId, attempt, "insecure_origin");
    useWorkosAuthUnavailableStore.getState().show();
    return "blocked";
  }
  const inAppBrowser = detectInAppBrowser(userAgent);
  if (
    inAppBrowser &&
    !(await useInAppBrowserSignInStore.getState().ask(inAppBrowser))
  ) {
    return "blocked";
  }
  try {
    await start();
  } catch (error) {
    trackSignInFailedBeforeRedirect(attemptId, attempt, "start_error");
    throw error;
  }
  return "started";
}
