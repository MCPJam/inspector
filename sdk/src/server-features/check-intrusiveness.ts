/**
 * How intrusive each conformance check is, for every check id of every suite.
 *
 * The server canvas runs some checks in the background after connect, with no
 * one asking. Only `passive` and `read-only` checks may run that way; the rest
 * run when a person starts a conformance run. The levels are the directory
 * readiness ones:
 *
 *   passive         sends nothing of its own; grades what other requests
 *                   already returned.
 *   read-only       sends only requests a connected client sends anyway
 *                   (handshake, discover, list methods, metadata GETs) or
 *                   grades resource reads a background run sends itself in a
 *                   way that cannot ask the user for input (see below).
 *   side-effecting  may change server state, ask the user for input, or send
 *                   a request the spec does not promise is harmless: tool
 *                   calls, task creation, subscriptions and streams, webhook
 *                   registration, OAuth flows and client registration,
 *                   completion, log level changes, reads of arbitrary
 *                   resources, and the raw transport and header checks
 *                   (malformed or mismatched headers, forged hosts, extra
 *                   sessions, DELETE).
 *
 * Resource reads. The Apps read checks grade reads a background run sends
 * itself: the `ui://` resources the server's own tools name, read straight on
 * the connection's client with the response cache bypassed, never through the
 * manager's multi-round-trip loop. A read answered with `input_required` or
 * failed with a URL-elicitation error is abandoned, and a 2025-era
 * `elicitation/create` never reaches the user, so those checks are passive or
 * read-only. A read only a conformance run sends, such as the cache-hint
 * checks' read of the first listed resource, goes through the conformance
 * harness and stays side-effecting.
 *
 * Each record is exhaustive over its suite's check-id union, so a new check
 * fails typecheck until someone decides its level. The Tasks tool checks and
 * the Events webhook checks are pinned to `side-effecting` by type.
 *
 * Browser-safe: type imports only.
 */

import type { DirectoryIntrusiveness } from "../directory-readiness/types.js";
import type { MCPCheckId } from "../mcp-conformance/types.js";
import type { MCPAppsCheckId } from "../apps-conformance/types.js";
import type {
  MCPTasksCheckId,
  MCPTasksToolCheckId,
} from "../tasks-conformance/types.js";
import type {
  EventsCheckId,
  EventsWebhookCheckId,
} from "../events-conformance/types.js";
import type { OAuthConformanceCheckId } from "../oauth-conformance/types.js";
import type { ConformanceCheckRef, ConformanceSuiteKey } from "./types.js";

type TasksIntrusiveness = {
  readonly [K in MCPTasksCheckId]: K extends MCPTasksToolCheckId
    ? "side-effecting"
    : DirectoryIntrusiveness;
};

type EventsIntrusiveness = {
  readonly [K in EventsCheckId]: K extends EventsWebhookCheckId
    ? "side-effecting"
    : DirectoryIntrusiveness;
};

/** Protocol suite. */
export const PROTOCOL_CHECK_INTRUSIVENESS = {
  "server-initialize": "read-only",
  ping: "read-only",
  "meta-key-prefix-format": "read-only",
  "meta-key-prefix-label-edges": "read-only",
  "meta-key-prefix-label-chars": "read-only",
  // Changes the session's log level on the server.
  "logging-set-level": "side-effecting",
  "logging-capability-declared": "side-effecting",
  // The spec does not promise completion/complete is free of side effects.
  "completion-complete": "side-effecting",
  "completions-capability-declared": "side-effecting",
  "capabilities-consistent": "read-only",
  "messages-utf8-encoded": "read-only",
  "meta-key-name-edges": "read-only",
  "tools-list": "read-only",
  "tools-input-schemas-valid": "read-only",
  "tools-x-mcp-header-declarations-valid": "passive",
  "prompts-list": "read-only",
  // prompts/get on the operator-selected prompt can answer input_required.
  "prompt-embedded-resource-uri-valid": "side-effecting",
  "prompt-embedded-resource-mime-type": "side-effecting",
  "prompt-embedded-resource-text-or-blob": "side-effecting",
  "prompt-image-data-base64": "side-effecting",
  "prompt-audio-data-base64": "side-effecting",
  "prompt-image-mime-type-valid": "side-effecting",
  "prompt-audio-mime-type-valid": "side-effecting",
  "resources-list": "read-only",
  "resource-uri-valid": "passive",
  "resource-custom-uri-scheme-rfc3986": "read-only",
  // On the legacy era it sends its own initialize first, which opens a session
  // it never closes.
  "protocol-invalid-method-error": "side-effecting",
  // Reads the answer to that same request: on legacy it opens the same session.
  "error-response-echoes-request-id": "side-effecting",
  "late-cancellation-tolerated": "side-effecting",
  "protocol-version-header-invalid-rejected": "side-effecting",
  // Sends an untrusted Origin and may open a control session.
  "localhost-host-rebinding-rejected": "side-effecting",
  // The raw transport family opens its own sessions and concurrent streams
  // and ends them with DELETE.
  "server-sse-polling-session": "side-effecting",
  "server-sse-streams-functional": "side-effecting",
  "notification-post-accepted": "side-effecting",
  "notification-refusal-http-error": "side-effecting",
  "get-stream-or-405": "side-effecting",
  "session-id-visible-ascii": "side-effecting",
  "post-response-content-type": "side-effecting",
  "modern-client-handshake": "read-only",
  "modern-server-discover": "read-only",
  // Reads the run's own list calls; sends nothing.
  "modern-declared-list-answered": "passive",
  // These two send the operator's tool fixtures with the tasks extension
  // declared (catalog 23.F2), so they may change server state.
  "modern-result-type-present": "side-effecting",
  "modern-result-type-known": "side-effecting",
  // Sends server/discover and the declared list calls only (S147).
  "modern-input-required-only-on-mrtr-methods": "read-only",
  // Sends server/discover only and reads the SSE answers the run got (S233).
  "modern-no-server-requests-on-stream": "read-only",
  "modern-cacheable-result-hints": "read-only",
  // These two read the first listed resource, whatever it is, through the
  // conformance harness; no background run sends that read.
  "modern-cache-hint-coverage": "side-effecting",
  "modern-cache-hint-values-valid": "side-effecting",
  "modern-cache-scope-stable-across-pages": "read-only",
  // Header and envelope checks send deliberately malformed requests.
  "modern-protocol-version-header-mismatch": "side-effecting",
  "modern-method-header-mismatch": "side-effecting",
  "modern-name-header-mismatch": "side-effecting",
  // Calls one of the operator's tool fixtures (S123).
  "modern-param-header-mismatch": "side-effecting",
  // Calls one of the operator's tool fixtures (S120).
  "modern-param-header-base64-decoded": "side-effecting",
  // Calls one of the operator's tool fixtures (S126).
  "modern-param-header-missing-rejected": "side-effecting",
  // Calls the tool the operator picked for it (S128).
  "modern-missing-name-header-error-code": "side-effecting",
  "modern-param-header-not-expected-when-absent": "side-effecting",
  // Calls the operator's progressProbe tool with a progress token (S304).
  "progress-values-increase": "side-effecting",
  // Calls the same tool with a progress token (audit-23a).
  "progress-token-from-active-request": "side-effecting",
  "progress-only-while-in-progress": "side-effecting",
  // Calls the operator's tool call with one changed header (S124).
  "modern-param-header-mismatch-rejected": "side-effecting",
  "modern-unsupported-version-error": "side-effecting",
  "modern-missing-method-header-rejected": "side-effecting",
  // Calls the tool the user names for it, or a tool fixture (S129).
  "modern-missing-name-header-status": "side-effecting",
  "modern-missing-version-header-rejected": "side-effecting",
  // Sends tools/list with the client capabilities left out of _meta (S232).
  "modern-missing-envelope-status-400": "side-effecting",
  // Sends tools/list with a required _meta field left out (S235).
  "modern-missing-client-capabilities-rejected": "side-effecting",
  // Sends tools/list with no _meta (S236).
  "modern-missing-meta-rejected": "side-effecting",
  // Sends tools/list with the protocol version left out of _meta (S237).
  "modern-missing-protocol-version-rejected": "side-effecting",
  "modern-header-names-case-insensitive": "side-effecting",
  // Calls the tool the user names for it.
  "modern-undeclared-capability-error": "side-effecting",
  // Calls the operator's inputRequiredProbe tool (S132).
  "modern-input-requests-known-kinds": "side-effecting",
  // Calls the operator's inputRequiredProbe tool (S501).
  "modern-server-requests-use-mrtr": "side-effecting",
  // Calls the operator's inputRequiredProbe tool (S500).
  "modern-input-request-keys-unique": "side-effecting",
  // Sends resources/subscribe and logging/setLevel, among others.
  "modern-removed-methods-not-found": "side-effecting",
  "modern-resource-not-found-invalid-params": "read-only",
  "modern-resource-read-no-empty-contents": "read-only",
  // Both call tools.
  "modern-tool-output-schema-conformant": "side-effecting",
  "modern-logs-require-log-level": "side-effecting",
  "modern-stream-notifications-relate-to-request": "side-effecting",
  // Open a subscriptions/listen stream.
  "modern-subscription-ack-precedes-notifications": "side-effecting",
  "modern-subscription-filter-and-tagging": "side-effecting",
  "modern-no-requests-on-listen-stream": "side-effecting",
  "wire-schema-valid": "passive",
} as const satisfies Record<MCPCheckId, DirectoryIntrusiveness>;

/** MCP Apps suite: lists, reads of `ui://` resources, and grading. */
export const APPS_CHECK_INTRUSIVENESS = {
  "ui-tool-metadata-valid": "passive",
  "ui-listed-resources-valid": "read-only",
  // The read checks grade the `ui://` reads a background run sends itself and
  // abandons when the server asks for input (see the header).
  "ui-resources-readable": "read-only",
  "ui-resource-mime-type-valid": "passive",
  "ui-resource-contents-valid": "passive",
  "ui-resource-meta-valid": "passive",
  // Calls the tool the user picked.
  "ui-tool-result-content-present": "side-effecting",
} as const satisfies Record<MCPAppsCheckId, DirectoryIntrusiveness>;

/** Tasks suite. Every check that calls a tool or creates a task is side-effecting by type. */
export const TASKS_CHECK_INTRUSIVENESS = {
  "tasks-result-type-discipline": "side-effecting",
  "tasks-created-task-readable": "side-effecting",
  "tasks-undeclared-creation-refused": "side-effecting",
  "tasks-undeclared-capability-rejected": "side-effecting",
  "tasks-ttl-shape": "side-effecting",
  "tasks-inline-result": "side-effecting",
  "tasks-mcp-name-routing": "side-effecting",
  // Sends tasks/update and tasks/cancel for an unknown id as well.
  "tasks-invalid-task-id-rejected": "side-effecting",
  "tasks-status-payload-shape": "side-effecting",
  "tasks-get-status-valid": "side-effecting",
  "tasks-cancel-ack-shape": "side-effecting",
  "tasks-update-ack-shape": "side-effecting",
  "tasks-input-requests-complete": "side-effecting",
  "tasks-input-request-key-not-reused": "side-effecting",
  "tasks-input-request-key-one-request": "side-effecting",
  "tasks-input-request-keys-unique": "side-effecting",
  "tasks-ttl-integer-shape": "side-effecting",
  "tasks-undeclared-capability-names-requirements": "side-effecting",
  "tasks-partial-update-keeps-unanswered": "side-effecting",
  "tasks-listen-no-progress-or-log": "side-effecting",
  // Sends tasks/update and tasks/cancel for an id the server never issued.
  "tasks-undeclared-unknown-task-rejected": "side-effecting",
} as const satisfies TasksIntrusiveness;

/** Events suite. Every webhook check is side-effecting by type. */
export const EVENTS_CHECK_INTRUSIVENESS = {
  "events-capability-declared": "passive",
  "events-list-shape": "read-only",
  // Needs event arguments the user supplies, and polling can start
  // server-side state for the cursor.
  "events-poll-null-cursor": "side-effecting",
  "events-poll-delivery": "side-effecting",
  "events-subscribe-rejects-http-callback": "side-effecting",
  "events-subscribe-rejects-invalid-secret": "side-effecting",
  "events-subscribe-result-shape": "side-effecting",
  "events-subscribe-idempotent": "side-effecting",
  "events-granted-lifetime": "side-effecting",
  "events-no-expiry-only-when-requested": "side-effecting",
  "events-receiver-consent": "side-effecting",
  "events-consent-failure-blocks-delivery": "side-effecting",
  "events-no-redirect-follow": "side-effecting",
  "events-private-callback-rejected": "side-effecting",
  "events-delivery-signature": "side-effecting",
  "events-webhook-id-equals-event-id": "side-effecting",
  "events-webhook-message-id": "side-effecting",
  "events-subscription-id-header": "side-effecting",
  "events-delivery-content-type": "side-effecting",
  "events-delivery-body-size": "side-effecting",
  "events-unsubscribe-twice": "side-effecting",
  // Opens a push stream.
  "events-push-delivery": "side-effecting",
  "events-push-heartbeat": "side-effecting",
  "chatgpt-readiness-webhook-listed": "passive",
  "chatgpt-readiness-protocol-version": "passive",
  "chatgpt-readiness-transport": "passive",
} as const satisfies EventsIntrusiveness;

/**
 * OAuth suite. The suite runs a full OAuth flow, so everything after it is
 * side-effecting. The two challenge checks send an unauthenticated request
 * and read published metadata, as the background authorization probe does.
 */
export const OAUTH_CHECK_INTRUSIVENESS = {
  verify_profile_shape: "side-effecting",
  verify_profile_stable: "side-effecting",
  verify_profile_id_opaque: "side-effecting",
  verify_profile_identity_stable_across_flows: "side-effecting",
  verify_profile_stable_after_refresh: "side-effecting",
  oauth_dcr_http_redirect_uri: "side-effecting",
  oauth_invalid_client: "side-effecting",
  oauth_invalid_authorize_redirect: "side-effecting",
  oauth_invalid_token: "side-effecting",
  oauth_token_validated_before_processing: "side-effecting",
  oauth_invalid_redirect: "side-effecting",
  oauth_token_format: "side-effecting",
  oauth_token_response_no_store: "side-effecting",
  oauth_authorization_response_single_code: "side-effecting",
  oauth_authorization_response_single_state: "side-effecting",
  oauth_unauthenticated_challenge: "read-only",
  oauth_resource_metadata_challenge: "read-only",
  oauth_as_metadata_status: "read-only",
  oauth_as_endpoints_https: "read-only",
  // Reads the URLs discovery already used.
  oauth_resource_urls_https: "read-only",
  // Reads the metadata responses discovery already fetched.
  oauth_as_metadata_json_object: "read-only",
  // Reads the metadata response discovery already fetched.
  oauth_as_metadata_content_type: "read-only",
  // Reads the metadata response discovery already fetched.
  oauth_as_metadata_issuer_match: "read-only",
  // Reads the sign-in callback and the metadata the run already has.
  oauth_iss_advertised_when_sent: "read-only",
  // Sends a made-up Mcp-Session-Id.
  oauth_stale_session_rejection: "side-effecting",
  // Refreshes the token and calls a tool the user picked.
  oauth_insufficient_scope_403: "side-effecting",
  // Spends the run's refresh token on a refresh.
  oauth_refresh_token_rotation: "side-effecting",
  // Spends the run's refresh token on a refresh for another server.
  oauth_token_audience_rejected: "side-effecting",
} as const satisfies Record<OAuthConformanceCheckId, DirectoryIntrusiveness>;

export const CHECK_INTRUSIVENESS: Readonly<
  Record<ConformanceSuiteKey, Readonly<Record<string, DirectoryIntrusiveness>>>
> = {
  protocol: PROTOCOL_CHECK_INTRUSIVENESS,
  apps: APPS_CHECK_INTRUSIVENESS,
  tasks: TASKS_CHECK_INTRUSIVENESS,
  events: EVENTS_CHECK_INTRUSIVENESS,
  oauth: OAUTH_CHECK_INTRUSIVENESS,
};

/** A check's level, or `undefined` for a ref this build does not know. */
export function checkIntrusiveness(
  ref: ConformanceCheckRef,
): DirectoryIntrusiveness | undefined {
  const separator = ref.indexOf(":");
  const suite = ref.slice(0, separator);
  const checkId = ref.slice(separator + 1);
  if (!Object.hasOwn(CHECK_INTRUSIVENESS, suite)) return undefined;
  const levels = CHECK_INTRUSIVENESS[suite as ConformanceSuiteKey];
  return Object.hasOwn(levels, checkId) ? levels[checkId] : undefined;
}

/**
 * Whether a check may run, or have its result recorded, without a person
 * starting it. Unknown refs are refused.
 */
export function isBackgroundSafeCheck(ref: ConformanceCheckRef): boolean {
  const level = checkIntrusiveness(ref);
  return level === "passive" || level === "read-only";
}

export class BackgroundCheckRefusedError extends Error {
  readonly ref: string;
  constructor(ref: string) {
    super(
      `Check ${ref} is not passive or read-only, so it runs only when a person starts a conformance run.`,
    );
    this.name = "BackgroundCheckRefusedError";
    this.ref = ref;
  }
}

/** Throws unless {@link isBackgroundSafeCheck}. */
export function assertBackgroundSafeCheck(ref: ConformanceCheckRef): void {
  if (!isBackgroundSafeCheck(ref)) throw new BackgroundCheckRefusedError(ref);
}
