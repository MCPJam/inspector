import { awaitWithSignal } from "../../abort-signal.js";
import { executeTokenRequest } from "../../oauth/browser-auth.js";
import { resolveResourceIndicatorValue } from "../../oauth/resource-policy.js";
import { resolveRequestedScopeValue } from "../../oauth/state-machines/shared/challenges.js";
import type { OAuthFlowState } from "../../oauth/state-machines/types.js";
import type { HttpServerConfig } from "../../mcp-client-manager/index.js";
import { withEphemeralClient } from "../../operations.js";
import type { NormalizedOAuthConformanceConfig, StepResult } from "../types.js";

// ── 403 for a token whose scopes are not enough ───────────────────────
//
// "Servers MUST return appropriate HTTP status codes for authorization
// errors": 403 Forbidden for "Invalid scopes or insufficient permissions"
// (basic/authorization, Error Handling, same table in 2025-03-26 through
// 2026-07-28).
//
// The run's own token has every scope the sign-in asked for, so the check
// gets a NARROWER one: it refreshes with one scope left out (RFC 6749 §6 lets
// a refresh ask for less than the original grant), then calls a tool that
// needs that scope with the narrower token. The run keeps its full token.
// No metadata says which tool needs which scope, so the user names both.
//
// Only 401 fails: the narrower token was just issued, so "token invalid" is
// the wrong answer. A 2xx carrying an error, or any other status, says
// nothing MCPJam can tie to the scope, so it is could-not-run, not a failure.

export const INSUFFICIENT_SCOPE_PROBE_MISSING =
  "Pick a tool and a scope to leave out to run this check.";

const STEP = "oauth_insufficient_scope_403" as const;

export interface InsufficientScopeCheckInput {
  config: NormalizedOAuthConformanceConfig;
  state: OAuthFlowState;
  /** The `scope` field of the sign-in's token response, when it had one. */
  grantedScope?: string;
}

export interface InsufficientScopeCheckOutcome {
  step: typeof STEP;
  status: StepResult["status"];
  skipReason?: StepResult["skipReason"];
  durationMs: number;
  error?: StepResult["error"];
  /**
   * The refresh token the server issued with the narrower token. A server
   * that rotates refresh tokens has spent the run's old one, so the run must
   * keep this one.
   */
  rotatedRefreshToken?: string;
}

export async function runInsufficientScopeCheck(
  input: InsufficientScopeCheckInput
): Promise<InsufficientScopeCheckOutcome> {
  const startedAt = Date.now();
  const { config, state } = input;
  const probe = config.insufficientScopeProbe;
  const toolName = probe?.toolName;
  const dropScope = probe?.scope;

  const skip = (
    skipReason: NonNullable<StepResult["skipReason"]>,
    message: string,
    rotatedRefreshToken?: string
  ): InsufficientScopeCheckOutcome => ({
    step: STEP,
    status: "skipped",
    skipReason,
    durationMs: Date.now() - startedAt,
    error: { message },
    ...(rotatedRefreshToken ? { rotatedRefreshToken } : {}),
  });

  if (!toolName || !dropScope) {
    return skip("not-applicable", INSUFFICIENT_SCOPE_PROBE_MISSING);
  }

  // ── 1. The narrower scope ───────────────────────────────────────────
  const granted = splitScope(
    input.grantedScope ??
      state.requestedScopes?.join(" ") ??
      resolveRequestedScopeValue({
        customScopes: config.scopes,
        challengedScopes: state.challengedScopes,
        supportedScopes:
          state.resourceMetadata?.scopes_supported ??
          state.authorizationServerMetadata?.scopes_supported,
      })
  );
  if (!granted.includes(dropScope)) {
    return skip(
      "could-not-run",
      `The run's token does not have "${dropScope}" (it has: ${granted.join(" ") || "no scopes"}), so there is nothing to leave out. Pick a scope the token has.`
    );
  }
  const narrower = granted.filter((scope) => scope !== dropScope);
  if (narrower.length === 0) {
    return skip(
      "could-not-run",
      `"${dropScope}" is the token's only scope, so leaving it out leaves nothing to ask for. Sign in with at least one more scope.`
    );
  }

  // ── 2. The narrower token ───────────────────────────────────────────
  const clientCredentials = config.auth.mode === "client_credentials";
  if (!clientCredentials && !state.refreshToken) {
    return skip(
      "could-not-run",
      "The server issued no refresh token, so MCPJam cannot get a token with fewer scopes."
    );
  }
  if (!state.authorizationServerUrl || !state.clientId) {
    return skip(
      "could-not-run",
      "The sign-in did not record the authorization server or client, so MCPJam cannot ask for a token with fewer scopes."
    );
  }

  // The step's own deadline: the request and its body read stop there even
  // when the run's fetch ignores its signal.
  const deadline = AbortSignal.timeout(config.stepTimeout);
  let tokenResponse: unknown;
  try {
    tokenResponse = await awaitWithSignal(
      executeTokenRequest(state.authorizationServerUrl, {
        metadata: state.authorizationServerMetadata,
        tokenRequestParams: new URLSearchParams(
          clientCredentials
            ? { grant_type: "client_credentials", scope: narrower.join(" ") }
            : {
                grant_type: "refresh_token",
                refresh_token: state.refreshToken as string,
                scope: narrower.join(" "),
              }
        ),
        clientInformation: {
          client_id: state.clientId,
          ...(state.clientSecret ? { client_secret: state.clientSecret } : {}),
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
    return skip(
      "could-not-run",
      deadline.aborted
        ? `The token endpoint did not answer in ${Math.round(config.stepTimeout / 1000)} seconds, so MCPJam has no token without "${dropScope}".`
        : `The token endpoint refused a token without "${dropScope}": ${errorMessage(error)}`
    );
  }
  // A 200 can still carry anything. Without a usable token the tool call
  // would go out unauthenticated and its 401 would read as a failure.
  const narrowToken = readTokenResponse(tokenResponse);
  const rotated =
    narrowToken.refreshToken && narrowToken.refreshToken !== state.refreshToken
      ? narrowToken.refreshToken
      : undefined;
  if (!narrowToken.accessToken || narrowToken.scope === null) {
    return skip(
      "could-not-run",
      `The token endpoint's answer had no usable ${narrowToken.accessToken ? "scope" : "access token"}, so MCPJam has no token without "${dropScope}".`,
      rotated
    );
  }
  if (splitScope(narrowToken.scope).includes(dropScope)) {
    return skip(
      "could-not-run",
      `The server granted "${dropScope}" anyway, so MCPJam has no token without it.`,
      rotated
    );
  }

  // ── 3. The tool call ────────────────────────────────────────────────
  // The normal client, as `verify_call_tool` connects. Its `baseFetch` sees
  // every HTTP exchange, so the status of the `tools/call` POST is read there
  // even when the client turns it into a thrown error. A server that checks
  // the scope on every request refuses earlier, at connect, so the first 401
  // or 403 to any request is kept too.
  let toolCallStatus: number | undefined;
  let refusal: { method: string; status: number } | undefined;
  const baseFetch: typeof fetch = async (url, init) => {
    const response = await config.fetchFn(url, init);
    const method = rpcMethod(init?.body);
    if (method === "tools/call") toolCallStatus = response.status;
    if (method && !refusal && [401, 403].includes(response.status)) {
      refusal = { method, status: response.status };
    }
    return response;
  };
  const timeout = config.verification.timeout ?? 30_000;
  const serverConfig: HttpServerConfig = {
    url: config.serverUrl,
    accessToken: narrowToken.accessToken,
    requestInit: config.customHeaders
      ? { headers: config.customHeaders }
      : undefined,
    timeout,
    baseFetch,
    ...(config.protocolVersion === "2026-07-28"
      ? { mcpProtocolVersion: "2026-07-28" as const }
      : {}),
  };
  let toolResult: unknown;
  let toolError: unknown;
  try {
    toolResult = await withEphemeralClient(
      serverConfig,
      (manager, serverId) =>
        manager.executeTool(serverId, toolName, probe?.arguments ?? {}),
      {
        signal: config.signal,
        serverId: "__conformance_insufficient_scope__",
        timeout,
      }
    );
  } catch (error) {
    config.signal?.throwIfAborted();
    toolError = error;
  }

  // ── 4. The grade ────────────────────────────────────────────────────
  const done = (
    status: StepResult["status"],
    skipReason?: StepResult["skipReason"],
    message?: string
  ): InsufficientScopeCheckOutcome => ({
    step: STEP,
    status,
    ...(skipReason ? { skipReason } : {}),
    durationMs: Date.now() - startedAt,
    ...(message ? { error: { message } } : {}),
    ...(rotated ? { rotatedRefreshToken: rotated } : {}),
  });

  // No tool call went out when the server refused at connect: that refusal
  // is graded the same way.
  const status = toolCallStatus ?? refusal?.status;
  const to =
    toolCallStatus === undefined && refusal
      ? `to "${refusal.method}" with`
      : "to";
  if (status === undefined) {
    return done(
      "skipped",
      "could-not-run",
      `MCPJam could not call "${toolName}" with the narrower token${toolError ? `: ${errorMessage(toolError)}` : ""}.`
    );
  }
  if (status === 403) {
    return done("passed");
  }
  if (status === 401) {
    return done(
      "failed",
      undefined,
      `The server answered HTTP 401 ${to} a valid token without "${dropScope}". A token whose scopes don't cover the request must get 403 Forbidden.`
    );
  }
  if (status >= 200 && status < 300) {
    if (toolError || isErrorResult(toolResult)) {
      return done(
        "skipped",
        "could-not-run",
        `"${toolName}" returned an error inside HTTP ${status}, so MCPJam cannot tell if the missing "${dropScope}" caused it.`
      );
    }
    return done(
      "skipped",
      "not-applicable",
      `"${toolName}" worked without "${dropScope}", so it doesn't need that scope. Pick a tool that does.`
    );
  }
  return done(
    "skipped",
    "could-not-run",
    `The server answered HTTP ${status}, which is not about scope. Check the tool name and its arguments.`
  );
}

/**
 * The fields the check reads from a token response, each only when it is a
 * string. `scope` is `null` when present but not a string, and `undefined`
 * when left out (RFC 6749 §5.1: the scope asked for was granted).
 */
export function readTokenResponse(response: unknown): {
  accessToken?: string;
  refreshToken?: string;
  scope?: string | null;
} {
  if (typeof response !== "object" || response === null) return {};
  const { access_token, refresh_token, scope } = response as Record<
    string,
    unknown
  >;
  return {
    ...(typeof access_token === "string" && access_token
      ? { accessToken: access_token }
      : {}),
    ...(typeof refresh_token === "string" && refresh_token
      ? { refreshToken: refresh_token }
      : {}),
    ...(scope === undefined
      ? {}
      : { scope: typeof scope === "string" ? scope : null }),
  };
}

function splitScope(scope: string | undefined): string[] {
  return scope?.split(/\s+/).filter(Boolean) ?? [];
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isErrorResult(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { isError?: unknown }).isError === true
  );
}

/** The JSON-RPC method a request body carries, if any. */
function rpcMethod(body: unknown): string | undefined {
  if (typeof body !== "string") return undefined;
  try {
    const { method } = JSON.parse(body) as { method?: unknown };
    return typeof method === "string" ? method : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The run's fetch, with its custom headers on the token request, as the
 * profile refresh sends them. `Authorization` is left to the token request.
 */
export function withCustomHeaders(
  config: NormalizedOAuthConformanceConfig,
  signal: AbortSignal
): typeof fetch {
  return (url, init) => {
    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(config.customHeaders ?? {})) {
      if (name.toLowerCase() !== "authorization" && !headers.has(name)) {
        headers.set(name, value);
      }
    }
    return config.fetchFn(url, { ...init, headers, signal });
  };
}
