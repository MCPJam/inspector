import { recordDesktopActivity } from "@/lib/desktop-diagnostics";
import { requireWebAuthorizationUrl } from "./authorization-url";
import { persistRequestedScopes } from "./requested-scopes";
import {
  captureHostedOAuthConnection,
  notifyOAuthConnectionsChanged,
} from "@/lib/apis/web/oauth-connections";
/**
 * Production OAuth implementation using the SDK state-machine runner with trace support.
 */

import {
  DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
  canonicalizeResourceUrl,
  discoverOAuthServerInfo,
  evaluateResourceIndicator,
  getBrowserDebugDynamicRegistrationMetadata,
  getSupportedRegistrationStrategies,
  EMPTY_OAUTH_FLOW_STATE,
  isLoopbackOAuthUrl,
  isNeverDialableHost,
  isPrivateHost,
  isStatelessProtocolVersion,
  projectOAuthTraceSnapshot,
  resolveAuthorizationPlan,
  runOAuthStateMachine,
  validateAuthorizationResponseIssuer,
} from "@mcpjam/sdk/browser";
import type {
  AuthorizationDiscoverySnapshot,
  OAuthProtocolMode,
  OAuthRegistrationMode,
  HttpHistoryEntry,
  OAuthClientProvider,
  OAuthDiscoveryState,
  OAuthFlowState,
  OAuthProtocolVersion,
  OAuthRequestResult,
  ResolvedAuthorizationPlan,
  RegistrationStrategy2025_03_26,
  RegistrationStrategy2025_06_18,
  RegistrationStrategy2025_11_25,
  OAuthTraceSnapshot,
} from "@mcpjam/sdk/browser";
import type { HttpServerConfig } from "@mcpjam/sdk/browser";
import { generateRandomString } from "./pkce";
import { buildOAuthFlowSummary, rememberOAuthFlowSummary } from "./flow-summary";
import {
  httpWarningsForFlow,
  httpWarningsForResponse,
  showHttpWarnings,
  type HttpWarning,
  type OAuthResponseObserver,
} from "./http-url-toast";
import {
  hasIssuerKeyedVersionMarker,
  isIssuerKeyedStore,
  readIssuerKeyed,
  writeIssuerKeyed,
} from "./issuer-keyed-storage";
import { authFetch } from "@/lib/session-token";
import { INVALID_GRANT_PATTERN } from "@/lib/hosted-oauth-failure";
import { track } from "@/lib/analytics";
import { HOSTED_MODE, SANITIZE_OAUTH_TRACES } from "@/lib/config";
import {
  importHostedOAuthTokens,
  normalizeImportHostedOAuthTokens,
  type ImportHostedOAuthTokensRequest,
} from "@/lib/apis/hosted-oauth-import-tokens-api";
import { tryResolveProjectServer } from "@/lib/apis/web/context";
import {
  planTokenExchange,
  readPinnedSavedSecretTarget,
  readSavedClientSecret,
  type TokenExchangePlan,
} from "./token-exchange-route";
import { captureServerDetailModalOAuthResume } from "@/lib/server-detail-modal-resume";
import { captureCurrentReturnPath } from "@/lib/app-navigation";
import {
  matchesHostedOAuthServerIdentity,
  readHostedOAuthPendingMarker,
  attachHostedOAuthSession,
  type HostedOAuthCallbackContext,
} from "@/lib/hosted-oauth-callback";
import { getRedirectUri } from "./constants";
import { getConvexSiteUrl } from "@/lib/convex-site-url";
import {
  appendOAuthTraceHttpHistory,
  buildOAuthTraceFromSnapshot,
  clearOAuthTrace,
  clearOAuthTraceSession,
  completeOAuthTraceStep,
  createOAuthTrace,
  failOAuthTraceStep,
  loadOAuthTraceFromSession,
  mergeOAuthTraces,
  saveOAuthTraceToSession,
  startOAuthTraceStep,
  type OAuthTrace,
} from "./oauth-trace";
import type { OAuthRequestFields } from "./trace-redaction";
import type { BuiltOAuthRequest } from "./oauth-request";
import {
  describeOAuthStateMatch,
  parseOAuthRequestFields,
  traceOAuthErrorMessage,
  traceOAuthHeaders,
  traceOAuthUrl,
  traceOAuthValue,
} from "./trace-redaction";

// Store original fetch for restoration
const originalFetch = window.fetch;

const OAUTH_UPSTREAM_URL_HEADER = "x-mcpjam-oauth-upstream-url";

/**
 * Browser `Response.url` identifies MCPJam's same-origin proxy, not the
 * upstream OAuth destination fetched by that proxy. Preserve that provenance
 * out-of-band so the final-URL SSRF guard validates the upstream URL when the
 * proxy reports one and never mistakes a local Inspector origin for a remote
 * redirect.
 */
const oauthProxyResponses = new WeakMap<
  Response,
  { upstreamFinalUrl?: string }
>();

function markRawOAuthProxyResponse(response: Response): Response {
  oauthProxyResponses.set(response, {
    upstreamFinalUrl:
      response.headers.get(OAUTH_UPSTREAM_URL_HEADER) ?? undefined,
  });
  return response;
}

function markReconstructedOAuthProxyResponse(
  response: Response,
  upstreamFinalUrl: string | undefined
): Response {
  // The reconstructed response contains headers supplied by the upstream OAuth
  // server. Only trust provenance captured from MCPJam's raw proxy response.
  oauthProxyResponses.set(response, { upstreamFinalUrl });
  return response;
}

function persistAuthorizationRequestScopes(
  serverName: string,
  authorizationUrl: string,
  authorizationServerMetadata: { issuer?: unknown } | undefined
): void {
  try {
    const scope = new URL(authorizationUrl).searchParams.get("scope");
    const issuer =
      typeof authorizationServerMetadata?.issuer === "string"
        ? authorizationServerMetadata.issuer
        : undefined;
    const scopes = scope?.split(/\s+/).filter(Boolean);
    if (scopes && scopes.length > 0) {
      persistRequestedScopes(serverName, issuer, scopes);
    }
  } catch {
    // Best-effort: an unparseable URL only means a later step-up unions less.
  }
}

interface StoredOAuthDiscoveryState {
  serverUrl: string;
  discoveryState: OAuthDiscoveryState;
}

const ELECTRON_MCP_CALLBACK_STATE_PREFIX = "electron_mcp:";

/**
 * The global "an authorization is in flight for this server" marker.
 *
 * Global rather than per-server because the callback arrives on a bare
 * `/oauth/callback` URL with nothing but the code and state — there is no
 * server name in it to key off.
 */
export const OAUTH_PENDING_STORAGE_KEY = "mcp-oauth-pending";

interface StoredOAuthClientInformation {
  client_id?: string;
  client_secret?: string;
}

/**
 * Narrows a raw (pre-migration) parsed `mcp-tokens-*` record to a usable token
 * object. Any non-null, non-array object is accepted as an unbound legacy token
 * bag; anything else (string, number, array, null) is rejected. Used by the
 * issuer-keyed token reads so a legacy unkeyed record is returned as UNBOUND
 * compat while a v2 envelope is gated to the exact resolved issuer (SEP-2352).
 */
function parseLegacyStoredTokens(parsed: unknown): any {
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed
    : undefined;
}

type OAuthRegistrationStrategy =
  | RegistrationStrategy2025_03_26
  | RegistrationStrategy2025_06_18
  | RegistrationStrategy2025_11_25;

export interface StoredOAuthConfig {
  scopes?: string[];
  customHeaders?: Record<string, string>;
  resourceUrl?: string;
  registryServerId?: string;
  useRegistryOAuthProxy?: boolean;
  protocolMode?: OAuthProtocolMode;
  protocolVersion?: OAuthProtocolVersion;
  registrationMode?: OAuthRegistrationMode;
  registrationStrategy?: OAuthRegistrationStrategy;
}

interface OAuthRoutingConfig {
  registryServerId?: string;
  useRegistryOAuthProxy?: boolean;
}

interface StoredOAuthFlowSession {
  version: 1;
  /** Keep only warning categories across navigation, never redirect URLs. */
  httpWarnings?: HttpWarning[];
  /** Set for a saved-secret flow: who redeems its code (never the secret). */
  tokenExchange?: TokenExchangePlan;
  protocolVersion: OAuthProtocolVersion;
  registrationStrategy: OAuthRegistrationStrategy;
  /**
   * Carried across the redirect so a resumed flow keeps the same issuer
   * strictness it started with. Absent (older sessions) reads as false —
   * strict — so a stale record can never silently relax the check.
   */
  allowPathScopedIssuer?: boolean;
  state: OAuthFlowState;
}

function getFlowStateStorageKey(serverName: string): string {
  return `mcp-oauth-flow-state-${serverName}`;
}

function getDiscoveryStorageKey(serverName: string): string {
  return `mcp-discovery-${serverName}`;
}

function clearStoredDiscoveryState(serverName: string): void {
  localStorage.removeItem(getDiscoveryStorageKey(serverName));
}

function createHttpHistoryEntry(input: {
  step: HttpHistoryEntry["step"];
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}): HttpHistoryEntry {
  return {
    step: input.step,
    timestamp: Date.now(),
    request: {
      method: input.method,
      url: traceOAuthUrl(input.url),
      headers: traceOAuthHeaders(input.headers ?? {}),
      body: traceOAuthValue(input.body),
    },
  };
}

function parseOAuthResponseText(text: string, contentType: string): unknown {
  const looksJson =
    contentType.includes("application/json") ||
    contentType.includes("+json") ||
    text.startsWith("{") ||
    text.startsWith("[");

  if (!looksJson) {
    return text;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function readResponseBodyForTrace(response: Response): Promise<unknown> {
  try {
    const text = await response.clone().text();
    if (!text) {
      return null;
    }

    const contentType =
      response.headers.get("content-type")?.toLowerCase() ?? "";
    return traceOAuthValue(parseOAuthResponseText(text, contentType));
  } catch {
    return null;
  }
}

function cloneEmptyFlowState(): OAuthFlowState {
  return {
    ...EMPTY_OAUTH_FLOW_STATE,
    httpHistory: [],
    infoLogs: [],
  };
}

function cloneFlowState(state: OAuthFlowState): OAuthFlowState {
  return JSON.parse(JSON.stringify(state)) as OAuthFlowState;
}

function stripOAuthTraceDataFromFlowState(
  state: OAuthFlowState
): OAuthFlowState {
  return {
    ...cloneFlowState(state),
    clientSecret: undefined,
    httpHistory: [],
    infoLogs: [],
    lastRequest: undefined,
    lastResponse: undefined,
    error: undefined,
  };
}

function normalizeResponseHeaders(headers: Headers): Record<string, string> {
  const normalized: Record<string, string> = {};
  headers.forEach((value, key) => {
    normalized[key.toLowerCase()] = value;
  });
  return normalized;
}

/**
 * Parse a response body that the OAuth flow CONSUMES as live data (tokens,
 * client registrations). Deliberately NOT redacted: `traceOAuthValue` rewrites
 * `access_token` to `abcd...[redacted]...yz`, and in hosted mode
 * (`SANITIZE_OAUTH_TRACES = HOSTED_MODE`) that redacted string is still a
 * non-empty string, so it sails past every truthiness check and gets sent
 * upstream as `Authorization: Bearer abcd...[redacted]...yz` — which the
 * resource server rejects as an invalid token.
 *
 * Redaction belongs to the trace layer, which applies it independently:
 * `readResponseBodyForTrace` for trace-only reads, and
 * `projectOAuthTraceSnapshot({ sanitize })` for anything derived from
 * `httpHistory`/`lastResponse`. Persisted flow state additionally drops
 * history wholesale via `stripOAuthTraceDataFromFlowState`.
 */
async function parseOAuthResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return undefined;
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  return parseOAuthResponseText(text, contentType);
}

function serializeOAuthRequestBody(
  body: HttpHistoryEntry["request"]["body"],
  headers: Record<string, string>
): BodyInit | undefined {
  if (body === undefined || body === null) {
    return undefined;
  }

  if (typeof body === "string" || body instanceof URLSearchParams) {
    return body;
  }

  const contentType =
    Object.entries(headers).find(
      ([key]) => key.toLowerCase() === "content-type"
    )?.[1] ?? "";

  if (contentType.includes("application/x-www-form-urlencoded")) {
    return new URLSearchParams(
      Object.entries(body as Record<string, string>).map(([key, value]) => [
        key,
        String(value),
      ])
    ).toString();
  }

  return JSON.stringify(body);
}

function showHttpWarningsForSession(
  serverUrl: string,
  session?: StoredOAuthFlowSession
) {
  showHttpWarnings(
    Array.isArray(session?.httpWarnings)
      ? session.httpWarnings
      : httpWarningsForFlow({ ...session?.state, serverUrl })
  );
}

function saveOAuthFlowSession(
  serverName: string,
  session: StoredOAuthFlowSession
): void {
  const persistedSession: StoredOAuthFlowSession = {
    ...session,
    state: stripOAuthTraceDataFromFlowState(session.state),
  };
  localStorage.setItem(
    getFlowStateStorageKey(serverName),
    JSON.stringify(persistedSession)
  );
}

function loadOAuthFlowSession(
  serverName: string
): StoredOAuthFlowSession | undefined {
  try {
    const raw = localStorage.getItem(getFlowStateStorageKey(serverName));
    if (!raw) {
      return undefined;
    }

    const parsed = JSON.parse(raw) as Omit<
      StoredOAuthFlowSession,
      "protocolVersion"
    > & {
      protocolVersion?: OAuthProtocolVersion;
    };
    if (
      parsed?.version !== 1 ||
      !parsed.state ||
      (parsed.protocolVersion !== undefined &&
        parsed.protocolVersion !== "2025-03-26" &&
        parsed.protocolVersion !== "2025-06-18" &&
        parsed.protocolVersion !== "2025-11-25" &&
        parsed.protocolVersion !== "2026-07-28")
    ) {
      return undefined;
    }

    return {
      ...parsed,
      protocolVersion: parsed.protocolVersion ?? "2025-11-25",
      state: stripOAuthTraceDataFromFlowState(parsed.state),
    };
  } catch {
    return undefined;
  }
}

function clearOAuthFlowSession(serverName: string): void {
  localStorage.removeItem(getFlowStateStorageKey(serverName));
}

function resolveOAuthProtocolMode(
  options: Pick<MCPOAuthOptions, "protocolMode" | "protocolVersion">
): OAuthProtocolMode {
  if (options.protocolMode) {
    return options.protocolMode;
  }

  return options.protocolVersion ?? "auto";
}

function resolveOAuthRegistrationMode(
  options: Pick<
    MCPOAuthOptions,
    | "registrationMode"
    | "registrationStrategy"
    | "clientId"
    | "clientSecret"
    | "hasClientSecret"
    | "useRegistryOAuthProxy"
  >
): OAuthRegistrationMode {
  if (options.registrationMode) {
    return options.registrationMode;
  }

  if (options.registrationStrategy) {
    return options.registrationStrategy;
  }

  if (
    options.useRegistryOAuthProxy ||
    options.clientId ||
    options.clientSecret ||
    options.hasClientSecret
  ) {
    return "preregistered";
  }

  return "auto";
}

function createScopedDiscoveryFetch(
  fetchFn: typeof fetch,
  serverUrl: string,
  customHeaders?: Record<string, string>
): typeof fetch {
  if (!customHeaders || Object.keys(customHeaders).length === 0) {
    return fetchFn;
  }

  let serverOrigin: string;
  try {
    serverOrigin = new URL(serverUrl).origin;
  } catch {
    return fetchFn;
  }

  return (input, init) => {
    const requestUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;

    let requestOrigin: string;
    try {
      requestOrigin = new URL(requestUrl, serverUrl).origin;
    } catch {
      return fetchFn(input, init);
    }

    if (requestOrigin !== serverOrigin) {
      return fetchFn(input, init);
    }

    const headers = new Headers(init?.headers ?? undefined);
    for (const [key, value] of Object.entries(customHeaders)) {
      if (!headers.has(key)) {
        headers.set(key, value);
      }
    }

    return fetchFn(input, {
      ...init,
      headers,
    });
  };
}

async function resolveOAuthExecutionPlan(
  provider: MCPOAuthProvider,
  fetchFn: typeof fetch,
  options: Pick<
    MCPOAuthOptions,
    | "serverUrl"
    | "protocolMode"
    | "protocolVersion"
    | "registrationMode"
    | "registrationStrategy"
    | "clientId"
    | "clientSecret"
    | "hasClientSecret"
    | "useRegistryOAuthProxy"
    | "customHeaders"
    | "resourceMetadataUrl"
  >
): Promise<ResolvedAuthorizationPlan> {
  const basePlan = resolveAuthorizationPlan({
    serverUrl: options.serverUrl,
    protocolMode: resolveOAuthProtocolMode(options),
    protocolVersion: options.protocolVersion,
    registrationMode: resolveOAuthRegistrationMode(options),
    registrationStrategy: options.registrationStrategy,
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    hasClientSecret: options.hasClientSecret,
    useRegistryOAuthProxy: options.useRegistryOAuthProxy,
    authMode: "interactive",
  });

  if (
    basePlan.status !== "discovery_required" &&
    basePlan.registrationStrategy !== "preregistered"
  ) {
    return basePlan;
  }

  const discoveryState = await loadOAuthDiscoveryState(
    provider,
    options.serverUrl,
    fetchFn,
    options.customHeaders,
    options.resourceMetadataUrl
  );

  return resolveAuthorizationPlan({
    serverUrl: options.serverUrl,
    protocolMode: resolveOAuthProtocolMode(options),
    protocolVersion: options.protocolVersion,
    registrationMode: resolveOAuthRegistrationMode(options),
    registrationStrategy: options.registrationStrategy,
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    hasClientSecret: options.hasClientSecret,
    useRegistryOAuthProxy: options.useRegistryOAuthProxy,
    authMode: "interactive",
    discovery: toAuthorizationDiscoverySnapshot(discoveryState),
  });
}

function normalizeProxyTargetUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();
    parsed.hash = "";

    if (parsed.pathname !== "/" && parsed.pathname.endsWith("/")) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }

    return parsed.toString();
  } catch {
    return url;
  }
}

function shouldRetryMcpRequestViaProxy(
  request: HttpHistoryEntry["request"],
  serverUrl: string | undefined
): boolean {
  if (!serverUrl) {
    return false;
  }

  return (
    normalizeProxyTargetUrl(request.url) === normalizeProxyTargetUrl(serverUrl)
  );
}

async function executeRequestViaProxy(
  request: HttpHistoryEntry["request"],
  serverUrl?: string
): Promise<{
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: unknown;
  ok: boolean;
}> {
  const proxyBase = HOSTED_MODE ? "/api/web/oauth" : "/api/mcp/oauth";
  const response = await authFetch(`${proxyBase}/proxy`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: request.body,
    }),
  });

  if (!response.ok) {
    const body = await parseOAuthResponseBody(response);
    const message =
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : `MCP request proxy failed (${response.status})`;
    throw new Error(message);
  }

  assertFinalResponseUrlAllowed(
    response.headers.get(OAUTH_UPSTREAM_URL_HEADER) ?? undefined,
    {
      allowLoopback: isLoopbackOAuthUrl(serverUrl),
      allowPrivateNetwork: !HOSTED_MODE,
    }
  );

  const proxied = (await response.json()) as {
    status: number;
    statusText: string;
    headers?: Record<string, string>;
    body: unknown;
  };

  return {
    // Live data the flow consumes — not redacted. See parseOAuthResponseBody.
    // The trace copy of this exchange is built separately by
    // createTraceResponseFromResult, which does redact.
    status: proxied.status,
    statusText: proxied.statusText,
    headers: proxied.headers ?? {},
    body: proxied.body,
    ok: proxied.status >= 200 && proxied.status < 300,
  };
}

async function createTraceResponseFromFetch(
  response: Response
): Promise<HttpHistoryEntry["response"]> {
  return {
    status: response.status,
    statusText: response.statusText,
    headers: traceOAuthHeaders(Object.fromEntries(response.headers.entries())),
    body: await readResponseBodyForTrace(response),
  };
}

function createTraceResponseFromResult(
  result: Pick<OAuthRequestResult, "status" | "statusText" | "headers" | "body">
): HttpHistoryEntry["response"] {
  return {
    status: result.status,
    statusText: result.statusText,
    headers: traceOAuthHeaders(result.headers ?? {}),
    body: traceOAuthValue(result.body),
  };
}

/**
 * Defense-in-depth against redirect-based SSRF. The browser fetch has ALREADY
 * followed any redirects and contacted the destination by the time we see the
 * response, so this does NOT prevent the network request — it prevents the
 * OAuth flow from CONSUMING a response whose final URL is a private/reserved
 * host, and routes retryable cases through the DNS-pinning proxy. It also can't
 * detect a public hostname that DNS-resolves to a private address (that is the
 * proxy's job). Re-validate the FINAL URL against the factory guard's policy;
 * an empty/opaque URL can't be inspected and is left to the normal flow.
 */
function assertFinalResponseUrlAllowed(
  finalUrl: string | undefined,
  options: { allowLoopback?: boolean; allowPrivateNetwork?: boolean } = {}
): void {
  if (!finalUrl) return;
  if (options.allowLoopback && isLoopbackOAuthUrl(finalUrl)) {
    return;
  }
  let host: string;
  try {
    host = new URL(finalUrl).hostname;
  } catch {
    return;
  }
  // The never-dialable floor is checked first and ignores every opt-in: a
  // response that came back from cloud metadata is not one to consume, in any
  // mode. (The proxy refuses to make that request at all; this is the
  // browser-side half for a direct fetch.)
  if (isNeverDialableHost(host)) {
    throw new Error(
      `Refusing OAuth response from link-local or cloud-metadata host "${host}" (possible SSRF via redirect)`
    );
  }
  if (options.allowPrivateNetwork) return;
  if (isPrivateHost(host)) {
    throw new Error(
      `Refusing OAuth response from private/reserved host "${host}" (possible SSRF via redirect)`
    );
  }
}

function createOAuthRequestExecutor(
  fetchFn: typeof fetch,
  serverUrl?: string,
  onResponse?: OAuthResponseObserver
) {
  return async (request: HttpHistoryEntry["request"]) => {
    let response:
      | {
          status: number;
          statusText: string;
          headers: Record<string, string>;
          body: unknown;
          ok: boolean;
        }
      | undefined;

    try {
      const directResponse = await fetchFn(request.url, {
        method: request.method,
        headers: request.headers,
        body: serializeOAuthRequestBody(request.body, request.headers),
      });
      // SSRF defense-in-depth: the factory guard validated the INITIAL URL. For
      // direct responses, Response.url is the effective destination. For
      // same-origin proxy responses, Response.url is MCPJam itself, so validate
      // the upstream final URL reported by the trusted proxy instead.
      const proxyResponse = oauthProxyResponses.get(directResponse);
      const finalUrl = proxyResponse
        ? proxyResponse.upstreamFinalUrl
        : directResponse.url;
      assertFinalResponseUrlAllowed(finalUrl, {
        allowLoopback: isLoopbackOAuthUrl(serverUrl),
        allowPrivateNetwork: !HOSTED_MODE,
      });
      response = {
        status: directResponse.status,
        statusText: directResponse.statusText,
        headers: normalizeResponseHeaders(directResponse.headers),
        body: await parseOAuthResponseBody(directResponse),
        ok: directResponse.ok,
      };
      onResponse?.(request.url, finalUrl, response.status, response.body);
    } catch (error) {
      if (!shouldRetryMcpRequestViaProxy(request, serverUrl)) {
        throw error;
      }

      response = await executeRequestViaProxy(request, serverUrl);
    }

    return {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      body: response.body,
      ok: response.ok,
    };
  };
}

function saveDiscoveryStateFromFlowState(
  provider: MCPOAuthProvider,
  state: OAuthFlowState
): Promise<void> {
  if (!state.authorizationServerUrl) {
    return Promise.resolve();
  }

  return provider.saveDiscoveryState({
    authorizationServerUrl: state.authorizationServerUrl,
    ...(state.resourceMetadata
      ? {
          resourceMetadata: state.resourceMetadata,
        }
      : {}),
    ...(state.authorizationServerMetadata
      ? {
          authorizationServerMetadata: state.authorizationServerMetadata,
        }
      : {}),
  });
}

async function persistOAuthStateArtifacts(
  provider: MCPOAuthProvider,
  state: OAuthFlowState
): Promise<void> {
  if (state.clientId) {
    await provider.saveClientInformation({
      client_id: state.clientId,
      ...(state.clientSecret ? { client_secret: state.clientSecret } : {}),
    });
  }

  if (state.codeVerifier) {
    await provider.saveCodeVerifier(state.codeVerifier);
  }

  if (typeof state.state === "string" && state.state) {
    provider.saveIssuedCallbackState(state.state);
  }

  // Persist discovery (incl. authorizationServerUrl) BEFORE saveTokens: the
  // hosted-OAuth import inside saveTokens reads the AS URL from discoveryState()
  // (localStorage), so it must already be written or the import omits it and a
  // later hosted refresh can't reach localhost servers to rediscover it.
  await saveDiscoveryStateFromFlowState(provider, state);

  if (state.accessToken) {
    await provider.saveTokens({
      access_token: state.accessToken,
      ...(state.refreshToken ? { refresh_token: state.refreshToken } : {}),
      ...(state.tokenType ? { token_type: state.tokenType } : {}),
      ...(typeof state.expiresIn === "number"
        ? { expires_in: state.expiresIn }
        : {}),
    });
  }
}

function buildOAuthTraceFromFlowState(input: {
  source: "interactive_connect" | "callback";
  serverName?: string;
  serverUrl?: string;
  state: OAuthFlowState;
}): OAuthTrace {
  return buildOAuthTraceFromSnapshot({
    source: input.source,
    serverName: input.serverName,
    serverUrl: input.serverUrl,
    snapshot: projectOAuthTraceSnapshot({
      state: input.state,
      sanitize: SANITIZE_OAUTH_TRACES,
    }),
  });
}

function formatAuthorizationStrategyLabel(
  strategy: OAuthRegistrationStrategy
): string {
  switch (strategy) {
    case "preregistered":
      return "pre-registered credentials";
    case "cimd":
      return "CIMD";
    case "dcr":
      return "DCR";
  }
}

function formatSupportedStrategyLabel(
  strategy: "preregistered" | "cimd" | "dcr"
): string {
  switch (strategy) {
    case "preregistered":
      return "Pre-registered";
    case "cimd":
      return "CIMD";
    case "dcr":
      return "DCR";
  }
}

function buildAutomaticAuthorizationDecisionReason(
  plan: ResolvedAuthorizationPlan
): string | undefined {
  switch (plan.registrationStrategy) {
    case "preregistered":
      return "Client credentials were already available, so automatic mode did not need CIMD or DCR.";
    case "cimd":
      return plan.capabilities.supportsDcr
        ? "The authorization server advertised client_id_metadata_document_supported, so automatic mode preferred CIMD over DCR."
        : "The authorization server advertised client_id_metadata_document_supported.";
    case "dcr":
      if (
        !getSupportedRegistrationStrategies(plan.protocolVersion).includes(
          "cimd"
        )
      ) {
        return `CIMD is not available for protocol version ${plan.protocolVersion}, so automatic mode used DCR.`;
      }

      if (!plan.capabilities.supportsCimd) {
        return "The authorization server advertised registration_endpoint, and CIMD support was not advertised.";
      }

      return "The authorization server advertised registration_endpoint.";
    default:
      return undefined;
  }
}

function annotateTraceWithAuthorizationPlan(input: {
  trace: OAuthTrace;
  authorizationPlan?: ResolvedAuthorizationPlan;
  requestedRegistrationMode: OAuthRegistrationMode;
  requestedProtocolMode: OAuthProtocolMode;
  protocolResolutionSource?: OAuthProtocolResolutionSource;
}): OAuthTrace {
  const {
    trace,
    authorizationPlan,
    requestedRegistrationMode,
    requestedProtocolMode,
  } = input;
  if (!authorizationPlan || authorizationPlan.status !== "ready") {
    return trace;
  }

  const targetStepPriority = [
    "received_authorization_server_metadata",
    "authorization_request",
    "received_client_credentials",
    "request_client_registration",
  ] as const;
  let targetStepIndex: number | undefined;
  for (const stepName of targetStepPriority) {
    const index = trace.steps.findIndex((step) => step.step === stepName);
    if (index >= 0) {
      targetStepIndex = index;
      break;
    }
  }
  if (targetStepIndex == null || targetStepIndex === -1) {
    return trace;
  }

  const targetStep = trace.steps[targetStepIndex];
  const protocolResolutionSource =
    input.protocolResolutionSource ??
    (requestedProtocolMode === "auto"
      ? "auth_gated_fallback"
      : "explicit_oauth");
  const protocolResolutionLabel: Record<OAuthProtocolResolutionSource, string> =
    {
      explicit_oauth: "Explicit OAuth selection",
      wire_pin: "Explicit MCP wire pin",
      negotiated: "Detected during MCP negotiation",
      auth_gated_fallback:
        "2025 compatibility fallback (authentication blocked detection)",
    };
  const protocolDetails = {
    "OAuth Protocol Version": authorizationPlan.protocolVersion,
    "OAuth Protocol Resolution":
      protocolResolutionLabel[protocolResolutionSource],
  };

  if (
    requestedRegistrationMode !== "auto" ||
    !authorizationPlan.registrationStrategy
  ) {
    return {
      ...trace,
      steps: trace.steps.map((step, index) =>
        index === targetStepIndex
          ? {
              ...step,
              details: {
                ...(step.details ?? {}),
                ...protocolDetails,
              },
            }
          : step
      ),
    };
  }

  const selectedStrategyLabel = formatAuthorizationStrategyLabel(
    authorizationPlan.registrationStrategy
  );
  const reason = buildAutomaticAuthorizationDecisionReason(authorizationPlan);
  const supportedStrategies =
    authorizationPlan.capabilities.registrationStrategies.length > 0
      ? authorizationPlan.capabilities.registrationStrategies.map(
          formatSupportedStrategyLabel
        )
      : undefined;

  const nextMessage = [
    `Automatic resolved to ${selectedStrategyLabel} for this run.`,
    reason,
  ]
    .filter(Boolean)
    .join(" ");
  const nextDetails = {
    ...(targetStep.details ?? {}),
    ...protocolDetails,
    "Automatic Decision": selectedStrategyLabel,
    ...(supportedStrategies
      ? {
          "Advertised Strategies": supportedStrategies.join(", "),
        }
      : {}),
    ...(reason ? { Reason: reason } : {}),
    ...(authorizationPlan.registrationStrategy === "dcr" &&
    !authorizationPlan.capabilities.supportsCimd
      ? {
          "CIMD Support": "Not advertised by authorization server",
        }
      : {}),
  };

  return {
    ...trace,
    steps: trace.steps.map((step, index) =>
      index === targetStepIndex
        ? {
            ...step,
            message: nextMessage,
            details: nextDetails,
          }
        : step
    ),
  };
}

export function readStoredOAuthConfig(
  serverName: string | null
): StoredOAuthConfig {
  if (!serverName || HOSTED_MODE) {
    return {
      registryServerId: undefined,
      useRegistryOAuthProxy: false,
    };
  }

  try {
    const raw = localStorage.getItem(`mcp-oauth-config-${serverName}`);
    if (!raw) {
      return {
        registryServerId: undefined,
        useRegistryOAuthProxy: false,
      };
    }

    const parsed = JSON.parse(raw);
    const config: StoredOAuthConfig = {
      registryServerId:
        typeof parsed?.registryServerId === "string"
          ? parsed.registryServerId
          : undefined,
      useRegistryOAuthProxy: parsed?.useRegistryOAuthProxy === true,
      resourceUrl:
        typeof parsed?.resourceUrl === "string" &&
        parsed.resourceUrl.trim() !== ""
          ? parsed.resourceUrl
          : undefined,
      protocolMode:
        parsed?.protocolMode === "auto" ||
        parsed?.protocolMode === "2025-03-26" ||
        parsed?.protocolMode === "2025-06-18" ||
        parsed?.protocolMode === "2025-11-25" ||
        parsed?.protocolMode === "2026-07-28"
          ? parsed.protocolMode
          : undefined,
      protocolVersion:
        parsed?.protocolVersion === "2025-03-26" ||
        parsed?.protocolVersion === "2025-06-18" ||
        parsed?.protocolVersion === "2025-11-25" ||
        parsed?.protocolVersion === "2026-07-28"
          ? parsed.protocolVersion
          : undefined,
      registrationMode:
        parsed?.registrationMode === "auto" ||
        parsed?.registrationMode === "cimd" ||
        parsed?.registrationMode === "dcr" ||
        parsed?.registrationMode === "preregistered"
          ? parsed.registrationMode
          : undefined,
      registrationStrategy:
        parsed?.registrationStrategy === "cimd" ||
        parsed?.registrationStrategy === "dcr" ||
        parsed?.registrationStrategy === "preregistered"
          ? parsed.registrationStrategy
          : undefined,
    };

    if (
      Array.isArray(parsed?.scopes) &&
      parsed.scopes.every((scope: unknown) => typeof scope === "string")
    ) {
      config.scopes = parsed.scopes;
    }

    if (
      parsed?.customHeaders &&
      typeof parsed.customHeaders === "object" &&
      !Array.isArray(parsed.customHeaders)
    ) {
      config.customHeaders = Object.fromEntries(
        Object.entries(parsed.customHeaders).filter(
          ([, value]) => typeof value === "string"
        ) as Array<[string, string]>
      );
    }

    return config;
  } catch (e) {
    console.warn("[mcp-oauth] Failed to parse stored OAuth config", e);
    return {
      registryServerId: undefined,
      useRegistryOAuthProxy: false,
    };
  }
}

export function buildStoredOAuthConfig(
  options: Pick<
    MCPOAuthOptions,
    | "scopes"
    | "registryServerId"
    | "useRegistryOAuthProxy"
    | "customHeaders"
    | "resourceUrl"
    | "protocolMode"
    | "protocolVersion"
    | "registrationMode"
    | "registrationStrategy"
  >
): StoredOAuthConfig {
  const config: StoredOAuthConfig = {
    registryServerId: options.registryServerId,
    useRegistryOAuthProxy: options.useRegistryOAuthProxy === true,
    protocolMode: options.protocolMode,
    protocolVersion: options.protocolVersion,
    registrationMode: options.registrationMode,
    registrationStrategy: options.registrationStrategy,
  };

  if (options.scopes && options.scopes.length > 0) {
    config.scopes = options.scopes;
  }

  if (options.customHeaders && Object.keys(options.customHeaders).length > 0) {
    config.customHeaders = options.customHeaders;
  }

  if (options.resourceUrl?.trim()) {
    config.resourceUrl = options.resourceUrl.trim();
  }

  return config;
}


function getOAuthGrantType(body: unknown): string | undefined {
  return parseOAuthRequestFields(body)?.grant_type;
}

export function isOAuthTokenGrantRequest(
  method: string,
  body: unknown
): body is OAuthRequestFields {
  if (method !== "POST") {
    return false;
  }

  const grantType = getOAuthGrantType(body);
  return grantType === "authorization_code" || grantType === "refresh_token";
}

type OAuthRoutingRequestConfig = OAuthRoutingConfig & {
  method: string;
  body: unknown;
};

export function shouldUseRegistryOAuthProxy(
  config: OAuthRoutingRequestConfig
): config is OAuthRoutingRequestConfig & {
  body: OAuthRequestFields;
} {
  const { registryServerId, useRegistryOAuthProxy, method, body } = config;
  if (!registryServerId || !useRegistryOAuthProxy) {
    return false;
  }

  return isOAuthTokenGrantRequest(method, body);
}

function toConvexOAuthPayload(
  registryServerId: string,
  fields: OAuthRequestFields
): Record<string, string> {
  const payload: Record<string, string> = {
    registryServerId,
    ...fields,
  };

  if (fields.grant_type) {
    payload.grantType = fields.grant_type;
  }
  if (fields.redirect_uri) {
    payload.redirectUri = fields.redirect_uri;
  }
  if (fields.code_verifier) {
    payload.codeVerifier = fields.code_verifier;
  }
  if (fields.refresh_token) {
    payload.refreshToken = fields.refresh_token;
  }
  if (fields.client_id) {
    payload.clientId = fields.client_id;
  }
  if (fields.client_secret) {
    payload.clientSecret = fields.client_secret;
  }

  return payload;
}

/**
 * Load (or refresh) the discovery state a plan decision needs.
 *
 * Named for the callback path it used to serve; that path is gone — the only
 * caller left is authorization-plan resolution, which reads discovery to pick a
 * registration strategy and never redeems anything.
 */
async function loadOAuthDiscoveryState(
  provider: MCPOAuthProvider,
  serverUrl: string,
  fetchFn: typeof fetch,
  customHeaders?: Record<string, string>,
  /**
   * The `resource_metadata` pointer a challenge named. A server may publish
   * its Protected Resource Metadata ONLY there, so pre-redirect discovery has
   * to follow it rather than derive the well-known URL; a cached state found
   * through another document is not reused.
   */
  resourceMetadataUrl?: string
): Promise<OAuthDiscoveryState> {
  const discoveryFetch = createScopedDiscoveryFetch(
    fetchFn,
    serverUrl,
    customHeaders
  );
  const cachedState = await provider.discoveryState();
  if (
    cachedState?.authorizationServerUrl &&
    cachedState.authorizationServerMetadata &&
    (!resourceMetadataUrl ||
      cachedState.resourceMetadataUrl === resourceMetadataUrl)
  ) return cachedState;

  let pointer: URL | undefined;
  if (resourceMetadataUrl) {
    try {
      pointer = new URL(resourceMetadataUrl);
    } catch {
      throw new Error(
        "The server returned an invalid sign-in URL. Ask its owner to check the sign-in settings.",
      );
    }
    if (pointer.protocol !== "https:" && pointer.protocol !== "http:")
      throw new Error(
        "The server returned an unsupported sign-in URL. Ask its owner to check the sign-in settings.",
      );
  }
  const discovered = await discoverOAuthServerInfo(serverUrl, {
    fetchFn: discoveryFetch,
    ...(pointer ? { resourceMetadataUrl: pointer } : {}),
  });
  const discoveryState: OAuthDiscoveryState = {
    authorizationServerUrl: discovered.authorizationServerUrl,
    resourceMetadata: discovered.resourceMetadata,
    authorizationServerMetadata: discovered.authorizationServerMetadata,
    ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
  };
  await provider.saveDiscoveryState(discoveryState);
  return discoveryState;
}

function toAuthorizationDiscoverySnapshot(
  discoveryState: OAuthDiscoveryState
): AuthorizationDiscoverySnapshot {
  return {
    authorizationServerMetadataUrl: discoveryState.authorizationServerUrl,
    authorizationServerMetadata: discoveryState.authorizationServerMetadata as
      | Record<string, unknown>
      | undefined,
    resourceMetadataUrl: discoveryState.resourceMetadataUrl,
    resourceMetadata: discoveryState.resourceMetadata as
      | Record<string, unknown>
      | undefined,
  };
}

/**
 * Custom fetch interceptor that proxies OAuth requests through our server to avoid CORS.
 * When a registryServerId is provided, token exchange/refresh is routed through
 * the Convex HTTP registry OAuth endpoints which inject server-side secrets.
 */
function createOAuthFetchInterceptor(
  routingConfig: OAuthRoutingConfig = {},
  trace?: OAuthTrace
): typeof fetch {
  return async function interceptedFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const method = (init?.method || "GET").toUpperCase();
    const serializedBody = init?.body
      ? await serializeBody(init.body)
      : undefined;
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;
    const oauthGrantType = getOAuthGrantType(serializedBody);
    const registryTokenRequest = {
      ...routingConfig,
      method,
      body: serializedBody,
    };
    const isRegistryTokenRequest =
      shouldUseRegistryOAuthProxy(registryTokenRequest);

    // Check if this is an OAuth-related request that needs CORS bypass
    const isOAuthRequest =
      url.includes("/.well-known/") ||
      url.match(/\/(register|token|authorize)$/) ||
      oauthGrantType === "authorization_code" ||
      oauthGrantType === "refresh_token";

    if (!isOAuthRequest) {
      return await originalFetch(input, init);
    }

    const traceStep =
      oauthGrantType === "authorization_code" ||
      oauthGrantType === "refresh_token"
        ? "token_request"
        : url.includes("/register")
        ? "request_client_registration"
        : url.includes("oauth-protected-resource")
        ? "request_resource_metadata"
        : url.includes("/.well-known/")
        ? "request_authorization_server_metadata"
        : "authorization_request";
    const entry = createHttpHistoryEntry({
      step: traceStep,
      method,
      url,
      headers: init?.headers
        ? Object.fromEntries(new Headers(init.headers as HeadersInit))
        : {},
      body: serializedBody,
    });
    if (trace) {
      appendOAuthTraceHttpHistory(trace, entry);
    }

    // For registry servers, route token exchange/refresh through Convex HTTP actions
    if (isRegistryTokenRequest) {
      const convexSiteUrl = getConvexSiteUrl();
      if (convexSiteUrl) {
        const endpoint =
          registryTokenRequest.body.grant_type === "refresh_token"
            ? "/registry/oauth/refresh"
            : "/registry/oauth/token";
        const response = await authFetch(`${convexSiteUrl}${endpoint}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            toConvexOAuthPayload(
              routingConfig.registryServerId!,
              registryTokenRequest.body
            )
          ),
        });
        entry.response = await createTraceResponseFromFetch(response);
        entry.duration = Date.now() - entry.timestamp;
        return markRawOAuthProxyResponse(response);
      }
    }

    // Proxy OAuth requests through our server
    try {
      const isMetadata = url.includes("/.well-known/");
      const proxyBase = HOSTED_MODE ? "/api/web/oauth" : "/api/mcp/oauth";
      const proxyUrl = isMetadata
        ? `${proxyBase}/metadata?url=${encodeURIComponent(url)}`
        : `${proxyBase}/proxy`;

      if (isMetadata) {
        const response = await authFetch(proxyUrl, { ...init, method: "GET" });
        entry.response = await createTraceResponseFromFetch(response);
        entry.duration = Date.now() - entry.timestamp;
        return markRawOAuthProxyResponse(response);
      }

      // For OAuth endpoints, serialize and proxy the full request
      const response = await authFetch(proxyUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url,
          method,
          headers: init?.headers
            ? Object.fromEntries(new Headers(init.headers as HeadersInit))
            : {},
          body: serializedBody,
        }),
      });

      // If the proxy call itself failed (e.g., auth error), return that response directly
      if (!response.ok) {
        entry.response = await createTraceResponseFromFetch(response);
        entry.duration = Date.now() - entry.timestamp;
        return markRawOAuthProxyResponse(response);
      }

      const upstreamFinalUrl =
        response.headers.get(OAUTH_UPSTREAM_URL_HEADER) ?? undefined;
      const data = await response.json();
      entry.response = createTraceResponseFromResult({
        status: data.status,
        statusText: data.statusText,
        headers: data.headers ?? {},
        body: data.body,
      });
      entry.duration = Date.now() - entry.timestamp;
      return markReconstructedOAuthProxyResponse(
        new Response(JSON.stringify(data.body), {
          status: data.status,
          statusText: data.statusText,
          headers: new Headers(data.headers),
        }),
        upstreamFinalUrl
      );
    } catch (error) {
      // `entry` is trace-only display data, so the message is redacted here for
      // the same reason `traceOAuthValue` redacts the body. The thrown error
      // below is deliberately the ORIGINAL — callers act on it as live data.
      entry.error = {
        message: traceOAuthErrorMessage(
          error instanceof Error ? error.message : String(error)
        ),
      };
      entry.duration = Date.now() - entry.timestamp;
      console.error("OAuth proxy failed:", error);
      throw error instanceof Error ? error : new Error(String(error));
    }
  };
}

/**
 * Serialize a request body that the OAuth proxy SENDS upstream. Deliberately
 * NOT redacted, for the same reason `parseOAuthResponseBody` is not: this value
 * is live wire data, and a redactor here would put
 * `code_verifier: "abcd...[redacted]...yz"` on the token request — still a
 * non-empty string, so nothing downstream notices until the authorization
 * server rejects the exchange.
 *
 * The trace copy of this body is redacted separately, by `traceOAuthValue` in
 * `createHttpHistoryEntry`. Redaction belongs to the trace layer; a redactor
 * applied to a consumed value is the #3865 bug.
 */
async function serializeBody(body: BodyInit): Promise<any> {
  if (typeof body === "string") {
    const trimmed = body.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        return JSON.parse(trimmed);
      } catch {
        // Fall back to form-style parsing below.
      }
    }
    return parseOAuthRequestFields(trimmed) ?? body;
  }
  if (body instanceof URLSearchParams || body instanceof FormData) {
    return Object.fromEntries(body.entries());
  }
  if (body instanceof Blob) return await body.text();
  return body;
}

export interface MCPOAuthOptions {
  serverName: string;
  serverUrl: string;
  scopes?: string[];
  customHeaders?: Record<string, string>;
  /**
   * SEP-2350 step-up: an explicit protected-resource-metadata URL (validated
   * same-origin by the caller) to discover from, sourced from a `403
   * insufficient_scope` challenge's `resource_metadata` hint. Threaded into the
   * OAuth state machine so PRM discovery honors a non-default metadata location
   * on re-authorization. `undefined` keeps today's derive-from-server-URL flow.
   */
  resourceMetadataUrl?: string;
  resourceUrl?: string;
  clientId?: string;
  clientSecret?: string;
  hasClientSecret?: boolean;
  /** Registry record identifier for bookkeeping and optional Convex token exchange */
  registryServerId?: string;
  /** True only for registry servers with backend-managed preregistered OAuth credentials */
  useRegistryOAuthProxy?: boolean;
  protocolMode?: OAuthProtocolMode;
  protocolVersion?: OAuthProtocolVersion;
  protocolResolutionSource?: OAuthProtocolResolutionSource;
  registrationMode?: OAuthRegistrationMode;
  registrationStrategy?: OAuthRegistrationStrategy;
  /**
   * Per-server opt-in: accept an authorization server whose metadata advertises
   * the same-origin root as issuer while its endpoints live under a path
   * (multi-tenant deployments like Scalekit). Connect runs the same state
   * machine as the OAuth Debugger, so without this the strict RFC 8414 §3.3
   * check rejects those servers here too. Off = strict exact issuer match.
   */
  allowPathScopedIssuer?: boolean;
  /**
   * Request every scope discovery finds in `scopes_supported` (the protected
   * resource's, else the authorization server's), in place of a challenge's
   * scope or `scopes`. Set only for a mock's sign-in, which must cover every
   * scope the mock declares.
   */
  requestEverySupportedScope?: boolean;
  onTraceUpdate?: (trace: OAuthTrace) => void;
  /**
   * Called with the authorization request's `state` right before the browser
   * leaves for the authorization server, and awaited. A caller that saved
   * work to resume after sign-in binds it to this flow (by a digest of the
   * state, never the state itself), so only the callback for THIS flow
   * resumes it.
   */
  onAuthorizationRedirect?: (flow: { state?: string }) => void | Promise<void>;
}

export type OAuthProtocolResolutionSource =
  | "explicit_oauth"
  | "wire_pin"
  | "negotiated"
  | "auth_gated_fallback";

export interface OAuthResult {
  requestId?: string;
  failureStage?: string;
  credentialId?: string;
  vaultObjectId?: string;
  success: boolean;
  serverConfig?: HttpServerConfig;
  error?: string;
  oauthTrace?: OAuthTrace;
  oauthResourceUrl?: string;
  /**
   * A conformance problem that did not stop the flow — currently only an RFC
   * 9207 `iss` mismatch on a protocol version that does not mandate the check.
   * Carried on the result (not just the trace) so the connection layer can
   * surface it: a trace step alone is only visible in the OAuth logs panel,
   * which is not where someone completing a connection is looking.
   */
  warning?: string;
}

export function buildMCPOAuthState(): string {
  const state = generateRandomString(32);
  if (window.isElectron) {
    return `${ELECTRON_MCP_CALLBACK_STATE_PREFIX}${state}`;
  }
  return state;
}

export function isElectronMcpCallbackState(
  state: string | null | undefined
): boolean {
  return Boolean(state && state.startsWith(ELECTRON_MCP_CALLBACK_STATE_PREFIX));
}

function tagElectronMcpCallbackState(state: string | null | undefined): string {
  if (isElectronMcpCallbackState(state)) {
    return state!;
  }

  return `${ELECTRON_MCP_CALLBACK_STATE_PREFIX}${
    state || generateRandomString(32)
  }`;
}

function buildElectronMcpAuthorizationRequest(authorizationUrl: string): {
  authorizationUrl: string;
  state?: string;
} {
  if (typeof window === "undefined" || !window.isElectron) {
    return { authorizationUrl };
  }

  try {
    const url = new URL(authorizationUrl);
    const state = tagElectronMcpCallbackState(url.searchParams.get("state"));
    url.searchParams.set("state", state);
    return { authorizationUrl: url.toString(), state };
  } catch {
    return { authorizationUrl };
  }
}

interface HostedOAuthCompletionResponse {
  credentialId?: string;
  vaultObjectId?: string;
  success: boolean;
  expiresAt?: number | null;
  kind?: "generic" | "registry";
  protocolVersion?: OAuthProtocolVersion;
  error?: string;
  oauthTrace?: OAuthTrace;
}

interface HostedOAuthSessionProgressResponse {
  success: boolean;
  sessionId?: string;
  status?: "pending" | "running" | "succeeded" | "failed";
  updatedAt?: number;
  completedAt?: number;
  lastError?: string;
  error?: string;
  oauthTrace?: OAuthTrace;
}

const HOSTED_OAUTH_PROGRESS_POLL_MS = 250;

function publishOAuthTraceUpdate(
  _serverName: string | undefined,
  trace: OAuthTrace,
  onTraceUpdate?: (trace: OAuthTrace) => void
): OAuthTrace {
  onTraceUpdate?.(trace);
  return trace;
}

function waitForMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function readOAuthResourceFromAuthorizationUrl(
  authorizationUrl?: string
): string | undefined {
  if (!authorizationUrl) {
    return undefined;
  }

  try {
    const url = new URL(authorizationUrl);
    const resource = url.searchParams.get("resource")?.trim();
    return resource || undefined;
  } catch {
    return undefined;
  }
}

function readOAuthResourceFromMetadata(
  resourceMetadata?: { resource?: unknown } | null
): string | undefined {
  const resource =
    typeof resourceMetadata?.resource === "string"
      ? resourceMetadata.resource.trim()
      : "";
  return resource || undefined;
}

const RESOURCE_INDICATOR_SOURCE_LABELS: Record<string, string> = {
  prm: "protected resource metadata",
  authorization: "authorization URL",
};

/**
 * Resolve the RFC 8707 resource indicator through the SDK's shared policy
 * (`evaluateResourceIndicator`) so Quick OAuth sends the exact value the
 * debugger, oauth-login, and conformance surfaces send.
 *
 * Quick OAuth is a connect surface, so server-supplied candidates (PRM, a
 * previously built authorization URL) are rejected when they are invalid or
 * cross-origin — honoring an arbitrary origin would let a compromised server
 * steer tokens to a different audience. Same-origin values that merely fail
 * the official SDK's path-prefix binding stay accepted (real servers like
 * Asana advertise them; `strictClientCompatible` reports the gap). A
 * caller-configured override stays trusted (it is user-, not
 * server-supplied) and is only canonicalized, matching historical behavior.
 */
function resolveOAuthResourceUrl(input: {
  serverUrl: string;
  authorizationUrl?: string;
  configuredResourceUrl?: string;
  resourceMetadata?: { resource?: unknown } | null;
}): string {
  const prmResource = readOAuthResourceFromMetadata(input.resourceMetadata);

  // A PRM document that exists but omits its REQUIRED `resource` (RFC 9728
  // §2) is broken metadata — silently falling through to another candidate
  // would connect against metadata every other connect surface rejects.
  if (input.resourceMetadata && !prmResource) {
    throw new Error(
      'Rejected OAuth resource indicator from protected resource metadata: the document is missing its required "resource" identifier (RFC 9728 §2).'
    );
  }

  const decision = evaluateResourceIndicator({
    serverUrl: input.serverUrl,
    prmResource,
    authorizationUrlResource: readOAuthResourceFromAuthorizationUrl(
      input.authorizationUrl
    ),
    configuredResource: input.configuredResourceUrl,
  });

  if (decision.status === "valid") {
    // Server-advertised values (prm/authorization) are echoed verbatim — the
    // AS compares against what was advertised. User-typed configured
    // overrides (and the server fallback) are canonicalized, matching
    // historical behavior for stored variants like a trailing slash.
    return decision.source === "configured"
      ? canonicalizeResourceUrl(decision.value)
      : decision.value;
  }

  const sourceLabel = RESOURCE_INDICATOR_SOURCE_LABELS[decision.source];
  if (sourceLabel) {
    throw new Error(
      `Rejected OAuth resource indicator from ${sourceLabel}: ${
        decision.reason ?? "failed validation against the server URL"
      }`
    );
  }

  return canonicalizeResourceUrl(decision.value);
}

/**
 * Stamp `?resource=<resourceUrl>` onto an authorization URL so the AS knows
 * which audience to mint the token for (RFC 8707 / MCP OAuth profile).
 * Without this, the AS issues tokens with a default `aud` that the resource
 * server may reject.
 */
function withOAuthResourceParam(
  authorizationUrl: string,
  resourceUrl: string
): string {
  try {
    const url = new URL(authorizationUrl);
    url.searchParams.set("resource", resourceUrl);
    return url.toString();
  } catch {
    return authorizationUrl;
  }
}

function writeStoredOAuthConfig(
  serverName: string,
  updates: Partial<StoredOAuthConfig>
): void {
  const existing = readStoredOAuthConfig(serverName);
  localStorage.setItem(
    `mcp-oauth-config-${serverName}`,
    JSON.stringify({
      ...existing,
      ...updates,
    })
  );
}

function readHostedOAuthExpectedState(state: OAuthFlowState): string {
  const expectedState =
    typeof state.state === "string" ? state.state.trim() : "";
  if (!expectedState) {
    throw new Error("OAuth state not ready for hosted callback session.");
  }

  return expectedState;
}

async function createHostedOAuthSessionIfNeeded(input: {
  serverName: string;
  serverUrl: string;
  redirectUrl: string;
  state: OAuthFlowState;
  authorizationUrl?: string;
  configuredResourceUrl?: string;
  /** Concrete version resolved for this flow before leaving the page. */
  protocolVersion: OAuthProtocolVersion;
  usesSavedClientSecret?: boolean;
  shouldContinue?: () => boolean;
}): Promise<string | undefined> {
  if (input.usesSavedClientSecret) readPinnedSavedSecretTarget(input);
  const pendingMarker = readHostedOAuthPendingMarker();
  if (
    !pendingMarker?.projectId ||
    !pendingMarker.serverId ||
    (!input.usesSavedClientSecret &&
      !matchesHostedOAuthServerIdentity(pendingMarker, input))
  ) {
    return undefined;
  }

  const clientId = input.state.clientId;
  if (!clientId) {
    throw new Error("OAuth client ID not ready for hosted callback session.");
  }

  const codeVerifier = input.state.codeVerifier;
  if (!codeVerifier) {
    throw new Error("Code verifier not ready for hosted callback session.");
  }
  const expectedState = readHostedOAuthExpectedState(input.state);
  const oauthResourceUrl = resolveOAuthResourceUrl({
    serverUrl: input.serverUrl,
    authorizationUrl: input.authorizationUrl ?? input.state.authorizationUrl,
    configuredResourceUrl: input.configuredResourceUrl,
    resourceMetadata: input.state.resourceMetadata as
      | { resource?: unknown }
      | undefined,
  });

  const response = await authFetch("/api/web/oauth/session", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      projectId: pendingMarker.projectId,
      serverId: pendingMarker.serverId,
      ...(pendingMarker.connectionIntent
        ? { connectionIntent: pendingMarker.connectionIntent }
        : {}),
      codeVerifier,
      redirectUri: input.redirectUrl,
      expectedState,
      protocolVersion: input.protocolVersion,
      // The draft requires the AS issuer be RECORDED before redirecting and
      // carried on the same per-request record as the verifier and `state`.
      // Without it the hosted callback would compare the returned `iss`
      // against metadata rediscovered at redemption time — i.e. against
      // itself — which provides no mix-up protection.
      ...(input.state.authorizationServerMetadata?.issuer
        ? { issuer: input.state.authorizationServerMetadata.issuer }
        : {}),
      oauthResourceUrl,
      clientInformation: {
        clientId,
        ...(!input.usesSavedClientSecret && input.state.clientSecret
          ? { clientSecret: input.state.clientSecret }
          : {}),
      },
      ...(pendingMarker.accessScope
        ? { accessScope: pendingMarker.accessScope }
        : {}),
      ...(pendingMarker.scenarioId
        ? { scenarioId: pendingMarker.scenarioId }
        : {}),
    }),
  });
  const result = (await response
    .clone()
    .json()
    .catch(() => null)) as {
    success?: boolean;
    sessionId?: string;
    error?: string;
  } | null;

  // Cancel can invalidate the connect while the hosted session request is in
  // flight. Do not restore the pending marker after the cancel path cleared it.
  if (input.shouldContinue && !input.shouldContinue()) {
    return undefined;
  }

  if (
    !response.ok ||
    !result?.success ||
    typeof result.sessionId !== "string" ||
    !result.sessionId
  ) {
    throw new Error(
      result?.error || `OAuth session failed (${response.status})`
    );
  }

  if (!attachHostedOAuthSession(pendingMarker, result.sessionId)) {
    throw new Error("Sign-in was canceled. Connect again to finish signing in.");
  }
  return result.sessionId;
}

async function readHostedOAuthSessionProgress(input: {
  convexSiteUrl: string;
  context: HostedOAuthCallbackContext;
  authorizationHeader?: string | null;
}): Promise<HostedOAuthSessionProgressResponse | null> {
  if (
    !input.context.projectId ||
    !input.context.serverId ||
    !input.context.sessionId
  ) {
    return null;
  }

  const response = await authFetch(
    `${input.convexSiteUrl}/web/oauth/session/progress`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(input.authorizationHeader
          ? { Authorization: input.authorizationHeader }
          : {}),
      },
      body: JSON.stringify({
        projectId: input.context.projectId,
        serverId: input.context.serverId,
        sessionId: input.context.sessionId,
        ...(input.context.accessScope
          ? { accessScope: input.context.accessScope }
          : {}),
        ...(input.context.scenarioId
          ? { scenarioId: input.context.scenarioId }
          : {}),
      }),
    }
  );

  if (!response.ok) {
    return null;
  }

  return (await response
    .json()
    .catch(() => null)) as HostedOAuthSessionProgressResponse | null;
}

/**
 * Browser OAuth provider for MCP
 */
/**
 * Optional Convex binding threaded through to `saveTokens` so that — in local
 * mode — pre-exchanged OAuth tokens get imported into the Convex
 * `hostedOAuthCredentials` store via `/api/web/oauth/import-tokens`. Without
 * a binding, `saveTokens` rejects instead of storing tokens in localStorage.
 *
 * `kind` is `"registry"` iff BOTH `registryServerId` AND `useRegistryOAuthProxy`
 * are set on the originating flow; a stored `registryServerId` alone does not
 * imply registry-managed tokens.
 */
export interface MCPOAuthProviderConvexBinding {
  projectId: string;
  serverId: string;
  oauthResourceUrl?: string;
  kind: "generic" | "registry";
  registryServerId?: string;
  useRegistryOAuthProxy?: boolean;
}

export class MCPOAuthProvider implements OAuthClientProvider {
  private serverName: string;
  private serverUrl: string;
  private redirectUri: string;
  private customClientId?: string;
  private customClientSecret?: string;
  private convexBinding?: MCPOAuthProviderConvexBinding;
  private runtimeClientSecret?: string;

  constructor(
    serverName: string,
    serverUrl: string,
    customClientId?: string,
    customClientSecret?: string,
    convexBinding?: MCPOAuthProviderConvexBinding,
    private assertProjectAccess?: () => void,
  ) {
    this.serverName = serverName;
    this.serverUrl = serverUrl;
    this.redirectUri = getRedirectUri();
    this.customClientId = customClientId;
    this.customClientSecret = customClientSecret;
    this.convexBinding = convexBinding;
  }

  state(): string {
    return buildMCPOAuthState();
  }

  get redirectUrl(): string {
    return this.redirectUri;
  }

  get clientMetadata() {
    // When the user has supplied a static client_secret we register as a
    // confidential client; otherwise PKCE-only ("none"). Advertising "none"
    // with a secret would tell the server to expect no creds at the token
    // endpoint and the SDK would honor that hint on later exchanges,
    // silently dropping the secret and producing `invalid_client`.
    const hasSecret = Boolean(this.customClientSecret);
    return {
      client_name: `MCPJam - ${this.serverName}`,
      client_uri: "https://github.com/mcpjam/inspector",
      logo_uri: "https://www.mcpjam.com/mcp_jam_2row.png",
      redirect_uris: [this.redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: hasSecret ? "client_secret_basic" : "none",
    };
  }

  /**
   * The exact authorization-server issuer for the active flow, sourced
   * best-effort so client-info/token storage can be BOUND to it (SEP-2352):
   * persisted discovery first, then the in-flight OAuth session's recorded
   * issuer. Undefined only before any AS discovery has resolved — in which
   * case storage stays unkeyed and is promoted on the next issuer-stamped save.
   */
  private currentIssuer(): string | undefined {
    // Delegate to the standalone resolver so the provider and the bootstrap
    // reads/writes share one issuer-resolution rule (no drift).
    return resolveStoredIssuer(this.serverName, this.serverUrl);
  }

  private readStoredClientInformation(): Record<string, any> | undefined {
    const raw = localStorage.getItem(`mcp-client-${this.serverName}`);
    const issuer = this.currentIssuer();
    const { value } = readIssuerKeyed<Record<string, any>>(
      raw,
      issuer,
      (parsed) =>
        parsed && typeof parsed === "object"
          ? (parsed as Record<string, any>)
          : undefined
    );
    if (!value || typeof value !== "object") {
      return undefined;
    }
    // Defense-in-depth: a client_secret must never persist on disk. If a legacy
    // record still carries one, strip and re-persist (keyed when the issuer is
    // known, else unkeyed until the next issuer-stamped save promotes it).
    if ("client_secret" in value) {
      const stripped = Object.fromEntries(
        Object.entries(value).filter(([key]) => key !== "client_secret")
      );
      localStorage.setItem(
        `mcp-client-${this.serverName}`,
        JSON.stringify(
          issuer ? writeIssuerKeyed(raw, issuer, stripped) : stripped
        )
      );
      return stripped;
    }
    return value;
  }

  async clientInformation() {
    const storedClientInformation = this.readStoredClientInformation();
    const clientSecret = this.customClientSecret || this.runtimeClientSecret;

    // If custom client ID is provided, use it
    if (this.customClientId) {
      if (storedClientInformation) {
        // If there's stored information, merge with custom client credentials
        const result: any = {
          ...storedClientInformation,
          client_id: this.customClientId,
        };
        // Add client secret if provided
        if (clientSecret) {
          result.client_secret = clientSecret;
          // Drop only the specific `"none"` hint inherited from a prior
          // DCR registration. Our DCR metadata advertises "none" when no
          // secret is set, and servers echo that back into the stored
          // client info. The upstream SDK's `selectClientAuthMethod`
          // honors the field when present, so leaving "none" here would
          // silently bypass the secret on token exchange and surface as
          // `invalid_client`. Stored `client_secret_basic` / `_post` are
          // left intact — they may be a legitimate per-client registration
          // value, and either still results in the secret being sent.
          if (result.token_endpoint_auth_method === "none") {
            delete result.token_endpoint_auth_method;
          }
        }
        return result;
      } else {
        // If no stored information, create a minimal client info with custom credentials
        const result: any = {
          client_id: this.customClientId,
        };
        if (clientSecret) {
          result.client_secret = clientSecret;
        }
        return result;
      }
    }
    if (storedClientInformation && clientSecret) {
      const result: any = {
        ...storedClientInformation,
        client_secret: clientSecret,
      };
      if (result.token_endpoint_auth_method === "none") {
        delete result.token_endpoint_auth_method;
      }
      return result;
    }
    return storedClientInformation;
  }

  async saveClientInformation(clientInformation: any) {
    if (typeof clientInformation?.client_secret === "string") {
      this.runtimeClientSecret = clientInformation.client_secret;
    }
    const clientInformationToStore =
      clientInformation && typeof clientInformation === "object"
        ? Object.fromEntries(
            Object.entries(clientInformation).filter(
              ([key]) => key !== "client_secret"
            )
          )
        : clientInformation;
    // SEP-2352: bind the registration to the exact issuer that granted it.
    // When the issuer is resolved, persist issuer-keyed (a later AS change then
    // gets its own bucket — an AS-A client id is never reused for AS B). Before
    // any AS discovery, store unkeyed; the next issuer-stamped save promotes it.
    const issuer = this.currentIssuer();
    const raw = localStorage.getItem(`mcp-client-${this.serverName}`);
    localStorage.setItem(
      `mcp-client-${this.serverName}`,
      JSON.stringify(
        issuer
          ? writeIssuerKeyed(raw, issuer, clientInformationToStore)
          : clientInformationToStore
      )
    );
  }

  tokens() {
    // SEP-2352: return only the token bucket bound to the EXACT resolved issuer.
    // `currentIssuer()` binds the provider's serverUrl, so a discovery entry for
    // a DIFFERENT serverUrl can't resolve an issuer here. A v2-keyed envelope for
    // AS A yields nothing once discovery resolves to AS B, so AS A's tokens are
    // never presented to AS B (mirrors the client-id read). Legacy unkeyed
    // records — the only shape written today; see the `saveTokens` note on Convex
    // being the token source of truth — are returned as UNBOUND compat so
    // existing local logins and the refresh path keep working.
    const raw = localStorage.getItem(`mcp-tokens-${this.serverName}`);
    // A record carrying the v2 version marker but FAILING the full issuer-keyed
    // shape check (e.g. `byIssuer` missing, null, an array, or not an object) is
    // a CORRUPT v2 envelope. Without this guard `parseLegacyStoredTokens`
    // accepts the raw `{ v: 2, ... }` object as an unbound legacy token bag and
    // it is surfaced as VALID tokens. `tokens()` has no isInvalid contract, so
    // return undefined — parity with the corrupt-v2 classification in
    // getStoredTokensState.
    if (raw) {
      try {
        const parsedRaw = JSON.parse(raw);
        if (
          !isIssuerKeyedStore(parsedRaw) &&
          hasIssuerKeyedVersionMarker(parsedRaw)
        ) {
          return undefined;
        }
      } catch {
        // Unparseable raw is handled below by readIssuerKeyed (returns absent).
      }
    }
    const issuer = this.currentIssuer();
    const { value, legacyUnbound } = readIssuerKeyed<any>(
      raw,
      issuer,
      parseLegacyStoredTokens
    );
    // When no issuer resolves (e.g. serverUrl changed so persisted discovery no
    // longer matches), a v2 envelope must NOT surface its `activeIssuer` bucket —
    // that could be a stale AS's tokens after a PRM/serverUrl change (SEP-2352).
    // Only legacy unkeyed records are returned as UNBOUND compat.
    if (!issuer && !legacyUnbound) {
      return undefined;
    }
    return value;
  }

  async saveTokens(tokens: any) {
    if (HOSTED_MODE) {
      return;
    }

    const normalizedTokens = normalizeImportHostedOAuthTokens(tokens);
    if (!normalizedTokens) {
      localStorage.removeItem(`mcp-tokens-${this.serverName}`);
      throw new Error(
        "OAuth token response missing access_token; cannot import tokens to Convex"
      );
    }
    if (!this.convexBinding) {
      localStorage.removeItem(`mcp-tokens-${this.serverName}`);
      throw new Error(
        "OAuth server is not synced; cannot store tokens securely"
      );
    }

    const stored = await this.clientInformation();
    const clientId =
      (stored?.client_id as string | undefined) ?? this.customClientId;
    if (!clientId) {
      localStorage.removeItem(`mcp-tokens-${this.serverName}`);
      // No clientId means we can't write a usable record; bail loudly so
      // the OAuth-completion error surfaces in the UI rather than 401ing
      // silently on the next connect.
      throw new Error(
        "OAuth client information missing client_id; cannot import tokens to Convex"
      );
    }
    const clientSecret =
      (stored?.client_secret as string | undefined) ?? this.customClientSecret;
    // Forward the AS URL we discovered locally so the hosted backend can
    // persist a refresh fallback for servers it can't reach (e.g. localhost);
    // without it, the backend re-discovers against an unreachable resource on
    // refresh and the credential becomes unusable.
    const authorizationServerUrl =
      this.discoveryState()?.authorizationServerUrl;
    const importPayload: ImportHostedOAuthTokensRequest = {
      ...(readHostedOAuthPendingMarker()?.connectionIntent
        ? { connectionIntent: readHostedOAuthPendingMarker()!.connectionIntent }
        : {}),
      projectId: this.convexBinding.projectId,
      serverId: this.convexBinding.serverId,
      serverUrl: this.serverUrl,
      ...(this.convexBinding.oauthResourceUrl
        ? { oauthResourceUrl: this.convexBinding.oauthResourceUrl }
        : {}),
      ...(authorizationServerUrl ? { authorizationServerUrl } : {}),
      kind: this.convexBinding.kind,
      ...(this.convexBinding.registryServerId
        ? { registryServerId: this.convexBinding.registryServerId }
        : {}),
      ...(this.convexBinding.useRegistryOAuthProxy
        ? { useRegistryOAuthProxy: this.convexBinding.useRegistryOAuthProxy }
        : {}),
      clientInformation: {
        clientId,
        ...(clientSecret ? { clientSecret } : {}),
      },
      tokens: normalizedTokens,
    };
    this.assertProjectAccess?.();
    await importHostedOAuthTokens(importPayload);
    localStorage.removeItem(`mcp-tokens-${this.serverName}`);
  }

  prepareTokenRequest() {
    const currentTokens = this.tokens();
    if (!currentTokens?.refresh_token) {
      return undefined;
    }

    return new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: currentTokens.refresh_token,
    });
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return loadStoredDiscoveryState(this.serverName, this.serverUrl);
  }

  async saveDiscoveryState(discoveryState: OAuthDiscoveryState) {
    const payload: StoredOAuthDiscoveryState = {
      serverUrl: this.serverUrl,
      discoveryState,
    };
    localStorage.setItem(
      getDiscoveryStorageKey(this.serverName),
      JSON.stringify(payload)
    );
  }

  async redirectToAuthorization(authorizationUrl: URL) {
    const authorizationUrlString = authorizationUrl.toString();
    requireWebAuthorizationUrl(authorizationUrlString);
    recordDesktopActivity({ kind: "oauth_authorize", phase: "start" });
    captureServerDetailModalOAuthResume(this.serverName);
    // Store server name for callback recovery
    localStorage.setItem(OAUTH_PENDING_STORAGE_KEY, this.serverName);
    // Store the current route to restore after OAuth callback.
    const returnTarget = captureCurrentReturnPath();
    if (returnTarget) {
      // Key name is retained for in-flight migration compatibility; values are
      // now path targets.
      localStorage.setItem("mcp-oauth-return-hash", returnTarget);
    }

    if (window.isElectron) {
      if (window.electronAPI?.app?.openExternal) {
        try {
          await window.electronAPI.app.openExternal(authorizationUrlString);
          return;
        } catch (error) {
          console.warn(
            "Failed to open system browser for MCP OAuth; continuing inside MCPJam Desktop:",
            error
          );
        }
      } else {
        console.warn(
          "System browser opener is unavailable for MCP OAuth; continuing inside MCPJam Desktop."
        );
      }

      this.navigateToUrl(authorizationUrlString);
      return;
    }

    this.navigateToUrl(authorizationUrlString);
  }

  navigateToUrl(url: string) {
    window.location.assign(url);
  }

  async saveCodeVerifier(codeVerifier: string) {
    localStorage.setItem(`mcp-verifier-${this.serverName}`, codeVerifier);
  }

  // 2R-iss / review F6: the issued CSRF `state` persisted durably (like the
  // verifier), so the no-stored-session callback fallback can still recover and
  // validate it after the flow session is lost, instead of redeeming blindly.
  saveIssuedCallbackState(state: string) {
    localStorage.setItem(`mcp-oauth-issued-state-${this.serverName}`, state);
  }

  issuedCallbackState(): string | undefined {
    return (
      localStorage.getItem(`mcp-oauth-issued-state-${this.serverName}`) ??
      undefined
    );
  }

  clearIssuedCallbackState() {
    localStorage.removeItem(`mcp-oauth-issued-state-${this.serverName}`);
  }

  codeVerifier(): string {
    const verifier = localStorage.getItem(`mcp-verifier-${this.serverName}`);
    if (!verifier) {
      throw new Error("Code verifier not found");
    }
    return verifier;
  }

  async invalidateCredentials(
    scope: "all" | "client" | "tokens" | "verifier" | "discovery"
  ) {
    switch (scope) {
      case "all":
        localStorage.removeItem(`mcp-tokens-${this.serverName}`);
        localStorage.removeItem(`mcp-client-${this.serverName}`);
        localStorage.removeItem(`mcp-verifier-${this.serverName}`);
        clearStoredDiscoveryState(this.serverName);
        break;
      case "client":
        localStorage.removeItem(`mcp-client-${this.serverName}`);
        break;
      case "tokens":
        localStorage.removeItem(`mcp-tokens-${this.serverName}`);
        break;
      case "verifier":
        localStorage.removeItem(`mcp-verifier-${this.serverName}`);
        break;
      case "discovery":
        clearStoredDiscoveryState(this.serverName);
        break;
    }
  }
}

/**
 * Persisted Convex binding so `handleOAuthCallback` can recover the
 * projectId/serverId mapping after the OAuth redirect, when the in-memory
 * `apiContext.serverIdsByName` hasn't been repopulated yet (the Convex
 * `getProjectServers` query is still inflight on the post-redirect mount).
 *
 * Without this persisted copy `saveTokens` skips the Convex
 * `hostedOAuthCredentials` write and the next `/api/mcp/connect` 401s with
 * "Server requires OAuth authentication" because `authorize-batch-local`
 * can't find the credential row. Cleared with the rest of the per-server
 * OAuth state in `clearOAuthData`.
 */
const oauthBindingStorage = {
  storageKey(serverName: string): string {
    return `mcp-oauth-binding-${serverName}`;
  },
  get(serverName: string): MCPOAuthProviderConvexBinding | undefined {
    if (typeof window === "undefined") return undefined;
    try {
      const raw = localStorage.getItem(this.storageKey(serverName));
      if (!raw) return undefined;
      const parsed = JSON.parse(raw) as Partial<MCPOAuthProviderConvexBinding>;
      if (
        typeof parsed?.projectId !== "string" ||
        typeof parsed?.serverId !== "string"
      ) {
        return undefined;
      }
      if (parsed.kind !== "generic" && parsed.kind !== "registry") {
        return undefined;
      }
      return parsed as MCPOAuthProviderConvexBinding;
    } catch {
      return undefined;
    }
  },
  set(serverName: string, binding: MCPOAuthProviderConvexBinding): void {
    if (typeof window === "undefined") return;
    try {
      localStorage.setItem(
        this.storageKey(serverName),
        JSON.stringify(binding)
      );
    } catch {
      // best-effort — if the persisted binding is missing, the only
      // downside of a missed persist is that the post-redirect callback
      // can't import to Convex and the user re-OAuths after expiry.
    }
  },
  clear(serverName: string): void {
    if (typeof window === "undefined") return;
    try {
      localStorage.removeItem(this.storageKey(serverName));
    } catch {
      // best-effort
    }
  },
};

/**
 * Build the Convex binding to thread into `MCPOAuthProvider` so that
 * `saveTokens` mirrors the issued tokens to the Convex `hostedOAuthCredentials`
 * store. Tries in-memory `apiContext` first (the populated common case at
 * `initiateOAuth` time); falls back to the localStorage-persisted binding
 * written at initiation so post-redirect callbacks can still resolve the
 * mapping while `getProjectServers` is still loading. Returns undefined
 * only when both lookups fail; `saveTokens` treats that as an unsafe token
 * storage path and rejects.
 */
function buildConvexBindingForServer(input: {
  serverName: string;
  oauthResourceUrl?: string;
  registryServerId?: string;
  useRegistryOAuthProxy?: boolean;
}): MCPOAuthProviderConvexBinding | undefined {
  if (HOSTED_MODE) return undefined;
  const previousBinding = oauthBindingStorage.get(input.serverName);
  const resolved = tryResolveProjectServer(input.serverName);
  if (resolved) {
    const isRegistry =
      !!input.registryServerId && input.useRegistryOAuthProxy === true;
    const binding: MCPOAuthProviderConvexBinding = {
      projectId: resolved.projectId,
      serverId: resolved.serverId,
      ...(input.oauthResourceUrl
        ? { oauthResourceUrl: input.oauthResourceUrl }
        : {}),
      kind: isRegistry ? "registry" : "generic",
      ...(isRegistry
        ? {
            registryServerId: input.registryServerId,
            useRegistryOAuthProxy: true,
          }
        : {}),
    };
    // Persist so the post-redirect callback can recover this mapping even
    // if apiContext.serverIdsByName hasn't repopulated yet.
    oauthBindingStorage.set(input.serverName, binding);
    return binding;
  }
  return previousBinding;
}

/**
 * Constructs an `MCPOAuthProvider` with its Convex binding pre-resolved.
 * Both OAuth flow entry points (`initiateOAuth`, `handleOAuthCallback`) need an
 * identical instance shape; this factory keeps that wiring in one place so
 * adding a constructor argument doesn't require touching both call sites.
 */
function createMCPOAuthProvider(input: {
  assertProjectAccess?: () => void;
  serverName: string;
  serverUrl: string;
  clientId?: string;
  clientSecret?: string;
  oauthConfig: {
    resourceUrl?: string;
    registryServerId?: string;
    useRegistryOAuthProxy?: boolean;
  };
}): MCPOAuthProvider {
  return new MCPOAuthProvider(
    input.serverName,
    input.serverUrl,
    input.clientId,
    input.clientSecret,
    buildConvexBindingForServer({
      serverName: input.serverName,
      oauthResourceUrl: input.oauthConfig.resourceUrl,
      registryServerId: input.oauthConfig.registryServerId,
      useRegistryOAuthProxy: input.oauthConfig.useRegistryOAuthProxy,
    }),
    input.assertProjectAccess
  );
}

/**
 * Standalone twin of `MCPOAuthProvider.discoveryState()` — reads the persisted
 * discovery state for a server, validating the stored `serverUrl` when the
 * caller can supply it.
 */
function loadStoredDiscoveryState(
  serverName: string,
  serverUrl?: string
): OAuthDiscoveryState | undefined {
  const stored = localStorage.getItem(getDiscoveryStorageKey(serverName));
  if (!stored) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(stored) as Partial<StoredOAuthDiscoveryState>;
    if (
      (serverUrl !== undefined && parsed?.serverUrl !== serverUrl) ||
      typeof parsed.discoveryState !== "object" ||
      parsed.discoveryState === null
    ) {
      return undefined;
    }
    return parsed.discoveryState;
  } catch {
    return undefined;
  }
}

function scopeList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const scopes = value.filter(
    (scope): scope is string => typeof scope === "string" && scope.trim() !== ""
  );
  return scopes.length > 0 ? scopes : undefined;
}

/**
 * Discovery's scope choice for this server, from its stored discovery state:
 * the protected resource's `scopes_supported`, else the authorization
 * server's. Used when a step-up challenge names no scope at all.
 */
export function readStoredDiscoveryScopes(
  serverName: string,
  serverUrl?: string
): string[] | undefined {
  const state = loadStoredDiscoveryState(serverName, serverUrl);
  return (
    scopeList(
      (state?.resourceMetadata as { scopes_supported?: unknown } | undefined)
        ?.scopes_supported
    ) ??
    scopeList(
      (
        state?.authorizationServerMetadata as
          | { scopes_supported?: unknown }
          | undefined
      )?.scopes_supported
    )
  );
}

/**
 * Standalone twin of `MCPOAuthProvider.currentIssuer()` — resolve the exact
 * authorization-server issuer this server's flow is bound to (persisted
 * discovery first, then the in-flight session's recorded issuer). Returns
 * undefined before any AS is resolved; callers must NOT fall back to a stored
 * envelope's `activeIssuer`, which may be a stale AS after a PRM change.
 */
export function resolveStoredIssuer(
  serverName: string,
  serverUrl?: string
): string | undefined {
  const discovery = loadStoredDiscoveryState(serverName, serverUrl);
  const fromDiscovery =
    (discovery?.authorizationServerMetadata as { issuer?: string } | undefined)
      ?.issuer ?? discovery?.authorizationServerUrl;
  if (fromDiscovery) {
    return fromDiscovery;
  }
  const session = loadOAuthFlowSession(serverName);
  return (
    session?.state.recordedIssuer ??
    session?.state.authorizationServerMetadata?.issuer
  );
}

function readStoredClientInformation(
  serverName: string,
  serverUrl?: string
): StoredOAuthClientInformation {
  try {
    const raw = localStorage.getItem(`mcp-client-${serverName}`);
    // Bind the read to the exact resolved issuer. Without a resolved issuer we
    // must NOT fall back to the envelope's `activeIssuer` bucket: after a PRM
    // change that bucket is a different AS's credential, and returning it here
    // would let it override the provider's exact-issuer lookup as a bootstrapped
    // `customClientId` (SEP-2352). The provider's own issuer-keyed
    // `clientInformation()` supplies the client once discovery resolves.
    const issuer = resolveStoredIssuer(serverName, serverUrl);
    if (!issuer) {
      return {};
    }
    const { value, legacyUnbound } = readIssuerKeyed<Record<string, unknown>>(
      raw,
      issuer,
      (parsed) =>
        parsed && typeof parsed === "object"
          ? (parsed as Record<string, unknown>)
          : undefined
    );
    if (!value || typeof value !== "object") {
      return {};
    }
    // Purge a secret lingering in a legacy (unkeyed) record. Keyed saves
    // already strip, so only the legacy form needs in-place sanitization.
    if (legacyUnbound && "client_secret" in value) {
      const sanitized = Object.fromEntries(
        Object.entries(value).filter(([key]) => key !== "client_secret")
      );
      localStorage.setItem(
        `mcp-client-${serverName}`,
        JSON.stringify(sanitized)
      );
      return {
        client_id:
          typeof sanitized.client_id === "string"
            ? (sanitized.client_id as string)
            : undefined,
      };
    }
    return {
      client_id:
        typeof value.client_id === "string"
          ? (value.client_id as string)
          : undefined,
    };
  } catch {
    return {};
  }
}

/** How the caller of a sign-in follows it, and stops it before the browser opens. */
export interface OAuthFlowControl {
  shouldContinue?: () => boolean;
  /** Before the flow's first request, with the way to clear what it stores. */
  onStart?: (clearStored: (state?: string) => void) => void;
  /** The `state` the answer will carry, before the browser opens. */
  onAuthorizationState?: (state: string | undefined) => void;
  onBrowserOpened?: () => void;
}

/**
 * Start an interactive OAuth flow.
 *
 * Takes only a `BuiltOAuthRequest` — an options bag `buildOAuthRequest` (and
 * nothing else) can produce. Four entry points used to hand-roll their own bag
 * and disagree about which security-sensitive fields to include, so the same
 * server behaved differently depending on which button the user pressed. The
 * brand makes a fifth divergent bag a compile error rather than a bug report.
 */
export async function initiateOAuth(
  options: BuiltOAuthRequest,
  control?: OAuthFlowControl
): Promise<OAuthResult> {
  const assertCurrent = () => {
    if (control?.shouldContinue && !control.shouldContinue()) {
      throw new Error("OAuth authorization was canceled.");
    }
  };
  let state = cloneEmptyFlowState();
  const updateState = (updates: Partial<OAuthFlowState>) => {
    state = { ...state, ...updates };
  };
  const getState = () => state;
  const requestedProtocolMode = resolveOAuthProtocolMode(options);
  const requestedRegistrationMode = resolveOAuthRegistrationMode(options);
  let traceAuthorizationPlan: ResolvedAuthorizationPlan | undefined;
  const emitTraceSnapshot = (snapshot: OAuthTraceSnapshot) =>
    publishOAuthTraceUpdate(
      options.serverName,
      annotateTraceWithAuthorizationPlan({
        trace: buildOAuthTraceFromSnapshot({
          source: "interactive_connect",
          serverName: options.serverName,
          serverUrl: options.serverUrl,
          snapshot,
        }),
        authorizationPlan: traceAuthorizationPlan,
        requestedRegistrationMode,
        requestedProtocolMode,
        protocolResolutionSource: options.protocolResolutionSource,
      }),
      options.onTraceUpdate
    );
  const emitTraceFromState = (nextState: OAuthFlowState) =>
    publishOAuthTraceUpdate(
      options.serverName,
      annotateTraceWithAuthorizationPlan({
        trace: buildOAuthTraceFromFlowState({
          source: "interactive_connect",
          serverName: options.serverName,
          serverUrl: options.serverUrl,
          state: nextState,
        }),
        authorizationPlan: traceAuthorizationPlan,
        requestedRegistrationMode,
        requestedProtocolMode,
        protocolResolutionSource: options.protocolResolutionSource,
      }),
      options.onTraceUpdate
    );

  try {
    // A local flow with an explicitly supplied secret and no project can
    // still run locally. Saved project secrets never enter the provider.
    const pendingProject = !HOSTED_MODE ? readHostedOAuthPendingMarker() : null;
    const usesSavedClientSecret =
      !HOSTED_MODE &&
      options.hasClientSecret === true &&
      (!options.clientSecret ||
        (pendingProject?.surface === "project" &&
          pendingProject.serverName === options.serverName &&
          pendingProject.serverUrl === options.serverUrl));
    const provider = createMCPOAuthProvider({
      serverName: options.serverName,
      serverUrl: options.serverUrl,
      clientId: options.clientId,
      clientSecret: usesSavedClientSecret ? undefined : options.clientSecret,
      oauthConfig: {
        resourceUrl: options.resourceUrl,
        registryServerId: options.registryServerId,
        useRegistryOAuthProxy: options.useRegistryOAuthProxy,
      },
    });
    const fetchFn = createOAuthFetchInterceptor(
      {
        registryServerId: options.registryServerId,
        useRegistryOAuthProxy: options.useRegistryOAuthProxy,
      },
      undefined
    );
    assertCurrent();
    control?.onStart?.((state) =>
      clearPendingOAuthAttempt(options.serverName, state)
    );
    const authorizationPlan = await resolveOAuthExecutionPlan(
      provider,
      fetchFn,
      options
    );
    assertCurrent();
    traceAuthorizationPlan = authorizationPlan;
    if (
      authorizationPlan.status !== "ready" ||
      !authorizationPlan.registrationStrategy
    ) {
      return {
        success: false,
        error: authorizationPlan.blockers[0] || authorizationPlan.summary,
      };
    }
    const protocolVersion = authorizationPlan.protocolVersion;
    const registrationStrategy = authorizationPlan.registrationStrategy;
    // A full-page redirect would hide a toast. Collect discoveries until
    // the callback returns, or show them here if the flow stays on this page.
    const observed = new Set<HttpWarning>();
    const requestExecutor = createOAuthRequestExecutor(
      fetchFn,
      options.serverUrl,
      (url, finalUrl, status, body) => {
        const warnings = httpWarningsForResponse(
          getState().currentStep,
          url,
          finalUrl,
          status,
          body
        );
        for (const warning of warnings) observed.add(warning);
      }
    );
    const collectWarnings = (flow: OAuthFlowState) => {
      const fallback = flow.infoLogs?.some(
        (log) => log.id === "fallback-endpoints"
      );
      const warnings = httpWarningsForFlow({
        ...flow,
        serverUrl: options.serverUrl,
        authorizationServerMetadata: fallback
          ? undefined
          : flow.authorizationServerMetadata,
      });
      return [...new Set([...warnings, ...observed])];
    };

    // Store server URL for callback recovery
    localStorage.setItem(
      `mcp-serverUrl-${options.serverName}`,
      options.serverUrl
    );
    localStorage.setItem(OAUTH_PENDING_STORAGE_KEY, options.serverName);

    // Store OAuth configuration (scopes, registryServerId) for recovery if connection fails
    const oauthConfig = buildStoredOAuthConfig({
      ...options,
      protocolMode: requestedProtocolMode,
      protocolVersion,
      registrationMode: requestedRegistrationMode,
      registrationStrategy,
    });
    localStorage.setItem(
      `mcp-oauth-config-${options.serverName}`,
      JSON.stringify(oauthConfig)
    );

    // Store custom client id if provided, so it can be retrieved during callback.
    // Client secrets are stored in the encrypted backend server-secret table.
    if (options.clientId) {
      const raw = localStorage.getItem(`mcp-client-${options.serverName}`);
      // Key the write to the CURRENT resolved issuer (discovery has run by the
      // time initiate persists a configured client id). Using the envelope's
      // previous `activeIssuer` would write the configured id into AS A's bucket
      // after a PRM change to AS B, overwriting A and leaving no B bucket
      // (SEP-2352). Before any AS is resolved, store unkeyed — promoted on the
      // next issuer-stamped save.
      const issuer = resolveStoredIssuer(options.serverName, options.serverUrl);
      // Merge into the SAME issuer's existing record (not the active-issuer
      // bucket) so we neither mangle a v2 record nor inherit another AS's fields.
      const { value: existingValue } = readIssuerKeyed<Record<string, unknown>>(
        raw,
        issuer,
        (parsed) =>
          parsed && typeof parsed === "object"
            ? (parsed as Record<string, unknown>)
            : undefined
      );
      const merged: Record<string, unknown> = {
        ...(existingValue ?? {}),
        client_id: options.clientId,
      };
      delete merged.client_secret;
      localStorage.setItem(
        `mcp-client-${options.serverName}`,
        JSON.stringify(issuer ? writeIssuerKeyed(raw, issuer, merged) : merged)
      );
    }

    const requestedScope =
      options.scopes && options.scopes.length > 0
        ? options.scopes.join(" ")
        : undefined;
    const flowResult = await runOAuthStateMachine({
      protocolVersion,
      registrationStrategy,
      state,
      getState,
      updateState,
      serverUrl: options.serverUrl,
      serverName: options.serverName,
      redirectUrl: provider.redirectUrl,
      // Exact-origin loopback allowance: only when the USER-CONFIGURED server is
      // itself loopback does the SSRF guard permit loopback metadata fetches
      // (a public server can never steer one at the user's own 127.0.0.1).
      allowLoopbackMetadataFetch: isLoopbackOAuthUrl(options.serverUrl),
      // Outside hosted mode the fetch runs on the developer's own machine, so
      // the wider private allowance applies: a server on their LAN, or an
      // authorization server named for loopback, is the ordinary local case.
      allowPrivateMetadataFetch: !HOSTED_MODE,
      allowPathScopedIssuer: options.allowPathScopedIssuer,
      hasClientSecret: Boolean(options.clientSecret || options.hasClientSecret),
      sanitizeTrace: SANITIZE_OAUTH_TRACES,
      requestExecutor,
      loadPreregisteredCredentials: async () => {
        const clientInformation = await provider.clientInformation();
        return {
          clientId: clientInformation?.client_id,
          clientSecret: clientInformation?.client_secret,
        };
      },
      dynamicRegistration: {
        ...getBrowserDebugDynamicRegistrationMetadata(protocolVersion),
        ...provider.clientMetadata,
      },
      clientIdMetadataUrl: DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
      customScopes: requestedScope,
      ...(options.requestEverySupportedScope
        ? { emulation: { scopeRequest: { mode: "all-supported" } } }
        : {}),
      customHeaders: options.customHeaders,
      // SEP-2350 step-up: honor a caller-supplied (same-origin validated)
      // protected-resource-metadata URL from the challenge instead of deriving
      // it from the server URL. `undefined` keeps today's discovery behavior.
      resourceMetadataUrl: options.resourceMetadataUrl,
      authMode: "interactive",
      onTraceUpdate: ({ trace: snapshot }) => {
        emitTraceSnapshot(snapshot);
      },
      onAuthorizationRequest: async ({ authorizationUrl }) => {
        assertCurrent();
        requireWebAuthorizationUrl(authorizationUrl);
        const electronAuthorization =
          buildElectronMcpAuthorizationRequest(authorizationUrl);
        const resourceMetadata = getState().resourceMetadata as
          | { resource?: unknown }
          | undefined;
        const oauthResourceUrl = resolveOAuthResourceUrl({
          serverUrl: options.serverUrl,
          authorizationUrl: electronAuthorization.authorizationUrl,
          configuredResourceUrl: options.resourceUrl,
          resourceMetadata,
        });
        // Stamp ?resource= onto the authorization URL so the AS mints a token
        // whose `aud` matches what the MCP server expects. Stored
        // authorization URL is updated to the redirected one so the callback
        // path round-trips the same resource.
        const redirectedAuthorizationUrl = withOAuthResourceParam(
          electronAuthorization.authorizationUrl,
          oauthResourceUrl
        );
        updateState({
          authorizationUrl: redirectedAuthorizationUrl,
          ...(electronAuthorization.state
            ? { state: electronAuthorization.state }
            : {}),
        });
        writeStoredOAuthConfig(options.serverName, {
          resourceUrl: oauthResourceUrl,
        });
        // The scope set this flow ACTUALLY requests, bound to its issuer.
        // Without it an unscoped first sign-in (the state machine chose the
        // scopes from discovery) left nothing to union, and a later step-up
        // re-requested only the challenged scope, dropping the first grant.
        persistAuthorizationRequestScopes(
          options.serverName,
          redirectedAuthorizationUrl,
          getState().authorizationServerMetadata as
            | { issuer?: unknown }
            | undefined
        );
        const tokenExchange = await planTokenExchange({
          usesSavedSecret: usesSavedClientSecret,
          serverName: options.serverName,
          serverUrl: options.serverUrl,
          tokenEndpoint:
            getState().authorizationServerMetadata?.token_endpoint ??
            getState().authorizationServerUrl ??
            options.serverUrl,
        });
        assertCurrent();
        if (tokenExchange.route === "backend") {
          await createHostedOAuthSessionIfNeeded({
            serverName: options.serverName,
            serverUrl: options.serverUrl,
            redirectUrl: provider.redirectUrl,
            state: getState(),
            authorizationUrl: redirectedAuthorizationUrl,
            configuredResourceUrl: oauthResourceUrl,
            protocolVersion,
            usesSavedClientSecret,
            shouldContinue: control?.shouldContinue,
          });
        }
        assertCurrent();
        await persistOAuthStateArtifacts(provider, getState());
        assertCurrent();
        saveOAuthFlowSession(options.serverName, {
          version: 1,
          httpWarnings: collectWarnings(getState()),
          ...(tokenExchange.savedSecretTarget ? { tokenExchange } : {}),
          protocolVersion,
          registrationStrategy,
          allowPathScopedIssuer: options.allowPathScopedIssuer,
          state: cloneFlowState(getState()),
        });
        const preRedirectTrace = emitTraceFromState(getState());
        saveOAuthTraceToSession(options.serverName, preRedirectTrace);
        assertCurrent();
        const issuedState = getState().state;
        const authorizationState =
          typeof issuedState === "string" ? issuedState : undefined;
        control?.onAuthorizationState?.(authorizationState);
        // A failed flow binding must stop navigation so the call remains recoverable.
        await options.onAuthorizationRedirect?.({ state: authorizationState });
        assertCurrent();
        await provider.redirectToAuthorization(
          new URL(redirectedAuthorizationUrl)
        );
        control?.onBrowserOpened?.();
        return { type: "redirect" };
      },
    });

    const trace = emitTraceFromState(flowResult.state);
    if (!flowResult.redirected && (control?.shouldContinue?.() ?? true)) {
      showHttpWarnings(collectWarnings(flowResult.state));
    }

    if (flowResult.error) {
      return {
        success: false,
        error: formatOAuthCallbackError(flowResult.error.message),
        oauthTrace: trace,
      };
    }

    if (flowResult.redirected) {
      return {
        success: true,
        oauthTrace: trace,
      };
    }

    if (flowResult.completed && flowResult.state.accessToken) {
      await persistOAuthStateArtifacts(provider, flowResult.state);
      clearOAuthFlowSession(options.serverName);
      return {
        success: true,
        serverConfig: createServerConfig(
          options.serverUrl,
          { access_token: flowResult.state.accessToken },
          protocolVersion
        ),
        oauthTrace: trace,
      };
    }

    return {
      success: false,
      error: "OAuth flow did not complete.",
      oauthTrace: trace,
    };
  } catch (error) {
    // The trace shown now belongs to whatever replaced this attempt.
    if (control?.shouldContinue?.() === false) {
      return {
        success: false,
        error: "Sign-in was canceled. Connect again to finish signing in.",
      };
    }
    let errorMessage = "Unknown OAuth error";

    if (error instanceof Error) {
      errorMessage = error.message;

      // Provide more helpful error messages for common client ID issues
      if (
        errorMessage.includes("invalid_client") ||
        errorMessage.includes("client_id")
      ) {
        errorMessage =
          "Invalid client ID. Please verify the client ID is correctly registered with the OAuth provider.";
      } else if (errorMessage.includes("unauthorized_client")) {
        errorMessage =
          "Client not authorized. The client ID may not be registered for this server or scope.";
      } else if (errorMessage.includes("invalid_request")) {
        errorMessage =
          "OAuth request invalid. Please check your client ID and try again.";
      }
    }

    const trace = buildOAuthTraceFromFlowState({
      source: "interactive_connect",
      serverName: options.serverName,
      serverUrl: options.serverUrl,
      state: {
        ...getState(),
        error: errorMessage,
      },
    });
    publishOAuthTraceUpdate(options.serverName, trace, options.onTraceUpdate);

    return {
      success: false,
      error: errorMessage,
      oauthTrace: trace,
    };
  } finally {
    // Restore original fetch
    window.fetch = originalFetch;
  }
}

const INVALID_GRANT_COPY =
  "OAuth token exchange failed (invalid_grant): the authorization server rejected the authorization code. Check whether the code expired or was reused, and whether the redirect URI, client ID, and PKCE verifier match.";

/**
 * The authorization server's own explanation, when the message carries one.
 *
 * `describeTokenRequestFailure` goes to some trouble to append the server's
 * `error_description` to the flow error, so dropping it here would throw away
 * the only part of the message that names the actual cause — "Token is not
 * active" says something the canned copy cannot. Only the text right after the
 * matched code is taken, and only from its first line: what follows a Convex
 * `InvalidGrantError` is a stack, which is the noise this formatter exists to
 * remove.
 */
function invalidGrantReason(message: string): string | undefined {
  const match = message.match(
    new RegExp(`(?:${INVALID_GRANT_PATTERN.source})\\s*[:-]\\s*(.+)`, "i")
  );
  const reason = match?.[1]?.split("\n")[0]?.trim();
  return reason && !/^at\s/.test(reason) ? reason : undefined;
}

export function formatOAuthCallbackError(error: unknown): string {
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
      ? error
      : error && typeof error === "object" && "message" in error
      ? (error as { message: unknown }).message
      : undefined;
  const errorMessage =
    rawMessage == null ||
    (typeof rawMessage === "string" && rawMessage.trim() === "")
      ? "Unknown callback error"
      : String(rawMessage);

  // `invalid_grant` is tested FIRST because the `client_id` check below is a
  // bare substring match, and the standard description for a rejected code
  // ("was issued to another client_id") contains it. Ordered the other way,
  // the most common token-exchange failure is reported as a registration
  // problem and sends the user to re-check a client ID that is fine.
  if (INVALID_GRANT_PATTERN.test(errorMessage)) {
    const reason = invalidGrantReason(errorMessage);
    return reason ? `${INVALID_GRANT_COPY} Server response: ${reason}` : INVALID_GRANT_COPY;
  }
  if (
    errorMessage.includes("invalid_client") ||
    errorMessage.includes("client_id")
  ) {
    return "Invalid client ID during token exchange. Please verify the client ID is correctly registered.";
  }
  if (errorMessage.includes("unauthorized_client")) {
    return "Client not authorized for token exchange. The client ID may not match the one used for authorization.";
  }

  return errorMessage;
}

export async function completeHostedOAuthCallback(
  context: HostedOAuthCallbackContext,
  authorizationCode: string,
  options: {
    assertProjectAccess?: () => void;
    callbackState?: string | null;
    callbackIss?: string | null;
    onTraceUpdate?: (trace: OAuthTrace) => void;
    authorizationHeader?: string | null;
  } = {}
): Promise<OAuthResult & { serverName?: string; expiresAt?: number | null }> {
  const serverName =
    context.serverName ||
    localStorage.getItem(OAUTH_PENDING_STORAGE_KEY) ||
    undefined;
  const callbackTrace = createOAuthTrace({
    source: "hosted_callback",
    serverName: serverName ?? undefined,
  });
  let previousTrace: OAuthTrace | undefined = serverName
    ? loadOAuthTraceFromSession(serverName)
    : undefined;
  const mergeHostedCallbackTrace = (backendTrace?: OAuthTrace): OAuthTrace =>
    backendTrace
      ? mergeOAuthTraces(callbackTrace, backendTrace)
      : callbackTrace;
  const emitTrace = (trace: OAuthTrace) =>
    publishOAuthTraceUpdate(
      serverName,
      previousTrace ? mergeOAuthTraces(previousTrace, trace) : trace,
      options.onTraceUpdate
    );
  let stopProgressPolling = false;
  let progressPollingPromise: Promise<void> | null = null;
  type TerminalProgressFailureResolver = (failure: {
    message: string;
    oauthTrace?: OAuthTrace;
  }) => void;
  let resolveTerminalProgressFailure: TerminalProgressFailureResolver | null =
    null;

  try {
    if (!serverName) {
      throw new Error("No pending OAuth flow found");
    }
    if (!context.projectId || !context.serverId) {
      throw new Error("OAuth callback is missing server context");
    }

    startOAuthTraceStep(callbackTrace, "received_authorization_code", {
      message: context.sessionId
        ? "Received OAuth callback and restoring server-side callback state."
        : "Received OAuth callback and loading stored callback state.",
    });
    emitTrace(callbackTrace);
    const serverUrl =
      context.serverUrl || localStorage.getItem(`mcp-serverUrl-${serverName}`);
    if (!serverUrl) {
      throw new Error("Server URL not found for OAuth callback");
    }
    const storedOAuthConfig = readStoredOAuthConfig(serverName);
    const storedSession = loadOAuthFlowSession(serverName);
    const oauthResourceUrl = resolveOAuthResourceUrl({
      serverUrl,
      authorizationUrl: storedSession?.state.authorizationUrl,
      configuredResourceUrl: storedOAuthConfig.resourceUrl,
      resourceMetadata: storedSession?.state.resourceMetadata as
        | { resource?: unknown }
        | undefined,
    });
    previousTrace = loadOAuthTraceFromSession(serverName) ?? previousTrace;
    clearOAuthTraceSession(serverName);
    completeOAuthTraceStep(callbackTrace, "received_authorization_code", {
      message: context.sessionId
        ? "Callback state restored from the server session."
        : "Callback state restored.",
      details: {
        serverUrl,
        ...(context.sessionId
          ? { sessionId: context.sessionId }
          : (() => {
              const clientInformation = readStoredClientInformation(serverName);
              return clientInformation.client_id
                ? { clientId: clientInformation.client_id }
                : {};
            })()),
      },
    });
    emitTrace(callbackTrace);

    const convexSiteUrl = getConvexSiteUrl();
    const terminalProgressFailurePromise =
      context.sessionId && convexSiteUrl
        ? new Promise<{ message: string; oauthTrace?: OAuthTrace }>(
            (resolve) => {
              resolveTerminalProgressFailure = resolve;
            }
          )
        : null;
    const legacyClientInformation = context.sessionId
      ? undefined
      : readStoredClientInformation(serverName);
    const legacyCodeVerifier = context.sessionId
      ? undefined
      : localStorage.getItem(`mcp-verifier-${serverName}`);
    const callbackState =
      typeof options.callbackState === "string"
        ? options.callbackState.trim()
        : "";
    // RFC 9207 authorization-response `iss`. The hosted flow redeems the code
    // server-side and the browser has no local session/recorded issuer for it,
    // so the backend performs the exact-match validation; thread the value into
    // the completion request so it CAN (client-side validation isn't possible
    // here). Empty string omitted below.
    const callbackIss =
      typeof options.callbackIss === "string" ? options.callbackIss.trim() : "";
    if (!context.sessionId) {
      const expectedState = localStorage.getItem(
        `mcp-oauth-issued-state-${serverName}`
      );
      if (!expectedState || callbackState !== expectedState) {
        throw new Error(
          "OAuth `state` mismatch — the callback did not return the value this flow issued (possible CSRF). Authorization was not completed."
        );
      }
    }
    if (!context.sessionId && !legacyCodeVerifier) {
      throw new Error("Code verifier not found");
    }
    if (!context.sessionId && !legacyClientInformation?.client_id) {
      throw new Error("OAuth client ID not found");
    }

    if (context.sessionId && convexSiteUrl) {
      let lastProgressUpdateAt = -1;
      progressPollingPromise = (async () => {
        while (!stopProgressPolling) {
          try {
            const progress = await readHostedOAuthSessionProgress({
              convexSiteUrl,
              context,
              authorizationHeader: options.authorizationHeader,
            });
            if (
              progress?.success &&
              progress.oauthTrace &&
              typeof progress.updatedAt === "number" &&
              progress.updatedAt !== lastProgressUpdateAt
            ) {
              lastProgressUpdateAt = progress.updatedAt;
              emitTrace(mergeHostedCallbackTrace(progress.oauthTrace));
            }
            if (progress?.success && progress.status === "failed") {
              stopProgressPolling = true;
              if (resolveTerminalProgressFailure) {
                (
                  resolveTerminalProgressFailure as TerminalProgressFailureResolver
                )({
                  message:
                    progress.lastError ||
                    progress.error ||
                    "OAuth callback failed",
                  oauthTrace: progress.oauthTrace,
                });
              }
              break;
            }
            if (progress?.success && progress.status === "succeeded") {
              stopProgressPolling = true;
              break;
            }
          } catch {
            // Best effort only; final callback response remains authoritative.
          }

          if (stopProgressPolling) {
            break;
          }
          await waitForMs(HOSTED_OAUTH_PROGRESS_POLL_MS);
        }
      })();
    }

    const completionPromise = (async () => {
      options.assertProjectAccess?.();
      const response = await authFetch(`${convexSiteUrl}/web/oauth/complete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(options.authorizationHeader
            ? { Authorization: options.authorizationHeader }
            : {}),
        },
        body: JSON.stringify({
          projectId: context.projectId,
          serverId: context.serverId,
          code: authorizationCode,
          ...(callbackIss ? { iss: callbackIss } : {}),
          ...(callbackState ? { state: callbackState } : {}),
          oauthResourceUrl,
          ...(context.sessionId
            ? {
                sessionId: context.sessionId,
              }
            : {
                serverUrl,
                protocolVersion:
                  storedSession?.protocolVersion ??
                  storedOAuthConfig.protocolVersion,
                codeVerifier: legacyCodeVerifier,
                redirectUri: getRedirectUri(),
                clientInformation: {
                  clientId: legacyClientInformation!.client_id!,
                  ...(legacyClientInformation?.client_secret
                    ? { clientSecret: legacyClientInformation.client_secret }
                    : {}),
                },
              }),
          ...(context.accessScope ? { accessScope: context.accessScope } : {}),
          ...(context.scenarioId ? { scenarioId: context.scenarioId } : {}),
        }),
      });

      const result = (await response
        .clone()
        .json()
        .catch(() => null)) as HostedOAuthCompletionResponse | null;
      if (!response.ok) {
        const responseText = await response.text();
        throw {
          message:
            result?.error ||
            responseText ||
            `OAuth callback failed (${response.status})`,
          requestId: response.headers.get("x-request-id") ?? undefined,
          oauthTrace: result?.oauthTrace,
        };
      }

      if (!result?.success) {
        throw {
          message: result?.error || "OAuth callback failed",
          requestId: response.headers.get("x-request-id") ?? undefined,
          oauthTrace: result?.oauthTrace,
        };
      }

      return result;
    })();
    const result = terminalProgressFailurePromise
      ? await Promise.race([
          completionPromise,
          terminalProgressFailurePromise.then<HostedOAuthCompletionResponse>(
            (failure) => {
              throw failure;
            }
          ),
        ])
      : await completionPromise;

    localStorage.removeItem(`mcp-tokens-${serverName}`);
    localStorage.removeItem(`mcp-verifier-${serverName}`);
    localStorage.removeItem(`mcp-oauth-issued-state-${serverName}`);
    writeStoredOAuthConfig(serverName, {
      resourceUrl: oauthResourceUrl,
    });
    completeOAuthTraceStep(callbackTrace, "token_request", {
      message: "Token exchange succeeded.",
    });
    completeOAuthTraceStep(callbackTrace, "received_access_token", {
      message: "OAuth credential stored for reconnection.",
    });
    completeOAuthTraceStep(callbackTrace, "complete", {
      message: "OAuth callback completed successfully.",
    });
    const mergedTrace = previousTrace
      ? mergeOAuthTraces(
          previousTrace,
          mergeHostedCallbackTrace(result.oauthTrace)
        )
      : mergeHostedCallbackTrace(result.oauthTrace);
    publishOAuthTraceUpdate(serverName, mergedTrace, options.onTraceUpdate);
    clearOAuthFlowSession(serverName);
    showHttpWarningsForSession(serverUrl, storedSession);
    const completedProtocolVersion =
      result.protocolVersion ??
      storedSession?.protocolVersion ??
      storedOAuthConfig.protocolVersion;

    if (context.surface === "project") notifyOAuthConnectionsChanged();
    void captureHostedOAuthConnection(
      context.projectId,
      context.serverId,
      result.credentialId,
      result.vaultObjectId,
    ).catch(() => undefined);
    return {
      success: true,
      ...(result.credentialId
        ? {
            credentialId: result.credentialId,
            vaultObjectId: result.vaultObjectId,
          }
        : {}),
      serverName,
      serverConfig: createServerConfig(
        serverUrl,
        undefined,
        completedProtocolVersion
      ),
      expiresAt: result.expiresAt ?? null,
      oauthTrace: mergedTrace,
      oauthResourceUrl,
    };
  } catch (error) {
    const callbackError = formatOAuthCallbackError(error);
    failOAuthTraceStep(callbackTrace, callbackTrace.currentStep, callbackError, {
      message: "OAuth callback failed.",
    });
    const backendTrace =
      typeof error === "object" && error !== null && "oauthTrace" in error
        ? (error as { oauthTrace?: OAuthTrace }).oauthTrace ?? undefined
        : undefined;
    const mergedTrace =
      serverName != null
        ? previousTrace
          ? mergeOAuthTraces(
              previousTrace,
              mergeHostedCallbackTrace(backendTrace)
            )
          : mergeHostedCallbackTrace(backendTrace)
        : mergeHostedCallbackTrace(backendTrace);
    if (serverName) {
      publishOAuthTraceUpdate(serverName, mergedTrace, options.onTraceUpdate);
      clearOAuthFlowSession(serverName);
    }
    return {
      success: false,
      error: callbackError,
      requestId:
        typeof error === "object" && error !== null &&
        "requestId" in error && typeof error.requestId === "string"
          ? error.requestId : undefined,
      oauthTrace: mergedTrace,
    };
  } finally {
    stopProgressPolling = true;
    await progressPollingPromise?.catch(() => undefined);
  }
}

/**
 * Handles OAuth callback and completes the flow
 */
/**
 * Callback security gate, with three rules of deliberately different scope:
 *
 * - CSRF `state` is validated on every version (2025-11-25 makes it a SHOULD;
 *   we treat it as mandatory whenever this flow issued one).
 * - A PRESENT `iss` is compared against the recorded issuer on every version,
 *   but only the modern era REJECTS on a mismatch. SEP-2468 introduces
 *   `MUST validate a present iss` in the 2026-07-28 draft; 2025-11-25 and
 *   earlier never mention `iss`, RFC 9207, or issuer identification at all, so
 *   enforcing there would apply a rule the selected version does not contain.
 *   Pre-draft eras surface the mismatch as a `warning` and let the flow finish.
 * - Rejecting an ABSENT `iss` that the AS advertised support for is likewise
 *   the rule the draft introduces, so it too fires on the modern era only.
 *
 * Warning-not-blocking on pre-draft eras is a deliberate, narrow concession:
 * PKCE S256 is already mandatory there and defeats code injection, the token
 * endpoint always comes from the RECORDED metadata (never from the callback,
 * so a hostile `iss` cannot redirect the code), and tokens are persisted
 * issuer-keyed to the recorded issuer. RFC 9207 Section 2.4 explicitly leaves
 * this to local policy. The warning MUST stay visible — a silent downgrade
 * would be a regression rather than a fix.
 *
 * On failure the caller must reject without touching the token endpoint or
 * echoing attacker-controlled callback error parameters.
 */
export function evaluateCallbackSecurity(input: {
  callbackState: string | null | undefined;
  callbackIss: string | null | undefined;
  /** The `state` this flow issued on the authorization request, if any. */
  expectedState: string | undefined;
  /** The exact issuer recorded when the AS metadata was validated. */
  recordedIssuer: string | undefined;
  /** Whether the AS advertised `authorization_response_iss_parameter_supported`. */
  issParameterSupported: boolean | undefined;
  /** Concrete version frozen when this OAuth flow started. */
  protocolVersion?: OAuthProtocolVersion;
}): { ok: true; warning?: string } | { ok: false; error: string } {
  // CSRF: if this flow issued a `state`, the callback MUST return it exactly.
  if (input.expectedState && input.callbackState !== input.expectedState) {
    // `state` is redacted in traces, so the nonce itself is not available to
    // whoever debugs this. Report the two facts that distinguish the failure
    // modes — did the server return one at all, and did it match — because
    // "no state returned" (server dropped it) and "state returned but
    // different" (stale flow, or genuine CSRF) have different fixes and are
    // otherwise indistinguishable from `[redacted]` on both sides.
    const diagnostics = describeOAuthStateMatch({
      issuedState: input.expectedState,
      callbackState: input.callbackState,
    });
    const cause = diagnostics.statePresent
      ? "the callback returned a different `state` than this flow issued — the authorization may belong to an older flow, or the response is forged"
      : "the callback returned no `state` at all, though this flow issued one";
    return {
      ok: false,
      error:
        `OAuth \`state\` mismatch — ${cause} (possible CSRF). ` +
        `Authorization was not completed. [state_present=${diagnostics.statePresent}, ` +
        `state_matched=${diagnostics.stateMatched ?? false}]`,
    };
  }
  // Era predicate, not a version literal: a hardcoded `=== "2026-07-28"`
  // silently stops firing at the next revision.
  const isModernEra =
    input.protocolVersion !== undefined &&
    isStatelessProtocolVersion(input.protocolVersion);
  const issCheck = validateAuthorizationResponseIssuer({
    // Both rows are draft-era rules, so both are scoped to the modern era:
    // suppressing the advertisement flag disables reject-on-absence, and
    // `enforcePresentIssMismatch` downgrades the mismatch row to a warning.
    issParameterSupported: isModernEra ? input.issParameterSupported : false,
    enforcePresentIssMismatch: isModernEra,
    recordedIssuer: input.recordedIssuer,
    returnedIss: input.callbackIss ?? undefined,
  });
  if (!issCheck.ok) {
    return {
      ok: false,
      error: `OAuth issuer validation failed (RFC 9207): ${issCheck.reason}. Authorization was not completed.`,
    };
  }
  return issCheck.warning
    ? { ok: true, warning: issCheck.warning }
    : { ok: true };
}

/**
 * Record a non-blocking RFC 9207 mismatch on the OAuth TRACE, not as an info
 * log. `infoLogs` only reach the Debug OAuth tab's own flow state; the callback
 * path here surfaces through the trace (App.tsx ingests it into server logs),
 * and `projectOAuthTraceSnapshot` never reads `infoLogs`. Era-gating the
 * REJECTION is the fix — dropping the finding as well would be the silent
 * downgrade this change explicitly avoids, so it has to land where it renders.
 *
 * Must be applied to the FINAL merged trace. Seeding the merge base does not
 * work: the flow-state trace contributes its own `received_authorization_code`
 * step, and `mergeTraceSteps` lets that one win.
 *
 * Augments that existing step in place rather than calling
 * `completeOAuthTraceStep`. That helper only updates a step still marked
 * `pending`; by merge time this one is already `success`, so it would push a
 * DUPLICATE step and — worse — reset `trace.currentStep` back to the
 * authorization-code step, rewinding the progress UI on a completed flow.
 */
function recordIssMismatchWarning(
  trace: OAuthTrace,
  warning: string,
  details: {
    recordedIssuer: string | undefined;
    returnedIss: string | null | undefined;
    protocolVersion: OAuthProtocolVersion | undefined;
  }
): void {
  const summary =
    "RFC 9207 — authorization response `iss` mismatch (not enforced on this protocol version).";
  const payload = {
    recordedIssuer: details.recordedIssuer ?? "(none recorded)",
    returnedIss: details.returnedIss ?? "(absent)",
    protocolVersion: details.protocolVersion ?? "(unknown)",
    issMismatchWarning: warning,
  };

  const existing = [...trace.steps]
    .reverse()
    .find((entry) => entry.step === "received_authorization_code");

  if (existing) {
    existing.message = existing.message
      ? `${existing.message} ${summary}`
      : summary;
    existing.details = { ...(existing.details ?? {}), ...payload };
    return;
  }

  trace.steps.push({
    step: "received_authorization_code",
    title: "Received authorization code",
    status: "success",
    message: summary,
    details: payload,
    startedAt: Date.now(),
    completedAt: Date.now(),
  });
}

function findPendingServerByIssuedState(
  callbackState?: string | null,
): string | null {
  if (!callbackState) return null;
  const prefix = "mcp-oauth-issued-state-";
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(prefix)) continue;
    if (localStorage.getItem(key) === callbackState) {
      return key.slice(prefix.length) || null;
    }
  }
  return null;
}

function clearPendingOAuthServerKey(serverName: string): void {
  if (localStorage.getItem(OAUTH_PENDING_STORAGE_KEY) === serverName) {
    localStorage.removeItem(OAUTH_PENDING_STORAGE_KEY);
  }
}

export async function handleOAuthCallback(
  authorizationCode: string,
  options: {
    onTraceUpdate?: (trace: OAuthTrace) => void;
    // 2R-iss: CSRF `state` and RFC 9207 `iss` captured from the callback URL at
    // the callback boundary and validated here before code redemption.
    assertProjectAccess?: () => void;
    callbackState?: string | null;
    callbackIss?: string | null;
    serverName?: string | null;
  } = {}
): Promise<OAuthResult & { serverName?: string }> {
  // Prefer the state-matched server so another server completing concurrently
  // cannot clobber this callback's pending pointer.
  const serverName =
    options.serverName ??
    findPendingServerByIssuedState(options.callbackState) ??
    localStorage.getItem(OAUTH_PENDING_STORAGE_KEY);

  // Read registryServerId from stored OAuth config if present
  const oauthConfig = readStoredOAuthConfig(serverName);
  let serverUrl: string | undefined;
  let previousTrace: OAuthTrace | undefined;
  let failureStage = "callback-validation";

  try {
    if (!serverName) {
      throw new Error("No pending OAuth flow found");
    }

    // Get server URL
    serverUrl =
      localStorage.getItem(`mcp-serverUrl-${serverName}`) ?? undefined;
    if (!serverUrl) {
      throw new Error("Server URL not found for OAuth callback");
    }

    // Get stored client credentials if any
    const storedClientInfo = readStoredClientInformation(serverName);
    const customClientId = storedClientInfo.client_id;

    const fetchFn = createOAuthFetchInterceptor(oauthConfig, undefined);
    const requestExecutor = createOAuthRequestExecutor(fetchFn, serverUrl);
    const storedSession = loadOAuthFlowSession(serverName);
    previousTrace = loadOAuthTraceFromSession(serverName);
    clearOAuthTraceSession(serverName);

    if (storedSession?.tokenExchange?.route === "backend") {
      throw new Error(
        "Could not restore OAuth sign-in. Return to the server and reconnect."
      );
    }

    if (storedSession) {
      // 2R-iss: validate CSRF `state` + RFC 9207 `iss` before redeeming the
      // code. Reject without touching the token endpoint on any mismatch.
      const security = evaluateCallbackSecurity({
        callbackState: options.callbackState,
        callbackIss: options.callbackIss,
        expectedState: storedSession.state.state,
        recordedIssuer:
          storedSession.state.recordedIssuer ??
          storedSession.state.authorizationServerMetadata?.issuer,
        issParameterSupported:
          storedSession.state.authorizationServerMetadata
            ?.authorization_response_iss_parameter_supported,
        protocolVersion: storedSession.protocolVersion,
      });
      if (!security.ok) {
        clearOAuthFlowSession(serverName);
        clearPendingOAuthServerKey(serverName);
        return { success: false, error: security.error, serverName };
      }
      showHttpWarningsForSession(serverUrl, storedSession);
      // A browser exchange with the project's saved secret reads it now, for
      // this exchange only, after the callback has proven it is this flow's.
      const savedSecretTarget = storedSession.tokenExchange?.savedSecretTarget;
      const provider = createMCPOAuthProvider({
        serverName,
        serverUrl,
        clientId: customClientId,
        ...(savedSecretTarget
          ? { clientSecret: await readSavedClientSecret(savedSecretTarget) }
          : {}),
        oauthConfig,
        assertProjectAccess: options.assertProjectAccess,
      });
      let state = cloneFlowState(storedSession.state);
      // Applied AFTER the trace merge below: the flow-state trace carries its
      // own `received_authorization_code` step, which would overwrite anything
      // seeded on the merge base.
      const issWarning = security.warning
        ? {
            warning: security.warning,
            recordedIssuer:
              storedSession.state.recordedIssuer ??
              storedSession.state.authorizationServerMetadata?.issuer,
            returnedIss: options.callbackIss,
            protocolVersion: storedSession.protocolVersion,
          }
        : undefined;
      const updateState = (updates: Partial<OAuthFlowState>) => {
        state = { ...state, ...updates };
      };
      const getState = () => state;
      const emitTraceSnapshot = (snapshot: OAuthTraceSnapshot) =>
        publishOAuthTraceUpdate(
          serverName,
          mergeOAuthTraces(
            previousTrace,
            buildOAuthTraceFromSnapshot({
              source: "callback",
              serverName,
              serverUrl,
              snapshot,
            })
          ),
          options.onTraceUpdate
        );

      updateState({
        currentStep: "received_authorization_code",
        authorizationCode,
        error: undefined,
      });
      const clientInformation = await provider.clientInformation();
      if (clientInformation?.client_id) {
        updateState({
          clientId: clientInformation.client_id,
          ...(clientInformation.client_secret
            ? { clientSecret: clientInformation.client_secret }
            : {}),
        });
      }
      emitTraceSnapshot(
        projectOAuthTraceSnapshot({
          state: getState(),
          sanitize: SANITIZE_OAUTH_TRACES,
        })
      );

      options.assertProjectAccess?.();
      failureStage = "token-exchange";
      const flowResult = await runOAuthStateMachine({
        protocolVersion: storedSession.protocolVersion,
        registrationStrategy: storedSession.registrationStrategy,
        state,
        getState,
        updateState,
        serverUrl,
        serverName,
        redirectUrl: provider.redirectUrl,
        // Exact-origin loopback allowance (see initiate path): opt in only for a
        // user-configured loopback server, never for a public/remote one.
        allowLoopbackMetadataFetch: isLoopbackOAuthUrl(serverUrl),
        // See the initiate path.
        allowPrivateMetadataFetch: !HOSTED_MODE,
        allowPathScopedIssuer: storedSession.allowPathScopedIssuer,
        sanitizeTrace: SANITIZE_OAUTH_TRACES,
        requestExecutor,
        loadPreregisteredCredentials: async () => {
          const clientInformation = await provider.clientInformation();
          return {
            clientId: clientInformation?.client_id,
            clientSecret: clientInformation?.client_secret,
          };
        },
        dynamicRegistration: {
          ...getBrowserDebugDynamicRegistrationMetadata(
            storedSession.protocolVersion
          ),
          ...provider.clientMetadata,
        },
        clientIdMetadataUrl: DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
        customScopes: oauthConfig.scopes?.join(" "),
        customHeaders: oauthConfig.customHeaders,
        authMode: "interactive",
        onTraceUpdate: ({ trace: snapshot }) => {
          emitTraceSnapshot(snapshot);
        },
      });

      const callbackTrace = buildOAuthTraceFromFlowState({
        source: "callback",
        serverName,
        serverUrl,
        state: flowResult.state,
      });
      const oauthResourceUrl = resolveOAuthResourceUrl({
        serverUrl,
        authorizationUrl: flowResult.state.authorizationUrl,
        configuredResourceUrl: oauthConfig.resourceUrl,
        resourceMetadata: flowResult.state.resourceMetadata as
          | { resource?: unknown }
          | undefined,
      });
      const mergedTrace = mergeOAuthTraces(previousTrace, callbackTrace);
      if (issWarning) {
        recordIssMismatchWarning(mergedTrace, issWarning.warning, issWarning);
      }
      publishOAuthTraceUpdate(serverName, mergedTrace, options.onTraceUpdate);

      if (
        flowResult.error ||
        !flowResult.completed ||
        !flowResult.state.accessToken
      ) {
        return {
          success: false,
          error: formatOAuthCallbackError(
            flowResult.error?.message || flowResult.state.error
          ),
          oauthTrace: mergedTrace,
        };
      }

      options.assertProjectAccess?.();
      failureStage = "token-import";
      await persistOAuthStateArtifacts(provider, flowResult.state);
      writeStoredOAuthConfig(serverName, {
        resourceUrl: oauthResourceUrl,
      });
      clearOAuthFlowSession(serverName);
      localStorage.removeItem(`mcp-verifier-${serverName}`);
      localStorage.removeItem(`mcp-oauth-issued-state-${serverName}`);
      clearPendingOAuthServerKey(serverName);
      // Sent with this server's next connect (`takeOAuthFlowSummary`).
      rememberOAuthFlowSummary(
        serverName,
        buildOAuthFlowSummary({
          state: flowResult.state,
          protocolVersion: storedSession.protocolVersion,
          registrationStrategy: storedSession.registrationStrategy,
          callbackIss: options.callbackIss,
        })
      );
      return {
        success: true,
        serverConfig: createServerConfig(
          serverUrl,
          { access_token: flowResult.state.accessToken },
          storedSession?.protocolVersion
        ),
        serverName,
        oauthTrace: mergedTrace,
        oauthResourceUrl,
        ...(issWarning ? { warning: issWarning.warning } : {}),
      };
    }

    // No stored flow session.
    //
    // There used to be a second, complete token exchange here: rediscover
    // metadata, then redeem the code directly through `exchangeAuthorization`.
    // It made the same user action take two different code paths — prod and
    // staging shipped byte-identical code and behaved differently — and the
    // legacy path was era-blind. It skipped the era state machine and with it
    // the callback-state checks the machine performs, the resource binding, and
    // the issuer policy. A flow that reaches here has already lost the state
    // that makes those checks meaningful.
    //
    // So: ask for a fresh authorization. A deploy-straddling session will land
    // here, and a clear "authorize again" is strictly safer than silently
    // redeeming a code without the protections the current era requires.
    track("oauth_callback_no_session_recovery", { serverName });

    const recoveryError =
      "The stored authorization session for this server is gone, so this " +
      "callback cannot be completed safely. Please connect again to " +
      "reauthorize.";
    const recoveryTrace = buildOAuthTraceFromFlowState({
      source: "callback",
      serverName,
      serverUrl,
      state: {
        ...cloneEmptyFlowState(),
        currentStep: "received_authorization_code",
        error: recoveryError,
      },
    });
    const mergedRecoveryTrace = mergeOAuthTraces(previousTrace, recoveryTrace);
    publishOAuthTraceUpdate(
      serverName,
      mergedRecoveryTrace,
      options.onTraceUpdate
    );

    // Clear the marker so the dead end is not retried on every reload. The
    // per-server keys stay: a fresh connect overwrites them, and dropping the
    // stored server URL here would make the retry harder, not safer.
    clearPendingOAuthServerKey(serverName);

    return {
      success: false,
      error: recoveryError,
      serverName,
      oauthTrace: mergedRecoveryTrace,
    };
  } catch (error) {
    // Classified once: the trace step and the returned error are the same
    // failure, and formatting twice lets them drift apart.
    const callbackError = formatOAuthCallbackError(error);
    const callbackTrace = buildOAuthTraceFromFlowState({
      source: "callback",
      serverName: serverName ?? undefined,
      serverUrl:
        serverUrl ??
        (serverName != null
          ? localStorage.getItem(`mcp-serverUrl-${serverName}`) ?? ""
          : ""),
      state: {
        ...cloneEmptyFlowState(),
        currentStep: "received_authorization_code",
        error: callbackError,
      },
    });
    const mergedTrace = serverName
      ? mergeOAuthTraces(previousTrace, callbackTrace)
      : callbackTrace;
    if (serverName) {
      publishOAuthTraceUpdate(serverName, mergedTrace, options.onTraceUpdate);
    }
    return {
      success: false,
      error: callbackError,
      failureStage,
      requestId:
        typeof error === "object" && error !== null &&
        "requestId" in error && typeof error.requestId === "string"
          ? error.requestId : undefined,
      oauthTrace: mergedTrace,
    };
  } finally {
    // Restore original fetch
    window.fetch = originalFetch;
  }
}

/**
 * Gets stored tokens for a server, including client_id from client information
 */
export interface StoredTokensState {
  tokens: any;
  isInvalid: boolean;
}

export function getStoredTokensState(
  serverName: string,
  serverUrl?: string
): StoredTokensState {
  if (HOSTED_MODE) {
    return { tokens: undefined, isInvalid: false };
  }
  const raw = localStorage.getItem(`mcp-tokens-${serverName}`);
  // TODO: Maybe we should move clientID away from the token info? Not sure if clientID is bonded to token
  if (!raw) return { tokens: undefined, isInvalid: false };

  // A present-but-unparseable record is corrupt (isInvalid), distinct from an
  // absent one — detect that up front so the issuer gating below doesn't
  // silently reclassify malformed data as "no tokens".
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { tokens: undefined, isInvalid: true };
  }
  const isKeyedEnvelope = isIssuerKeyedStore(parsed);

  // A record carrying the v2 version marker but FAILING the full issuer-keyed
  // shape check (e.g. `byIssuer` missing, null, or not an object) is a CORRUPT
  // v2 envelope. Without this guard `parseLegacyStoredTokens` accepts the raw
  // `{ v: 2, ... }` object as an unbound legacy token bag and the record is
  // surfaced as valid tokens. Classify it as INVALID here, for parity with the
  // legacy-malformed handling below.
  if (!isKeyedEnvelope && hasIssuerKeyedVersionMarker(parsed)) {
    return { tokens: undefined, isInvalid: true };
  }

  // SEP-2352: gate the record by the exact resolved issuer so a v2-keyed AS-A
  // token bucket is never surfaced after PRM resolves to AS B. Bind the exact
  // serverUrl (as the provider's `tokens()` read does via `currentIssuer()`) so
  // a discovery entry for a PREVIOUS serverUrl — when a server name is reused —
  // can't resolve a stale issuer here. Legacy unkeyed records stay readable as
  // UNBOUND compat (parity with the client-id read).
  const issuer = resolveStoredIssuer(serverName, serverUrl);
  const { value: tokensJson, legacyUnbound } = readIssuerKeyed<any>(
    raw,
    issuer,
    parseLegacyStoredTokens
  );
  if (!tokensJson) {
    if (isKeyedEnvelope) {
      // A v2 envelope with no bucket for the resolved issuer (or none resolved):
      // not corrupt, just not this AS's tokens — treat as absent so the flow
      // re-authorizes.
      return { tokens: undefined, isInvalid: false };
    }
    // A present, valid-JSON but malformed legacy record (e.g. `null`, an array,
    // or a scalar) is INVALID, not absent — preserve the pre-2R classification
    // so the UI surfaces "invalid stored auth data" rather than silently
    // dropping it.
    return { tokens: undefined, isInvalid: true };
  }
  // When no issuer resolves, a v2 envelope must NOT surface its `activeIssuer`
  // bucket (a stale AS after a serverUrl/PRM change, SEP-2352). Only legacy
  // unkeyed records are returned as UNBOUND compat.
  if (!issuer && !legacyUnbound) {
    return { tokens: undefined, isInvalid: false };
  }

  const clientJson = readStoredClientInformation(serverName, serverUrl);
  return {
    tokens: {
      ...tokensJson,
      client_id: clientJson.client_id || tokensJson.client_id,
    },
    isInvalid: false,
  };
}

// `serverUrl` binds the issuer-keyed token read to the EXACT server URL so a
// reused server name can't surface a previous authorization server's tokens
// (SEP-2352). Callers should pass `server.config.url`; omitting it falls back
// to the persisted discovery/session issuer (legacy behavior).
export function getStoredTokens(serverName: string, serverUrl?: string): any {
  return getStoredTokensState(serverName, serverUrl).tokens;
}

/**
 * Checks if OAuth is configured for a server by looking at multiple sources
 */
export function hasOAuthConfig(
  serverName: string,
  serverUrl?: string
): boolean {
  if (HOSTED_MODE) {
    return false;
  }
  const storedServerUrl = localStorage.getItem(`mcp-serverUrl-${serverName}`);
  const storedClientInfo = localStorage.getItem(`mcp-client-${serverName}`);
  const storedOAuthConfig = localStorage.getItem(
    `mcp-oauth-config-${serverName}`
  );
  const storedTokens = getStoredTokens(serverName, serverUrl);

  return (
    storedServerUrl != null ||
    storedClientInfo != null ||
    storedOAuthConfig != null ||
    storedTokens != null
  );
}

/**
 * Waits for tokens to be available with timeout
 */
export async function waitForTokens(
  serverName: string,
  timeoutMs: number = 5000,
  serverUrl?: string
): Promise<any> {
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    const tokens = getStoredTokens(serverName, serverUrl);
    if (tokens?.access_token) {
      return tokens;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(`Timeout waiting for tokens for server: ${serverName}`);
}

/**
 * Clears all OAuth data for a server
 */
/**
 * Remove every trace of one server's OAuth state.
 *
 * This function owns the FULL per-server key list. A key an OAuth flow writes
 * but this does not remove survives cleanup, and surviving state is how a
 * callback ends up with a server name and no flow session behind it — the shape
 * that used to fall through to a second, era-blind token exchange.
 * `oauth-callback-recovery.test.ts` enumerates the list so a new key has to be
 * added here too.
 */
export function clearOAuthData(serverName: string): void {
  localStorage.removeItem(`mcp-tokens-${serverName}`);
  localStorage.removeItem(`mcp-client-${serverName}`);
  localStorage.removeItem(`mcp-verifier-${serverName}`);
  localStorage.removeItem(`mcp-oauth-issued-state-${serverName}`);
  localStorage.removeItem(`mcp-serverUrl-${serverName}`);
  localStorage.removeItem(`mcp-oauth-config-${serverName}`);
  oauthBindingStorage.clear(serverName);
  clearStoredDiscoveryState(serverName);
  clearOAuthFlowSession(serverName);
  clearOAuthTrace(serverName);
  clearOAuthTraceSession(serverName);
  clearOAuthPendingMarkerFor(serverName);
}

/**
 * Clear only what one authorization ATTEMPT leaves behind (verifier, issued
 * state, flow session, trace session, pending marker), keeping the server's
 * tokens, client registration, stored config and cached discovery.
 *
 * Used where a sign-in starts for one call (a mid-session challenge): if the
 * user abandons it, every other tool on the server must keep working on the
 * tokens it already had, and the challenge-driven discovery must not be
 * thrown away before the redirect needs it.
 */
export function clearOAuthFlowState(serverName: string): void {
  localStorage.removeItem(`mcp-verifier-${serverName}`);
  localStorage.removeItem(`mcp-oauth-issued-state-${serverName}`);
  clearOAuthFlowSession(serverName);
  clearOAuthTraceSession(serverName);
  clearOAuthPendingMarkerFor(serverName);
}

/**
 * Drop the global pending marker — but ONLY when it names this server.
 *
 * There is one marker for the whole app, so a second server (another tab, a
 * queued reconnect) can legitimately own it while this one is being cleaned.
 * Removing it unconditionally would strand that server's callback: it would
 * arrive with no marker, find no server name, and dead-end.
 */
function clearOAuthPendingMarkerFor(serverName: string): boolean {
  try {
    if (localStorage.getItem(OAUTH_PENDING_STORAGE_KEY) === serverName) {
      localStorage.removeItem(OAUTH_PENDING_STORAGE_KEY);
      localStorage.removeItem("mcp-oauth-return-hash");
      return true;
    }
  } catch {
    // Storage access can throw in locked-down contexts; cleanup is best-effort.
  }
  return false;
}

/**
 * Creates MCP server configuration with OAuth tokens
 */
export function createServerConfig(
  serverUrl: string,
  tokens?: { access_token?: string | null },
  protocolVersion?: OAuthProtocolVersion
): HttpServerConfig {
  // Note: We don't include authProvider in the config because it can't be serialized
  // when sent to the backend via JSON. The backend will use the Authorization header instead.
  // Token refresh should be handled separately if the token expires.

  return {
    url: serverUrl,
    requestInit: {
      headers: tokens?.access_token
        ? {
            Authorization: `Bearer ${tokens.access_token}`,
          }
        : {},
    },
    // Pin the sessionless 2026 wire era so the post-OAuth reconnect/test
    // probes via the stateless path, not the default 2025 initialize. Only
    // 2026 is coupled and non-default; older OAuth versions map to the legacy
    // default (unset), so they stay exactly as before.
    ...(protocolVersion === "2026-07-28"
      ? { mcpProtocolVersion: "2026-07-28" as const }
      : {}),
  };
}

/** Discard only the in-flight exchange, keeping the server and saved credentials. */
export function clearPendingOAuthAttempt(
  serverName: string,
  expectedState?: string | null,
): void {
  const issuedState = localStorage.getItem(`mcp-oauth-issued-state-${serverName}`);
  if (expectedState !== undefined && issuedState && issuedState !== expectedState) {
    return;
  }
  localStorage.removeItem(`mcp-verifier-${serverName}`);
  localStorage.removeItem(`mcp-oauth-issued-state-${serverName}`);
  clearOAuthFlowSession(serverName);
  clearOAuthPendingMarkerFor(serverName);
}
