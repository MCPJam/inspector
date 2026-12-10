import type { ConformanceSkipReason } from "../conformance-outcome.js";
import type {
  MCPPassedAdvice,
  MCPReadinessWarning,
} from "../mcp-conformance/types.js";
import type {
  InfoLogEntry,
  HttpHistoryEntry,
  OAuthDynamicRegistrationMetadata,
  OAuthFlowStep,
  OAuthHttpRequest,
  OAuthProtocolVersion,
  OAuthRequestResult,
  RegistrationStrategy2025_03_26,
  RegistrationStrategy2025_06_18,
  RegistrationStrategy2025_11_25,
} from "../oauth/state-machines/types.js";
import type { OAuthStepInfo } from "../oauth/state-machines/shared/step-metadata.js";

// ── Conformance-only check identifiers ────────────────────────────────
// These are validation checks that do NOT belong in OAuthFlowStep
// (the interactive debugger state machine never enters these states).

import { NEW_OAUTH_CHECK_IDS } from "../conformance-new-check-ids.js";

export const OAUTH_TOKEN_VALIDATION_CHECK_ID =
  "oauth_token_validated_before_processing";
/** S100. Its metadata entry is `alwaysUnscored` until a profile scores it. */
export const OAUTH_AS_METADATA_JSON_OBJECT_CHECK_ID =
  "oauth_as_metadata_json_object";
/** S099. Its metadata entry is `alwaysUnscored` until a profile scores it. */
export const OAUTH_AS_METADATA_CONTENT_TYPE_CHECK_ID =
  "oauth_as_metadata_content_type";
/** S103. Its metadata entry is `alwaysUnscored` until a profile scores it. */
export const OAUTH_AS_METADATA_ISSUER_MATCH_CHECK_ID =
  "oauth_as_metadata_issuer_match";

export type OAuthConformanceCheckId =
  // Checks behind the `conformance-new-checks` flag.
  | (typeof NEW_OAUTH_CHECK_IDS)[number]
  | "verify_profile_shape"
  | "verify_profile_stable"
  | "verify_profile_id_opaque"
  | "verify_profile_identity_stable_across_flows"
  | "verify_profile_stable_after_refresh"
  | "oauth_dcr_http_redirect_uri"
  | "oauth_invalid_client"
  | "oauth_invalid_authorize_redirect"
  | "oauth_invalid_token"
  | typeof OAUTH_TOKEN_VALIDATION_CHECK_ID
  | "oauth_invalid_redirect"
  | "oauth_token_format"
  | "oauth_token_response_no_store"
  | "oauth_authorization_response_single_code"
  | "oauth_authorization_response_single_state"
  // Server-side spec obligations (HP-17 findings 3/4/5).
  | "oauth_unauthenticated_challenge"
  | "oauth_resource_metadata_challenge"
  | "oauth_as_metadata_status"
  | "oauth_as_endpoints_https"
  | typeof OAUTH_AS_METADATA_JSON_OBJECT_CHECK_ID
  | typeof OAUTH_AS_METADATA_CONTENT_TYPE_CHECK_ID
  | typeof OAUTH_AS_METADATA_ISSUER_MATCH_CHECK_ID
  | "oauth_stale_session_rejection"
  | "oauth_insufficient_scope_403"
  | "oauth_refresh_token_rotation"
  | "oauth_token_audience_rejected";

/** A step in a conformance result: either a real flow step or a post-flow check. */
export type ConformanceStepId = OAuthFlowStep | OAuthConformanceCheckId;

export const CONFORMANCE_CHECK_METADATA: Record<
  OAuthConformanceCheckId,
  OAuthStepInfo & { alwaysUnscored?: true }
> = {
  verify_profile_shape: {
    title: "Profile response",
    summary: "Validate the authenticated profile response.",
    teachableMoments: [],
  },
  verify_profile_stable: {
    title: "Stable profile identity",
    summary: "Repeat the profile call with the same credentials.",
    teachableMoments: [],
  },
  verify_profile_id_opaque: {
    title: "Opaque profile ID",
    summary: "Look for display metadata used as identity (heuristic).",
    teachableMoments: [],
  },
  verify_profile_identity_stable_across_flows: {
    title: "Profile identity across flows",
    summary: "Compare flows declared to represent the same account.",
    teachableMoments: [],
  },
  verify_profile_stable_after_refresh: {
    title: "Profile identity after refresh",
    summary: "Compare identity before and after token refresh.",
    teachableMoments: [],
  },
  oauth_dcr_http_redirect_uri: {
    title: "OAuth Check: DCR Redirect URI Policy",
    summary:
      "Attempt dynamic client registration with a non-loopback http redirect URI and confirm the authorization server rejects it.",
    teachableMoments: [
      "MCP authorization requires redirect URIs to use localhost or HTTPS.",
    ],
  },
  oauth_invalid_client: {
    title: "OAuth Check: Invalid Client",
    summary:
      "Send a token request with an unknown client ID and check for HTTP 400 or 401 with an invalid_client error.",
    teachableMoments: [
      "An invalid_grant error can mean the authorization code was already used, leaving client ID validation unverified.",
    ],
  },
  oauth_invalid_authorize_redirect: {
    title: "OAuth Check: Invalid Redirect URI at Authorization Endpoint",
    summary:
      "Send an authorization request with a mismatched redirect URI and confirm the authorization server refuses to redirect back to it.",
    teachableMoments: [
      "Authorization servers should validate redirect_uri before redirecting user agents to untrusted callback URLs.",
    ],
  },
  oauth_invalid_token: {
    title: "OAuth Check: Invalid Access Token",
    summary:
      "Check whether an invalid access token is refused with HTTP 401 and a WWW-Authenticate: Bearer challenge.",
    teachableMoments: [
      "A protected resource must include a Bearer challenge in its WWW-Authenticate header when it rejects an invalid access token (RFC 6750 §3).",
    ],
  },
  [OAUTH_TOKEN_VALIDATION_CHECK_ID]: {
    title: "OAuth Check: Validate Access Tokens Before Processing",
    summary:
      "Check whether the server refuses a protected request with an invalid access token instead of returning a result.",
    teachableMoments: [
      "Validate the access token before processing protected requests.",
    ],
  },
  oauth_invalid_redirect: {
    title: "OAuth Check: Invalid Redirect URI",
    summary:
      "Send a token request with a mismatched redirect URI and look for a redirect-specific rejection from the token endpoint.",
    teachableMoments: [
      "A generic invalid_grant rejection does not prove redirect URI exact-match validation.",
    ],
  },
  oauth_token_format: {
    title: "OAuth Check: Token Response Format",
    summary:
      "Validate that the successful token response includes the expected access token fields.",
    teachableMoments: [
      "Token responses should include a usable bearer token, token type, and expiration metadata.",
    ],
  },
  oauth_authorization_response_single_code: {
    title: "OAuth Check: One Authorization Code",
    alwaysUnscored: true,
    summary:
      "Check that the OAuth callback does not repeat the code parameter.",
    teachableMoments: [],
  },
  oauth_authorization_response_single_state: {
    title: "OAuth Check: One State Parameter",
    alwaysUnscored: true,
    summary:
      "Check that the OAuth callback does not repeat the state parameter.",
    teachableMoments: [],
  },
  oauth_token_response_no_store: {
    title: "OAuth Check: Token Response Cache-Control",
    alwaysUnscored: true,
    summary:
      "Check that a successful OAuth token response includes the Cache-Control: no-store directive.",
    teachableMoments: [
      "OAuth 2.1 §3.2.3 requires no-store so HTTP caches do not store responses that contain tokens.",
    ],
  },
  oauth_unauthenticated_challenge: {
    title: "OAuth Check: Unauthenticated Request Challenge",
    summary:
      "Send an unauthenticated MCP request and confirm the server answers with HTTP 401 and a WWW-Authenticate Bearer challenge, never a 500.",
    teachableMoments: [
      "A protected resource must reject unauthenticated requests with 401 and a Bearer challenge (RFC 6750 §3), not a server error.",
    ],
  },
  oauth_resource_metadata_challenge: {
    title: "OAuth Check: Resource Metadata URL in Challenge",
    summary:
      "Confirm the WWW-Authenticate Bearer challenge advertises an absolute resource_metadata URL so clients can discover protected-resource metadata.",
    teachableMoments: [
      "RFC 9728 §5.1 requires the Bearer challenge to carry an absolute resource_metadata URL; a relative or missing value breaks discovery.",
    ],
  },
  oauth_as_metadata_status: {
    title: "Authorization Server Metadata Status",
    alwaysUnscored: true,
    summary:
      "Check that the authorization server returns HTTP 200 with its discovery metadata.",
    teachableMoments: [],
  },
  oauth_as_endpoints_https: {
    title: "OAuth Check: Authorization Server Endpoints Use HTTPS",
    alwaysUnscored: true,
    summary:
      "Check that the authorization server metadata URL and every endpoint it advertises use HTTPS.",
    teachableMoments: [
      "Serve authorization server metadata and all advertised authorization server endpoints over HTTPS.",
    ],
  },
  [OAUTH_AS_METADATA_JSON_OBJECT_CHECK_ID]: {
    title: "Authorization Server Metadata JSON Object",
    alwaysUnscored: true,
    summary:
      "Check that the authorization server returns its RFC 8414 metadata as a JSON object.",
    teachableMoments: [
      "RFC 8414 §3.2 requires a successful metadata response to be a JSON object. A JSON array, an empty body or text that is not JSON leaves clients without metadata.",
    ],
  },
  [OAUTH_AS_METADATA_CONTENT_TYPE_CHECK_ID]: {
    title: "Authorization Server Metadata Content Type",
    alwaysUnscored: true,
    summary:
      "Check that the authorization server returns its RFC 8414 metadata with Content-Type: application/json.",
    teachableMoments: [
      "RFC 8414 §3.2 requires the metadata response to use the application/json content type. Parameters such as charset are allowed.",
    ],
  },
  [OAUTH_AS_METADATA_ISSUER_MATCH_CHECK_ID]: {
    title: "Authorization Server Metadata Issuer Match",
    alwaysUnscored: true,
    summary:
      "Check that the issuer in the authorization server's RFC 8414 or OpenID Connect Discovery metadata is exactly the issuer the metadata URL was built from.",
    teachableMoments: [
      "RFC 8414 §3.3, and OpenID Connect Discovery §4.3 for /.well-known/openid-configuration, require the metadata issuer to be identical to the issuer identifier used to build the well-known URL, compared as exact strings. A trailing slash or a different host is a mismatch, and clients must not use that metadata.",
    ],
  },
  oauth_iss_advertised_when_sent: {
    title: "OAuth Check: Metadata Advertises iss in Authorization Responses",
    alwaysUnscored: true,
    summary:
      "When the authorization response carries iss, the authorization server metadata sets authorization_response_iss_parameter_supported to true.",
    teachableMoments: [
      "An authorization server that sends iss in the authorization response must set authorization_response_iss_parameter_supported to true in its metadata (RFC 9207 §2.3).",
    ],
  },
  oauth_stale_session_rejection: {
    title: "OAuth Check: Stale Session Rejection",
    summary:
      "Send an authenticated request carrying an unknown Mcp-Session-Id and confirm the server rejects it with a 4xx, never a 500.",
    teachableMoments: [
      "The Streamable HTTP transport requires a stale or unknown session id to fail with a clean 4xx (404 preferred), not crash the server with a 500.",
    ],
  },
  oauth_insufficient_scope_403: {
    title: "OAuth Check: Insufficient Scope Returns 403",
    summary:
      "The server answers 403 Forbidden, not 401, when a valid token lacks the scope a tool needs.",
    teachableMoments: [
      "MCP servers must answer 403 Forbidden when a valid token's scopes do not cover the request. A 401 tells the client its token is invalid, so it signs in again instead of asking for the missing scope.",
    ],
  },
  oauth_refresh_token_rotation: {
    title: "OAuth Check: Refresh Token Rotation",
    summary:
      "Each time your server renews a sign-in, it gives a new refresh token.",
    teachableMoments: [
      "For public clients, authorization servers must rotate refresh tokens (OAuth 2.1 §4.3.1): every refresh returns a new refresh token, so a stolen one stops working once either side uses it.",
      "MCPJam checks that a new refresh token comes back. It doesn't test that the old one stops working, because reusing it can make the server cancel the new one too.",
    ],
  },
  oauth_token_audience_rejected: {
    title: "OAuth Check: Token For Another Server",
    alwaysUnscored: true,
    summary:
      "Your server rejects an access token that was issued for another server.",
    teachableMoments: [
      "MCP servers must check that a token was issued for them. A server that accepts any valid token lets one server replay its users' tokens against another.",
      "MCPJam refreshes the token with the resource set to another server, reads the token's audience, and sends it to your server. The other server is never contacted.",
    ],
  },
};

export const OAUTH_PENDING_CHECK_IDS: ReadonlySet<OAuthConformanceCheckId> =
  new Set(
    (
      Object.keys(CONFORMANCE_CHECK_METADATA) as OAuthConformanceCheckId[]
    ).filter((id) => CONFORMANCE_CHECK_METADATA[id].alwaysUnscored)
  );

/**
 * The tool and scope for `oauth_insufficient_scope_403`. The check refreshes
 * the run's token without `scope`, then calls `toolName` with the narrower
 * token. Both are needed; with either one missing the check is skipped as
 * not applicable. No metadata says which tool needs which scope, so the user
 * names them.
 */
export interface OAuthInsufficientScopeProbe {
  toolName?: string;
  /** The scope to leave out. The tool must need it. */
  scope?: string;
  arguments?: Record<string, unknown>;
}

export type OAuthRegistrationStrategy =
  | RegistrationStrategy2025_03_26
  | RegistrationStrategy2025_06_18
  | RegistrationStrategy2025_11_25;

export type OAuthPublicClientMetadata = OAuthDynamicRegistrationMetadata;

export type OAuthConformanceAuthConfig =
  | {
      mode: "interactive";
      openUrl?: (url: string) => Promise<void>;
    }
  | {
      mode: "headless";
    }
  | {
      mode: "client_credentials";
      clientId: string;
      clientSecret: string;
    };

export interface OAuthConformanceClientConfig {
  preregistered?: {
    clientId: string;
    clientSecret?: string;
  };
  dynamicRegistration?: Partial<OAuthPublicClientMetadata>;
  clientIdMetadataUrl?: string;
}

/**
 * The OAuth suite's advice: SHOULD findings beside the verdict,
 * read off what the flow already discovered.
 */
export const MCP_OAUTH_READINESS_IDS = [
  // RFC 9207 `iss` lets a client spot an authorization-server mix-up. The MCP
  // auth spec states it as a SHOULD, so advice, never a step failure.
  "readiness-oauth-iss-advertised",
] as const;

export type MCPOAuthReadinessId = (typeof MCP_OAUTH_READINESS_IDS)[number];

export interface MCPOAuthReadinessWarning extends Omit<
  MCPReadinessWarning,
  "id"
> {
  id: MCPOAuthReadinessId;
}

/** Advice the run checked and the authorization server already meets. */
export interface MCPOAuthPassedAdvice extends Omit<MCPPassedAdvice, "id"> {
  id: MCPOAuthReadinessId;
}

export interface OAuthConformanceConfig {
  /** Cancels the whole run, including pending requests. */
  signal?: AbortSignal;
  /**
   * @internal set by a host that counts the run itself (the CLI, the
   * Inspector) and by suites for their inner runs. See `captureConformanceRun`.
   */
  __suppressTelemetry?: boolean;
  /**
   * @internal set by a host that resolved the `conformance-new-checks` flag
   * (the CLI, the Inspector). Absent means off: the checks in
   * `conformance-new-check-ids.ts` are left out and refused by id.
   */
  __newChecks?: boolean;
  serverUrl: string;
  protocolVersion: OAuthProtocolVersion;
  registrationStrategy: OAuthRegistrationStrategy;
  auth?: OAuthConformanceAuthConfig;
  client?: OAuthConformanceClientConfig;
  scopes?: string;
  customHeaders?: Record<string, string>;
  redirectUrl?: string;
  fetchFn?: typeof fetch;
  /**
   * Permit private destinations (loopback, RFC 1918, CGNAT, unique-local) for
   * the outbound metadata fetches this flow makes. Set by the local inspector
   * and the CLI, where the server under test is routinely on the developer's
   * own machine. Link-local and cloud-metadata destinations stay refused.
   */
  allowPrivateNetwork?: boolean;
  stepTimeout?: number;
  verification?: OAuthVerificationConfig;
  oauthConformanceChecks?: boolean;
  /** See {@link OAuthInsufficientScopeProbe}. */
  insufficientScopeProbe?: OAuthInsufficientScopeProbe;
  /** Report only this advice. Absent ⇒ all of it; empty ⇒ none. */
  readinessIds?: MCPOAuthReadinessId[];
  /** Optional callback for progress messages during the OAuth flow. */
  onProgress?: (message: string) => void;
}

/**
 * Why a skipped step produced no verdict. The two are NOT interchangeable, and
 * a score built on these must treat them differently:
 *
 *   - `"not-applicable"` — the requirement cannot apply to THIS server, so
 *     nothing is left unverified. Authorization is OPTIONAL in every MCP
 *     revision ("Authorization is **OPTIONAL** for MCP implementations. When
 *     supported:" — identical text in 2025-03-26 through 2026-07-28), so a
 *     server that never requires it has no authorization obligations to
 *     violate. These must never count against a server.
 *   - `"could-not-run"` — the requirement DOES apply here but the run could
 *     not exercise it. The obligation is untested, so this must never be
 *     summed into a passing verdict.
 */
/** @see {@link ConformanceSkipReason} — the vocabulary is shared by every suite. */
export type OAuthSkipReason = ConformanceSkipReason;

/**
 * Suite-level verdict. `passed` stays a boolean for existing consumers and is
 * true ONLY for `"passed"` — but a `"not-applicable"` run is not a failure
 * either, which is exactly why a third value is needed: a public server used
 * to be reported as a hard OAuth failure.
 *
 * `"incomplete"` is the fourth value, aligning OAuth with the other three
 * suites' {@link ConformanceRunOutcome}: a completed flow whose applicable
 * steps include one that COULD NOT RUN established nothing about that
 * obligation, and calling it "passed" is how a two-of-eight run once reported
 * success elsewhere. OAuth keeps `"not-applicable"` on top because a whole
 * RUN can be inapplicable (authorization is OPTIONAL), which no other suite
 * expresses.
 */
export type OAuthRunOutcome =
  "passed" | "failed" | "incomplete" | "not-applicable";

export interface StepResult {
  intrusiveness?: "active" | "passive";
  step: ConformanceStepId;
  title: string;
  summary: string;
  status: "passed" | "failed" | "skipped";
  /** Always set when `status` is `"skipped"`. */
  skipReason?: OAuthSkipReason;
  durationMs: number;
  logs: InfoLogEntry[];
  http?: HttpHistoryEntry;
  httpAttempts: HttpHistoryEntry[];
  error?: {
    message: string;
    details?: unknown;
  };
  /** Non-fatal evidence recorded on a passing step (e.g. a spec-preferred but
   * not mandated behavior was missed). Never present on a failed step —
   * failures use `error`. */
  warnings?: string[];
  teachableMoments?: string[];
}

export interface ConformanceResult {
  profileId?: string;
  /** True only when `outcome` is `"passed"`. */
  passed: boolean;
  outcome: OAuthRunOutcome;
  /**
   * Present when `outcome` is `"incomplete"`: which steps never ran and what
   * has to change for them to run.
   */
  incompleteReason?: string;
  protocolVersion: OAuthProtocolVersion;
  registrationStrategy: OAuthRegistrationStrategy;
  serverUrl: string;
  steps: StepResult[];
  summary: string;
  durationMs: number;
  credentials?: OAuthConformanceCredentials;
  verification?: VerificationResult;
  /** SHOULD advice, beside the verdict. Absent when there is none. */
  readiness?: MCPOAuthReadinessWarning[];
  /** Advice the run checked and found nothing to change. Absent when none. */
  passedAdvice?: MCPOAuthPassedAdvice[];
}

export interface OAuthConformanceCredentials {
  clientId?: string;
  clientSecret?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenType?: string;
  expiresIn?: number;
}

export interface NormalizedOAuthConformanceConfig {
  /** Cancels the whole run, including pending requests. */
  signal?: AbortSignal;
  serverUrl: string;
  serverName: string;
  protocolVersion: OAuthProtocolVersion;
  registrationStrategy: OAuthRegistrationStrategy;
  auth: OAuthConformanceAuthConfig;
  client: OAuthConformanceClientConfig;
  scopes?: string;
  customHeaders?: Record<string, string>;
  redirectUrl?: string;
  fetchFn: typeof fetch;
  allowPrivateNetwork: boolean;
  stepTimeout: number;
  verification: OAuthVerificationConfig;
  oauthConformanceChecks: boolean;
  /** Trimmed; blank fields are dropped. See {@link OAuthInsufficientScopeProbe}. */
  insufficientScopeProbe?: OAuthInsufficientScopeProbe;
  /** See {@link OAuthConformanceConfig.readinessIds}. */
  readinessIds?: MCPOAuthReadinessId[];
  onProgress: (message: string) => void;
}

export interface TrackedRequestOptions {
  redirect?: RequestRedirect;
  readBody?: (response: Response) => Promise<string>;
}

export type TrackedRequestFn = (
  request: OAuthHttpRequest,
  options?: TrackedRequestOptions
) => Promise<OAuthRequestResult>;

export interface AuthorizationCodeResult {
  code: string;
  /** RFC 9207 `iss` from the callback, when the authorization server sent one. */
  iss?: string;
}

export interface ClientCredentialsResult {
  tokenResponse: OAuthRequestResult;
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  expiresIn?: number;
}

// ── Verification ──────────────────────────────────────────────────────

/** Optional post-auth verification: connect to the MCP server and exercise tools. */
export interface OAuthVerificationConfig {
  profile?: { enabled?: boolean; expectSameAccount?: boolean };
  /** After successful OAuth, connect and call tools/list. Default: false. */
  listTools?: boolean;
  /** Also call the named tool with the given params after listing. */
  callTool?: {
    name: string;
    params?: Record<string, unknown>;
  };
  /** Timeout for verification steps in ms. Default: 30_000. */
  timeout?: number;
}

export interface VerificationResult {
  listTools?: {
    passed: boolean;
    toolCount?: number;
    durationMs: number;
    error?: string;
  };
  callTool?: {
    passed: boolean;
    toolName: string;
    durationMs: number;
    error?: string;
  };
}

export interface OAuthConformanceStepExecution {
  step: ConformanceStepId;
  status: StepResult["status"];
  durationMs: number;
  httpAttempts: HttpHistoryEntry[];
  error?: StepResult["error"];
}

// ── Suite ─────────────────────────────────────────────────────────────

/** Shared default fields — all optional so they can be selectively overridden. */
export type OAuthConformanceSuiteDefaults = Partial<
  Omit<OAuthConformanceConfig, "serverUrl">
>;

/** Per-flow config — may omit fields provided by defaults. */
export type OAuthConformanceSuiteFlow = Partial<
  Omit<OAuthConformanceConfig, "serverUrl">
> & {
  /** Optional label for this flow (used in reporting). */
  label?: string;
};

/** Config for running multiple conformance flows against one server. */
export interface OAuthConformanceSuiteConfig {
  /** Human-friendly name for the suite run. */
  name?: string;
  /** @internal set by a host that counts the run itself. See `captureConformanceRun`. */
  __suppressTelemetry?: boolean;
  /**
   * @internal set by a host that resolved the `conformance-new-checks` flag
   * (the CLI, the Inspector). Absent means off: the checks in
   * `conformance-new-check-ids.ts` are left out and refused by id.
   */
  __newChecks?: boolean;
  /** The MCP server URL. Shared across all flows. */
  serverUrl: string;
  /** Shared defaults applied to each flow unless overridden. */
  defaults?: OAuthConformanceSuiteDefaults;
  /** Each entry defines one flow in the matrix. Properties override defaults. */
  flows: OAuthConformanceSuiteFlow[];
}

/** Result for the entire suite run. */
export interface OAuthConformanceSuiteResult {
  name: string;
  serverUrl: string;
  passed: boolean;
  results: Array<ConformanceResult & { label: string }>;
  summary: string;
  durationMs: number;
}
