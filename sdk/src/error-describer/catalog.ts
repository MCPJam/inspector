/**
 * Error catalog: one entry per known error class. The single source of
 * truth for friendly title, one-line explanation, likely causes, next
 * steps, and the docs anchor every renderer deep-links to.
 *
 * Slugs are stable strings. Once published in the docs anchor URL they
 * should not change — adding a new slug is fine; renaming an existing
 * one is a docs-breaking change.
 */

import {
  ORG_POLICY_ERROR_ORIGINS,
  orgPolicyCatalogEntries,
} from "./org-policy-catalog.js";

/**
 * Who has to act — NOT a blame label.
 *
 * MCPJam is a debugger: pointing it at a broken server is the product
 * working, not an incident. This field exists so a failure that belongs to
 * the user's server or the user's configuration can be shown to them clearly
 * while never paging the MCPJam team, and so the failures that ARE ours stop
 * being lost in that noise.
 *
 * - `user_server`  — we reached the user's server (or its authorization
 *                    server) and it failed, refused, or answered wrongly.
 * - `user_config`  — the inputs we were given are wrong or incomplete: URL,
 *                    credentials, transport, capability toggles.
 * - `mcpjam`       — MCPJam's own code or infrastructure.
 * - `ambiguous`    — the evidence does not settle it. Deliberately distinct
 *                    from `mcpjam`: consumers surface these without paging.
 *
 * Some slugs are genuinely undecidable between the two `user_*` values — a
 * refused port is "nothing is running there" or "wrong port", and the wire
 * cannot tell you which. Nothing downstream depends on separating them:
 * capture policy treats both as never-page, and user-facing copy comes from
 * this entry's own `oneLine` / `likelyCauses` / `nextSteps`, which already
 * state the ambiguity in words. Do NOT write user-facing prose off `origin`.
 */
export type ErrorOrigin = "user_server" | "user_config" | "mcpjam" | "ambiguous";

export type ErrorCatalogEntry = {
  slug: string; // e.g. "jsonrpc/connection_closed"
  title: string;
  oneLine: string;
  /**
   * The count carries meaning: several entries say the evidence does not
   * settle which one it was, one entry says we know. The error card labels
   * the section "Likely causes" or "Why this happened" off that, so never pad
   * a known cause out to a list — it makes the product read as unsure of its
   * own state.
   */
  likelyCauses: string[];
  nextSteps: string[];
  /**
   * Path on the docs site (`docs.mcpjam.com`) that this entry deep-links
   * to. Anchor matches a `<h3>` in `/troubleshooting/error-codes`.
   */
  docsAnchor: string;
  severity: "info" | "warning" | "error";
  /**
   * Optional in the type because `ErrorCatalogEntry` is published and an
   * external caller may still construct one; required in practice — a test
   * asserts every catalog slug carries an origin. Read it through
   * `originOf()`, which defaults a missing value to `ambiguous`.
   */
  origin?: ErrorOrigin;
};

const ORG_KEYS_CREDIT_GUIDANCE =
  "Your own API key covers supported model inference. MCPJam features can still require credits; Swarm generation and persona turns always do, unless your organization uses its own keys for all AI features. Then they run on the organization's default AI model and its providers bill the tokens; MCPJam's fixed product fees still use credits.";

/**
 * The plan-generic step on the credit entries. Exported so the describer can
 * replace it with the step a refusal's `recovery` names, which is specific to
 * the plan and the caller's role and carries the link.
 */
export const PLAN_CREDIT_GUIDANCE =
  "On Free, upgrade for a larger monthly allowance and access to top-ups. On eligible paid plans, buy shared credits to continue testing.";

const SPEND_BUDGET_REFUSAL_COPY = {
  title: "Spend limit reached",
  oneLine: "An owner or admin can raise the spend limit.",
  likelyCauses: ["This billing period's spend limit is used up."],
};

/**
 * What a credit refusal that is not a spent allowance says instead of "Out of
 * MCPJam credits", by MCPJam's refusal code, lowercased. A spend cap can stop
 * an organization that still has credits, and a locked wallet is a payment
 * review, so the credit entry's wording would misstate both.
 */
export const CREDIT_REFUSAL_COPY: Readonly<
  Record<string, Pick<ErrorCatalogEntry, "title" | "oneLine" | "likelyCauses">>
> = Object.freeze({
  spend_budget_reached: SPEND_BUDGET_REFUSAL_COPY,
  // The Inspector's platform client carries the same refusal in `details.reason`.
  organization_spend_budget_reached: SPEND_BUDGET_REFUSAL_COPY,
  wallet_locked: {
    title: "Credit spending paused",
    oneLine:
      "MCPJam paused credit spending for this organization while a recent payment is reviewed.",
    likelyCauses: ["A recent payment is under review."],
  },
});

const DOCS_BASE = "/troubleshooting/error-codes";

/**
 * Origin per slug, kept as one table rather than a field threaded through 34
 * call sites: the whole taxonomy is the thing that needs reviewing, and it is
 * only reviewable when it can be read at once.
 *
 * A slug missing from this table fails the catalog test.
 */
const ERROR_ORIGINS: Record<string, ErrorOrigin> = {
  "generation/invalid_output": "ambiguous",
  "swarm/attempt_failed": "ambiguous",
  "swarm/app_view_replaced": "ambiguous",
  "swarm/spend_budget_reached": "user_config",
  "swarm/native_harness_trial_exhausted": "user_config",
  // --- The server answered, and the answer was the problem -----------------
  // This is a server-side error only when the wire evidence identifies the
  // server as the failing boundary. Keep protocol codes that can also be
  // caused by the client or transport out of this bucket.
  "jsonrpc/internal_error": "user_server",
  "jsonrpc/invalid_response_format": "user_server",
  // Parse errors, missing methods, invalid params, and unsupported versions
  // are direction-dependent protocol signals. A client can send malformed
  // JSON, call an unadvertised method, or request a version the server does
  // not support, so the slug alone cannot identify who must act.
  "jsonrpc/parse_error": "ambiguous",
  "jsonrpc/method_not_found": "ambiguous",
  "jsonrpc/invalid_params": "ambiguous",
  "jsonrpc/unsupported_protocol_version": "ambiguous",
  // A provider may reject a server-supplied name, but a host-side namespace
  // collision or sanitization bug is MCPJam's responsibility.
  "provider/invalid_tool_name": "ambiguous",
  // Discovery can fail because of server metadata, a wrong configured issuer,
  // CORS, or the network. The slug does not settle that boundary.
  "oauth/well_known_unreachable": "ambiguous",
  // A peer, proxy, or local transport can all produce this symptom.
  "transport/socket_hang_up": "ambiguous",

  // --- What we were told to connect to, or with, was wrong -----------------
  "transport/econnrefused": "user_config",
  "transport/enotfound": "user_config",
  "auth/http_401": "user_config",
  "auth/http_403": "user_config",
  "auth/missing_bearer": "user_config",
  // The credential is fine as far as the wire shows; the grant is too narrow.
  "auth/insufficient_scope": "user_config",
  // Default only. A refresh failure on a credential MCPJam itself holds is
  // ours — callers pass `credentialOwner: "mcpjam"` to say so.
  "auth/oauth_refresh_failed": "user_config",
  // Nothing has failed on the wire: the user simply has not granted consent
  // yet. Config-side because only the user can complete it.
  "auth/consent_required": "user_config",
  // The user left the sign-in page unfinished or turned the request down.
  "auth/sign_in_timed_out": "user_config",
  "auth/sign_in_cancelled": "user_config",
  "oauth/invalid_client": "user_config",
  "oauth/invalid_grant": "user_config",
  "oauth/redirect_mismatch": "user_config",
  // Same default/override pair: a managed key hitting an auth or quota wall
  // is MCPJam's account problem, a BYO key is the user's.
  "provider/auth_error": "user_config",
  "provider/quota": "user_config",
  // Deliberately NOT credential-owned: MCPJam holds the key, but a spent
  // allowance is an account state the user resolves, never an outage of ours.
  "provider/mcpjam_limit": "user_config",
  "provider/mcpjam_platform_budget": "user_config",
  "account/suspended": "user_config",
  // The guest input cap refused the request before any provider work. Signing
  // in, or sending less, is the fix.
  "account/guest_input_too_large": "user_config",
  // The hosted chat body-limit middleware refused the request before any model
  // call. Shortening the message or trimming history is the fix.
  "chat/request_too_large": "user_config",
  "provider/mcpjam_limit_daily": "user_config",
  "provider/mcpjam_limit_monthly": "user_config",
  "provider/mcpjam_limit_insufficient": "user_config",
  // MCPJam retired the model the request names. Nothing failed: the backend
  // refused before any provider work, and choosing a current model is the fix.
  "provider/model_retired": "user_config",
  // The request needs a provider that keeps no data and doesn't train on it
  // (MCPJam pays for it, or the organization requires it), and none of the
  // model's providers qualifies. Choosing another model is the fix.
  "provider/no_zdr_endpoint": "user_config",
  // The chat does not fit the model's context window. Its size is the user's
  // to change, so it never pages.
  "provider/context_length_exceeded": "user_config",
  // The provider failed and the saved selection forbids a fallback. Whose
  // failure it was is not settled by the refusal itself — MCPJam's Gateway,
  // the upstream model provider, or a transient network fault — so it never
  // pages and never blames the user's key.
  "provider/fallback_prohibited": "ambiguous",
  // The MCP server under test throttled US. That is the server's own
  // behaviour, so it belongs to the server being inspected — not to the
  // user's provider settings, which is what `provider/quota` claims.
  "server/rate_limited": "user_server",
  // The MCP server under test answered with an HTTP error status. Recognized
  // only from an MCP transport error, so the answer is the server's own.
  "server/http_error": "user_server",
  // The server under test presented a certificate Node.js would not accept.
  // Recognized only from the sentence a proxy route writes once it knows the
  // request went to that server, never from the TLS code, which MCPJam's own
  // hops produce too.
  "transport/tls_untrusted": "user_server",
  // "Enable the required client capability in the connection's Client
  // settings" — a toggle the user owns.
  "jsonrpc/missing_required_client_capability": "user_config",
  // Not a failure at all: the server is asking the user to go open a URL.
  "jsonrpc/url_elicitation_required": "user_config",
  // Despite the `sdk/` namespace, this one is a misconfiguration: "you
  // enabled the stateless protocol toggle on a stdio server".
  "sdk/stateless_requires_http": "user_config",
  // Same shape, and the reason this slug exists at all: the failure is a
  // version PIN meeting a server that doesn't offer it, and the pin is a
  // setting the user (or the host profile they picked) owns. Classifying it
  // `ambiguous` would be defensible from the wire alone — but the wire is not
  // all we have here, because MCPJam chose the pin, so the boundary is known.
  "sdk/protocol_version_pin_unsupported": "user_config",

  // The organization AI-key policy's refusals (org-policy-catalog.ts).
  ...ORG_POLICY_ERROR_ORIGINS,

  // --- Ours ----------------------------------------------------------------
  "sdk/not_yet_supported_in_stateless": "mcpjam",
  "sdk/paginated_tool_header_discovery_unsupported": "mcpjam",
  // The hosted AI gateway refused the provider because MCPJam's own gateway
  // team has not enabled it. No user input can change that; the fix is ours.
  "provider/not_allowlisted": "mcpjam",

  // A missing challenge alone does not establish who must act.
  "oauth/no_bearer_challenge": "ambiguous",
  "oauth/non_compliant_challenge": "user_server",

  // --- Not settled by the evidence ----------------------------------------
  // A refresh that could not reach the authorization server: the AS may be
  // down, or the credential owner's egress may be. Callers that refresh a
  // credential MCPJam holds pass `credentialOwner: "mcpjam"` and it becomes
  // ours; a BYO refresh stays ambiguous.
  "auth/authorization_server_unreachable": "ambiguous",
  // HTML is evidence of the response format, not of which hop authored it.
  "auth/proxy_rejected": "ambiguous",
  // Either peer can drop a connection or run out of time.
  "jsonrpc/connection_closed": "ambiguous",
  "jsonrpc/request_timeout": "ambiguous",
  "transport/etimedout": "ambiguous",
  "transport/econnreset": "ambiguous",
  "transport/eai_again": "ambiguous",
  "transport/fetch_failed": "ambiguous",
  "transport/undici": "ambiguous",
  // -32600 and a protocol-version header mismatch are envelope-level: MCPJam
  // builds that envelope, so a systematic serialization bug of ours would
  // land here. Marking them `user_server` would make exactly the class of
  // MCPJam bug that affects every user the one class we never see.
  "jsonrpc/invalid_request": "ambiguous",
  "jsonrpc/header_mismatch": "ambiguous",
  // Unclassifiable. NOT `mcpjam`: this is where every unrecognized failure
  // from an arbitrary user server lands, and paging on it would rebuild the
  // noise problem this field exists to remove. Callers that know the failure
  // happened on an internal boundary escalate it themselves.
  "internal/unknown": "ambiguous",
  "provider/empty_response": "ambiguous",
};

function entry(
  slug: string,
  title: string,
  oneLine: string,
  likelyCauses: string[],
  nextSteps: string[],
  anchor: string,
  severity: ErrorCatalogEntry["severity"] = "error",
): ErrorCatalogEntry {
  return {
    slug,
    title,
    oneLine,
    likelyCauses,
    nextSteps,
    docsAnchor: `${DOCS_BASE}#${anchor}`,
    severity,
    ...(ERROR_ORIGINS[slug] ? { origin: ERROR_ORIGINS[slug] } : {}),
  };
}

export const ERROR_CATALOG: Record<string, ErrorCatalogEntry> = {
  // --- JSON-RPC (spec) ---
  "jsonrpc/parse_error": entry(
    "jsonrpc/parse_error",
    "Parse error (-32700)",
    "The MCP wire contained JSON the inspector could not parse as JSON-RPC.",
    [
      "The server emitted invalid JSON on the response channel.",
      "A proxy or middleware mangled the response body.",
      "Server emitted log output on stdout instead of stderr (STDIO transport).",
      "The inspector sent malformed JSON and the server returned a parse error.",
    ],
    [
      "Check the server's stdout/stderr for unintended log output.",
      "Use the inspector's Traffic Log to inspect the raw response.",
    ],
    "parse-error",
  ),
  "jsonrpc/invalid_request": entry(
    "jsonrpc/invalid_request",
    "Invalid request (-32600)",
    "The server rejected the payload as not a well-formed JSON-RPC request.",
    [
      "Client sent a request shape the server's MCP runtime does not accept.",
      "Outdated server SDK that disagrees with the protocol version advertised.",
    ],
    [
      "Verify the negotiated MCP protocol version.",
      "Update the server's MCP SDK.",
    ],
    "invalid-request",
  ),
  "jsonrpc/method_not_found": entry(
    "jsonrpc/method_not_found",
    "Method not found (-32601)",
    "The server does not implement the JSON-RPC method that was called.",
    [
      "The server hasn't implemented the requested MCP method.",
      "Client and server are on incompatible MCP protocol versions.",
      "The capability you expected was not advertised in `initialize`.",
    ],
    [
      "Check the server's advertised capabilities in the connection info.",
      "Confirm the protocol version negotiated at `initialize`.",
    ],
    "method-not-found",
  ),
  "jsonrpc/invalid_params": entry(
    "jsonrpc/invalid_params",
    "Invalid params (-32602)",
    "The server rejected the request parameters.",
    [
      "Required field is missing from the call.",
      "Field type does not match the tool's input schema.",
      "Server-side validator is stricter than the published schema.",
    ],
    [
      "Re-check the tool's input schema in the Tools tab.",
      "Compare your call payload against the schema in the inspector.",
    ],
    "invalid-params",
  ),
  "jsonrpc/internal_error": entry(
    "jsonrpc/internal_error",
    "Internal error (-32603)",
    "The server hit an unexpected error while handling the request.",
    [
      "Unhandled exception inside the server's tool/resource/prompt handler.",
      "Downstream dependency (database, API) failed during the call.",
    ],
    [
      "Check the server's logs around the time of the error.",
      "Retry the request once the server is healthy.",
    ],
    "internal-error",
  ),
  "jsonrpc/invalid_response_format": entry(
    "jsonrpc/invalid_response_format",
    "Invalid response format (-32603)",
    "The server replied, but the result was not a valid MCP tool, resource, or prompt payload.",
    [
      "The handler returned a string or custom object instead of the MCP result shape (usually `{ content: [...] }`).",
    ],
    [
      "Inspect the result in the Traffic Log and compare it to the MCP result shape.",
      "Return `{ content: [{ type: \"text\", text: \"...\" }] }` from the handler, or the matching resource/prompt result.",
    ],
    "invalid-response-format",
  ),
  "jsonrpc/connection_closed": entry(
    "jsonrpc/connection_closed",
    "Connection closed (-32000)",
    "The underlying transport closed before the response could be delivered.",
    [
      "STDIO server process exited or crashed mid-request.",
      "HTTP server dropped the streaming connection.",
      "Network blip between the inspector and the server.",
    ],
    [
      "Restart the server and reconnect.",
      "Check the server logs for a crash or exit message.",
    ],
    "connection-closed",
  ),
  "jsonrpc/request_timeout": entry(
    "jsonrpc/request_timeout",
    "Request timed out (-32001)",
    "The server did not respond within the configured request timeout.",
    [
      "Server is overloaded or stuck on the operation.",
      "Long-running tool call exceeds the inspector's per-request timeout.",
      "Network latency between client and server.",
    ],
    [
      "Increase the per-server request timeout in the Servers tab.",
      "Use MCP `tasks/*` for operations that legitimately run long.",
    ],
    "request-timeout",
  ),
  "jsonrpc/header_mismatch": entry(
    "jsonrpc/header_mismatch",
    "Protocol header mismatch (-32020)",
    "The server returned an `MCP-Protocol-Version` header that does not match what the client negotiated.",
    [
      "Server is enforcing a different protocol version than the one negotiated at `initialize`.",
      "A proxy stripped or rewrote the `MCP-Protocol-Version` header.",
    ],
    [
      "Verify the server's protocol-version pinning in the connection settings.",
      "If you set an explicit protocol version per server, ensure it matches what the server advertises.",
    ],
    "header-mismatch",
  ),
  "jsonrpc/unsupported_protocol_version": entry(
    "jsonrpc/unsupported_protocol_version",
    "Unsupported protocol version (-32022)",
    "The server does not support any protocol version this inspector offered.",
    [
      "Server pinned to a newer MCP draft your inspector build does not understand.",
      "Server pinned to a legacy version this build dropped support for.",
    ],
    [
      "Update the inspector to a newer build.",
      "Check the supported versions list in the server's `server/discover` result (modern) or `initialize` response (legacy).",
    ],
    "unsupported-protocol-version",
  ),
  "jsonrpc/missing_required_client_capability": entry(
    "jsonrpc/missing_required_client_capability",
    "Missing required client capability (-32021)",
    "The server refused the request because the client did not advertise a capability the operation requires.",
    [
      "A server-initiated input request (elicitation, sampling) needs a client capability MCPJam did not declare.",
      "The connection advertised a capability set the server considers insufficient for this operation.",
    ],
    [
      "Enable the required client capability in the connection's Client settings.",
      "Check the server's documentation for which client capabilities it requires.",
    ],
    "missing-required-client-capability",
  ),
  "jsonrpc/url_elicitation_required": entry(
    "jsonrpc/url_elicitation_required",
    "URL elicitation required (-32042)",
    "The server needs the user to visit an external URL to complete the operation.",
    [
      "Server requested a URL elicitation (OAuth, payment, confirmation).",
      "Operation cannot proceed until the user opens the URL in a browser.",
    ],
    [
      "Open the elicited URL and complete the flow.",
      "Re-issue the request after the external step completes.",
    ],
    "url-elicitation-required",
    "warning",
  ),

  // --- Transport (Node errno + fetch) ---
  "transport/econnrefused": entry(
    "transport/econnrefused",
    "Connection refused",
    "Nothing is listening on the host and port the server URL points at.",
    [
      "Server isn't running.",
      "Port number is wrong in the server URL.",
      "Server is bound to a different interface (e.g. only `127.0.0.1` but you're connecting via the LAN IP).",
    ],
    [
      "Start the server.",
      "Double-check the URL's host and port.",
      "For Docker/containers, confirm the port is published to your host.",
    ],
    "econnrefused",
  ),
  "transport/econnreset": entry(
    "transport/econnreset",
    "Connection reset",
    "The remote side closed the TCP connection abruptly.",
    [
      "Server process crashed mid-request.",
      "Intermediate proxy or load balancer dropped the connection.",
      "Server hit an OS-level resource limit.",
    ],
    [
      "Inspect the server logs for a crash.",
      "Retry the request.",
    ],
    "econnreset",
  ),
  "transport/etimedout": entry(
    "transport/etimedout",
    "Connection timed out",
    "The OS-level TCP connection attempt did not complete in time.",
    [
      "Wrong host/port in the server URL.",
      "Firewall is silently dropping packets.",
      "Your network allows outbound traffic only through a proxy.",
      "Server is overloaded and never accepted the connection.",
    ],
    [
      "Verify the URL is reachable from your machine (e.g. `curl`).",
      "Check firewall / VPN rules.",
      "From the MCPJam CLI behind a corporate proxy, set `HTTPS_PROXY` to it, and list hosts that must connect directly in `NO_PROXY`.",
    ],
    "etimedout",
  ),
  "transport/enotfound": entry(
    "transport/enotfound",
    "Host not found",
    "DNS lookup failed for the server's hostname.",
    [
      "Hostname is misspelled in the URL.",
      "DNS resolver is misconfigured.",
      "You're offline.",
    ],
    [
      "Confirm the hostname in the URL is correct.",
      "Try resolving the host with `nslookup` or `dig`.",
    ],
    "enotfound",
  ),
  "transport/eai_again": entry(
    "transport/eai_again",
    "Temporary DNS failure",
    "DNS resolution failed with a transient error.",
    [
      "Local DNS resolver is overloaded or restarting.",
      "Upstream DNS server is briefly unavailable.",
    ],
    [
      "Wait a few seconds and retry.",
      "Switch to a different DNS resolver if this persists.",
    ],
    "eai-again",
    "warning",
  ),
  "transport/undici": entry(
    "transport/undici",
    "HTTP transport error",
    "The underlying HTTP client (undici / fetch) reported a low-level transport failure.",
    [
      "Server closed the connection mid-response.",
      "TLS handshake failed.",
      "Socket-level error during streaming.",
    ],
    [
      "Inspect the Traffic Log for the failed request.",
      "Verify the server's TLS certificate is valid.",
    ],
    "undici-transport-error",
  ),
  "transport/fetch_failed": entry(
    "transport/fetch_failed",
    "Fetch failed",
    "The HTTP request never produced a response.",
    [
      "Server is unreachable (offline, wrong URL, blocked by firewall).",
      "TLS handshake failed (self-signed cert, expired cert).",
      "Mixed-content block (HTTPS page calling HTTP endpoint in browser).",
    ],
    [
      "Open the URL in a browser to confirm it loads.",
      "If self-signed, install the certificate or switch to a trusted one.",
    ],
    "fetch-failed",
  ),
  "transport/socket_hang_up": entry(
    "transport/socket_hang_up",
    "Socket hang up",
    "The server closed the connection without sending a response.",
    [
      "Server crashed or restarted during the request.",
      "Reverse proxy timed the request out.",
    ],
    [
      "Retry the request.",
      "Check server-side logs for the crash.",
    ],
    "socket-hang-up",
  ),
  "transport/tls_untrusted": entry(
    "transport/tls_untrusted",
    "TLS certificate not trusted",
    "The server presented a TLS certificate that Node.js could not verify, so no request reached it.",
    [
      "The certificate comes from a private or corporate CA that Node.js does not trust.",
      "The server does not send its intermediate certificates.",
      "The certificate is self-signed, expired, or issued for a different hostname.",
      "A TLS-inspecting proxy or antivirus replaces the server's certificate.",
    ],
    [
      "Fix the certificate on the server: renew it, send the full chain, and match the hostname.",
      "If the error suggests `--use-system-ca`, start the inspector with `NODE_OPTIONS=--use-system-ca` so Node.js trusts your system's CAs.",
      "Or point Node.js at the CA file with `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`.",
    ],
    "tls-certificate-not-trusted"
  ),

  // --- Auth ---
  "auth/http_401": entry(
    "auth/http_401",
    "Unauthorized (401)",
    "The server requires authentication that wasn't provided or is no longer valid.",
    [
      "Missing or expired bearer token.",
      "OAuth access token expired and refresh failed.",
      "Server changed its required authentication scheme.",
    ],
    [
      "Re-authenticate using the Reconnect button on the server card.",
      "If using OAuth, run through the OAuth flow again from Servers.",
      "From the CLI, sign in with `mcpjam oauth login --url <server-url> --credentials-out <file>`, then retry with `--credentials-file <file>`.",
    ],
    "unauthorized-401",
  ),
  "auth/http_403": entry(
    "auth/http_403",
    "Forbidden (403)",
    "You authenticated successfully but lack permission for the operation.",
    [
      "OAuth scopes granted don't cover the requested operation.",
      "Server-side ACL blocks this account.",
    ],
    [
      "Re-run OAuth and request the additional scopes if the server allows.",
      "Ask the server admin to grant the necessary permissions.",
    ],
    "forbidden-403",
  ),
  "auth/oauth_refresh_failed": entry(
    "auth/oauth_refresh_failed",
    "OAuth token refresh failed",
    "An expired OAuth access token could not be refreshed.",
    [
      "Refresh token was revoked.",
      "Refresh token expired.",
      "Server returned `invalid_grant` to the refresh attempt.",
    ],
    [
      "Click Reconnect on the server card to run a fresh OAuth flow.",
    ],
    "oauth-refresh-failed",
  ),
  /**
   * Not a failure. The server is reachable and nothing was rejected — the
   * user has simply not authorized MCPJam yet, or a reconnect ran on a path
   * that deliberately refuses to open the consent window unprompted.
   *
   * `warning`, not `error`: rendering an expected, one-click state in the
   * same red as a dead transport is what made this surface read as broken.
   */
  "auth/consent_required": entry(
    "auth/consent_required",
    "Sign-in required",
    "This server needs your permission before it can connect.",
    [
      "Reconnect ran without opening the sign-in prompt, so no OAuth token exists for this server yet.",
    ],
    ["Click Reconnect and approve the request in the window that opens."],
    "consent-required",
    "warning",
  ),
  // Both are set by the inspector's own sign-in flow, which names the slug
  // with `describeAsSlug`; no wire error maps to them.
  "auth/sign_in_timed_out": entry(
    "auth/sign_in_timed_out",
    "Sign-in timed out",
    "Sign-in was not finished in time, so MCPJam stopped waiting.",
    ["The sign-in page was left open or closed before the request was approved."],
    ["Click Reconnect to try again, then finish signing in."],
    "consent-required",
    "warning",
  ),
  "auth/sign_in_cancelled": entry(
    "auth/sign_in_cancelled",
    "Sign-in cancelled",
    "Sign-in was cancelled before this server was approved.",
    ["You left the sign-in page or denied the request."],
    ["Click Reconnect and approve the request in the window that opens."],
    "consent-required",
    "warning",
  ),

  "auth/missing_bearer": entry(
    "auth/missing_bearer",
    "Missing bearer token",
    "The API call did not include the required `Authorization: Bearer ...` header.",
    [
      "Inspector session expired.",
      "Sign-in token failed to attach to the request.",
    ],
    [
      "Refresh the page and sign in again.",
    ],
    "missing-bearer",
  ),

  "auth/insufficient_scope": entry(
    "auth/insufficient_scope",
    "Insufficient scope (403)",
    "The server reported insufficient_scope: the grant does not cover this operation.",
    [
      "The authorization did not request the scopes the server now requires.",
      "The server added a scope requirement after the grant was issued.",
    ],
    [
      "Re-authorize and grant the scopes the server names in its challenge.",
    ],
    "insufficient-scope",
  ),
  "auth/authorization_server_unreachable": entry(
    "auth/authorization_server_unreachable",
    "Authorization server unreachable",
    "The stored token could not be refreshed because the authorization server was unreachable or did not return a usable response.",
    [
      "The authorization server is down or slow.",
      "The refresh request could not leave the network it was made from.",
    ],
    [
      "Retry in a minute; if it persists, check the authorization server's status.",
      "Reconnect the server to obtain a fresh token once the authorization server is reachable.",
    ],
    "authorization-server-unreachable",
    "warning",
  ),
  "auth/proxy_rejected": entry(
    "auth/proxy_rejected",
    "HTML access rejection (403)",
    "The response was HTTP 403 with an HTML content type and no authentication challenge; a proxy or firewall may be involved.",
    [
      "An IP allowlist or WAF blocks the address the request came from.",
      "A corporate proxy or SSO portal intercepted the request.",
    ],
    [
      "Allow MCPJam's egress addresses (docs.mcpjam.com/hosted/network), or the address you connect from, on the server's firewall.",
      "Open the server URL in a browser from the same network to see what answers.",
    ],
    "proxy-rejected",
  ),

  // --- OAuth ---
  "oauth/no_bearer_challenge": entry(
    "oauth/no_bearer_challenge",
    "401 without a Bearer challenge",
    "The response was HTTP 401 without a Bearer challenge. This response did not explain how to authorize.",
    [
      "The server or an intermediary omitted a Bearer challenge.",
      "The server expects a static API key and does not implement OAuth.",
    ],
    [
      "Check OAuth discovery, including the well-known metadata fallback supported by newer MCP versions.",
      "If the server expects an API key, configure it as a header on the server instead of OAuth.",
    ],
    "no-bearer-challenge",
  ),
  "oauth/non_compliant_challenge": entry(
    "oauth/non_compliant_challenge",
    "Bearer challenge on the wrong status",
    "The response reported invalid_token with HTTP 403; MCP requires HTTP 401 for an invalid or expired token.",
    [
      "The server maps every authorization failure to 403.",
      "A gateway rewrites the server's 401 to 403.",
    ],
    [
      "Re-authorize the server to replace the rejected token.",
      "Report the status mismatch to the server author; invalid-token recovery expects HTTP 401.",
    ],
    "non-compliant-challenge",
    "warning",
  ),
  "oauth/invalid_grant": entry(
    "oauth/invalid_grant",
    "OAuth: invalid grant",
    "The OAuth server rejected the authorization code or refresh token.",
    [
      "Authorization code was already redeemed.",
      "Refresh token was revoked.",
      "Authorization code expired (typical lifetime ~60s).",
    ],
    [
      "Start the OAuth flow again from the server card.",
    ],
    "oauth-invalid-grant",
  ),
  "oauth/invalid_client": entry(
    "oauth/invalid_client",
    "OAuth: invalid client",
    "The OAuth server does not recognize the client credentials.",
    [
      "Client was deleted on the authorization server.",
      "Dynamic registration cache is stale.",
      "`client_id` was rotated server-side.",
    ],
    [
      "Re-register the client (Reconnect from the server card triggers DCR if supported).",
    ],
    "oauth-invalid-client",
  ),
  "oauth/redirect_mismatch": entry(
    "oauth/redirect_mismatch",
    "OAuth: redirect URI mismatch",
    "The redirect URI in the request does not match the one registered with the OAuth server.",
    [
      "Authorization server requires the inspector's callback URL to be registered explicitly.",
      "Server's allow-list is wrong.",
    ],
    [
      "Add the inspector's callback URL to the OAuth server's allowed redirects.",
      "Verify the inspector's base URL hasn't changed.",
    ],
    "oauth-redirect-mismatch",
  ),
  "oauth/well_known_unreachable": entry(
    "oauth/well_known_unreachable",
    "OAuth metadata unreachable",
    "The OAuth `.well-known` discovery endpoint could not be fetched.",
    [
      "Authorization server is down.",
      "Wrong issuer URL.",
      "CORS blocks the discovery request from the browser.",
    ],
    [
      "Confirm the issuer URL in the server config.",
      "Open the `.well-known/openid-configuration` (or `oauth-authorization-server`) URL in a browser.",
    ],
    "oauth-well-known-unreachable",
  ),

  // --- Inspector sentinels (SDK-specific) ---
  "sdk/not_yet_supported_in_stateless": entry(
    "sdk/not_yet_supported_in_stateless",
    "Operation not supported on stateless transport",
    "The inspector's stateless HTTP transport does not yet implement this MCP operation.",
    [
      "Operation requires a server-initiated channel (subscriptions, MRTR) the stateless preview transport hasn't wired up yet.",
    ],
    [
      "Switch the server to the legacy stateful transport in its protocol-mode toggle.",
    ],
    "not-yet-supported-in-stateless",
    "warning",
  ),
  "sdk/stateless_requires_http": entry(
    "sdk/stateless_requires_http",
    "Stateless transport requires HTTP",
    "Stateless mode can only be used with an HTTP-transport server, not STDIO.",
    [
      "You enabled the stateless protocol toggle on a stdio server.",
    ],
    [
      "Disable the stateless toggle for stdio servers.",
    ],
    "stateless-requires-http",
  ),
  "sdk/protocol_version_pin_unsupported": entry(
    "sdk/protocol_version_pin_unsupported",
    "Server doesn't support the pinned protocol version",
    "This connection is pinned to one MCP protocol version, and the server does not offer it.",
    [
      "The client profile you're emulating pins a protocol version this server hasn't adopted — a host set to the latest revision against a server that still speaks a 2025 one.",
      "A per-server protocol override left pinned to a version the server dropped or never shipped.",
    ],
    [
      "Set the protocol version to Automatic to negotiate whatever the server does support.",
      "Or pick the version the server advertises — `server/discover` (modern) or the `initialize` response (legacy) lists them.",
    ],
    "protocol-version-pin-unsupported",
  ),
  "sdk/paginated_tool_header_discovery_unsupported": entry(
    "sdk/paginated_tool_header_discovery_unsupported",
    "Paginated tool discovery not supported with header overrides",
    "Paginated tools discovery cannot run alongside per-request header overrides on this transport.",
    [
      "Conflicting combination of progressive tool discovery + per-server header overrides.",
    ],
    [
      "Disable progressive tool discovery for this server, or move headers into the server config.",
    ],
    "paginated-tool-and-header-discovery-unsupported",
    "warning",
  ),

  // --- Provider / sampling ---
  "provider/invalid_tool_name": entry(
    "provider/invalid_tool_name",
    "Provider rejected the tool name",
    "An LLM provider rejected a tool name (Anthropic's strict tool-name validator is the most common source).",
    [
      "Tool name contains characters or length the provider does not allow.",
      "Two attached servers expose tools whose namespaced names collide after sanitization.",
    ],
    [
      "Rename the offending tool on the server.",
      "Detach one of the colliding servers from the chat surface.",
    ],
    "provider-invalid-tool-name",
  ),
  "provider/auth_error": entry(
    "provider/auth_error",
    "Provider authentication error",
    "Your LLM provider rejected the API key for this request.",
    [
      "Key is missing.",
      "Key is invalid or revoked.",
      "Key is for a different environment (project, region).",
    ],
    [
      "Add or update your API key under Settings → LLM Providers.",
      "Verify the key in the provider's dashboard.",
    ],
    "provider-auth-error",
  ),
  // The backend's `provider_not_allowlisted` code: the hosted gateway's
  // provider allowlist, not a key, refused the request. Deliberately carries
  // no API-key remedy — the user's keys were never involved, and retrying
  // sends the same request into the same refusal.
  "provider/not_allowlisted": entry(
    "provider/not_allowlisted",
    "Model provider not enabled on MCPJam",
    "This model's provider is not enabled on MCPJam's hosted AI gateway, so MCPJam can't run it. Retrying or changing your API key won't help.",
    [
      "MCPJam's hosted gateway does not have this model's provider on its provider allowlist.",
    ],
    [
      "Choose a model from a different provider.",
      "Add your own key for this provider under Settings → LLM Providers (BYOK) to run the model on your key instead of MCPJam's gateway.",
    ],
    "provider-not-allowlisted",
    "warning",
  ),
  // The backend's `model_retired` code. Retrying meets the same refusal, so
  // the only remedy is a newer model.
  "provider/model_retired": entry(
    "provider/model_retired",
    "Model retired",
    "This model has been retired and is no longer available on MCPJam. Choose a newer model.",
    [
      "The model saved on this chat, eval or suite has been retired from MCPJam.",
    ],
    ["Choose a newer model, then run again."],
    "model-retired",
    "warning",
  ),
  // The backend's `policy_no_zdr_endpoint` code. The rule is MCPJam's for
  // requests it pays for, the organization's otherwise, and the code does not
  // say which, so the copy lists both.
  "provider/no_zdr_endpoint": entry(
    "provider/no_zdr_endpoint",
    "This model has no provider with zero data retention. Choose a different model.",
    "None of this model's providers offers zero data retention and no training on your prompts, which this request requires. Choose a model from another provider.",
    [
      "This model isn't available as a hosted model. Choose a model from another provider, or use your own key in Playground chat.",
      "Your organization's model data policy requires zero data retention or no training, so this model can't be used. Choose a model that meets the policy.",
    ],
    [
      "Choose a model from another provider in the model picker, then run again.",
      "On an eval or suite, change its saved model, then run again.",
      "In Playground chat, add your own key for a provider other than OpenRouter under Settings → LLM Providers.",
      "Ask an organization admin which models your organization's data policy allows.",
    ],
    "this-model-has-no-provider-with-zero-data-retention",
    "warning",
  ),
  // The backend's `context_length_exceeded` code, and the same refusal read
  // from a provider's sentence (direct engine, eval and swarm cards).
  "provider/context_length_exceeded": entry(
    "provider/context_length_exceeded",
    "Chat too long for this model",
    "This chat is longer than the model's context window.",
    [
      "The messages, tool results and tool definitions in this chat add up to more than the model accepts.",
    ],
    [
      "Reset the chat and ask again.",
      "Have the tool return less, or a link instead of file contents.",
      "Choose a model with a larger context window.",
    ],
    "provider-errors",
    "warning"
  ),
  // The backend refuses on one of two allowances and says which in its own
  // copy, so these are two slugs rather than one that lists both and makes the
  // reader pick. The unlabelled slug below stays as the net for copy that
  // names no period.
  "provider/mcpjam_limit_daily": entry(
    "provider/mcpjam_limit_daily",
    "Out of MCPJam credits",
    "Your organization's daily MCPJam credits are used up. They reset tomorrow.",
    [
      "Chat, evals and swarm generation all draw on one daily bucket, shared across the organization.",
    ],
    [
      PLAN_CREDIT_GUIDANCE,
      "Wait for the daily allowance to reset.",
      ORG_KEYS_CREDIT_GUIDANCE,
    ],
    "out-of-mcpjam-credits",
    "warning",
  ),
  "provider/mcpjam_limit_monthly": entry(
    "provider/mcpjam_limit_monthly",
    "Out of MCPJam credits",
    "Your organization's available MCPJam credits are used up for this billing period.",
    [
      "Paid plans include a monthly credit allowance shared across the organization. It renews with the billing period.",
    ],
    [
      PLAN_CREDIT_GUIDANCE,
      "Wait for the billing period to renew.",
      ORG_KEYS_CREDIT_GUIDANCE,
    ],
    "out-of-mcpjam-credits",
    "warning",
  ),
  "provider/mcpjam_limit_insufficient": entry(
    "provider/mcpjam_limit_insufficient",
    "Not enough MCPJam credits",
    "Your organization has MCPJam credits left, but not enough for this request.",
    [
      "MCPJam reserves a request's worst-case cost before it runs, so an expensive model or a long conversation can need more than the remaining balance.",
    ],
    [
      "Try a cheaper model or a shorter conversation.",
      PLAN_CREDIT_GUIDANCE,
      ORG_KEYS_CREDIT_GUIDANCE,
    ],
    "out-of-mcpjam-credits",
    "warning",
  ),
  "provider/fallback_prohibited": entry(
    "provider/fallback_prohibited",
    "Provider failed, fallback not permitted",
    "The model's provider failed and this model selection does not allow a fallback provider, so the request stopped rather than running somewhere other than where it was asked to.",
    [
      "The provider serving this model returned an error or was unreachable, and the selection's fallback policy is \"none\" — the default for evals, swarms and judges, so a result never silently comes from a different provider.",
    ],
    [
      "Retry — the provider's failure may be temporary.",
      "Pick a different model, or a model on a connection you control.",
    ],
    "provider-failed-fallback-not-permitted",
    "warning",
  ),
  "provider/mcpjam_platform_budget": entry(
    "provider/mcpjam_platform_budget", "MCPJam shared free allowance unavailable",
    "The shared free allowance is exhausted or temporarily paused.",
    ["This limit applies across free usage, not just your account."],
    ["Wait until the supplied reset time, if present.", "Use purchased credits or your own provider key for chat."],
    "mcpjam-platform-budget", "warning",
  ),
  "account/suspended": entry(
    "account/suspended", "Account suspended",
    "This account has been suspended by MCPJam.", ["Support has suspended this account."],
    ["Contact founders@mcpjam.com for support."], "account-suspended", "warning",
  ),
  // The backend's `guest_input_too_large` code (HTTP 413). Retrying sends the
  // same request, so each next step makes it smaller or lifts the cap.
  "account/guest_input_too_large": entry(
    "account/guest_input_too_large",
    "Request too large for a guest",
    "This request is larger than MCPJam allows for guests. Sign in to remove the limit, or send less.",
    [
      "Connected servers add their tool definitions to every request, and those count toward the guest limit.",
      "A tool returned a large result, and it is sent back to the model with the next request.",
      "The conversation has grown past the guest limit.",
    ],
    [
      "Sign in to remove the guest limit.",
      "Have the tool return less, or disconnect servers this request doesn't need.",
      "In chat, start a new chat or shorten the conversation.",
    ],
    "request-too-large-for-a-guest",
    "warning",
  ),
  "chat/request_too_large": entry(
    "chat/request_too_large",
    "Couldn't send because the request is too large",
    "This chat and its tool results exceed the 5 MB chat size limit.",
    [
      "The latest message, attachments or earlier tool results pushed the request past the 5 MB chat size limit.",
    ],
    [
      "Shorten your latest message or remove large attachments, then send again.",
      "Edit an earlier message before a large tool result, or start a new chat.",
    ],
    "provider-errors",
    "warning",
  ),
  "provider/mcpjam_limit": entry(
    "provider/mcpjam_limit",
    "Out of MCPJam credits",
    "Your organization is out of MCPJam credits, so this request could not continue.",
    [
      "Chat, evals and swarm generation all draw on the same MCPJam allowance.",
    ],
    [
      PLAN_CREDIT_GUIDANCE,
      "Wait for the allowance to reset.",
      ORG_KEYS_CREDIT_GUIDANCE,
    ],
    "out-of-mcpjam-credits",
    "warning",
  ),
  "provider/quota": entry(
    "provider/quota",
    "Provider quota / rate limit",
    "Your LLM provider rejected the request because you hit a rate limit or quota.",
    [
      "Daily/monthly quota exhausted.",
      "Per-minute rate limit exceeded.",
      "Free tier limits hit.",
    ],
    [
      "Wait for the limit window to reset.",
      "Upgrade your provider plan.",
      "Switch to a different provider in Settings.",
    ],
    "provider-quota",
    "warning",
  ),
  "server/rate_limited": entry(
    "server/rate_limited",
    "MCP server rate limit",
    "The MCP server rejected the request with HTTP 429 (too many requests).",
    [
      "The server enforces its own per-client rate limit.",
      "An upstream API the server calls is throttling it.",
      "A burst of tool calls exceeded what the server allows.",
    ],
    [
      "Wait for the server's limit window to reset, then retry.",
      "Reduce concurrency or the number of tool calls in the run.",
      "Check the server's own rate-limit documentation or logs.",
    ],
    "server-rate-limited",
    "warning",
  ),
  "server/http_error": entry(
    "server/http_error",
    "MCP server returned an HTTP error",
    "The MCP server answered the request with an HTTP error status.",
    [
      "404: the URL points at the wrong endpoint path (for example, a missing `/mcp`).",
      "405: the endpoint does not accept MCP requests (POST).",
      "5xx: the server hit an error of its own while handling the request.",
    ],
    [
      "Check the server URL, including the MCP endpoint path.",
      "Check the server's logs for the failed request.",
    ],
    "server-http-error",
  ),

  "provider/empty_response": entry(
    "provider/empty_response",
    "Model returned no response",
    "The model returned no response, so the turn could not complete.",
    ["The model request ended without usable content."],
    ["Rerun the affected cases. If this recurs, report it with the run details."],
    "model-empty-response",
  ),

  // --- Organization AI-key policy (org-policy-catalog.ts) ---
  ...orgPolicyCatalogEntries(entry),

  "generation/invalid_output": entry(
    "generation/invalid_output", "Generation failed",
    "Generation failed. Please try again.",
    ["The generation response did not match the required format."],
    ["Try generation again. If it keeps failing, contact support with the request ID."],
    "generation-failed",
  ),

  "swarm/attempt_failed": entry(
    "swarm/attempt_failed",
    "Couldn't complete the session",
    "Try running the session again.",
    ["Unexpected session stop"],
    ["If the session keeps failing, share the error details with support."],
    "unknown-error",
  ),

  "swarm/app_view_replaced": entry(
    "swarm/app_view_replaced",
    "MCP App reloaded mid-session",
    "The MCP App reloaded while the session was using it. Try running the session again.",
    ["The session tried to use tools from the MCP App before it reloaded."],
    ["If the error keeps happening, share the error details with support."],
    "unknown-error",
  ),
  "swarm/spend_budget_reached": entry(
    "swarm/spend_budget_reached",
    "Organization spend budget",
    "The organization's spend budget blocked this session. Ask an owner or admin to raise it.",
    ["The session would exceed the spend budget set by the organization."],
    ["If you're an owner or admin, use the MCPJam API to raise the spend budget."],
    "unknown-error",
    "warning",
  ),
  "swarm/native_harness_trial_exhausted": entry(
    "swarm/native_harness_trial_exhausted",
    "Native harness trial limit",
    "This organization has used up its free trial for clients that use their own harness. Switch to MCPJam Harness or ask an owner to upgrade the plan.",
    ["Everyone in the organization shares the trial allowance."],
    ["Choose MCPJam Harness for the client to keep testing on the current plan."],
    "unknown-error",
    "warning",
  ),

  // --- Internal / unknown ---
  "internal/unknown": entry(
    "internal/unknown",
    "Unknown error",
    "An error occurred that the inspector could not classify.",
    [
      "Unhandled error path.",
      "New error class the inspector hasn't been taught about yet.",
    ],
    [
      "Open the details panel and copy the raw message.",
      "File an issue with the raw message so we can add it to the catalog.",
    ],
    "unknown-error",
  ),
};

export type ErrorCatalogSlug = keyof typeof ERROR_CATALOG;
