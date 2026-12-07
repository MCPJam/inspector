import { awaitWithSignal } from "../../abort-signal.js";
import { executeTokenRequest } from "../../oauth/browser-auth.js";
import { resolveResourceIndicatorValue } from "../../oauth/resource-policy.js";
import type { OAuthFlowState } from "../../oauth/state-machines/types.js";
import type { NormalizedOAuthConformanceConfig, StepResult } from "../types.js";
import {
  errorMessage,
  readTokenResponse,
  withCustomHeaders,
} from "./oauth-insufficient-scope.js";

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
}

export interface RefreshTokenRotationCheckOutcome {
  step: typeof STEP;
  status: StepResult["status"];
  skipReason?: StepResult["skipReason"];
  durationMs: number;
  error?: StepResult["error"];
  /** The tokens the refresh issued, for the run to keep. */
  refreshedTokens?: { accessToken?: string; refreshToken?: string };
}

export const REFRESH_ROTATION_NOT_REQUIRED_2025_03_26 =
  "In 2025-03-26 rotating refresh tokens is only a SHOULD. The MUST starts in 2025-06-18.";

export async function runRefreshTokenRotationCheck(
  input: RefreshTokenRotationCheckInput
): Promise<RefreshTokenRotationCheckOutcome> {
  const startedAt = Date.now();
  const { config, state } = input;

  const result = (
    status: StepResult["status"],
    skipReason?: StepResult["skipReason"],
    message?: string,
    refreshedTokens?: RefreshTokenRotationCheckOutcome["refreshedTokens"]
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
      "MCPJam signed in with a client secret. This rule is only for public clients, which have no secret."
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
  // The step's own deadline: the request and its body read stop there even
  // when the run's fetch ignores its signal.
  const deadline = AbortSignal.timeout(config.stepTimeout);
  let tokenResponse: unknown;
  try {
    tokenResponse = await awaitWithSignal(
      executeTokenRequest(state.authorizationServerUrl, {
        metadata: state.authorizationServerMetadata,
        tokenRequestParams: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: oldRefreshToken,
        }),
        clientInformation: {
          client_id: state.clientId,
          ...(state.tokenEndpointAuthMethod
            ? { token_endpoint_auth_method: state.tokenEndpointAuthMethod }
            : {}),
        },
        resource: resolveResourceIndicatorValue({
          serverUrl: config.serverUrl,
          prmResource: state.resourceMetadata?.resource,
          resolved: state.resourceIndicator,
        }),
        fetchFn: withCustomHeaders(config, deadline),
      }),
      // A cancelled run stops waiting at once, not at the deadline.
      config.signal ? AbortSignal.any([deadline, config.signal]) : deadline
    );
  } catch (error) {
    config.signal?.throwIfAborted();
    return result(
      "skipped",
      "could-not-run",
      deadline.aborted
        ? `The token endpoint did not answer the refresh in ${Math.round(config.stepTimeout / 1000)} seconds.`
        : `The token endpoint refused to refresh the token: ${errorMessage(error)}`
    );
  }

  const refreshed = readTokenResponse(tokenResponse);
  const refreshedTokens =
    refreshed.accessToken || refreshed.refreshToken
      ? {
          ...(refreshed.accessToken
            ? { accessToken: refreshed.accessToken }
            : {}),
          ...(refreshed.refreshToken
            ? { refreshToken: refreshed.refreshToken }
            : {}),
        }
      : undefined;

  if (!refreshed.refreshToken) {
    return result(
      "failed",
      undefined,
      "The refresh answer had no new refresh token. For a public client, the server must send a new refresh token with every refresh.",
      refreshedTokens
    );
  }
  if (refreshed.refreshToken === oldRefreshToken) {
    return result(
      "failed",
      undefined,
      "The server sent back the same refresh token. For a public client, it must send a new refresh token with every refresh.",
      refreshedTokens
    );
  }
  return result("passed", undefined, undefined, refreshedTokens);
}
