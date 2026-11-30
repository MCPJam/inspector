import { isLoopbackOAuthUrl } from "@mcpjam/sdk/browser";
import { detectInAppBrowser } from "@/shared/in-app-browser";
import { useInAppBrowserSignInStore } from "@/stores/in-app-browser-sign-in-store";
import { useWorkosAuthUnavailableStore } from "@/stores/workos-auth-unavailable-store";

/** `deferred`: the in-app browser prompt holds sign-in and may still start it. */
export type WorkosAuthStartResult = "started" | "blocked" | "deferred";

export function isUnsupportedWorkosAuthOrigin(origin: string): boolean {
  return (
    origin !== "null" &&
    new URL(origin).protocol === "http:" &&
    !isLoopbackOAuthUrl(origin)
  );
}

export async function startWorkosAuth(
  start: () => void | Promise<void>,
  origin = globalThis.location.origin,
  userAgent = globalThis.navigator?.userAgent ?? "",
): Promise<WorkosAuthStartResult> {
  // WorkOS production callbacks require HTTPS outside loopback, even if a
  // browser exposes Web Crypto on an explicitly trusted HTTP origin.
  if (isUnsupportedWorkosAuthOrigin(origin)) {
    useWorkosAuthUnavailableStore.getState().show();
    return "blocked";
  }
  const inAppBrowser = detectInAppBrowser(userAgent);
  if (inAppBrowser) {
    useInAppBrowserSignInStore.getState().show(inAppBrowser, start);
    return "deferred";
  }
  await start();
  return "started";
}
