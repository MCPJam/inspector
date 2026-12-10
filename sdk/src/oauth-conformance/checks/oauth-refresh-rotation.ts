import { resolveResourceIndicatorValue } from "../../oauth/resource-policy.js";
import { mergeHeadersForAuthServer } from "../../oauth/state-machines/shared/headers.js";
import type { OAuthFlowState } from "../../oauth/state-machines/types.js";
import type {
  NormalizedOAuthConformanceConfig,
  StepResult,
  TrackedRequestFn,
} from "../types.js";

// ── Refresh token rotation for public clients ─────────────────────────
//
// "For public clients, authorization servers MUST rotate refresh tokens as
// described in OAuth 2.1 Section 4.3.1" (basic/authorization, Token Theft:
// 2025-06-18 and 2025-11-25; basic/authorization/security-considerations in
// 2026-07-28). 2025-03-26 only says rotation SHOULD be enforced.
//
// OAuth 2.1 §4.3.1 (draft-13): rotation means "the authorization server
// issues a new refresh token with every access token refresh response". So
// the check refreshes once and reads the answer: a new, different refresh
// token passes; the same one, or none, fails.
//
// The run keeps the new tokens. A server that rotates has spent the old
// refresh token, and the checks after this one refresh again.

const STEP = "oauth_refresh_token_rotation" as const;

export interface RefreshTokenRotationCheckInput {
  config: NormalizedOAuthConformanceConfig;
  state: OAuthFlowState;
  /** The runner's request function, so the refresh lands in the row's HTTP history. */
  trackedRequest: TrackedRequestFn;
}

/**
 * What the refresh issued, for the run to keep. `tokenType` and `expiresIn`
 * belong to `accessToken`: they are unset when the answer left them out.
 */
export interface RefreshedTokens {
  accessToken?: string;
  tokenType?: string;
  expiresIn?: number;
  refreshToken?: string;
}

export interface RefreshTokenRotationCheckOutcome {
  step: typeof STEP;
  status: StepResult["status"];
  skipReason?: StepResult["skipReason"];
  durationMs: number;
  error?: StepResult["error"];
  refreshedTokens?: RefreshedTokens;
}

export const REFRESH_ROTATION_NOT_REQUIRED_2025_03_26 =
  "In 2025-03-26 rotating refresh tokens is only a SHOULD. The MUST starts in 2025-06-18.";

export const REFRESH_ROTATION_CONFIDENTIAL_CLIENT =
  "MCPJam signed in with a client secret. This rule is only for public clients, which have no secret.";

export async function runRefreshTokenRotationCheck(
  input: RefreshTokenRotationCheckInput
): Promise<RefreshTokenRotationCheckOutcome> {
  const startedAt = Date.now();
  const { config, state } = input;

  const result = (
    status: StepResult["status"],
    skipReason?: StepResult["skipReason"],
    message?: string,
    refreshedTokens?: RefreshedTokens
  ): RefreshTokenRotationCheckOutcome => ({
    step: STEP,
    status,
    ...(skipReason ? { skipReason } : {}),
    durationMs: Date.now() - startedAt,
    ...(message ? { error: { message } } : {}),
    ...(refreshedTokens ? { refreshedTokens } : {}),
  });

  if (config.protocolVersion === "2025-03-26") {
    return result(
      "skipped",
      "not-applicable",
      REFRESH_ROTATION_NOT_REQUIRED_2025_03_26
    );
  }
  // Mirrors the token request's client authentication: "none" drops the
  // secret, so only a client that sends one is confidential.
  const confidential =
    config.auth.mode === "client_credentials" ||
    (Boolean(state.clientSecret) && state.tokenEndpointAuthMethod !== "none");
  if (confidential) {
    return result(
      "skipped",
      "not-applicable",
      REFRESH_ROTATION_CONFIDENTIAL_CLIENT
    );
  }
  if (!state.refreshToken) {
    return result(
      "skipped",
      "not-applicable",
      "The server gave no refresh token at sign-in, so there is nothing to rotate."
    );
  }
  if (!state.authorizationServerUrl || !state.clientId) {
    return result(
      "skipped",
      "could-not-run",
      "The sign-in did not record the authorization server or client, so MCPJam cannot refresh the token."
    );
  }

  const oldRefreshToken = state.refreshToken;
  const resource = resolveResourceIndicatorValue({
    serverUrl: config.serverUrl,
    prmResource: state.resourceMetadata?.resource,
    resolved: state.resourceIndicator,
  });
  // A public client authenticates with its client_id alone (auth method
  // "none"). Headers merge as the sign-in's token request merges them:
  // custom headers apply, but never `Authorization`, and never over the
  // request's own `Content-Type` or `Accept`.
  const headers = mergeHeadersForAuthServer(config.customHeaders, {
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
  });

  let response: Awaited<ReturnType<TrackedRequestFn>>;
  try {
    response = await input.trackedRequest({
      method: "POST",
      url:
        state.authorizationServerMetadata?.token_endpoint ??
        new URL("/token", state.authorizationServerUrl).toString(),
      headers,
      body: {
        grant_type: "refresh_token",
        refresh_token: oldRefreshToken,
        client_id: state.clientId,
        ...(resource ? { resource } : {}),
      },
    });
  } catch (error) {
    config.signal?.throwIfAborted();
    return result(
      "skipped",
      "could-not-run",
      `The refresh request got no answer: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const body =
    typeof response.body === "object" && response.body !== null
      ? (response.body as Record<string, unknown>)
      : {};
  if (!response.ok) {
    const code = typeof body.error === "string" ? `, ${body.error}` : "";
    return result(
      "skipped",
      "could-not-run",
      `The token endpoint refused to refresh the token (HTTP ${response.status}${code}).`
    );
  }

  // A successful refresh is a token response, and its access_token is
  // REQUIRED (OAuth 2.1 §4.3.2, §3.2.3). A 200 without one, such as a sign-in
  // page after a redirect or `{}`, says nothing about rotation.
  if (typeof body.access_token !== "string" || !body.access_token) {
    return result(
      "skipped",
      "could-not-run",
      "The refresh answer had no access token, so MCPJam can't tell if the server rotates refresh tokens."
    );
  }

  const refreshedTokens: RefreshedTokens = { accessToken: body.access_token };
  if (typeof body.token_type === "string") {
    refreshedTokens.tokenType = body.token_type;
  }
  if (typeof body.expires_in === "number") {
    refreshedTokens.expiresIn = body.expires_in;
  }
  if (typeof body.refresh_token === "string" && body.refresh_token) {
    refreshedTokens.refreshToken = body.refresh_token;
  }

  if (!refreshedTokens.refreshToken) {
    return result(
      "failed",
      undefined,
      "The refresh answer had no new refresh token. For a public client, the server must send a new refresh token with every refresh.",
      refreshedTokens
    );
  }
  if (refreshedTokens.refreshToken === oldRefreshToken) {
    return result(
      "failed",
      undefined,
      "The server sent back the same refresh token. For a public client, it must send a new refresh token with every refresh.",
      refreshedTokens
    );
  }
  return result("passed", undefined, undefined, refreshedTokens);
}
