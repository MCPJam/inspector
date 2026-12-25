import type { LaunchEngagement } from "../../shared/launch-engagement.js";
import type { ErrorOrigin } from "@mcpjam/sdk";
import type { RouteFailureHop } from "./route-error-report.js";
import type { ChatOrigin } from "./chat-origin.js";
import type { LogConvexId } from "./log-convex-id.js";
import type { OnboardingPhaseTimings, OnboardingTraceLastPhase } from "../../shared/onboarding-trace.js";
import type { PluginContextRefusedEvent } from "./context-refused-event.js";

export type Environment =
  | "prod"
  | "staging"
  | "preview"
  | "dev"
  | "local"
  | "test";

export type AuthType = "signedIn" | "guest" | "system" | "unknown";

export type ProjectRole =
  | "owner"
  | "admin"
  | "member"
  | "guest"
  | "editor"
  | "chat";

export type AccessLevel = "project_member" | "shared_chat";
export type Surface = "preview" | "share_link";
export type ServerTransport = "stdio" | "http";

interface CommonLogContext {
  admissionReason?: import("../../shared/admission-reasons.js").AdmissionReason;
  admissionPhase?: "recover" | "open" | "renew" | "unknown";
  leaseState?: "expired" | "closed" | "missing";
  event: LogEventName;
  timestamp: string;
  environment: Environment;
  release: string | null;
  component: string;
  durationMs?: number;

  authType: AuthType;
  /**
   * Whether the caller presented a bearer credential AT ALL, set by
   * `bearerAuthMiddleware` on every route it fronts. This is not "was the
   * caller authorized" — an invalid key, an unknown user and an orphaned key
   * are all `true`. It answers the one question a 401 count cannot: did
   * somebody's credential fail, or did nobody send one?
   *
   * The distinction is the difference between a customer outage and
   * background noise. A contracted pentest sweep (or any scanner) walks the
   * public API with no `Authorization` header and produces hundreds of
   * perfectly correct 401s; a real auth incident produces 401s from callers
   * who DID present something. Without this field both fingerprint as
   * "route 401" and the 4xx storm monitor cannot tell them apart — which is
   * exactly what happened on 2026-08-18, where a scan tripped the WARN and
   * triage had no query that could name the caller.
   *
   * Absent on routes that do not run `bearerAuthMiddleware`; monitors must
   * treat null as "unknown", never as "no credential".
   */
  credentialPresented?: boolean | null;
  userId?: string | null;
  userExternalId?: string | null;
  guestExternalId?: string | null;
  emailDomain?: string | null;
  orgId?: LogConvexId | null;
  orgPlan?: string | null;
  orgSeatQuantity?: number | null;
  orgCreatedBy?: string | null;
  projectId?: LogConvexId | null;
  projectRole?: ProjectRole | null;
  accessLevel?: AccessLevel | null;
  serverId?: LogConvexId | null;
  /** Not logged until a verified producer writes it. */
  sessionId?: string | null;
  scenarioId?: string | null;
  surface?: Surface | null;
  serverTransport?: ServerTransport | null;
  statusCode?: number | null;
}

export interface RequestLogContext extends CommonLogContext {
  requestId: string;
  route: string;
  /**
   * The handler pattern the request was headed for, when a middleware answered
   * before it ran. Only then does it differ from `route`, which names the
   * middleware's mount (`/api/web/*`).
   */
  targetRoute?: string;
  method: string;
  /**
   * The caller's `user-agent`, sanitized and capped.
   *
   * A LOG FIELD, never an identity. It is caller-supplied text: this server
   * already removed UA-derived attribution once because a client can write
   * whatever it likes there, and re-introducing it here is only safe while
   * nothing branches on it.
   *
   * Omitted rather than defaulted when the header is absent — a row with no
   * user-agent is a caller that sent none, which is not the same claim as
   * "unknown client" and should not be counted as one.
   */
  userAgent?: string;
}

export interface SystemLogContext extends CommonLogContext {
  /** Code-owned setup outcomes only; arbitrary model/server text is excluded. */
  setupReason?:
    | "timeout"
    | "transport_failed"
    | "model_failed"
    | "no_eligible_write_tools"
    | "invalid_model_report"
    | "model_reported_missing"
    | "unsupported_claim"
    | "entity_record_limit"
    | "call_record_limit"
    | "write_errored";
  requestId: null;
  route: null;
  method: null;
  authType: "system" | "unknown";
}

export type BaseLogContext = RequestLogContext | SystemLogContext;

/**
 * A failure that HTTP status cannot see: an SSE `{type:"error"}` chunk after
 * 200 headers, or a JSON-RPC error envelope returned over HTTP 200. The
 * middleware's streaming branch returns before any `http.request.failed` /
 * `http.request.completed` emission, so a request gets exactly one of the
 * HTTP events OR (possibly) this one — never both. Registered in BOTH event
 * maps: chat requests emit through `getRequestLogger` (full request
 * envelope), while evals/swarm engine runs emit through `getSystemLogger`
 * (`requestId: null`, omitted-not-fabricated).
 *
 * Emitted only via `server/utils/stream-failure-reporter.ts`, which runs
 * `reportRouteFailure` first — so `origin` here is always the EFFECTIVE
 * value the Sentry capture decision was made on (post `mcpjam_internal`
 * promotion), the same axis as `http.request.failed.origin`.
 */
type RouteOperationFailedFields = {
  /** How the failure was carried to the client. */
  transport: "http_stream" | "rpc_envelope";
  /**
   * Stable catch-site id, e.g. "mcp.chat-v2.backend-stream". The same string
   * `reportRouteFailure` tags Sentry with (as `route:${source}`).
   */
  source: string;
  /**
   * Whose hop failed, as declared at the call site.
   *
   * Imported from `route-error-report.ts` rather than re-listed. A hand-copied
   * union here is a literal list `tsc` only checks at the ONE call site that
   * builds this payload — every other consumer (an APL query, a monitor
   * predicate) silently disagrees with the source of truth, and a new hop
   * looks like a compile error in the reporter rather than in this file.
   */
  hop: RouteFailureHop;
  /** Effective origin from the capture decision — see the doc block above. */
  origin: ErrorOrigin;
  /** Catalog slug behind `origin`, e.g. `transport/econnrefused`. */
  slug?: string;
  /**
   * Structured code when one exists: a backend denial code
   * ("user_rate_limit"), a JSON-RPC error code as a string ("-32000"), or a
   * route ErrorCode. Omitted otherwise.
   */
  errorCode?: string;
  /** Capped at 500 chars; scrubbed by scrubLogPayload on emit. */
  errorMessage: string;
  /** rpc_envelope only: the JSON-RPC method that failed ("tools/call", …). */
  rpcMethod?: string;
};

export type RequestEventMap = {
  "eval.import.environment_selection.failed": {
    projectId: string;
    suiteId: string;
    reason: "ENVIRONMENT_REQUIRED";
  };
  /**
   * 4xx responses land here, not on `http.request.failed` — a 4xx is a
   * declared client outcome, not a server failure. But "declared outcome"
   * does not mean "uninteresting": an abnormal RATE of one class (the 401
   * half of the 2026-08-06 incident, a 429 storm from our own guard) is an
   * incident signal, and the class monitors fingerprint on
   * `coalesce(errorMessage, errorCode, route+status)`. The optional error
   * fields below exist so 4xx classes are sliceable by typed code and
   * origin instead of collapsing into one `route 401` bucket per route.
   * They are populated only for status >= 400.
   */
  "http.request.completed": {
    statusCode: number;
    errorCode?: string;
    errorMessage?: string;
    origin?: ErrorOrigin;
    slug?: string;
  };
  /**
   * `errorCode` is the route's own `ErrorCode` (SERVER_UNREACHABLE, TIMEOUT, …)
   * whenever one is known, and only falls back to a `classifyError` bucket for
   * genuinely uncaught throws. `errorMessage` carries the scrubbed text —
   * without it a 5xx is only ever "something failed", which is what made the
   * hosted connect 502s undiagnosable.
   */
  "http.request.failed": {
    statusCode: number;
    errorCode: string;
    errorMessage?: string;
    /**
     * Whose fault the failure was, per the SDK error-origin taxonomy, when
     * the failing route produced a normalized describe-error block.
     *
     * This is the measurement half of the error-origin work. Sentry capture is
     * deliberately restricted to `origin: "mcpjam"`; every other bucket —
     * above all `ambiguous`, which holds the whole timeout/reset/fetch-failure
     * family — is counted here instead, at no issue-tracker cost. Promoting a
     * bucket into the paging path should be argued from this field.
     */
    origin?: ErrorOrigin;
    /** Catalog slug behind `origin`, e.g. `transport/econnrefused`. */
    slug?: string;
    /**
     * Which hop failed, as declared at the catch site — orthogonal to
     * `origin`, which says who must act.
     *
     * `origin` alone cannot carry this. `ambiguous` is the catalog refusing to
     * guess from the wire shape, and it is the right refusal: the same
     * `transport/fetch_failed` is produced by a user's dead server and by
     * MCPJam's own OAuth-metadata proxy. Only the catch site knows which
     * boundary it wrapped, and until now it told nobody but Sentry —
     * `route-error-report.ts` maps `user_server_hop` to `undefined`, so the
     * one declaration that means "not ours" was recorded nowhere.
     *
     * ABSENT MEANS UNKNOWN, NEVER "the user's". A monitor that treats a
     * missing `hop` as an exclusion re-creates the blindness this field
     * exists to remove; consumers must test `origin == "mcpjam"` first and
     * only then let a hop exclude a row.
     */
    hop?: RouteFailureHop;
  };
  "http.stream.opened": { statusCode: number };
  /**
   * Lifecycle, not failure: every wrapped stream emits exactly one of these,
   * whatever ends it. `outcome` is the only record of HOW a streaming
   * response died — the middleware's streaming branch returns before any
   * `http.request.failed`/`completed` emission, and a producer error or a
   * client disconnect used to skip the old flush()-only hook entirely,
   * leaving zero rows for the most common streaming failure. Aborts are
   * deliberately an `outcome` here and never a failure event: a user closing
   * a tab is normal operation, but its rate is a useful denominator.
   */
  "http.stream.closed": {
    statusCode: number;
    durationMs: number;
    outcome: "completed" | "aborted" | "errored";
    /** errored only; capped at 500 chars, scrubbed on emit. */
    errorMessage?: string;
  };
  "mcp.oauth.proxy.failed": {
    targetUrlHost: string;
    oauthPhase: "metadata" | "proxy" | "token";
    errorCode: string;
    statusCode?: number;
  };
  "tunnel.created": {
    tunnelKind: "shared" | "server";
    tunnelDomain: string;
    existed: boolean;
    credentialIdPresent?: boolean;
  };
  "tunnel.creation_failed": {
    tunnelKind: "shared" | "server";
    errorCode: string;
    credentialIdPresent?: boolean;
    tunnelDomain?: string;
  };
  "tunnel.record_failed": {
    tunnelKind: "shared" | "server";
    tunnelDomain?: string;
    errorCode: string;
  };
  "tunnel.rotated": {
    tunnelKind: "shared" | "server";
    tunnelDomain?: string;
    full?: boolean;
  };
  "tunnel.rotation_failed": {
    tunnelKind: "shared" | "server";
    errorCode: string;
    tunnelDomain?: string;
  };
  // One event per JSON-RPC request arriving through an active tunnel
  // (never for local UI calls). `path` is scrubbed of bearer secrets by
  // the request logger's URL scrubbing before emission.
  "tunnel.request": {
    tunnelKind: "shared" | "server";
    rpcMethod?: string;
    path: string;
  };
  /**
   * An environment's MATERIALIZED secrets were resolved for a turn that has no
   * project-provisioned sandbox to receive them, so they were not delivered.
   *
   * Deliberate — a materialized value only ever lands in a box the project
   * provisioned — but silent until this event: the operational question is "is
   * anyone selecting materialized secrets on a path that cannot use them?", and
   * it needs an answer that is queryable rather than grep-able.
   *
   * COUNT ONLY, never a name and never a value. This row is one scrubber miss
   * away from being the leak the feature exists to prevent, and the count is
   * the whole of what the question needs.
   */
  "chat.secrets.undelivered": {
    secretCount: number;
    isScenarioSession: boolean;
  };
  /**
   * Built-in tool ids a chat request asked for that the turn did not get
   * (MJ-008): unknown ids, ids outside the host or project configuration, and
   * workspace operations the caller's project role does not allow.
   *
   * `toolIds` holds catalog names only. An unknown id is free text from the
   * request body, so it is counted in `unknownCount` and never echoed.
   */
  "chat.builtin_tools.withheld": {
    toolIds: string[];
    unknownCount: number;
    reasons: string[];
    targetKind: "adhoc" | "host" | "environment" | "scenario";
  };
  /**
   * A Playground chat turn on a harness host is running a model the harness
   * × model evidence table has not verified for the harness's runtime version
   * (`shared/harness-model-support.ts`). Chat runs it (evals and swarms refuse
   * it); this makes "which unverified pairs are people actually running" a
   * query rather than a grep.
   */
  "chat.harness_model_unverified": {
    harness: string;
    modelId: string;
    reason: string;
  };
  /**
   * A chat continuation was refused before any model call or MCP connection
   * (`server/utils/agent-loop-guard.ts`): the user message's step budget was
   * already spent, or the model's call to one tool had its input rejected in
   * each of the last few steps. The browser stops resuming on the refusal, so
   * a steady rate from one session is an old tab that has not reloaded yet.
   *
   * Counts and the tool's name only — never message content.
   */
  "agent.loop_guard.tripped": {
    surface: "mcpjam_agent" | "chat_v2";
    reason: "step_limit" | "repeated_tool_input_error";
    steps: number;
    maxSteps: number;
    toolName?: string;
  };
  "chat.session.persist.failed": {
    failureKind:
      | "timeout"
      | "http_error"
      // A 2xx whose body could not be read, or carried no version. Distinct
      // from http_error: the request succeeded, the contract did not.
      | "protocol_error"
      | "exception"
      | "version_conflict";
    // The ingest's HTTP status. Not `statusCode`: a streamed turn's request
    // context already holds the route's 200, and context wins over payload.
    ingestStatusCode?: number;
    /**
     * Sanitized, length-capped excerpt of the ingest's response body (see
     * `sanitizeDiagnosticText`: secrets, emails and bearer tokens are redacted
     * and it is truncated). Carried mainly for 4xx, where the body text names
     * the misconfiguration and is the difference between a diagnosable failure
     * and a bare status code.
     */
    responsePreview?: string;
    sourceType?: "scenario" | "direct" | "eval" | "swarm" | "event";
    // Product-surface discriminator carried alongside sourceType so PostHog
    // can pivot persist failures by surface without rejoining to chatSessions.
    // Not `origin`: strict-log keeps that name for the ErrorOrigin enum on
    // `http.request.failed` / `route.operation.failed` and drops these values.
    // Keep the `ChatOrigin` values inline: the telemetry catalog generator
    // reads only literal unions, and a field without a rule is dropped.
    chatOrigin?:
      | "playground"
      | "mcpjam_agent"
      | "scenario"
      | "eval"
      | "swarm"
      | "api"
      | "event"
      | "readiness";
  };
  "chat.partial_turn.persist": import("./log-events/partial-turn-persist.js").ChatPartialTurnPersistEvent;
  /**
   * The backend accepted the request but declined the write, judging the
   * transcript a replay. Previously invisible — the turn was dropped and
   * nothing recorded it — which is how hosted turns went missing for months.
   * Its own event so the silent-drop class is measurable rather than inferred.
   */
  "chat.session.persist.skipped": {
    sourceType?: "scenario" | "direct" | "eval" | "swarm" | "event";
    // Kept through the inline union on `.failed`: catalog rules are per field name.
    chatOrigin?: ChatOrigin;
    /** False means the payload had no idempotency key to dedupe on. */
    hasTurnId: boolean;
  };
  "widget.resource.served": {
    widgetType: "mcp_apps" | "chatgpt_apps";
    resourceUri: string;
    cspMode: "permissive" | "widget-declared";
    mimeTypeValid?: boolean;
    /**
     * Whether the inspector injected the OpenAI Apps SDK
     * `window.openai` shim into the served HTML. Helps audit
     * which hosts are flipping the compat flag in practice.
     */
    injectedOpenAiCompat?: boolean;
  };
  "widget.resource.failed": {
    widgetType: "mcp_apps" | "chatgpt_apps";
    resourceUri?: string;
    cspMode?: "permissive" | "widget-declared";
    errorCode: string;
  };
  /**
   * Per-step timings of one plugin App request (activation open/execute, App
   * tool calls). `spans` aggregates each step: backend admission reads, target
   * authorization, MCP connect/initialize, tools/list, resources/read, durable
   * control and receipt writes, and the tool call. Durations only; no content.
   */
  "plugin.instance.request.timing": {
    action: string;
    statusCode: number;
    totalMs: number;
    spans: Record<string, { count: number; totalMs: number; maxMs: number }>;
  };
  /** An App context update refused before anything was stored. */
  "plugin.instance.context.refused": PluginContextRefusedEvent;
  /**
   * One onboarding turn from request to terminal result. `phases` holds ms
   * since the request. The strict boundary hashes correlation IDs and keeps
   * known phase timings, never skill text, credentials or tool arguments.
   */
  "plugin.onboarding.turn": {
    attemptId: string;
    pluginVersionId: string;
    outcome: "success" | "error" | "cancelled";
    code?: string;
    statusCode: number;
    totalMs: number;
    phases: OnboardingPhaseTimings;
    unavailableServers: number;
  };
  /** The same turn, unfinished when its watchdog fired: where it stopped. */
  "plugin.onboarding.turn.stalled": {
    attemptId: string;
    pluginVersionId: string;
    lastPhase: OnboardingTraceLastPhase;
    elapsedMs: number;
    phases: OnboardingPhaseTimings;
  };
  "mcp.tool.execution.failed": {
    toolName: string;
    serverId?: string;
    errorCode: string;
  };
  // Project Computers terminal bridge (routes/web/computer-terminal.ts): the
  // PTY could not be brought up after a successful token handshake (sandbox
  // resume failed, envd unreachable, PTY create error, ...).
  "computer.terminal.pty_open_failed": {
    computerId: string;
    errorCode: string;
  };
  "computer.terminal.input_failed": { errorCode: string };
  // Saved browser profile download (routes/web/browser-profile-download.ts,
  // MJ-005): the archive could not be served. `stage` is the hop that failed,
  // `lookup` (the backend's owner check) or `archive` (reading the archive).
  // `statusCode` is the upstream answer, when there was one.
  "browser_profile.download.failed": {
    stage: "lookup" | "archive";
    statusCode?: number;
    errorMessage?: string;
  };
  // Swarm AI generation (routes/web/swarm-generate.ts): the backend
  // /swarms/* endpoint answered with a server error. The upstream message is
  // deliberately NOT forwarded to the caller (it carries the deployment URL),
  // so this event is the only record of what the backend actually said.
  // `errorCode` is the backend envelope's own `code` when it sent one
  // ("mcpjam_config_error", "provider_error", …) and "upstream_server_error"
  // otherwise. The caller sees the envelope's `requestId` in the masked copy,
  // so a screenshot of the error resolves to this row.
  "swarm.generation.upstream_failed": {
    statusCode: number;
    errorCode: string;
  };
  // Sign-out session revocation (routes/web/auth-session.ts, MJ-011): the
  // backend did not acknowledge a durable record of the revocation in time.
  // This replica already refuses the session; `status` says whether retries
  // were scheduled ("pending") or could not be ("failed"). The sign-out itself
  // still completed.
  "auth.session.revoke_incomplete": {
    reason: "failed" | "timeout";
    status: "pending" | "failed";
  };
  // Same route: Convex refused the sign-out's own token (401), so no durable
  // record was written and no retry was scheduled. Expected for an expired
  // token; a burst of them means Convex stopped accepting AuthKit tokens.
  "auth.session.revoke_refused": Record<string, never>;
  // A signed-in WorkOS user with no MCPJam account reached /api/v1, usually
  // from the hosted MCP server or the CLI (middleware/provision-signed-in-account.ts).
  "auth.account.created": Record<string, never>;
  // Creating that account failed; the request ran without it.
  "auth.account.create_failed": { reason: "refused" | "timeout" };
  "route.operation.failed": RouteOperationFailedFields;
  /**
   * API key lifecycle (routes/web/api-keys.ts). `workosKeyId` is the WorkOS
   * key's id, never its value.
   *
   * WorkOS rejected `expires_at` when a key was created, so the key was minted
   * without it. It still expires: the org binding carries the same instant
   * and the bearer middleware enforces it. Any row here means WorkOS-native
   * expiry is not in effect for new keys.
   */
  "apikey.expiry.workos_refused": { statusCode: number };
  /**
   * The backend capped an organization's key inventory, so the page listed
   * only part of it (and says so to the admin).
   */
  "apikey.inventory.truncated": { listed: number };
  /**
   * An owner or admin revoked a key bound to their organization, from the
   * organization inventory or by key id (`DELETE /api/web/api-keys/:id`).
   * `alreadyRevoked`: WorkOS no longer had the key. `bindingCleanupFailed`:
   * the key is gone at WorkOS but its org binding was not removed, so the
   * backend has not written the revoke's audit row either. The binding is
   * inert, and revoking the same key id again removes it and writes the row.
   */
  "apikey.admin_revoke.completed": {
    workosKeyId: string;
    alreadyRevoked: boolean;
    bindingCleanupFailed: boolean;
    /**
     * Tries at removing the binding, at most 3: a transport failure or a
     * backend 5xx is retried. When `bindingCleanupFailed`, the event also
     * carries the last cause and is reported to Sentry.
     */
    bindingCleanupAttempts: number;
    bindingStatus?: number;
  };
  /**
   * No authorization decision could be had for an admin revoke (backend
   * unreachable, or one without the route yet), so nothing was revoked.
   */
  "apikey.admin_revoke.unavailable": {
    workosKeyId: string;
    errorMessage: string;
  };
  /**
   * An own-key mint, list or revoke sent to the backend's `/web/api-keys`
   * routes got no usable answer (unreachable, timed out, or not its JSON), so
   * the request failed rather than run again in the Inspector.
   */
  "apikey.backend.unavailable": {
    method: "GET" | "POST" | "DELETE";
    statusCode?: number;
    errorMessage?: string;
  };
};

export type SystemEventMap = {
  telemetry_canary: Record<string, never>;
  "server.shutdown.drain": import("./log-events/shutdown-drain.js").ShutdownDrainEvent;
  /** One per start: `web` runs no claim loops; `worker` and `all` do. */
  "server.process_role": { role: "all" | "web" | "worker" };
  llm_spend_unattested_ip_pooled: Record<string, never>;
  "model_catalog.refresh.failed": {
    reason: "fetch_failed" | "invalid_catalog";
  };
  "mcp_app.resource_read.failed": import("./log-events/mcp-app-resource-read.js").McpAppResourceReadFailedEvent;
  "caniuse_mcp.tool_call": import("./log-events/caniuse-mcp.js").CaniuseMcpToolCallEvent;
  /** A request the MCP handler refused before a tool ran. */
  "caniuse_mcp.request_rejected": Record<string, never>;
  "harness.timing": import("./log-events/harness-timing.js").HarnessTimingEvent;
  "harness.bootstrap": Record<string, never>;
  "harness.turn.failed": Record<string, never>;
  /**
   * A chunk the backend streamed that the browser's AI SDK would reject, so
   * the stream handler dropped it instead of forwarding it. Forwarded, one
   * such chunk kills the whole turn client-side ("Type validation failed").
   *
   * Exists because of the 2026-10-05 P1: the backend moved to AI SDK 7, its
   * Anthropic provider started emitting `{type:"custom"}` on every step, the
   * AI SDK 6 client rejected it, and every hosted Anthropic chat died with
   * nothing in #mcpjam-alerts. Any row here is protocol drift between the
   * backend and this build's `ai` version; the Axiom monitor fires on one.
   *
   * Field NAMES only, never values: a chunk carries model output.
   */
  "chat.stream.chunk_rejected": {
    chunkType: string;
    fields: string[];
  };
  "mcp.connection.closed_with_pending_requests": { errorCode: string };
  /**
   * Auto-negotiation outcome, one line per connection attempt. Carries the
   * full dimension set — configured mode + negotiated era + transport +
   * surface + outcome + failure class — and no request payloads.
   * Low-cardinality by construction.
   */
  "mcp.connection.negotiated": {
    surface: string;
    serverId: string;
    transport: "http" | "stdio";
    configuredMode: "auto" | "modern-pin" | "legacy" | "legacy-first";
    outcome: "connected" | "failed";
    negotiatedEra?: "legacy" | "modern";
    negotiatedProtocolVersion?: string;
    failureClass?: string;
  };
  "process.unhandled_rejection": { errorCode: string };
  "process.uncaught_exception": { errorCode: string };
  "process.vitals": import("./log-events/process-vitals.js").ProcessVitalsEvent;
  /**
   * Aggregated socket-level failure counters, one line per flush interval
   * (see utils/socket-diagnostics.ts). These are connections that died before
   * Node parsed a request line, so they produce NO `http.request.*` event —
   * this is the only signal that they happened at all. Buckets are a fixed
   * set, so cardinality cannot grow with traffic. Never emitted per socket:
   * a reset storm must cost one row per interval, not one row per connection.
   */
  "http.socket.client_error": {
    total: number;
    econnreset: number;
    epipe: number;
    etimedout: number;
    econnaborted: number;
    parseError: number;
    headerOverflow: number;
    other: number;
  };
  // Aggregated PostHog relay proxy counters, one line per flush interval
  // (see routes/relay.ts). Low-cardinality by construction; never emitted
  // per-request.
  "launch.engagement": LaunchEngagement;
  "relay.stats": {
    requests: number;
    res2xx: number;
    res3xx: number;
    res4xx: number;
    res5xx: number;
    upstream4xx: number;
    upstream5xx: number;
    timeouts: number;
    upstreamErrors: number;
    bodyLimitRejects: number;
    rateLimitRejects: number;
    projectRejects: number;
    busyRejects: number;
    /** Requests forwarded with at least one event under a restricted policy. */
    privacyMasked: number;
    /** Requests refused outright: nothing the policy allows was left to forward. */
    privacyRejected: number;
    /** Requests with at least one event whose policy was unresolved. */
    privacyUnresolved: number;
    /** Replay events the policy did not allow, dropped from forwarded requests. */
    privacyReplayDropped: number;
    /** Requests refused because an event or metric could not be shown clean. */
    scrubDrops: number;
    /** Replay events dropped: they carried a credential URL. */
    replayCredentialDrops: number;
    /** Replay events dropped: their nested data could not be decoded. */
    replayUndecodableDrops: number;
    latencyP50Ms: number;
    latencyP95Ms: number;
  };
  "route.operation.failed": RouteOperationFailedFields;
};

export type LogEventName = keyof RequestEventMap | keyof SystemEventMap;

export type RequestEventPayload<E extends keyof RequestEventMap> =
  RequestLogContext & { event: E } & RequestEventMap[E];

export type SystemEventPayload<E extends keyof SystemEventMap> =
  SystemLogContext & { event: E } & SystemEventMap[E];

// Resolve ENVIRONMENT per call (no module-level cache) so changes to
// process.env in tests or after a config reload take effect on the next emit.
// The "missing in production" warning still fires only once via warnedMissingEnv.
let warnedMissingEnv = false;

const ALLOWED_ENVIRONMENTS: Environment[] = [
  "prod",
  "staging",
  "preview",
  "dev",
  "local",
  "test",
];

/**
 * Spellings of an environment that mean one of {@link ALLOWED_ENVIRONMENTS}.
 *
 * The Railway production environment sets `ENVIRONMENT=production`, which is
 * not `prod` and so was rejected by the allowlist below — the value was
 * discarded and the answer came from the `NODE_ENV` fallback instead, which
 * happens to be `prod` and hid the mismatch. Two things made that worth fixing
 * rather than leaving: the fallback's warning says "ENVIRONMENT not set", so
 * everyone reading logs was told the variable was missing when it was merely
 * misspelled; and it left `ENV NODE_ENV=production` in the Dockerfile
 * load-bearing for which platform MCP worker we dial, where dropping that line
 * would silently resolve `dev` and point production's first-party servers at
 * `http://localhost:8787`.
 */
const ENVIRONMENT_ALIASES: Record<string, Environment> = {
  production: "prod",
  development: "dev",
};

export function resolveEnvironment(): Environment {
  // TRIMMED ONCE, then used for both lookups. Trimming only the alias branch
  // left `ENVIRONMENT=" prod "` falling through to the `dev` default while
  // `" production "` resolved — the same silent misclassification this alias
  // exists to remove, reintroduced one branch over.
  const fromEnv = process.env.ENVIRONMENT?.trim();
  if (fromEnv && ALLOWED_ENVIRONMENTS.includes(fromEnv as Environment)) {
    return fromEnv as Environment;
  }
  const aliased = fromEnv ? ENVIRONMENT_ALIASES[fromEnv] : undefined;
  if (aliased) {
    return aliased;
  }
  if (process.env.NODE_ENV === "test") return "test";
  if (process.env.NODE_ENV === "production") {
    if (!warnedMissingEnv) {
      warnedMissingEnv = true;
      process.stderr.write(
        "[logging] ENVIRONMENT not set in production; defaulting to 'prod'\n"
      );
    }
    return "prod";
  }
  return "dev";
}

/**
 * Baked into the bundle by `server/tsup.config.ts` (`define`). MUST stay a
 * literal `process.env.X` member expression — esbuild's `define` is a
 * syntactic substitution and cannot see through a dynamic
 * `process.env[name]` lookup. Under tsx in dev the define is absent and this
 * reads the real environment, where npm provides `npm_package_version`.
 *
 * This is the canonical copy; `server/sentry.ts` (release tag) and
 * `server/utils/health-payload.ts` (`/health` version) resolve through it so
 * the three surfaces can never disagree about what build is running.
 */
const BAKED_VERSION = process.env.MCPJAM_INSPECTOR_VERSION;

function blankToNull(value: string | undefined): string | null {
  // Container platforms materialize a declared-but-unset variable as "",
  // which ?? does not catch.
  return value === undefined || value.trim() === "" ? null : value;
}

export function resolveAppVersion(): string | null {
  return (
    blankToNull(BAKED_VERSION) ?? blankToNull(process.env.npm_package_version)
  );
}

/**
 * The git-sha vars only exist on repo-connected builds. Production deploys
 * via `railway up` (a directory upload with no git metadata), so neither is
 * set there and every prod row carried `release: null` — which made the
 * "did a deploy cause this?" triage step in the alert runbooks impossible.
 * The baked package version is the fallback: prod deploys are releases, so
 * version boundaries ARE deploy boundaries, and it matches what `/health`
 * reports, so log rows and the canary correlate directly.
 */
export function resolveRelease(): string | null {
  return (
    blankToNull(process.env.RAILWAY_GIT_COMMIT_SHA) ??
    blankToNull(process.env.GIT_SHA) ??
    resolveAppVersion()
  );
}
