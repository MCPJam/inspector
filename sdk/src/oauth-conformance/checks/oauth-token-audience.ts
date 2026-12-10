import {
  parseSseEvents,
  sseMessagePayloads,
} from "../../mcp-conformance/raw-capture.js";
import { resolveResourceIndicatorValue } from "../../oauth/resource-policy.js";
import { parseInsufficientScopeChallenge } from "../../oauth/state-machines/shared/challenges.js";
import { buildTokenRequestClientAuth } from "../../oauth/state-machines/shared/client-auth.js";
import {
  mergeHeadersForAuthServer,
  normalizeResponseHeaders,
} from "../../oauth/state-machines/shared/headers.js";
import { decodeJWT } from "../../oauth/state-machines/shared/jwt.js";
import type { OAuthFlowState } from "../../oauth/state-machines/types.js";
import type {
  NormalizedOAuthConformanceConfig,
  StepResult,
  TrackedRequestFn,
} from "../types.js";
import { buildInvalidTokenMcpRequest } from "./oauth-negative.js";
import type { RefreshedTokens } from "./oauth-refresh-rotation.js";
import { readMcpProbeResponse } from "./oauth-token-validation.js";

// ── Tokens issued for another server are rejected ─────────────────────
//
// "MCP servers MUST validate that access tokens were issued specifically for
// them as the intended audience" (basic/authorization, Token Handling) and
// "MUST validate that tokens presented to them were specifically issued for
// their use" (Token Audience Binding and Validation: in basic/authorization
// in 2025-06-18 and 2025-11-25, in
// basic/authorization/security-considerations in 2026-07-28). The same words
// in each of the three. 2025-03-26 has no such rule.
//
// The check refreshes the run's token with `resource` set to another server
// (RFC 8707), so the new access token is issued for that server. The other
// server is only a name in the token: MCPJam never contacts it. It reads the
// token's `aud`, then sends the run's MCP request with that token. Rejecting
// it passes; answering it fails.
//
// MCPJam can only judge a token it can read (a JWT) whose audience is the
// other server, and a request the server checks tokens on. Before sending the
// other server's token it sends that request with a made-up token: a server
// that answers it does not check tokens there, so this check could not run.

const STEP = "oauth_token_audience_rejected" as const;

/** Another server's resource URL. `.invalid` never resolves (RFC 2606). */
export const FOREIGN_RESOURCE = "https://other-server.invalid/mcp";

export const TOKEN_AUDIENCE_NOT_REQUIRED_2025_03_26 =
  "2025-03-26 has no rule that a server checks who a token was issued for. It starts in 2025-06-18.";

export interface TokenAudienceCheckInput {
  config: NormalizedOAuthConformanceConfig;
  state: OAuthFlowState;
  /** The runner's request function, so each request lands in the row's HTTP history. */
  trackedRequest: TrackedRequestFn;
}

export interface TokenAudienceCheckOutcome {
  step: typeof STEP;
  status: StepResult["status"];
  skipReason?: StepResult["skipReason"];
  durationMs: number;
  error?: StepResult["error"];
  warnings?: StepResult["warnings"];
  /** A new refresh token from the refresh, for the run to keep. */
  rotatedRefreshToken?: string;
  /** Tokens for this server from a refresh after the probe, for the run to keep. */
  restoredTokens?: RefreshedTokens;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The `aud` of a JWT access token, or undefined for a token MCPJam can't read. */
export function readTokenAudience(token: string): string[] | undefined {
  const aud: unknown = decodeJWT(token)?.aud;
  if (typeof aud === "string") return [aud];
  if (Array.isArray(aud) && aud.every((a) => typeof a === "string")) {
    return aud;
  }
  return undefined;
}

export const TOKEN_AUDIENCE_403_WARNING =
  "The server refused the other server's token with HTTP 403. The MCP spec asks for HTTP 401 when a token is invalid, and a token issued for another server is invalid; 403 is for insufficient scope.";

function isRejection(status: number): boolean {
  return status === 401 || status === 403;
}

export function hasJsonRpcResult(body: unknown): boolean {
  const isResult = (payload: unknown) => {
    const message = record(payload);
    return (
      message?.jsonrpc === "2.0" &&
      message.result !== undefined &&
      message.error === undefined
    );
  };
  if (typeof body !== "string") return isResult(body);
  return parseSseEvents(body).some((event) =>
    sseMessagePayloads(event, undefined).some(isResult)
  );
}

/**
 * Sends the run's MCP request with `token`. A server may answer over SSE and
 * keep the stream open, so reading stops once the reply to this request
 * arrives.
 */
function sendMcpRequest(input: TokenAudienceCheckInput, token?: string) {
  const request = buildInvalidTokenMcpRequest(input, token);
  return input.trackedRequest(request, {
    readBody: (response) => readMcpProbeResponse(response, request.body.id),
  });
}

function refreshRequest(
  input: TokenAudienceCheckInput,
  refreshToken: string,
  resource: string | undefined
): Parameters<TrackedRequestFn>[0] {
  const { config, state } = input;
  const clientAuth = buildTokenRequestClientAuth({
    clientId: state.clientId,
    clientSecret: state.clientSecret,
    tokenEndpointAuthMethod: state.tokenEndpointAuthMethod,
  });
  return {
    method: "POST",
    url:
      state.authorizationServerMetadata?.token_endpoint ??
      new URL("/token", state.authorizationServerUrl).toString(),
    headers: {
      ...mergeHeadersForAuthServer(config.customHeaders, {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      }),
      ...clientAuth.headers,
    },
    body: {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      ...clientAuth.bodyParams,
      ...(resource ? { resource } : {}),
    },
  };
}

/**
 * Runs the probe. Some authorization servers revoke the run's access token
 * when the probe's refresh succeeds, so the check then refreshes once more
 * for this server and hands the run those tokens.
 */
export async function runTokenAudienceCheck(
  input: TokenAudienceCheckInput
): Promise<TokenAudienceCheckOutcome> {
  const issued = { ok: false };
  const outcome = await probeTokenAudience(input, issued);
  const refreshToken = outcome.rotatedRefreshToken ?? input.state.refreshToken;
  if (!issued.ok || !refreshToken) return outcome;
  const ownResource = resolveResourceIndicatorValue({
    serverUrl: input.config.serverUrl,
    prmResource: input.state.resourceMetadata?.resource,
    resolved: input.state.resourceIndicator,
  });
  let restore: Awaited<ReturnType<TrackedRequestFn>>;
  try {
    restore = await input.trackedRequest(
      refreshRequest(input, refreshToken, ownResource)
    );
  } catch {
    // The row is already graded; the run keeps the probe's refresh token.
    input.config.signal?.throwIfAborted();
    return outcome;
  }
  const body = record(restore.body);
  const rotated =
    typeof body?.refresh_token === "string" && body.refresh_token
      ? { ...outcome, rotatedRefreshToken: body.refresh_token }
      : outcome;
  if (!restore.ok || typeof body?.access_token !== "string") return rotated;
  // Only the other server's audience is refused: an authorization server may
  // name this server by an alias, and the old access token may be revoked.
  if (
    readTokenAudience(body.access_token)?.some(
      (value) => value === FOREIGN_RESOURCE
    )
  ) {
    return rotated;
  }
  return {
    ...rotated,
    restoredTokens: {
      accessToken: body.access_token,
      tokenType:
        typeof body.token_type === "string" ? body.token_type : undefined,
      expiresIn:
        typeof body.expires_in === "number" ? body.expires_in : undefined,
    },
  };
}

async function probeTokenAudience(
  input: TokenAudienceCheckInput,
  issued: { ok: boolean }
): Promise<TokenAudienceCheckOutcome> {
  const startedAt = Date.now();
  const { config, state } = input;
  let rotatedRefreshToken: string | undefined;

  const result = (
    status: StepResult["status"],
    skipReason?: StepResult["skipReason"],
    message?: string,
    details?: Record<string, unknown>
  ): TokenAudienceCheckOutcome => ({
    step: STEP,
    status,
    ...(skipReason ? { skipReason } : {}),
    durationMs: Date.now() - startedAt,
    ...(message ? { error: { message, ...(details ? { details } : {}) } } : {}),
    ...(rotatedRefreshToken ? { rotatedRefreshToken } : {}),
  });
  const noAnswer = (what: string, error: unknown) => {
    config.signal?.throwIfAborted();
    return result(
      "skipped",
      "could-not-run",
      `${what} got no answer: ${error instanceof Error ? error.message : String(error)}`
    );
  };

  if (config.protocolVersion === "2025-03-26") {
    return result(
      "skipped",
      "not-applicable",
      TOKEN_AUDIENCE_NOT_REQUIRED_2025_03_26
    );
  }
  if (!state.refreshToken) {
    return result(
      "skipped",
      "not-applicable",
      "The server gave no refresh token at sign-in, so MCPJam can't ask for a token for another server."
    );
  }
  if (!state.authorizationServerUrl || !state.clientId) {
    return result(
      "skipped",
      "could-not-run",
      "The sign-in did not record the authorization server or client, so MCPJam can't ask for another token."
    );
  }

  const ownResource = resolveResourceIndicatorValue({
    serverUrl: config.serverUrl,
    prmResource: state.resourceMetadata?.resource,
    resolved: state.resourceIndicator,
  });
  let refresh: Awaited<ReturnType<TrackedRequestFn>>;
  try {
    refresh = await input.trackedRequest(
      refreshRequest(input, state.refreshToken, FOREIGN_RESOURCE)
    );
  } catch (error) {
    return noAnswer("The request for a token for another server", error);
  }
  const body = record(refresh.body);
  if (typeof body?.refresh_token === "string" && body.refresh_token) {
    rotatedRefreshToken = body.refresh_token;
  }
  issued.ok = refresh.ok && body !== undefined;
  if (!refresh.ok || !body) {
    const code = body?.error;
    if (
      refresh.status >= 400 &&
      refresh.status < 500 &&
      refresh.status !== 401 &&
      typeof code === "string" &&
      code !== "invalid_client" &&
      code
    ) {
      return result(
        "skipped",
        "not-applicable",
        `The authorization server would not issue a token for another server (HTTP ${refresh.status}, ${code}).`
      );
    }
    return result(
      "skipped",
      "could-not-run",
      `The authorization server did not return a usable token response (HTTP ${refresh.status}).`
    );
  }
  const foreignToken = body.access_token;
  if (typeof foreignToken !== "string" || !foreignToken) {
    return result(
      "skipped",
      "could-not-run",
      "The token answer had no access token, so there is no token for another server to send."
    );
  }
  const audience = readTokenAudience(foreignToken);
  if (!audience) {
    return result(
      "skipped",
      "not-applicable",
      "The access token is not a JWT with an audience, so MCPJam can't tell who it was issued for."
    );
  }
  if (
    audience.length === 0 ||
    !audience.every((value) => value === FOREIGN_RESOURCE) ||
    ownResource === FOREIGN_RESOURCE
  ) {
    return result(
      "skipped",
      "not-applicable",
      `The authorization server issued the token for ${audience.join(", ") || "no audience"}, not only for another server.`
    );
  }

  // The request must be one the server checks tokens on.
  let control: Awaited<ReturnType<TrackedRequestFn>>;
  try {
    control = await sendMcpRequest(input);
  } catch (error) {
    return noAnswer("The MCP request with a made-up token", error);
  }
  if (!isRejection(control.status)) {
    return result(
      "skipped",
      "could-not-run",
      `The server answered a request with a made-up token (HTTP ${control.status}), so MCPJam can't tell if it checks who a token is for.`
    );
  }

  let probe: Awaited<ReturnType<TrackedRequestFn>>;
  try {
    probe = await sendMcpRequest(input, foreignToken);
  } catch (error) {
    return noAnswer("The MCP request with the other server's token", error);
  }
  if (
    isRejection(probe.status) &&
    parseInsufficientScopeChallenge(
      normalizeResponseHeaders(probe.headers)["www-authenticate"]
    ).isInsufficientScope
  ) {
    return result(
      "skipped",
      "could-not-run",
      "The server rejected the request for insufficient scope, so MCPJam can't tell if it checks the token's audience."
    );
  }
  if (probe.status === 401) return result("passed");
  // The server did reject the token, which is what this row grades, so it
  // passes. Token Handling still asks for 401: "Invalid or expired tokens
  // MUST receive a HTTP 401 response." 403 is for insufficient scope.
  if (probe.status === 403) {
    return {
      ...result("passed"),
      warnings: [TOKEN_AUDIENCE_403_WARNING],
    };
  }
  if (probe.ok && hasJsonRpcResult(probe.body)) {
    return result(
      "failed",
      undefined,
      `The server accepted a token issued for another server (${FOREIGN_RESOURCE}). It must reject tokens that were not issued for it.`,
      { status: probe.status, response: probe.body }
    );
  }
  return result(
    "skipped",
    "could-not-run",
    `The server neither rejected nor answered the request with the other server's token (HTTP ${probe.status}).`
  );
}
