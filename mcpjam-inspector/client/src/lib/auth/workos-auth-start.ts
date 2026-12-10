import { isLoopbackOAuthUrl } from "@mcpjam/sdk/browser";
import { detectInAppBrowser } from "@/shared/in-app-browser";
import { useInAppBrowserSignInStore } from "@/stores/in-app-browser-sign-in-store";
import { useWorkosAuthUnavailableStore } from "@/stores/workos-auth-unavailable-store";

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
  origin = globalThis.location.origin,
  userAgent = globalThis.navigator?.userAgent ?? "",
): Promise<WorkosAuthStartResult> {
  // Production WorkOS only accepts localhost and 127.0.0.1 callbacks, so HTTP
  // elsewhere cannot sign in even when a browser trusts the origin and exposes
  // Web Crypto.
  if (isUnsupportedWorkosAuthOrigin(origin)) {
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
  await start();
  return "started";
}
