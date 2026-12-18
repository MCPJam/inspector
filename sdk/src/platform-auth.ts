import { resolve } from "node:path";
import { awaitWithSignal } from "./abort-signal.js";
import { PlatformAuthConnectionError } from "./platform-auth-errors.js";
import {
  readStoredAuth,
  writeStoredAuth,
  type StoredPlatformAuth,
} from "./platform-auth-store.js";
export {
  clearStoredAuth,
  getAuthFilePath,
  readStoredAuth,
  writeStoredAuth,
} from "./platform-auth-store.js";
export type {
  StoredPlatformAuth,
  AuthStorePathOptions,
} from "./platform-auth-store.js";
const TOKEN_REFRESH_SKEW_MS = 60_000;
// A timed-out reader leaves the exchange alive to save the rotated token.
// A stalled provider must still release its slot for a later sign-in.
const REFRESH_EXCHANGE_TIMEOUT_MS = 120_000;
const pendingRefreshes = new Map<string, Promise<StoredPlatformAuth>>();
const MISSING_CLOUD_CREDENTIAL_MESSAGE =
  "Not logged in. Run `mcpjam cloud login`, or pass an sk_ API key via --api-key / MCPJAM_API_KEY.";

export async function getOAuthAccessToken(deps: {
  authFilePath: string;
  fetchFn?: typeof fetch;
  now?: () => number;
}): Promise<string> {
  const stored = readStoredAuth(deps.authFilePath);
  if (!stored) {
    throw new Error(MISSING_CLOUD_CREDENTIAL_MESSAGE);
  }

  const now = deps.now ?? Date.now;
  const expiresSoon =
    stored.expiresAt !== undefined &&
    stored.expiresAt - now() <= TOKEN_REFRESH_SKEW_MS;
  if (!expiresSoon) {
    return stored.accessToken;
  }

  if (!stored.refreshToken) {
    throw new Error("Login expired. Run `mcpjam cloud login` again.");
  }

  const path = resolve(deps.authFilePath);
  let refresh = pendingRefreshes.get(path);
  if (!refresh) {
    // A caller timeout must not launch another exchange with the same rotating
    // token. Finish and persist the first exchange, including after timeout.
    refresh = refreshStoredAuth(stored, deps).finally(() => {
      pendingRefreshes.delete(path);
    });
    pendingRefreshes.set(path, refresh);
  }
  const refreshed = await refresh;
  return refreshed.accessToken;
}

async function refreshStoredAuth(
  stored: StoredPlatformAuth,
  deps: { authFilePath: string; fetchFn?: typeof fetch; now?: () => number }
): Promise<StoredPlatformAuth> {
  const tokens = await exchangePlatformToken(
    stored.tokenEndpoint,
    {
      grant_type: "refresh_token",
      client_id: stored.clientId,
      refresh_token: stored.refreshToken!,
    },
    deps.fetchFn ?? fetch,
    "Token refresh failed. Run `mcpjam cloud login` again.",
    deps.now,
    AbortSignal.timeout(REFRESH_EXCHANGE_TIMEOUT_MS)
  );

  const refreshed: StoredPlatformAuth = {
    ...stored,
    accessToken: tokens.accessToken,
    // AuthKit rotates refresh tokens; keep the old one only if none returned.
    ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
    ...(tokens.expiresAt !== undefined ? { expiresAt: tokens.expiresAt } : {}),
  };
  await writeStoredAuth(refreshed, deps.authFilePath);
  return refreshed;
}

export async function exchangePlatformToken(
  tokenEndpoint: string,
  params: Record<string, string>,
  fetchFn: typeof fetch,
  failureMessage: string,
  now: () => number = Date.now,
  signal?: AbortSignal
): Promise<{ accessToken: string; refreshToken?: string; expiresAt?: number }> {
  let response: Response;
  try {
    response = await awaitWithSignal(
      fetchFn(tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params).toString(),
        ...(signal ? { signal } : {}),
      }),
      signal
    );
  } catch (error) {
    throw new PlatformAuthConnectionError(
      `${failureMessage} Could not reach ${tokenEndpoint}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error }
    );
  }

  const body = (await awaitWithSignal(
    response.json().catch(() => null),
    signal
  )) as Record<string, unknown> | null;
  if (!response.ok || typeof body?.access_token !== "string") {
    const detail =
      typeof body?.error_description === "string"
        ? body.error_description
        : typeof body?.error === "string"
          ? body.error
          : `HTTP ${response.status}`;
    throw new Error(`${failureMessage} (${detail})`);
  }

  return {
    accessToken: body.access_token,
    ...(typeof body.refresh_token === "string"
      ? { refreshToken: body.refresh_token }
      : {}),
    ...(typeof body.expires_in === "number" && Number.isFinite(body.expires_in)
      ? { expiresAt: now() + body.expires_in * 1000 }
      : {}),
  };
}
