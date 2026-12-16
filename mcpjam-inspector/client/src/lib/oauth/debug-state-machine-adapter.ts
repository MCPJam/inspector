import {
  AUTHORIZATION_SERVER_METADATA_MISSING_ISSUER,
  REGISTRATION_ENDPOINT_MISSING_NO_FALLBACK_CLIENT,
  REGISTRATION_ENDPOINT_MISSING_STRICT_CONFORMANCE,
  DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
  createOAuthStateMachine,
  getBrowserDebugDynamicRegistrationMetadata,
  isAuthenticatedRequestFailure,
  isDynamicClientRegistrationHttpError,
  stepFailureFindingKey,
  isResourceMetadataNotImplemented,
  isTlsTrustFailure,
  isUnreachableTargetFailure,
  isUnexpectedProbeStatus,
  isLoopbackOAuthUrl,
  type OAuthFlowState,
  type OAuthProtocolVersion,
  type OAuthRequestExecutor,
  type RegistrationStrategy2025_03_26,
  type RegistrationStrategy2025_06_18,
  type RegistrationStrategy2025_11_25,
} from "@mcpjam/sdk/browser";
import { authFetch } from "@/lib/session-token";
import { reportCaught } from "@/lib/error-reporting";
import { HOSTED_MODE } from "@/lib/config";
import { tryResolveProjectServer } from "@/lib/apis/web/context";
import { fetchOAuthClientSecret } from "@/lib/apis/hosted-oauth-client-secret-api";
import { savedClientSecretCheckError } from "./saved-client-secret";
import {
  httpWarningsForResponse,
  type HttpWarning,
  type OAuthResponseObserver,
} from "./http-url-toast";
import { sanitizeStepError } from "./trace-redaction";
import { errorPageTitle, looksLikeErrorPage } from "@/shared/error-page";

/**
 * Re-exported so the debugger's existing callers (and its tests) keep importing
 * `sanitizeStepError` from here. The implementation moved to
 * `trace-redaction.ts`, which owns error-string redaction for every OAuth trace
 * surface rather than just the debugger's Sentry reports.
 */
export { sanitizeStepError };

type OAuthRegistrationStrategy =
  | RegistrationStrategy2025_03_26
  | RegistrationStrategy2025_06_18
  | RegistrationStrategy2025_11_25;

export interface InspectorOAuthStateMachineConfig {
  protocolVersion: OAuthProtocolVersion;
  registrationStrategy: OAuthRegistrationStrategy;
  state: OAuthFlowState;
  getState?: () => OAuthFlowState;
  updateState: (updates: Partial<OAuthFlowState>) => void;
  onHttpWarnings?: (warnings: HttpWarning[]) => void;
  serverUrl: string;
  serverName: string;
  customScopes?: string;
  customHeaders?: Record<string, string>;
  /**
   * Opt-in: accept a path-scoped authorization server whose metadata
   * advertises the same-origin root as issuer (multi-tenant AS deployments
   * like Scalekit). Off = strict RFC 8414 issuer match.
   */
  allowPathScopedIssuer?: boolean;
  /**
   * Credentials the user configured on the OAuth test profile ("Configure
   * Server to Test" → Client credentials). Secrets are never written to
   * localStorage, so they can only reach the state machine through here —
   * the stored `mcp-client-*` record is a clientId-only fallback. An explicit
   * secret takes precedence over the Convex-backed fetch below.
   */
  preregisteredClientId?: string;
  preregisteredClientSecret?: string;
  /**
   * Whether a client secret is stored in Convex for this server. Since #2758
   * secrets no longer live in browser storage, so the debugger must fetch the
   * secret at token-exchange time (mirroring the connect flow's
   * `MCPOAuthProvider.loadStoredClientSecret`).
   */
  hasClientSecret?: boolean;
}

function normalizeResponseHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
}

function serializeProxyBody(
  body: unknown,
  headers: Record<string, string>,
): unknown {
  if (body === undefined || body === null) {
    return undefined;
  }

  const contentType =
    Object.entries(headers).find(
      ([key]) => key.toLowerCase() === "content-type",
    )?.[1] ?? "";

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params =
      typeof body === "string"
        ? new URLSearchParams(body)
        : new URLSearchParams();
    return Object.fromEntries(params.entries());
  }

  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      return body;
    }
  }

  return body;
}

/** Cap on the reason text, so no failure body can become the error message. */
const MAX_PROXY_ERROR_CHARS = 300;
const MAX_PAGE_TITLE_CHARS = 80;

/**
 * An HTML page in place of the route's JSON: a network gateway's sign-in page
 * (INSPECTOR-CLIENT-2W5) or a CDN's error page (2T9). Its markup is no reason,
 * but its title says who answered. A title holding markup is left out. The
 * page can come from the reader's network or from MCPJam's own edge, so the
 * advice covers both.
 */
function describeHtmlPage(html: string): string {
  const title = errorPageTitle(html)?.replace(/\s+/g, " ").trim();
  const named =
    title && !/[<>]/.test(title)
      ? ` ("${title.slice(0, MAX_PAGE_TITLE_CHARS).trimEnd()}")`
      : "";
  return `Couldn't reach MCPJam's server because a web page${named} answered instead. Retry, or contact your network admin or MCPJam support if it keeps happening.`;
}

/**
 * The proxy route answers a failure with `{ error }` naming the guard that
 * rejected the request — unresolvable host, private/reserved address, timeout,
 * redirect cap. Dropping it leaves the flow log (and Sentry) with a bare status
 * line that says nothing about which one fired.
 *
 * The route never passes on a body from the server under test: whenever that
 * server answers at all, the route wraps the response in a 200. So a body here
 * is the route's own failure, or a page from a hop in front of the route.
 */
async function readProxyError(response: Response): Promise<string | undefined> {
  const text = await response.text().catch(() => "");
  if (!text) return undefined;

  let reason = text;
  try {
    const body = JSON.parse(text) as {
      message?: string;
      error?: string;
    } | null;
    const message = body?.message ?? body?.error;
    if (typeof message === "string" && message) reason = message;
  } catch {
    // Not JSON. A plain-text reverse-proxy error is readable as it is.
    if (looksLikeErrorPage(text.trim())) return describeHtmlPage(text);
  }
  return reason.slice(0, MAX_PROXY_ERROR_CHARS);
}

interface ProxyFailureContext {
  requestUrl: string;
  requestMethod: string;
  proxyStatus: number;
}

function diagnosticUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return "[invalid URL]";
    }
    // Paths can contain tokens too. Only the origin belongs in diagnostics.
    return url.origin;
  } catch {
    return "[invalid URL]";
  }
}

export function createDebugRequestExecutor(
  onProxyFailure?: (failure: ProxyFailureContext | undefined) => void,
  onResponse?: OAuthResponseObserver,
): OAuthRequestExecutor {
  return async (request) => {
    onProxyFailure?.(undefined);
    const debugProxyPath = HOSTED_MODE
      ? "/api/web/oauth/debug/proxy"
      : "/api/mcp/oauth/debug/proxy";

    const proxyResponse = await authFetch(debugProxyPath, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url: request.url,
        method: request.method,
        headers: {
          Accept: "application/json, text/event-stream",
          ...request.headers,
        },
        body: serializeProxyBody(request.body, request.headers),
        ...(request.redirect ? { redirect: request.redirect } : {}),
      }),
    });

    if (!proxyResponse.ok) {
      const reason = await readProxyError(proxyResponse);
      onProxyFailure?.({
        requestUrl: diagnosticUrl(request.url),
        requestMethod: request.method,
        proxyStatus: proxyResponse.status,
      });
      // The server's certificate failed, or the connection to it did. The
      // reason already says so; "Backend debug proxy error: 502" would blame
      // MCPJam.
      if (
        reason &&
        (isTlsTrustFailure(reason) || isUnreachableTargetFailure(reason))
      ) {
        throw new Error(reason);
      }
      throw new Error(
        `Backend debug proxy error: ${proxyResponse.status} ${
          proxyResponse.statusText
        }${reason ? `: ${reason}` : ""}`,
      );
    }

    const data = await proxyResponse.json();
    onResponse?.(request.url, data.finalUrl, data.status, data.body);
    return {
      status: data.status,
      statusText: data.statusText,
      headers: normalizeResponseHeaders(data.headers ?? {}),
      body: data.body,
      ok: data.status >= 200 && data.status < 300,
    };
  };
}

export function getDebugRedirectUrl(): string {
  return `${window.location.origin}/oauth/callback/debug`;
}

export function loadDebugPreregisteredCredentials({
  serverName,
}: {
  serverName: string;
  serverUrl: string;
}): {
  clientId?: string;
} {
  try {
    const storedClientInfo = localStorage.getItem(`mcp-client-${serverName}`);
    if (!storedClientInfo) {
      return {};
    }

    const parsed = JSON.parse(storedClientInfo);
    if (parsed && typeof parsed === "object" && "client_secret" in parsed) {
      localStorage.setItem(
        `mcp-client-${serverName}`,
        JSON.stringify({ client_id: parsed.client_id || undefined }),
      );
    }
    return {
      clientId: parsed.client_id || undefined,
    };
  } catch {
    return {};
  }
}

/**
 * Resolve the Convex-backed client secret for the debugger flow. When the
 * server has a stored secret, fetch it lazily and memoize the promise so a
 * single flow (initial exchange + any fallback retry) fetches once. The
 * secret is only ever held in machine memory — never written to localStorage —
 * preserving the #2758 "no secrets in browser storage" guarantee. An explicit
 * profile secret short-circuits this resolver at the call site.
 */
function createHostedClientSecretResolver({
  serverName,
  hasClientSecret,
}: Pick<
  InspectorOAuthStateMachineConfig,
  "serverName" | "hasClientSecret"
>): () => Promise<string | undefined> {
  let pending: Promise<string | undefined> | undefined;

  return () => {
    if (!hasClientSecret) {
      return Promise.resolve(undefined);
    }
    if (!pending) {
      const resolved = tryResolveProjectServer(serverName);
      if (!resolved) {
        return Promise.reject(
          new Error("Could not find the saved OAuth settings. Reopen the project and try again."),
        );
      }
      pending = fetchOAuthClientSecret({
        projectId: resolved.projectId,
        serverId: resolved.serverId,
      })
        .then((result) => result.clientSecret)
        .catch((error) => {
          pending = undefined;
          throw savedClientSecretCheckError(
            error,
            "Could not load the saved client secret. Try this step again.",
          );
        });
    }
    return pending;
  };
}

/**
 * Step failures that stop the flow but carry no signal for us.
 *
 * The RFC 8414 `issuer` check rejects a metadata document the server under test
 * built wrong. Every machine enforces it, yet only 2026-07-28 reads the field
 * afterwards (it compares the issuer to the authorization-server URL and to the
 * callback `iss`), so on the older three the report is another project's spec
 * violation arriving as an MCPJam alert. The check itself stays — RFC 8414
 * makes `issuer` REQUIRED, and the message stays on screen where it belongs.
 *
 * The missing `registration_endpoint` failure is the same shape: the server
 * under test offers no dynamic client registration and the user configured no
 * pre-registered client to fall back to (or strict conformance forbids the
 * fallback). That is a setup the debugger exists to surface, and the toast
 * says exactly what to do about it.
 *
 * The absent protected-resource-metadata document is the third of the shape.
 * RFC 9728 is how a resource names the authorization servers allowed to issue
 * tokens for it, and MCP has required one from 2025-06-18 onward — so a server
 * without it is nonconforming, and saying so is the entire job of pointing a
 * debugger at it. INSPECTOR-CLIENT-2F9 is what the missing match cost: 18
 * events across 4 users, every one a third party's missing document filed as an
 * MCPJam error, and escalating.
 *
 * Only the ABSENT document, not every failed metadata request. An HTTP 500 from
 * the resource, a network error, a malformed document — some of those can be
 * ours (the hosted fetch path breaking would surface here too), so
 * `isResourceMetadataNotImplemented` matches the one case that cannot be.
 *
 * The unauthenticated probe answered with a status OAuth cannot start from (a
 * 500, a 404, a bare 403) is the same again: the proxy returned the target's
 * real response, and the target said no. A proxy failure throws its own
 * "Backend debug proxy error" instead, so that one still reports.
 *
 * A registration endpoint that answers the DCR POST with any non-2xx status is
 * the same again: no open registration, an initial access token we were never
 * given, metadata it will not accept. INSPECTOR-CLIENT-2N2, -2JB and -2JM were
 * that, filed twice per refusal (the bare message, then the same message with
 * the fallback hint). A proxy failure there reads "Client registration
 * failed: …" and still reports.
 *
 * A server certificate Node.js would not accept is one more (PLB-273). The
 * local proxy answers 502 with a sentence the SDK owns (`isTlsTrustFailure`)
 * followed by Node's own fix. A certificate failure on MCPJam's own hosts
 * never gets that sentence, so it still reports.
 *
 * So is a server the local proxy could not connect to: refused, reset or timed
 * out (PLB-428, `isUnreachableTargetFailure`), answered 502 or 504 with the
 * same kind of sentence and the same exception for MCPJam's own hosts.
 *
 * The SDK owns all of these messages and exports them, so matching here cannot
 * drift out of sync with what the machines actually throw.
 */
const UNREPORTED_STEP_FAILURES = new Set([
  AUTHORIZATION_SERVER_METADATA_MISSING_ISSUER,
  REGISTRATION_ENDPOINT_MISSING_NO_FALLBACK_CLIENT,
  REGISTRATION_ENDPOINT_MISSING_STRICT_CONFORMANCE,
]);

function isUnreportedStepFailure(error: string): boolean {
  return (
    UNREPORTED_STEP_FAILURES.has(error) ||
    isAuthenticatedRequestFailure(error) ||
    isResourceMetadataNotImplemented(error) ||
    isUnexpectedProbeStatus(error) ||
    isDynamicClientRegistrationHttpError(error) ||
    isTlsTrustFailure(error) ||
    isUnreachableTargetFailure(error)
  );
}

/**
 * Wrap the caller's `updateState` so every NEW step failure is reported.
 *
 * This is the only reliable hook: the SDK state machine catches its own step
 * errors internally and never rethrows — it writes the message into flow state
 * and returns normally. Without this, a debugger step that failed for everyone
 * (a broken metadata fetch, a 401 exchange) produced no signal at all outside
 * the user's own screen.
 *
 * `warning` level, not `error`: many of these are the server-under-test
 * misbehaving, which is exactly what a debugger is for. The value is the
 * aggregate trend, not a page.
 *
 * `Warning: `-prefixed messages are skipped entirely — those are advisories the
 * flow recovers from (an optional metadata field the server left out), not step
 * failures. So are target-server failures identified by
 * `isUnreportedStepFailure`.
 */
function withStepFailureReporting(
  updateState: InspectorOAuthStateMachineConfig["updateState"],
  context: {
    protocolVersion: OAuthProtocolVersion;
    getStep: () => string;
    takeProxyFailure: () => ProxyFailureContext | undefined;
  },
): InspectorOAuthStateMachineConfig["updateState"] {
  let lastReportedError: string | undefined;

  return (updates) => {
    const error = updates.error;
    // Consume on any error (including suppressed ones) or explicit reset so
    // a later, unrelated step cannot inherit an earlier proxy failure.
    const proxyFailure =
      "error" in updates ? context.takeProxyFailure() : undefined;
    if (
      typeof error === "string" &&
      (error.startsWith("Warning: ") || isUnreportedStepFailure(error))
    ) {
      // Not ours to act on: the message is already on screen, and reporting
      // these buries real step failures under server-under-test nits.
      // Still counts as replacing the previous message, so a failure that
      // recurs after it is a new failure — same as an explicit clear below.
      lastReportedError = undefined;
      updateState(updates);
      return;
    }
    if (
      typeof error === "string" &&
      error !== "" &&
      error !== lastReportedError
    ) {
      lastReportedError = error;
      const sanitized = sanitizeStepError(error);
      reportCaught(new Error(sanitized), {
        source: "oauth_debugger_step",
        level: "warning",
        extra: {
          // What error reporting groups on — see `groupOAuthDebuggerStepFailures`.
          // From the sanitized text, never the raw one, and computed by the SDK
          // that writes these messages, next to their writers.
          finding: stepFailureFindingKey(sanitized),
          // Prefer the step this update is moving TO. An update that both
          // advances the step and carries an error would otherwise be
          // attributed to the PREVIOUS step, making the dimension misleading.
          step:
            (updates as { currentStep?: string }).currentStep ??
            context.getStep(),
          protocolVersion: context.protocolVersion,
          ...proxyFailure,
        },
      });
    } else if (!error && "error" in updates) {
      // Cleared: the next occurrence of the same message is a new failure.
      lastReportedError = undefined;
    }
    updateState(updates);
  };
}

export function createInspectorOAuthStateMachine(
  config: InspectorOAuthStateMachineConfig,
) {
  const {
    preregisteredClientId,
    preregisteredClientSecret,
    hasClientSecret,
    onHttpWarnings,
    ...machineConfig
  } = config;
  // Preserve the exact typed secret — trimming would silently change one
  // that legitimately has leading/trailing whitespace before it's used to
  // authenticate the live token exchange below.
  const explicitClientSecret = preregisteredClientSecret?.trim()
    ? preregisteredClientSecret
    : undefined;
  const resolveHostedClientSecret = createHostedClientSecretResolver(config);
  let proxyFailure: ProxyFailureContext | undefined;

  return createOAuthStateMachine({
    ...machineConfig,
    updateState: withStepFailureReporting(config.updateState, {
      protocolVersion: config.protocolVersion,
      getStep: () =>
        (config.getState?.() ?? config.state).currentStep ?? "unknown",
      takeProxyFailure: () => {
        const failure = proxyFailure;
        proxyFailure = undefined;
        return failure;
      },
    }),
    hasClientSecret: Boolean(explicitClientSecret) || Boolean(hasClientSecret),
    // Explicit non-connect intent. The connect paths fail closed when required
    // PKCE/PRM metadata is missing, which is correct for them and useless here:
    // the debugger exists to SHOW what a nonconforming server does. Warn and
    // continue, and only because this surface asked for it by name.
    requiredMetadataEnforcement: "observe",
    redirectUrl: getDebugRedirectUrl(),
    requestExecutor: createDebugRequestExecutor(
      (failure) => {
        proxyFailure = failure;
      },
      (url, finalUrl, status, body) => {
        const step = (config.getState?.() ?? config.state).currentStep;
        onHttpWarnings?.(
          httpWarningsForResponse(step, url, finalUrl, status, body),
        );
      },
    ),
    // The debugger is a local-dev inspection surface: when the server under
    // test is itself loopback (e.g. a `127.0.0.1` dev MCP server), its metadata
    // fetches must be permitted. Mirror the Connect flow — allow loopback only
    // when the debugged server URL is loopback. On its own this flag leaves
    // LAN/link-local/reserved destinations blocked; outside hosted mode the
    // wider allowance below supersedes it for the private ranges, and
    // link-local/cloud-metadata stays refused in both.
    allowLoopbackMetadataFetch: isLoopbackOAuthUrl(machineConfig.serverUrl),
    // Outside hosted mode the backend proxy behind this adapter runs on the
    // developer's machine, so the whole private range is in scope — including
    // an authorization server on a custom hostname that answers 127.0.0.1,
    // which the loopback-literal test above cannot recognise.
    allowPrivateMetadataFetch: !HOSTED_MODE,
    // One step per "Continue" click: `scheduleAutoAdvance` is intentionally not
    // provided. The SDK state machines call it via optional chaining, so when
    // it is absent each `proceedToNextStep()` stops at the next step instead of
    // chaining a prepare → send → receive burst (or the multi-hop CIMD
    // sequence) on a single click. This lets users inspect every request and
    // response individually — the "prepare" stop even shows the pending request
    // before it is sent. The one exception is the code redemption, which
    // `redeemAuthorizationCode` runs straight through from the callback. A
    // scheduler here would send its token request a second time, and the code
    // is single-use, so bundled stepping cannot come back by wiring one in.
    // Profile credentials are authoritative when configured: the stored
    // `mcp-client-*` record can hold a stale DCR-registered client id, and it
    // never holds a secret — without the explicit secret the machine resolves
    // the token auth method as "none" and the exchange 401s (#3029). Pairing
    // a profile secret with a stored client id would authenticate as the
    // wrong client, so the stored record is only consulted when the profile
    // has no credentials at all. The Convex-backed secret, by contrast, may
    // pair with either id source — it belongs to the synced server record,
    // mirroring the Connect flow's stored-info + fetched-secret merge.
    loadPreregisteredCredentials: async (input) => {
      if (preregisteredClientId || explicitClientSecret) {
        return {
          clientId: preregisteredClientId,
          clientSecret:
            explicitClientSecret ?? (await resolveHostedClientSecret()),
        };
      }
      return {
        ...loadDebugPreregisteredCredentials(input),
        clientSecret: await resolveHostedClientSecret(),
      };
    },
    dynamicRegistration: getBrowserDebugDynamicRegistrationMetadata(
      config.protocolVersion,
    ),
    clientIdMetadataUrl: DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
  });
}
