import { webPost } from "@/lib/apis/web/base";
import { authFetch } from "@/lib/session-token";
import type { WebClientVendor } from "@/shared/web-clients";

/*
 * A local Inspector's sign-in routes for Claude web and ChatGPT web
 * (`server/services/web-clients/local-sign-in.ts`). The profile on this
 * computer is the account, so these read and open it; nothing is saved to a
 * project.
 */

export type LocalSignInState =
  "checking" | "signed_in" | "signed_out" | "in_use" | "browser_missing";

/** `error` is the installer's reason, on `failed` only. */
export type LocalBrowserState = {
  state: "ready" | "installing" | "missing" | "failed";
  percent?: number;
  error?: string;
};

/**
 * Whether the vendor's app can reach this Inspector's connectors. `replaced`:
 * another Inspector on this computer took the address.
 */
export type LocalRelayState =
  "connecting" | "ready" | "unreachable" | "replaced";

export type LocalWebClientStatus = {
  signIn: LocalSignInState;
  browser: LocalBrowserState;
  relay: LocalRelayState;
};

/** The command that installs the browser a local sign-in and turn use. */
export const LOCAL_BROWSER_INSTALL_COMMAND = "npx playwright install chromium";

const vendorPath = (vendor: WebClientVendor) =>
  `/api/web-clients/local/${encodeURIComponent(vendor)}`;

async function errorOf(response: Response, fallback: string): Promise<Error> {
  let body: { error?: unknown } | null = null;
  try {
    body = (await response.json()) as { error?: unknown } | null;
  } catch (error) {
    // A body that isn't JSON says nothing the fallback doesn't.
    console.debug(
      "[web-clients] the local status error had no JSON body",
      error,
    );
  }
  return new Error(
    typeof body?.error === "string" && body.error.trim()
      ? body.error
      : fallback,
  );
}

/** The profile's sign-in, browser and relay, as the Inspector last checked. */
export async function readLocalWebClientStatus(
  vendor: WebClientVendor,
  signal?: AbortSignal,
): Promise<LocalWebClientStatus> {
  const response = await authFetch(`${vendorPath(vendor)}/status`, { signal });
  if (!response.ok)
    throw await errorOf(
      response,
      "Couldn't check the sign-in on this computer. Try again.",
    );
  return (await response.json()) as LocalWebClientStatus;
}

/**
 * Opens the vendor's sign-in window on this computer. Answers once the
 * person closes it, with the sign-in the window left.
 */
export function signInLocalWebClient(vendor: WebClientVendor) {
  return webPost<Record<string, never>, LocalWebClientStatus>(
    `${vendorPath(vendor)}/sign-in`,
    {},
  );
}

/**
 * Installs the Chromium that local sign-ins and turns use, or joins the
 * install already running. Answers at once; the status reports progress.
 */
export function installLocalBrowser() {
  return webPost<Record<string, never>, { browser: LocalBrowserState }>(
    "/api/web-clients/local/browser/install",
    {},
  );
}

/** Raises the sign-in window that is open. */
export function showLocalWebClientSignIn(vendor: WebClientVendor) {
  return webPost<Record<string, never>, null>(
    `${vendorPath(vendor)}/sign-in/show`,
    {},
  );
}
