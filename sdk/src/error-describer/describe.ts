/**
 * One-entry-point error describer. Browser-safe.
 *
 * Resolution order:
 *  1. MCPError / MCPAuthError sentinel (by class name + code).
 *  2. Numeric JSON-RPC code (`Error & { code: number }`).
 *  3. Node errno (via `extractNodeErrno`).
 *  4. HTTP status pattern (401 / 403 / 5xx).
 *  5. OAuth response-body shape (prioritized-key extractor).
 *  6. Message-regex fallback (connection-error patterns).
 *  7. `internal/unknown` catch-all.
 *
 * Never throws. Always returns a `NormalizedError`.
 */

import {
  extractAuthChallenge,
  unwrapEraNegotiationCause,
} from "../mcp-client-manager/errors.js";
import { redactForTelemetry } from "../telemetry-redaction.js";
import {
  MCP_ERROR_CODES,
  PRE_RENUMBER_DRAFT_ERROR_CODES,
} from "../mcp-client-manager/mcp-error-codes.js";
import {
  CREDIT_REFUSAL_COPY,
  ERROR_CATALOG,
  type ErrorCatalogEntry,
  type ErrorOrigin,
} from "./catalog.js";
import {
  formatCreditRecovery,
  parseCreditRecovery,
  refusalEnvelopes,
  type CreditRecovery,
} from "../contract/credit-recovery.js";
import { extractNodeErrno } from "./node-errno.js";
import { isTlsTrustFailure } from "../oauth-proxy-error.js";
import { orgPolicyRefusal } from "./org-policy.js";
import { isContextLengthExceeded } from "./context-length.js";
import {
  summarizeBearerChallenge,
  type BearerChallengeSummary,
} from "./challenge.js";

export type NormalizedError = ErrorCatalogEntry & {
  /**
   * Original error message, redacted for bearer tokens / OAuth secrets /
   * provider keys. Safe to render verbatim in the UI.
   */
  rawMessage: string;
  /**
   * Original numeric or string error code, if the source carried one.
   */
  rawCode?: number | string;
  /**
   * Captured `.cause` chain head — only `name` + `message`, redacted.
   */
  cause?: { name: string; message: string };
  /**
   * The thrown value’s own constructor name ("WebApiError", "TypeError"),
   * when a consumer attached one. The catalog `title` says what went wrong
   * for a reader; this says what the runtime actually threw, which is what a
   * bug report needs. Populated client-side alongside {@link stack}.
   */
  errorType?: string;
  /**
   * Redacted stack, when a consumer attached one.
   *
   * NOT populated by `describeError`, deliberately. The server describes its
   * own errors and puts the result straight into the JSON error body, so
   * capturing a stack here would ship server stacks to every browser — the
   * leak `WebRouteError` avoids by attaching its `cause` non-enumerably. The
   * client fills this in from errors it already holds.
   */
  stack?: string;
  /**
   * The `x-request-id` of the failing request — the join key to its Axiom
   * row.
   *
   * This is the field that makes a stackless 5xx reportable, so it is the one
   * a details view shows when {@link stack} is absent.
   */
  requestId?: string;
};

/**
 * Shape guard for `NormalizedError` payloads received from any boundary
 * (response body, action dispatch, prop). Use this before trusting a
 * value that crossed a wire — `webPost` populates `WebApiError.normalized`
 * from any object in the response body without validation, and a partial
 * payload would crash the render path when it tries to read
 * `docsAnchor.startsWith` / `severity` / `rawMessage`. Callers that fail
 * this guard should fall back to `describeError(input)`, which always
 * produces a complete `NormalizedError`.
 *
 * Mirrored field-for-field with the rendered surface — keep in sync when
 * adding required fields to `NormalizedError`.
 */
export function isNormalizedError(value: unknown): value is NormalizedError {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as { slug?: unknown }).slug === "string" &&
    typeof (value as { title?: unknown }).title === "string" &&
    typeof (value as { oneLine?: unknown }).oneLine === "string" &&
    typeof (value as { docsAnchor?: unknown }).docsAnchor === "string" &&
    typeof (value as { severity?: unknown }).severity === "string" &&
    typeof (value as { rawMessage?: unknown }).rawMessage === "string" &&
    Array.isArray((value as { likelyCauses?: unknown }).likelyCauses) &&
    Array.isArray((value as { nextSteps?: unknown }).nextSteps)
  );
}

function redactString(value: string): string {
  const out = redactForTelemetry(value);
  return typeof out === "string" ? out : String(value);
}

function getErrorName(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const name = (error as { name?: unknown }).name;
  return typeof name === "string" ? name : undefined;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error == null) return String(error);
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function getNumericCode(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "number" && Number.isFinite(code)) return code;
  // Some upstream errors nest under `.error.code`.
  const nested = (error as { error?: { code?: unknown } }).error;
  if (nested && typeof nested === "object") {
    const nc = (nested as { code?: unknown }).code;
    if (typeof nc === "number" && Number.isFinite(nc)) return nc;
  }
  return undefined;
}

function getStringCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function getHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  if (typeof statusCode === "number") return statusCode;
  const status = (error as { status?: unknown }).status;
  if (typeof status === "number") return status;
  return undefined;
}

function lookupCatalog(slug: string): ErrorCatalogEntry {
  return ERROR_CATALOG[slug] ?? ERROR_CATALOG["internal/unknown"];
}

/**
 * Max characters allowed in the visible one-line area. Beyond this the
 * card layout breaks (the one-line is shown next to the title at a
 * fixed-ish width). Catalog entries hand-size their `oneLine` under
 * this; raw-message promotion respects it too.
 */
const ONE_LINE_MAX = 200;

function truncateOneLine(value: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length <= ONE_LINE_MAX) return collapsed;
  return `${collapsed.slice(0, ONE_LINE_MAX - 1).trimEnd()}…`;
}

/**
 * For unclassified errors (slug === "internal/unknown"), promote the
 * raw message into the visible `oneLine` so the user sees the actual
 * text instead of the generic "An error occurred…" placeholder. The
 * docs anchor, severity, and details panel still come from the
 * catalog. Without this, OAuth step errors / custom server errors /
 * any other unclassified text gets hidden in the collapsed details.
 *
 * Returns the entry unchanged for known slugs (catalog copy wins) and
 * when the raw message is empty.
 */
function maybePromoteRawMessage(
  entry: ErrorCatalogEntry,
  slug: string,
  rawMessage: string,
  rawCode?: number | string,
  fallbackCode?: number
): ErrorCatalogEntry {
  // The status is the one fact the catalog copy cannot know. Only the number
  // is used: the raw message can quote the server's response body. When the
  // SSE fallback failed with a different status, both are named, so the
  // fallback's 405 cannot hide the real request's 500.
  if (slug === "server/http_error" && typeof rawCode === "number") {
    return {
      ...entry,
      oneLine:
        fallbackCode !== undefined &&
        fallbackCode >= 400 &&
        fallbackCode !== rawCode
          ? `The MCP server answered the request with HTTP ${rawCode}, then with HTTP ${fallbackCode} to the SSE fallback.`
          : `The MCP server answered the request with HTTP ${rawCode}.`,
    };
  }
  // The backend's sentence carries the two numbers that make this refusal
  // make sense; the catalog copy cannot know them.
  if (slug === "provider/mcpjam_limit_insufficient") {
    const sentence = mcpjamShortfallSentence(rawMessage);
    return sentence ? { ...entry, oneLine: sentence } : entry;
  }
  if (slug !== "internal/unknown") return entry;
  if (!rawMessage) return entry;
  return { ...entry, oneLine: truncateOneLine(rawMessage) };
}

/**
 * `describeEmptyStepFailure` (inspector engine) and the eval runner's fallback
 * open every empty-model-step message with one of these, verbatim.
 */
const EMPTY_STEP_SENTINELS = [
  "Backend step returned no content (stream error or empty response)",
  "Backend step returned no messages (stream error or empty response)",
] as const;

function inspectorSentinelSlug(message: string): string | undefined {
  if (/NotYetSupportedInStateless/i.test(message)) {
    return "sdk/not_yet_supported_in_stateless";
  }
  if (/StatelessRequiresHttpTransport/i.test(message)) {
    return "sdk/stateless_requires_http";
  }
  if (/PaginatedToolHeaderDiscoveryUnsupported/i.test(message)) {
    return "sdk/paginated_tool_header_discovery_unsupported";
  }
  // `ProtocolVersionPinUnsupported`. Matched on the message clause rather than
  // the class name because this error is thrown by the manager and read after
  // crossing into the inspector's client bundle, where `instanceof` is already
  // gone — and unlike the three above, its name never appears in its own text
  // (`formatError` and `getErrorMessage` both read `.message` only). The
  // clause is one MCPJam authors, not one a server can echo back at us. The
  // class doc says to reword both together; a test holds them together.
  if (/which this client is pinned to/i.test(message)) {
    return "sdk/protocol_version_pin_unsupported";
  }
  // `ModernProtocolVersionRefused`: an unpinned connect the server answered
  // with its own `-32022`. Matched on the clause for the same reasons as the
  // pin error above. The `-32022` itself sits on `cause`, which the numeric
  // rule below does not read, so without this the server's refusal would be
  // filed as MCPJam's own unknown error.
  if (
    /doesn't support an MCP protocol version this client speaks/i.test(message)
  ) {
    return "jsonrpc/unsupported_protocol_version";
  }
  // `tlsTrustFailure`'s sentence, written only by a route that knows the
  // request went to the server under test. Never the TLS code itself: MCPJam's
  // own hops fail with the same codes.
  if (isTlsTrustFailure(message)) {
    return "transport/tls_untrusted";
  }
  return undefined;
}

const JSONRPC_SLUG_BY_CODE: Record<number, string> = {
  [MCP_ERROR_CODES.ParseError]: "jsonrpc/parse_error",
  [MCP_ERROR_CODES.InvalidRequest]: "jsonrpc/invalid_request",
  [MCP_ERROR_CODES.MethodNotFound]: "jsonrpc/method_not_found",
  [MCP_ERROR_CODES.InvalidParams]: "jsonrpc/invalid_params",
  [MCP_ERROR_CODES.InternalError]: "jsonrpc/internal_error",
  [MCP_ERROR_CODES.ConnectionClosed]: "jsonrpc/connection_closed",
  // Modern 2026-07-28 protocol codes (post-renumber). `-32020` is the
  // canonical HeaderMismatch code; the `-32001` overload below is the
  // pre-renumber transitional path, removed in Phase 1.
  [MCP_ERROR_CODES.HeaderMismatch]: "jsonrpc/header_mismatch",
  [MCP_ERROR_CODES.MissingRequiredClientCapability]:
    "jsonrpc/missing_required_client_capability",
  [MCP_ERROR_CODES.UnsupportedProtocolVersion]:
    "jsonrpc/unsupported_protocol_version",
  // Pre-renumber 2026 DRAFT code, retained only for the Phase 0→1 window so
  // errors from MCPJam's own not-yet-migrated preview client / fixtures still
  // describe correctly. Delete with the preview client in Phase 1.
  [PRE_RENUMBER_DRAFT_ERROR_CODES.UnsupportedProtocolVersion]:
    "jsonrpc/unsupported_protocol_version",
  [MCP_ERROR_CODES.UrlElicitationRequired]: "jsonrpc/url_elicitation_required",
};

/**
 * `-32001` is overloaded: the SDK uses it for RequestTimeout, and MCPJam's
 * pre-renumber draft path used the same numeric code for HeaderMismatch.
 * Disambiguate by message. The modern era gives HeaderMismatch its own code
 * (`-32020`, mapped directly above), so this overload is transitional and is
 * removed in Phase 1 once nothing emits `-32001` for a header mismatch.
 */
function resolveDashThirtyTwoThousandOne(message: string): string {
  if (
    /header[^a-z]*mismatch/i.test(message) ||
    /MCP-Protocol-Version/i.test(message)
  ) {
    return "jsonrpc/header_mismatch";
  }
  return "jsonrpc/request_timeout";
}

/**
 * `-32603` is overloaded: JSON-RPC Internal Error, plus the MCP SDK's
 * "Invalid response format" when a handler return value fails the result
 * schema. Disambiguate by message, same as the `-32001` overload above.
 */
const INVALID_RESPONSE_FORMAT =
  /^(?:MCP error -32603:\s*)?invalid response format$/i;

function isInvalidResponseFormat(message: string): boolean {
  return INVALID_RESPONSE_FORMAT.test(message.trim());
}

function resolveInternalError(message: string): string {
  if (isInvalidResponseFormat(message)) {
    return "jsonrpc/invalid_response_format";
  }
  return "jsonrpc/internal_error";
}

function nodeErrnoToSlug(errno: string): string | undefined {
  const upper = errno.toUpperCase();
  switch (upper) {
    case "ECONNREFUSED":
      return "transport/econnrefused";
    case "ECONNRESET":
      return "transport/econnreset";
    case "ETIMEDOUT":
      return "transport/etimedout";
    case "ENOTFOUND":
      return "transport/enotfound";
    case "EAI_AGAIN":
      return "transport/eai_again";
    default:
      if (upper.startsWith("UND_ERR_")) return "transport/undici";
      return undefined;
  }
}

function messageSlug(message: string): string | undefined {
  const lower = message.toLowerCase();
  if (/\bsocket\s+hang\s+up\b/i.test(message)) {
    return "transport/socket_hang_up";
  }
  // An errno spelled out in the text beats every generic phrase below. undici
  // reports connection failures as `TypeError: fetch failed` and appends the
  // real reason ("... : connect ECONNREFUSED 127.0.0.1:9999"), so matching
  // `fetch failed` first threw away the only actionable half of the message —
  // "we couldn't reach it" instead of "nothing is listening on that port".
  // Every candidate token is checked, not just the first. These messages are
  // concatenations — a combined transport failure quotes both attempts, and
  // words like `ERROR` tokenize the same way — so stopping at the first
  // unmapped match would step over the `ECONNREFUSED` further along.
  for (const match of message.matchAll(
    /\b(E[A-Z]{2,}(?:_[A-Z]+)*|UND_ERR_[A-Z_]+)\b/g
  )) {
    const errnoSlug = nodeErrnoToSlug(match[1]);
    if (errnoSlug) {
      return errnoSlug;
    }
  }
  if (/\bfetch\s+failed\b/i.test(message)) {
    return "transport/fetch_failed";
  }
  if (/\bgetaddrinfo\b/i.test(message)) {
    return "transport/enotfound";
  }
  if (
    /\bconnection\s+(?:refused|reset|closed|timed?\s*out|aborted|error|failed)\b/i.test(
      message
    ) ||
    /\b(?:failed|unable)\s+to\s+connect\b/i.test(message)
  ) {
    // Map to the closest catalog entry by keyword.
    if (lower.includes("refused")) return "transport/econnrefused";
    if (lower.includes("reset")) return "transport/econnreset";
    if (lower.includes("timed out") || lower.includes("timeout")) {
      return "transport/etimedout";
    }
    if (lower.includes("closed")) return "jsonrpc/connection_closed";
    return "transport/fetch_failed";
  }
  if (/Invalid tool name/i.test(message)) {
    return "provider/invalid_tool_name";
  }
  if (isInvalidResponseFormat(message)) {
    return "jsonrpc/invalid_response_format";
  }
  return undefined;
}

/**
 * Inspect OAuth-style error bodies (either a parsed object or a string
 * containing one). Returns a slug when a recognizable OAuth error code is
 * present. Prioritized-key extractor borrowed from
 * `oauth-conformance/formatter.ts` semantics — kept inline to avoid a
 * cross-module refactor.
 */
function oauthBodySlug(error: unknown): string | undefined {
  const body = pickOauthBody(error);
  if (!body) return undefined;

  const code =
    oauthResponseErrorCode(error) ??
    (typeof body.error === "string"
      ? body.error
      : typeof body.error_code === "string"
        ? body.error_code
        : undefined);
  if (!code) return undefined;

  switch (code.toLowerCase()) {
    case "invalid_grant":
      return "oauth/invalid_grant";
    case "invalid_client":
      return "oauth/invalid_client";
    case "invalid_redirect_uri":
    case "redirect_uri_mismatch":
      return "oauth/redirect_mismatch";
    default:
      return undefined;
  }
}

/**
 * The RFC 6749 `error` code off an `OAuthResponseError`.
 *
 * That class (`oauth/browser-auth.ts`) keeps the code on `.code` and the
 * server's `error_description` as the message, so it carries neither `error`
 * nor `error_code` and the body extractor below finds nothing to key on. The
 * whole error then resolves to `internal/unknown` — origin `ambiguous` — even
 * though the response said `invalid_grant` in as many words.
 *
 * Gated on the class NAME rather than reading `.code` off any error: `.code`
 * is also where Node puts errnos (`ECONNREFUSED`) and where transport errors
 * put numeric HTTP statuses, and neither is an OAuth error code. Only this
 * class guarantees the field means what this function needs it to mean.
 */
function oauthResponseErrorCode(error: unknown): string | undefined {
  if (
    !error ||
    typeof error !== "object" ||
    (error as { name?: unknown }).name !== "OAuthResponseError"
  ) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && code ? code : undefined;
}

function pickOauthBody(
  error: unknown
):
  | { error?: unknown; error_code?: unknown; error_description?: unknown }
  | undefined {
  if (!error || typeof error !== "object") return undefined;
  // Some sources stash the body under `.body` or `.data`.
  const body =
    "body" in error
      ? (error as { body: unknown }).body
      : "data" in error
        ? (error as { data: unknown }).data
        : (error as Record<string, unknown>);
  if (!body || typeof body !== "object") return undefined;
  return body as { error?: unknown; error_code?: unknown };
}

function captureCause(error: unknown): NormalizedError["cause"] {
  if (!(error instanceof Error)) return undefined;
  const cause = (error as { cause?: unknown }).cause;
  if (!cause || typeof cause !== "object") return undefined;
  const name =
    typeof (cause as { name?: unknown }).name === "string"
      ? (cause as { name: string }).name
      : "Error";
  const message =
    typeof (cause as { message?: unknown }).message === "string"
      ? redactString((cause as { message: string }).message)
      : "";
  if (!message) return undefined;
  return { name, message };
}

/**
 * Map of well-known SDK error `code` strings → catalog slugs. Extend
 * here when new throwable `MCPError`/`SdkError` codes are introduced.
 *
 * Current SDK only throws `MCPAuthError` (code "AUTH_ERROR"); other
 * codes listed are doctor-result codes that aren't currently thrown but
 * are mapped defensively so a future throw path doesn't fall through to
 * `internal/unknown`.
 */
const MCP_CODE_TO_SLUG: Readonly<Record<string, string>> = {
  AUTH_ERROR: "auth/http_401",
  OAUTH_REQUIRED: "auth/http_401",
};

/**
 * Classify by SDK error-class identity + string `code`. Covers
 * `MCPAuthError` (the only currently-thrown subclass) plus any future
 * `MCPError` instances that carry a code listed in `MCP_CODE_TO_SLUG`.
 * Also recognizes upstream `UnauthorizedError` from the official MCP
 * client by name.
 */
function classifyMcpError(error: unknown): string | undefined {
  const name = getErrorName(error);
  if (name === "MCPAuthError" || name === "UnauthorizedError") {
    return "auth/http_401";
  }
  const stringCode = getStringCode(error);
  if (stringCode && MCP_CODE_TO_SLUG[stringCode]) {
    return MCP_CODE_TO_SLUG[stringCode];
  }
  return undefined;
}

function classifyHttpStatus(status: number): string | undefined {
  if (status === 401) return "auth/http_401";
  if (status === 403) return "auth/http_403";
  if (status === 429) return "provider/quota";
  return undefined;
}

function classifyByMessageHttp(
  message: string
): { slug: string; rawCode?: number } | undefined {
  // A bare 401 / 403 counts, on the same terms as the 429 below: the transport
  // phrasings that reach the UI as prose — "401 Unauthorized", "Non-200 status
  // code (401)" — carry the status with no `http`/`status` word in front of it,
  // and without this they fell through to `internal/unknown`, so the error
  // toast's "Learn more" pointed at the unknown-error docs section.
  if (/(?:^|[^\w.:])401\b/.test(message)) {
    return { slug: "auth/http_401", rawCode: 401 };
  }
  if (/(?:^|[^\w.:])403\b/.test(message)) {
    return { slug: "auth/http_403", rawCode: 403 };
  }
  // A bare 429 needs no http/status prefix — the local-BYOK swarm path drops
  // the status field and leaves only this wording. Narrower than "rate limit"
  // on purpose: that also matches MCPJam's own account limit, a different slug.
  // Not preceded by `:` or `.`, so a port (`127.0.0.1:429`) or a decimal stays
  // a transport error and keeps reaching `messageSlug`.
  if (/(?:^|[^\w.:])429\b/.test(message)) {
    return { slug: "provider/quota", rawCode: 429 };
  }
  if (/too many requests/i.test(message)) {
    return { slug: "provider/quota" };
  }
  return undefined;
}

/**
 * Resolve a slug for the given error, walking the priority list. Returns
 * `internal/unknown` slug if nothing matches.
 */
function resolveSlug(error: unknown): {
  slug: string;
  rawCode?: number | string;
} {
  const message = getErrorMessage(error);
  const record =
    error && typeof error === "object"
      ? (error as { code?: unknown; data?: { code?: unknown } })
      : null;
  const platformCode = record?.data?.code ?? record?.code;
  if (platformCode === "GENERATION_FAILED")
    return { slug: "generation/invalid_output", rawCode: platformCode };
  if (platformCode === "platform_free_budget_exhausted")
    return { slug: "provider/mcpjam_platform_budget", rawCode: platformCode };
  if (platformCode === "account_suspended")
    return { slug: "account/suspended", rawCode: platformCode };
  if (platformCode === "policy_no_zdr_endpoint")
    return { slug: "provider/no_zdr_endpoint", rawCode: platformCode };
  if (platformCode === "request_body_too_large")
    return { slug: "chat/request_too_large", rawCode: platformCode };
  // The organization AI-key policy's refusals, ahead of the status branches:
  // they arrive as 403/422/503, which read by status alone would become "your
  // MCP server rejected the token" or an outage.
  const orgPolicy = orgPolicyRefusal(error, message);
  if (orgPolicy) return orgPolicy;

  // (a) Inspector sentinel sniff first — these are SDK-thrown Errors whose
  // class identity is lost across realm boundaries; match on stable text.
  // The empty-step sentinel is matched as a literal prefix: the engine and
  // the eval runner both open with exactly this sentence and append detail.
  if (EMPTY_STEP_SENTINELS.some((sentinel) => message.startsWith(sentinel))) {
    return { slug: "provider/empty_response" };
  }
  const sentinel = inspectorSentinelSlug(message);
  if (sentinel) return { slug: sentinel };

  // (b) Auth class detector (MCPAuthError, UnauthorizedError, AUTH_ERROR).
  const authClass = classifyMcpError(error);
  if (authClass) {
    const streamableCause =
      error && typeof error === "object"
        ? (error as { streamableCause?: unknown }).streamableCause
        : undefined;
    const streamableStatus =
      streamableCause !== undefined ? httpStatusOf(streamableCause) : undefined;
    const status =
      (streamableStatus === 401 || streamableStatus === 403
        ? streamableStatus
        : undefined) ?? httpStatusOf(error);
    if (status === 401 || status === 403) {
      return {
        slug: status === 403 ? "auth/http_403" : "auth/http_401",
        rawCode: status,
      };
    }
    return { slug: authClass };
  }

  // (c) Numeric JSON-RPC code.
  const numericCode = getNumericCode(error);
  if (numericCode !== undefined) {
    if (numericCode === -32001) {
      return {
        slug: resolveDashThirtyTwoThousandOne(message),
        rawCode: numericCode,
      };
    }
    if (numericCode === MCP_ERROR_CODES.InternalError) {
      return { slug: resolveInternalError(message), rawCode: numericCode };
    }
    const slug = JSONRPC_SLUG_BY_CODE[numericCode];
    if (slug) return { slug, rawCode: numericCode };
    // Numeric code that looks like an HTTP status (StreamableHTTPError etc.).
    const fromHttp = classifyHttpStatus(numericCode);
    if (fromHttp) return { slug: fromHttp, rawCode: numericCode };
  }

  // (d) Node errno via string `.code`.
  const errno = extractNodeErrno(error);
  if (errno) {
    const slug = nodeErrnoToSlug(errno);
    if (slug) return { slug, rawCode: errno };
  }

  // (d.5) Specific message wording that pins a slug more precisely than
  // the generic HTTP-status check below. The inspector's hosted backend
  // throws `WebRouteError(401, "Missing or invalid bearer token")` when
  // its own bearer-token gate fails — that's a MCPJam-CLI / MCPJAM_API_KEY
  // problem, not the MCP-server-re-auth problem auth/http_401 talks about.
  // Without this pre-check the generic status branch wins and the user
  // gets the wrong docs link / next steps.
  //
  // `bearer token (is) required` is the same gate said differently: the hosted
  // server's own 401 for a request that arrived with no `Authorization` header
  // (`server/middleware/bearer-auth.ts`). Its body reaches the UI as a bare
  // string — the swarm create flow renders `err.message`, so the status is
  // gone by then — and without this the classifier fell through to
  // `internal/unknown` and the banner read "Unknown error", offering guesses
  // where the actual answer is "sign in again".
  if (
    /missing\s+(?:or\s+invalid\s+)?bearer/i.test(message) ||
    /bearer\s+token\s+(?:is\s+)?required/i.test(message)
  ) {
    return { slug: "auth/missing_bearer" };
  }

  // Composed copy can put "Out of MCPJam credits" beside the backend's
  // shortfall sentence; the balance is not empty, so the shortfall wins.
  if (mcpjamShortfallSentence(message)) {
    return { slug: "provider/mcpjam_limit_insufficient" };
  }
  if (/\bout of MCPJam credits\b/i.test(message))
    return { slug: "provider/mcpjam_limit" };

  // Same shape of problem as the bearer gate above, and the same surface: the
  // swarm create flow renders `err.message`, so the 429 and its `code` are
  // gone by the time this runs. Without the pre-check a spent MCPJam
  // allowance fell through to `internal/unknown` and the card read "Unknown
  // error", telling the user to file an issue about their own quota.
  //
  // The period is read off the limit phrase itself, not from anywhere in the
  // message: composed copy carries a second sentence about when the allowance
  // renews, and a loose /monthly/ would classify a daily refusal by it.
  //
  // The gap is bounded because `[\w\s-]` matches "mcpjam" too: unbounded, a
  // message of repeated "mcpjam" with no "model limit" backtracks quadratically,
  // and this message comes off the wire. Real copy puts one space here.
  const limitSlug = mcpjamLimitSlugForMessage(message);
  if (limitSlug) return { slug: limitSlug };

  // A chat too long for the model. Ahead of the status branches, which read
  // the provider's 400 as nothing in particular.
  if (isContextLengthExceeded(error, message, httpStatusOf(error))) {
    return { slug: "provider/context_length_exceeded" };
  }

  // (e) HTTP status field (`statusCode` / `status`), read through the cause
  // chain: an auto-activation probe against an OAuth-gated server surfaces as
  // `SdkError(EraNegotiationFailed)` wrapping the real `UnauthorizedError`, and
  // a plain connect failure keeps the 401 on `.cause`. Reading only the outer
  // error classified both as `internal/unknown`.
  const httpStatus = httpStatusOf(error);
  if (httpStatus !== undefined) {
    const slug = classifyHttpStatus(httpStatus);
    if (slug) return { slug, rawCode: httpStatus };
  }

  // (e.5) Any other HTTP error status the MCP server answered with: a 404 for
  // a wrong endpoint path, a 405, the server's own 500. Read only off an MCP
  // transport error, never off a bare `status`: MCPJam's own route errors and
  // LLM provider errors carry one too, and filing those under the user's
  // server would stop our own failures from paging. Ahead of the message
  // fallbacks, which read a combined connect failure as `fetch failed`. The
  // Streamable attempt's status first: it is the real request.
  const streamableStatus = combinedTransportStatuses(error)?.streamable;
  const upstreamStatus =
    streamableStatus !== undefined && streamableStatus >= 400
      ? streamableStatus
      : mcpTransportHttpStatusOf(error);
  if (
    upstreamStatus !== undefined &&
    upstreamStatus >= 400 &&
    classifyHttpStatus(upstreamStatus) === undefined
  ) {
    return { slug: "server/http_error", rawCode: upstreamStatus };
  }

  // (f) OAuth body shape.
  const oauthSlug = oauthBodySlug(error);
  if (oauthSlug) return { slug: oauthSlug };

  // (g) Message-regex fallback. Includes auth-text patterns + transport.
  // Check hosted egress unresolvable-hostname wording before bare HTTP status
  // digits so hostnames containing `-401` / `-403` / `-429` (e.g.
  // `api-401.invalid`) are not misclassified as HTTP responses.
  if (/\bhostname\s+"[^"]+"\s+could not be resolved\b/i.test(message)) {
    return { slug: "transport/enotfound" };
  }

  const fromMessageHttp = classifyByMessageHttp(message);
  if (fromMessageHttp) return fromMessageHttp;

  // Refresh-failed phrasing.
  if (
    /refresh\s+token/i.test(message) &&
    /(failed|invalid|expired|revoked)/i.test(message)
  ) {
    return { slug: "auth/oauth_refresh_failed" };
  }

  // MCPJam's own consent-prompt wording. The orchestrator now attaches a
  // normalized block directly, so a live consent state never reaches here —
  // this catches the strings already persisted in client state from earlier
  // sessions, and any future caller that still hands over bare prose.
  if (
    /consent\s+is\s+required/i.test(message) ||
    /^\s*reauthenticate\b[\s\S]*\bto\s+continue\b/i.test(message)
  ) {
    return { slug: "auth/consent_required" };
  }
  // Note: "missing bearer" wording is checked earlier (step d.5) so it
  // wins over the generic HTTP status check; no duplicate here.

  const messageBased = messageSlug(message);
  if (messageBased) return { slug: messageBased };

  if (
    /well[-_]?known/i.test(message) &&
    /(unreachable|fail|404)/i.test(message)
  ) {
    return { slug: "oauth/well_known_unreachable" };
  }

  return { slug: "internal/unknown" };
}

/**
 * Slugs whose default `user_config` origin rests on an assumption the wire
 * cannot check: that the credential belongs to the user. When MCPJam holds it
 * — a managed provider key, a hosted OAuth token it stored and refreshes —
 * the same failure is MCPJam's to fix, and silently filing it under the user
 * would hide an outage we are responsible for.
 */
const CREDENTIAL_OWNED_SLUGS: ReadonlySet<string> = new Set([
  "auth/http_401",
  "auth/http_403",
  "auth/missing_bearer",
  "auth/oauth_refresh_failed",
  "auth/authorization_server_unreachable",
  "oauth/invalid_client",
  "oauth/invalid_grant",
  "provider/auth_error",
  "provider/quota",
]);

export type DescribeContext = {
  /**
   * Who owns the credential this request used. Omit when unknown; only
   * `"mcpjam"` changes anything, so callers on hosted paths that refresh
   * their own tokens or bill their own provider keys must pass it.
   */
  credentialOwner?: "user" | "mcpjam";
  /**
   * Which boundary the error came back across. Omit when unknown.
   *
   * Only `"mcpServer"` changes anything, and only for a 429: the status
   * arrives in the same shape from an LLM provider and from the MCP server
   * under test (`StreamableHTTPError` carries it on `.code`), so without this
   * a server throttling us is reported as the user's provider quota — and the
   * advice sends them to the wrong dashboard. Callers that know they are
   * talking to an MCP server should say so.
   */
  surface?: "provider" | "mcpServer";
  /**
   * The parsed `WWW-Authenticate` challenge of the response that failed,
   * when the caller captured one. When absent, the challenge is read from the
   * error itself: the MCP client's HTTP error fetch attaches it to a failed
   * protected operation (`extractAuthChallenge`). This records what the
   * response said without assuming that an absent header makes well-known
   * discovery unavailable.
   */
  challenge?: BearerChallengeSummary;
  /**
   * The outcome of a token refresh the caller attempted before giving up.
   * `authorization_server_unreachable` is the refresh that never got an
   * answer; `token_rejected` is the one the authorization server refused.
   */
  refresh?: {
    outcome: "token_rejected" | "authorization_server_unreachable";
  };
};

/**
 * The HTTP status a connection error carries, wherever it carries it:
 * `statusCode` (MCPAuthError), `status` (WebRouteError), or a numeric `code`
 * in the HTTP range (StreamableHTTPError).
 */
function httpStatusOf(error: unknown): number | undefined {
  const seen = new Set<unknown>();
  let current = error;
  for (
    let depth = 0;
    depth < 5 && current && typeof current === "object" && !seen.has(current);
    depth++
  ) {
    seen.add(current);
    const field = getHttpStatus(current);
    if (field !== undefined) return field;
    const code = getNumericCode(current);
    if (code !== undefined && code >= 100 && code <= 599) return code;
    if ((current as { name?: string }).name === "UnauthorizedError") return 401;
    const unwrapped = unwrapEraNegotiationCause(current);
    current =
      unwrapped !== current
        ? unwrapped
        : (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * The MCP transport errors that raise on an HTTP answer. `SseError` and
 * `StreamableHTTPError` set no `name`, so they are known by class; the SDK's
 * `SdkHttpError` names itself.
 */
const MCP_TRANSPORT_HTTP_ERROR_CLASSES: ReadonlySet<string> = new Set([
  "StreamableHTTPError",
  "SseError",
]);

function isMcpTransportHttpError(node: object): boolean {
  if ((node as { name?: unknown }).name === "SdkHttpError") return true;
  const constructor = (node as { constructor?: unknown }).constructor;
  return (
    typeof constructor === "function" &&
    MCP_TRANSPORT_HTTP_ERROR_CLASSES.has(constructor.name)
  );
}

/**
 * The HTTP status an MCP transport error in the chain carries. Walks `cause`,
 * the era-negotiation wrapper, and the Streamable HTTP attempt a combined
 * connect failure keeps beside its SSE cause (`streamableCause`).
 */
function mcpTransportHttpStatusOf(error: unknown): number | undefined {
  const queue: unknown[] = [error];
  const seen = new Set<unknown>();
  while (queue.length > 0 && seen.size < 8) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    if (isMcpTransportHttpError(current)) {
      const status = getHttpStatus(current) ?? getNumericCode(current);
      if (status !== undefined && status >= 100 && status <= 599) {
        return status;
      }
    }
    const unwrapped = unwrapEraNegotiationCause(current);
    queue.push(
      unwrapped !== current
        ? unwrapped
        : (current as { cause?: unknown }).cause,
      (current as { streamableCause?: unknown }).streamableCause
    );
  }
  return undefined;
}

/**
 * The two HTTP statuses of a combined connect failure: the Streamable HTTP
 * attempt (`streamableCause`) and the SSE fallback (`cause`) beside it. The
 * Streamable attempt is the real request; a modern-only server answers the
 * fallback GET with 405 whatever went wrong first.
 */
function combinedTransportStatuses(
  error: unknown
): { streamable?: number; fallback?: number } | undefined {
  let current = error;
  const seen = new Set<unknown>();
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const streamable = (current as { streamableCause?: unknown })
      .streamableCause;
    if (streamable !== undefined) {
      return {
        streamable: mcpTransportHttpStatusOf(streamable),
        fallback: mcpTransportHttpStatusOf(
          (current as { cause?: unknown }).cause
        ),
      };
    }
    const unwrapped = unwrapEraNegotiationCause(current);
    current =
      unwrapped !== current
        ? unwrapped
        : (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * A slug the CONTEXT settles before the error is even looked at.
 *
 * Runs ahead of `resolveSlug` because the resolver's evidence — class name,
 * status, message — reads the same for "our stored token was rejected" and
 * "the server never told us how to authorize". Only the challenge and the
 * refresh outcome tell those apart, and only the caller has them.
 */
function contextSlug(
  error: unknown,
  context: DescribeContext | undefined
): string | undefined {
  if (context?.refresh?.outcome === "authorization_server_unreachable") {
    return "auth/authorization_server_unreachable";
  }
  if (context?.refresh?.outcome === "token_rejected") {
    return "auth/oauth_refresh_failed";
  }
  const challenge = context?.challenge ?? challengeSummaryFromError(error);
  if (!challenge) return undefined;
  const status = httpStatusOf(error);
  if (status === 401 && challenge.scheme !== "bearer") {
    return "oauth/no_bearer_challenge";
  }
  if (status === 401) return "auth/http_401";
  if (status === 403) {
    if (
      challenge.scheme === "bearer" &&
      challenge.error === "insufficient_scope"
    ) {
      return "auth/insufficient_scope";
    }
    if (challenge.scheme === "bearer" && challenge.error === "invalid_token") {
      return "oauth/non_compliant_challenge";
    }
    if (challenge.scheme === "none" && challenge.bodyKind === "html") {
      return "auth/proxy_rejected";
    }
    return "auth/http_403";
  }
  return undefined;
}

/**
 * The challenge an MCP client error carries, as the storable summary.
 *
 * An `InsufficientScopeError` keeps its fields but not the header, so it is
 * rebuilt from the fields; every other signal keeps its raw header.
 */
function challengeSummaryFromError(
  error: unknown
): BearerChallengeSummary | undefined {
  const signal = extractAuthChallenge(error);
  if (!signal) return undefined;
  if (signal.raw) return summarizeBearerChallenge(signal.raw);
  if (signal.facets.challengeHeader !== "bearer") {
    return summarizeBearerChallenge(undefined);
  }
  return {
    ...summarizeBearerChallenge("Bearer"),
    ...(signal.error ? { error: signal.error } : {}),
    ...(signal.requiredScope
      ? { scopes: signal.requiredScope.split(/\s+/).filter(Boolean) }
      : {}),
  };
}

/**
 * Fold what the challenge said into the one-line for the two generic auth
 * slugs, so "Unauthorized (401)" reads "… (the server reported invalid_token)"
 * when the header said so. Catalog copy is otherwise untouched.
 */
function annotateWithChallenge(
  entry: ErrorCatalogEntry,
  slug: string,
  context: DescribeContext | undefined
): ErrorCatalogEntry {
  if (
    slug === "auth/insufficient_scope" &&
    context?.challenge?.scopes?.length
  ) {
    return {
      ...entry,
      oneLine: truncateOneLine(
        redactString(
          `${entry.oneLine} Required scopes: ${context.challenge.scopes.join(
            " "
          )}.`
        )
      ),
    };
  }
  const error = context?.challenge?.error;
  if (!error) return entry;
  if (slug !== "auth/http_401" && slug !== "auth/http_403") return entry;
  return {
    ...entry,
    oneLine: truncateOneLine(
      redactString(`${entry.oneLine} The server reported \`${error}\`.`)
    ),
  };
}

/**
 * Read an origin off a normalized error, defaulting a missing value to
 * `ambiguous`. Always use this rather than touching `.origin` directly:
 * payloads cross versions (an older server's normalized error has no origin
 * at all), and `ambiguous` is the safe reading — visible, but not paging.
 */
const VALID_ERROR_ORIGINS: ReadonlySet<ErrorOrigin> = new Set([
  "user_server",
  "user_config",
  "mcpjam",
  "ambiguous",
]);

function isErrorOrigin(value: unknown): value is ErrorOrigin {
  return (
    typeof value === "string" && VALID_ERROR_ORIGINS.has(value as ErrorOrigin)
  );
}

export function originOf(
  value: { origin?: unknown } | null | undefined
): ErrorOrigin {
  const origin = value?.origin;
  return isErrorOrigin(origin) ? origin : "ambiguous";
}

function applyOriginContext(
  entry: ErrorCatalogEntry,
  slug: string,
  context: DescribeContext | undefined
): ErrorCatalogEntry {
  if (
    context?.credentialOwner === "mcpjam" &&
    CREDENTIAL_OWNED_SLUGS.has(slug)
  ) {
    return { ...entry, origin: "mcpjam" };
  }
  return entry;
}

/**
 * A 429 that came back from the MCP server is the SERVER's rate limit, not the
 * user's LLM provider quota.
 *
 * `resolveSlug` cannot tell them apart: both arrive as a bare status on
 * `.code` / `.statusCode`, so the status alone maps to `provider/quota`. Only
 * the caller knows which boundary it crossed, so the correction is applied
 * here rather than by widening the classifier — every caller that does not
 * pass a surface keeps exactly the behaviour it had.
 */
function retargetQuotaForSurface(
  slug: string,
  context: DescribeContext | undefined
): string {
  if (slug === "provider/quota" && context?.surface === "mcpServer") {
    return "server/rate_limited";
  }
  return slug;
}

const CREDIT_SLUGS = new Set([
  "provider/mcpjam_limit",
  "provider/mcpjam_limit_daily",
  "provider/mcpjam_limit_monthly",
  "provider/mcpjam_limit_insufficient",
  "provider/mcpjam_platform_budget",
]);

/**
 * The `code` MCPJam's backend puts on a credit refusal, or the `reason` the
 * Inspector's platform-fee refusal carries in `details`.
 */
const MCPJAM_CREDIT_REFUSAL_CODES: ReadonlySet<unknown> = new Set([
  "user_rate_limit",
  "spend_budget_reached",
  "wallet_locked",
  "platform_free_budget_exhausted",
  "PLATFORM_FEE_REQUIRED",
  "ORGANIZATION_SPEND_BUDGET_REACHED",
]);

/**
 * The recovery on a refusal MCPJam itself sent. The credit slugs can also be
 * picked from message wording alone, so a body that quotes MCPJam's copy is
 * not enough: the envelope holding the recovery has to carry one of MCPJam's
 * refusal codes, and an error the caller says came back from an LLM provider
 * or the MCP server under test keeps the catalog's steps.
 */
function mcpjamCreditRecovery(
  error: unknown,
  context: DescribeContext | undefined
): { recovery: CreditRecovery; refusalCode: string } | undefined {
  if (context?.surface !== undefined) return undefined;
  for (const envelope of refusalEnvelopes(error)) {
    const refusalCode = MCPJAM_CREDIT_REFUSAL_CODES.has(envelope.code)
      ? envelope.code
      : MCPJAM_CREDIT_REFUSAL_CODES.has(envelope.reason)
        ? envelope.reason
        : undefined;
    if (typeof refusalCode !== "string") continue;
    const recovery = parseCreditRecovery(envelope.recovery);
    if (recovery) return { recovery, refusalCode };
  }
  return undefined;
}

/**
 * A credit refusal from MCPJam that carries `recovery` gives the step it
 * names, link included, as its only next step: the catalog's other
 * suggestions (BYOK, waiting) gave agents a second choice, and they took it.
 * A spend cap or a locked wallet also keeps its own reason in place of the
 * credit entry's "out of credits" wording.
 */
function applyCreditRecovery(
  entry: ErrorCatalogEntry,
  refusal: { recovery: CreditRecovery; refusalCode: string } | undefined
): ErrorCatalogEntry {
  if (!refusal) return entry;
  const code = refusal.refusalCode.toLowerCase();
  const reason = Object.hasOwn(CREDIT_REFUSAL_COPY, code)
    ? CREDIT_REFUSAL_COPY[code]
    : undefined;
  return {
    ...entry,
    ...reason,
    nextSteps: [formatCreditRecovery(refusal.recovery)],
  };
}

export function describeError(
  error: unknown,
  context?: DescribeContext
): NormalizedError {
  // Crash-safe: every branch is wrapped so the describer never throws.
  try {
    const rawMessage = redactString(getErrorMessage(error));
    const fromContext = contextSlug(error, context);
    const resolved = fromContext ? { slug: fromContext } : resolveSlug(error);
    const surfaceSlug = retargetQuotaForSurface(resolved.slug, context);
    const refusal = mcpjamCreditRecovery(error, context);
    // The fee and spend-budget refusals arrive as a plain 403 or 429, which
    // classify by status as an auth failure or a provider quota. Their
    // refusal code already proves they are MCPJam's credit refusals.
    const slug =
      refusal && !CREDIT_SLUGS.has(surfaceSlug)
        ? "provider/mcpjam_limit"
        : surfaceSlug;
    const rawCode =
      resolved.rawCode ?? (fromContext ? httpStatusOf(error) : undefined);
    const annotated = annotateWithChallenge(
      maybePromoteRawMessage(
        lookupCatalog(slug),
        slug,
        rawMessage,
        rawCode,
        slug === "server/http_error"
          ? combinedTransportStatuses(error)?.fallback
          : undefined
      ),
      slug,
      context?.challenge
        ? context
        : { ...context, challenge: challengeSummaryFromError(error) }
    );
    const entry = applyOriginContext(
      applyCreditRecovery(annotated, refusal),
      slug,
      context
    );
    const cause = captureCause(error);
    return {
      ...entry,
      rawMessage,
      ...(rawCode !== undefined ? { rawCode } : {}),
      ...(cause ? { cause } : {}),
    };
  } catch {
    // Fallback path: classification threw (e.g. a getter on the error
    // object exploded). Still redact — otherwise a leaked bearer token
    // in error.message would bypass the normal redaction guarantee.
    return crashFallback(error, "Unknown");
  }
}

/**
 * Build a `NormalizedError` from an explicit catalog slug, wrapping the
 * raw error for `rawMessage` / `cause` capture. Use this when the caller
 * has context the generic `describeError` resolver does not — e.g. a chat
 * route that knows an HTTP 401 is from an LLM provider, not an MCP server,
 * and wants to attach `provider/auth_error` instead of the resolver's
 * `auth/http_401`.
 *
 * Unknown slugs fall back to `internal/unknown` (never throws).
 */
export function describeAsSlug(
  slug: string,
  error?: unknown,
  context?: DescribeContext
): NormalizedError {
  try {
    const entry = applyOriginContext(lookupCatalog(slug), slug, context);
    const rawMessage =
      error !== undefined ? redactString(getErrorMessage(error)) : "";
    const cause = captureCause(error);
    return {
      ...entry,
      rawMessage,
      ...(cause ? { cause } : {}),
    };
  } catch {
    // See note on the describeError fallback — redaction must still run.
    return crashFallback(error, "");
  }
}

/**
 * Shared crash-safe fallback for the two top-level entry points. Pulled
 * out so a single audit point covers both — the prior open-coded version
 * skipped redaction in the catch path, which leaked bearer tokens when
 * classification threw (e.g. a throwing `code` getter on the error).
 *
 * Defensive: the message coercion + redact are themselves wrapped, so
 * even a pathological `error.message` getter cannot escape.
 */
function crashFallback(
  error: unknown,
  emptyPlaceholder: string
): NormalizedError {
  const fallback = ERROR_CATALOG["internal/unknown"];
  let rawMessage = emptyPlaceholder;
  try {
    const raw =
      error instanceof Error
        ? error.message
        : String(error ?? emptyPlaceholder);
    rawMessage = redactString(raw);
  } catch {
    rawMessage = emptyPlaceholder;
  }
  // Same raw-message promotion as the happy path so the visible one-line
  // shows the actual message instead of the generic placeholder.
  return {
    ...maybePromoteRawMessage(fallback, "internal/unknown", rawMessage),
    rawMessage,
  };
}

/**
 * The backend's refusal when the bucket is not empty but is below the
 * request's worst-case estimate. Checked before the period phrase: the balance
 * is not used up, so "daily credits are used up" would be false.
 */
const MCPJAM_INSUFFICIENT_CREDITS_PATTERN =
  /\bThis request needs about (\d+) MCPJam credits; your organization has (\d+) left[^.]{0,40}\./i;

/**
 * The shortfall sentence, but only when its numbers describe one: an empty
 * balance is exhaustion, and a request that fits was not refused for size.
 * Same check the client applies to the structured fields.
 */
function mcpjamShortfallSentence(message: string): string | undefined {
  const match = MCPJAM_INSUFFICIENT_CREDITS_PATTERN.exec(message);
  if (!match) return undefined;
  const required = Number(match[1]);
  const remaining = Number(match[2]);
  return Number.isSafeInteger(required) &&
    Number.isSafeInteger(remaining) &&
    remaining > 0 &&
    required > remaining
    ? match[0]
    : undefined;
}

export function mcpjamLimitSlugForMessage(
  message: string
):
  | "provider/mcpjam_limit"
  | "provider/mcpjam_limit_daily"
  | "provider/mcpjam_limit_monthly"
  | "provider/mcpjam_limit_insufficient"
  | undefined {
  if (mcpjamShortfallSentence(message)) {
    return "provider/mcpjam_limit_insufficient";
  }
  const limitPeriod =
    /\b(daily|monthly)\s+mcpjam[\w\s-]{0,40}model limit/i.exec(message);
  if (limitPeriod) {
    return limitPeriod[1]!.toLowerCase() === "monthly"
      ? "provider/mcpjam_limit_monthly"
      : "provider/mcpjam_limit_daily";
  }
  if (/mcpjam[\w\s-]{0,40}model limit/i.test(message)) {
    return "provider/mcpjam_limit";
  }
  return undefined;
}
