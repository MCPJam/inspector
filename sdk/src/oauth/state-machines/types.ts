/**
 * Shared types for OAuth state machines
 */

import type { ResourceIndicatorDecision } from "../resource-policy.js";
import type { OAuthEmulationConfig } from "../emulation/types.js";
import type { RequiredMetadataEnforcement } from "./shared/required-metadata.js";

export type MaybePromise<T> = T | Promise<T>;

export type OAuthAuthMode =
  | "interactive"
  | "headless"
  | "client_credentials";

// OAuth flow steps based on MCP specification
export type OAuthFlowStep =
  | "idle"
  | "request_without_token"
  | "received_401_unauthorized"
  | "discovery_start" // 2025-03-26 spec: Start discovery from MCP server URL
  | "request_resource_metadata"
  | "received_resource_metadata"
  | "request_authorization_server_metadata"
  | "received_authorization_server_metadata"
  // CIMD steps (2025-11-25 spec)
  | "cimd_prepare"
  | "cimd_fetch_request"
  | "cimd_metadata_response"
  // Client registration steps
  | "request_client_registration"
  | "received_client_credentials"
  | "generate_pkce_parameters"
  | "authorization_request"
  | "received_authorization_code"
  | "token_request"
  | "received_access_token"
  | "authenticated_mcp_request"
  | "complete"
  | "verify_list_tools"
  | "verify_call_tool";

// State interface for OAuth flow
export interface OAuthFlowState {
  isInitiatingAuth: boolean;
  currentStep: OAuthFlowStep;

  // Data collected during the flow
  serverUrl?: string;
  wwwAuthenticateHeader?: string;
  challengedScopes?: string[];
  resourceMetadataUrl?: string;
  resourceMetadata?: {
    resource: string;
    authorization_servers?: string[];
    bearer_methods_supported?: string[];
    resource_signing_alg_values_supported?: string[];
    scopes_supported?: string[];
  };
  // The resource-indicator decision resolved once at PRM discovery
  // (resource-policy.ts). Every later request/preview site reads this value
  // instead of re-deriving it.
  resourceIndicator?: ResourceIndicatorDecision;
  // Set by the machines when emulation suppresses the RFC 8707 `resource`
  // parameter, so display surfaces (sequence diagram) — which see only flow
  // state, never the config — stay truthful about what the wire carries.
  resourceIndicatorSuppressed?: boolean;
  authorizationServerUrl?: string;
  authorizationServerMetadata?: {
    issuer: string;
    authorization_endpoint: string;
    token_endpoint: string;
    registration_endpoint?: string;
    scopes_supported?: string[];
    response_types_supported: string[];
    grant_types_supported?: string[];
    code_challenge_methods_supported?: string[];
    // 2025-11-25 additions
    client_id_metadata_document_supported?: boolean;
    // 2026-07-28 / RFC 9207: when true, the AS promises to return `iss` on the
    // authorization response, so a missing `iss` on the callback is a hard
    // failure rather than a not-supported no-op.
    authorization_response_iss_parameter_supported?: boolean;
  };

  // Client Registration
  clientId?: string;
  clientSecret?: string;
  tokenEndpointAuthMethod?: string;

  // PKCE Parameters
  codeVerifier?: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;

  // Authorization
  authorizationUrl?: string;
  authorizationCode?: string;
  state?: string;
  // 2026-07-28 (RFC 9207): the AS issuer recorded at discovery time, stamped
  // alongside the PKCE verifier so the callback leg can validate the returned
  // `iss` against the exact issuer the flow began with (no re-derivation).
  recordedIssuer?: string;
  // The `iss` value returned on the authorization callback, if any. Populated
  // by the callback boundary; the machine validates it against recordedIssuer.
  authorizationResponseIss?: string;
  // The scope set requested when the authorization request was built. Retained
  // so a step-up challenge can be displayed as the union of prior-requested and
  // challenged scopes (SEP-2350, display half).
  requestedScopes?: string[];

  // Tokens
  accessToken?: string;
  refreshToken?: string;
  tokenType?: string;
  expiresIn?: number;

  // Raw request/response data for debugging
  lastRequest?: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body?: any;
  };
  lastResponse?: {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    body: any;
  };

  // History of all request/response pairs
  httpHistory?: Array<HttpHistoryEntry>;

  // Info logs for OAuth flow debugging
  infoLogs?: Array<InfoLogEntry>;

  error?: string;
}

export type InfoLogLevel = "info" | "warning" | "error";

export type LogErrorDetails = {
  message: string;
  details?: unknown;
};

export type InfoLogEntry = {
  id: string;
  step: OAuthFlowStep;
  label: string;
  data: any;
  timestamp: number;
  level: InfoLogLevel;
  error?: LogErrorDetails;
};

export type HttpHistoryEntry = {
  step: OAuthFlowStep;
  timestamp: number; // Request start time
  duration?: number; // Response time in milliseconds
  request: OAuthHttpRequest;
  response?: OAuthHttpResponse;
  error?: LogErrorDetails;
};

export interface OAuthHttpRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: any;
  /** Redirect handling for executors that proxy this request. Hosted
   * (httpsOnly) proxy execution always uses "manual"; otherwise an explicit
   * value is honored and omission preserves the historical "follow". */
  redirect?: "follow" | "manual";
}

export interface OAuthHttpResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: any;
}

export interface OAuthRequestResult extends OAuthHttpResponse {
  ok: boolean;
}

export type OAuthRequestExecutor = (
  request: OAuthHttpRequest,
) => Promise<OAuthRequestResult>;

export type OAuthAutoAdvanceScheduler = (
  fn: () => void,
  delayMs: number,
) => void;

export interface OAuthDynamicRegistrationMetadata {
  client_name: string;
  client_uri?: string;
  logo_uri?: string;
  redirect_uris?: string[];
  grant_types?: string[];
  response_types?: string[];
  token_endpoint_auth_method?: string;
  /** OIDC / SEP-837 client application type. */
  application_type?: "native" | "web";
  [key: string]: unknown;
}

export interface PreregisteredCredentials {
  clientId?: string;
  clientSecret?: string;
}

export type LoadPreregisteredCredentials = (input: {
  serverName: string;
  serverUrl: string;
}) => MaybePromise<PreregisteredCredentials>;

// Initial empty state
export const EMPTY_OAUTH_FLOW_STATE: OAuthFlowState = {
  isInitiatingAuth: false,
  currentStep: "idle",
  httpHistory: [],
  infoLogs: [],
  tokenEndpointAuthMethod: undefined,
};

/**
 * Builds a fully-cleared flow state for `resetFlow`. State updates MERGE over
 * the prior state (see runner.ts `updateState`), so a reset that only spreads
 * `EMPTY_OAUTH_FLOW_STATE` (whose optional fields are absent, not `undefined`)
 * leaves every prior credential, token, discovery result, and recorded issuer
 * in place. This helper enumerates EVERY optional `OAuthFlowState` field as an
 * explicit `undefined` so the merge overwrites — nothing leaks across a reset —
 * and returns fresh empty arrays so no history/log array is shared. Add new
 * fields here whenever `OAuthFlowState` grows.
 */
export function buildResetFlowState(): OAuthFlowState {
  return {
    isInitiatingAuth: false,
    currentStep: "idle",

    // Discovery / challenge
    serverUrl: undefined,
    wwwAuthenticateHeader: undefined,
    challengedScopes: undefined,
    resourceMetadataUrl: undefined,
    resourceMetadata: undefined,
    resourceIndicator: undefined,
    resourceIndicatorSuppressed: undefined,
    authorizationServerUrl: undefined,
    authorizationServerMetadata: undefined,

    // Client registration
    clientId: undefined,
    clientSecret: undefined,
    tokenEndpointAuthMethod: undefined,

    // PKCE
    codeVerifier: undefined,
    codeChallenge: undefined,
    codeChallengeMethod: undefined,

    // Authorization
    authorizationUrl: undefined,
    authorizationCode: undefined,
    state: undefined,
    recordedIssuer: undefined,
    authorizationResponseIss: undefined,
    requestedScopes: undefined,

    // Tokens
    accessToken: undefined,
    refreshToken: undefined,
    tokenType: undefined,
    expiresIn: undefined,

    // Raw request/response + history
    lastRequest: undefined,
    lastResponse: undefined,
    httpHistory: [],
    infoLogs: [],

    error: undefined,
  };
}

// State machine interface
export interface OAuthStateMachine {
  state: OAuthFlowState;
  updateState: (updates: Partial<OAuthFlowState>) => void;
  proceedToNextStep: () => Promise<void>;
  startGuidedFlow: () => Promise<void>;
  resetFlow: () => void;
}

// Base configuration for state machines
export interface BaseOAuthStateMachineConfig {
  state: OAuthFlowState;
  getState?: () => OAuthFlowState;
  updateState: (updates: Partial<OAuthFlowState>) => void;
  serverUrl: string;
  serverName: string;
  redirectUrl: string;
  requestExecutor: OAuthRequestExecutor;
  scheduleAutoAdvance?: OAuthAutoAdvanceScheduler;
  loadPreregisteredCredentials?: LoadPreregisteredCredentials;
  hasClientSecret?: boolean;
  dynamicRegistration?: Partial<OAuthDynamicRegistrationMetadata>;
  clientIdMetadataUrl?: string;
  customScopes?: string;
  customHeaders?: Record<string, string>;
  /**
   * SEP-2350 step-up: an explicit protected-resource-metadata (PRM) URL to
   * discover from, sourced from a `WWW-Authenticate` `resource_metadata` hint
   * (e.g. the `403 insufficient_scope` challenge a runtime tool call surfaced).
   * When set, PRM discovery uses it verbatim instead of deriving the URL from
   * the server URL's well-known path — so a server that points its metadata
   * elsewhere (Asana) is honored on re-authorization. `undefined` (the default)
   * is today's behavior: derive from the fresh `WWW-Authenticate` header or the
   * server URL. The 2025-03-26 machine has no PRM step and ignores this field.
   *
   * The caller is responsible for validating this untrusted hint (the client
   * step-up path only threads a value on the SAME ORIGIN as the server URL);
   * the shared executor additionally enforces the outbound-host allowlist and
   * the discovery request strips MCP-server auth headers when it hops origin.
   */
  resourceMetadataUrl?: string;
  authMode?: OAuthAuthMode;
  /**
   * What to do when metadata the current MCP profile REQUIRES a client to
   * verify is missing or unusable — the authorization server's advertised PKCE
   * methods, and the protected resource's `authorization_servers` list.
   *
   * `"reject"` (the default) fails closed before the browser is sent to an
   * authorization server, which is what every connect-like path needs.
   * `"observe"` warns and continues so the debugger can show a nonconforming
   * server's actual behavior; it is a non-connect intent and must be asked for
   * explicitly. Only eras governed by the current profile (2025-11-25 and
   * later) consult this — see `shared/required-metadata.ts`.
   *
   * Orthogonal to `strictConformance` (registration strictness) and to
   * `resourceIndicatorEnforcement` (the advertised resource indicator).
   */
  requiredMetadataEnforcement?: RequiredMetadataEnforcement;
  strictConformance?: boolean;
  /**
   * Opt-in: accept authorization-server metadata whose advertised `issuer` is
   * the same-origin path-prefix ancestor (typically the origin root) of the
   * URL discovery started from — the shape of multi-tenant AS deployments
   * that scope endpoints under a path while issuing from the origin root
   * (e.g. Scalekit's `/resources/res_x`). Off (the default) keeps the strict
   * RFC 8414 §3.3 exact issuer match. Mirrors the XAA debugger's per-server
   * "Path-scoped authorization server" toggle. Only enforced by eras that
   * hard-reject the mismatch (2026-07-28); earlier machines ignore it.
   */
  allowPathScopedIssuer?: boolean;
  // What to do at PRM discovery when the advertised resource indicator is not
  // `valid`: the debugger defaults to "warn" (log and continue with the
  // advertised value so real server behavior stays observable); connect-like
  // surfaces pass "reject" to reject unsafe/unparseable values while retaining
  // interoperability with same-origin servers; conformance passes
  // "reject-rfc9728" to additionally reject strict-binding gaps. A plain-http
  // resource is not rejected there: conformance grades it as its own check.
  // Orthogonal to `strictConformance`, which governs registration strictness.
  resourceIndicatorEnforcement?: "warn" | "reject" | "reject-rfc9728";
  /**
   * OAuth client emulation wire knobs (see oauth/emulation/) — generic,
   * client-name-free, derived from an evidence-backed profile by
   * `deriveOAuthEmulation`. Absent = exactly today's wire behavior (the
   * no-emulation goldens pin that contract).
   */
  emulation?: OAuthEmulationConfig;
}

// Registration strategies
export type RegistrationStrategy2025_03_26 = "dcr" | "preregistered";
export type RegistrationStrategy2025_06_18 = "dcr" | "preregistered";
export type RegistrationStrategy2025_11_25 = "cimd" | "dcr" | "preregistered";
export type RegistrationStrategy2026_07_28 = "cimd" | "dcr" | "preregistered";

// Protocol versions
export type OAuthProtocolVersion =
  | "2025-03-26"
  | "2025-06-18"
  | "2025-11-25"
  | "2026-07-28";
