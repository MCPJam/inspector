import { fetchOAuthClientSecret } from "@/lib/apis/hosted-oauth-client-secret-api";
import { WebApiError } from "@/lib/apis/web/base";
import { HOSTED_MODE } from "@/lib/config";
import { readHostedOAuthPendingMarker } from "@/lib/hosted-oauth-callback";
import { isPrivateNetworkUrl } from "@/shared/private-address";

/**
 * Who redeems an OAuth authorization code at the token endpoint.
 *
 * - `backend`: MCPJam's backend. It holds a project's saved client secret,
 *   so the secret never reaches the browser.
 * - `browser`: this Inspector, through its own OAuth proxy. Only it can reach
 *   an authorization server on the user's machine or private network.
 * - `blocked`: the flow needs the project's saved secret, the backend cannot
 *   use the token endpoint, and this user may not read the secret. No route
 *   works without handing the secret to someone who may not see it.
 */
export type TokenExchangeRoute = "backend" | "browser" | "blocked";

export interface TokenExchangeFacts {
  hosted: boolean;
  /** The flow authenticates with a client secret saved on the project server. */
  usesSavedSecret: boolean;
  /** MCPJam's backend can exchange a code at the token endpoint. */
  backendCanExchange: boolean;
  /** This user may read the saved secret. Only asked when the backend can't. */
  canReadSavedSecret?: boolean;
}

/** The project server whose saved client secret a sign-in uses. */
export interface SavedSecretTarget {
  projectId: string;
  serverId: string;
}

/** Where a flow's code is redeemed. Stored with the flow; never the secret. */
export interface TokenExchangePlan {
  route: "backend" | "browser";
  /** Set when the flow uses the project's saved secret. */
  savedSecretTarget?: SavedSecretTarget;
}

const SAVED_OAUTH_SETTINGS_ERROR =
  "Could not load the saved OAuth settings. Reopen the project and try again.";

export const SAVED_SECRET_UNREACHABLE_ERROR =
  "Couldn't sign in because the authorization server for this MCP server isn't reachable over HTTPS from the internet, so MCPJam can't use its saved client secret for you. Ask the person who added the server to make it reachable over HTTPS.";

/** The one rule for where a sign-in's code is exchanged. */
export function decideTokenExchangeRoute(
  facts: TokenExchangeFacts
): TokenExchangeRoute {
  if (facts.hosted) return "backend";
  if (!facts.usesSavedSecret) return "browser";
  if (facts.backendCanExchange) return "backend";
  return facts.canReadSavedSecret ? "browser" : "blocked";
}

/**
 * True when a sign-in for this server may exchange its code on the backend,
 * so the project and server must be pinned across the redirect. The route
 * itself is only known once discovery has found the token endpoint.
 */
export function mayExchangeTokensOnBackend(server: {
  hasClientSecret?: boolean;
}): boolean {
  return HOSTED_MODE || server.hasClientSecret === true;
}

/**
 * True when the backend will exchange a code with a saved secret at this
 * token endpoint. Mirrors its rule for saved secrets (https and not a private
 * address; `assertSavedClientTokenEndpoint` in the backend), and also refuses
 * a single-label name such as a Docker service, which only the user's own
 * network resolves. A public name that resolves privately still passes both
 * sides; that exchange fails on the backend after sign-in.
 */
export function backendCanUseTokenEndpoint(tokenEndpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(tokenEndpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || isPrivateNetworkUrl(url.href)) return false;
  const host = url.hostname.replace(/\.+$/, "");
  return host.startsWith("[") || host.includes(".");
}

/**
 * The project server a saved-secret flow is pinned to. Throws when the pin is
 * missing or names another server, so the secret is only ever used for the
 * server the sign-in started from.
 */
export function readPinnedSavedSecretTarget(input: {
  serverName: string;
  serverUrl: string;
}): SavedSecretTarget {
  const marker = readHostedOAuthPendingMarker();
  if (
    !marker?.projectId ||
    !marker.serverId ||
    marker.surface !== "project" ||
    marker.serverName !== input.serverName ||
    marker.serverUrl !== input.serverUrl
  ) {
    throw new Error(SAVED_OAUTH_SETTINGS_ERROR);
  }
  return { projectId: marker.projectId, serverId: marker.serverId };
}

/**
 * Apply the rule once discovery has found the token endpoint, before the
 * redirect, so a sign-in that can't finish never starts. The saved secret is
 * read only when the backend can't use it, to learn whether this user may;
 * the value is dropped and read again at the callback.
 */
export async function planTokenExchange(input: {
  usesSavedSecret: boolean;
  serverName: string;
  serverUrl: string;
  tokenEndpoint: string;
}): Promise<TokenExchangePlan> {
  const savedSecretTarget = input.usesSavedSecret
    ? readPinnedSavedSecretTarget(input)
    : undefined;
  const backendCanExchange = backendCanUseTokenEndpoint(input.tokenEndpoint);
  const route = decideTokenExchangeRoute({
    hosted: HOSTED_MODE,
    usesSavedSecret: input.usesSavedSecret,
    backendCanExchange,
    ...(savedSecretTarget && !HOSTED_MODE && !backendCanExchange
      ? { canReadSavedSecret: await canReadSavedSecret(savedSecretTarget) }
      : {}),
  });
  if (route === "blocked") throw new Error(SAVED_SECRET_UNREACHABLE_ERROR);
  return { route, ...(savedSecretTarget ? { savedSecretTarget } : {}) };
}

/** Whether this user may read the saved secret; 403 means they may not. */
async function canReadSavedSecret(target: SavedSecretTarget): Promise<boolean> {
  try {
    await readSavedClientSecret(target);
    return true;
  } catch (error) {
    if (error instanceof WebApiError && error.status === 403) return false;
    throw error;
  }
}

/** The saved secret, for one browser exchange. Callers keep it in memory only. */
export async function readSavedClientSecret(
  target: SavedSecretTarget
): Promise<string> {
  const { clientSecret } = await fetchOAuthClientSecret(target);
  return clientSecret;
}
