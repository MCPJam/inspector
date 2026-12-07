import type {
  ConformanceRunOutcome,
  ConformanceSkipReason,
} from "../conformance-outcome.js";
import type { ConformanceProfileStamp } from "../conformance-profile.js";
import type { WireObservationRecorder } from "./wire-observations.js";
import type { RawHttpResult } from "./raw-http.js";
import type {
  ManagedMcpClient,
  MCPClientManager,
} from "../mcp-client-manager/index.js";
import type { McpProtocolVersion } from "../mcp-client-manager/mcp-protocol-version.js";
import type { Tool } from "@modelcontextprotocol/client";
import type { MCPLoggingCapabilityProbe } from "./logging-capability-probe.js";
import type { MCPPromptOverride } from "./prompt-override-types.js";
import type { MCPCheckCategory } from "./check-categories.js";
export { MCP_CHECK_CATEGORIES, type MCPCheckCategory } from "./check-categories.js";

export const MCP_CHECK_IDS = [
  "server-initialize",
  "ping",
  "logging-set-level",
  "logging-capability-declared",
  "completion-complete",
  "completions-capability-declared",
  "capabilities-consistent",
  "tools-list",
  "tools-input-schemas-valid",
  // SEP-2243 (2026-07-28): `x-mcp-header` declarations are part of the tool
  // DEFINITION's validity, not of any one call — a conforming client "MUST
  // treat the tool definition as invalid" when a declaration breaks any of the
  // constraints. Modern-only, because the annotation has no meaning before
  // 2026-07-28: flagging it on a 2025 run would invent a requirement.
  "tools-x-mcp-header-declarations-valid",
  "prompts-list",
  "prompt-embedded-resource-uri-valid",
  "prompt-embedded-resource-mime-type",
  "prompt-embedded-resource-text-or-blob",
  "resources-list",
  "resource-custom-uri-scheme-rfc3986",
  "protocol-invalid-method-error",
  "localhost-host-rebinding-rejected",
  "server-sse-polling-session",
  "server-sse-streams-functional",
  // Streamable HTTP transport MUSTs stated verbatim by the 2025 revisions:
  // an accepted notification-only POST answers `202 Accepted` with no body,
  // a refusal answers with an HTTP error, a GET opens an SSE stream or answers
  // 405, and a minted session id contains only visible ASCII (0x21–0x7E).
  // These checks use 2025 transport mechanics and only run on those revisions.
  "notification-post-accepted",
  "get-stream-or-405",
  "session-id-visible-ascii",
  // Every revision, 2025-03-26 through 2026-07-28: the response to a JSON-RPC
  // request MUST carry `Content-Type: application/json` or `text/event-stream`
  // — the CHOICE between them is the server's, so this asserts membership only.
  "post-response-content-type",
  // Phase 7 §15.3 — modern (2026-07-28) MUST checks. New ids rather than
  // reused legacy ones: each asserts a requirement that did not exist (or
  // changed materially) in the 2025 era, so a shared id would make a legacy
  // report and a modern report mean different things under the same name.
  "modern-client-handshake",
  "modern-server-discover",
  "modern-declared-list-answered",
  "modern-result-type-present",
  "modern-result-type-known",
  "modern-cacheable-result-hints",
  // The caching utility as SHIPPED in 2026-07-28, which is deeper than the
  // original SEP-2549 reading `modern-cacheable-result-hints` encodes: six
  // cacheable operations rather than four, a typed `ttlMs`/`cacheScope`
  // contract, and page-to-page scope stability. New ids rather than a widened
  // old one — widening a scored check silently re-grades every server that was
  // green under the narrower reading.
  "modern-cache-hint-coverage",
  "modern-cache-hint-values-valid",
  "modern-cache-scope-stable-across-pages",
  "modern-protocol-version-header-mismatch",
  "modern-method-header-mismatch",
  "modern-name-header-mismatch",
  "modern-unsupported-version-error",
  // SEP-2243 header cases the mismatch checks above do not reach: a MISSING
  // required standard header is a distinct validation-failure condition from a
  // present-but-wrong one, and the case-insensitivity rule is an ACCEPTANCE
  // MUST rather than a rejection MUST.
  "modern-missing-method-header-rejected",
  "modern-header-names-case-insensitive",
  "modern-undeclared-capability-error",
  "modern-removed-methods-not-found",
  "modern-resource-not-found-invalid-params",
  // SEP-2164's other half: the right error CODE and a non-ambiguous answer are
  // separate obligations, and a server can satisfy one without the other.
  "modern-resource-read-no-empty-contents",
  // Fixture-gated: the only way to observe a declared `outputSchema` being
  // honored is to CALL the tool, and no advertised metadata says which tools
  // are safe to call. Skips with an explanation when no fixture is supplied.
  "modern-tool-output-schema-conformant",
  "modern-logs-require-log-level",
  "modern-subscription-ack-precedes-notifications",
  "modern-subscription-filter-and-tagging",
  // The one check whose subject is the RUN rather than a probe of its own: it
  // sends nothing and grades every message the other families already made the
  // server say against the revision's published JSON Schema. Both eras — each
  // revision ships its own schema, so the requirement is the same statement on
  // either wire and only the document changes.
  "wire-schema-valid",
] as const;

export type MCPCheckId = (typeof MCP_CHECK_IDS)[number];

export type MCPCheckStatus = "passed" | "failed" | "skipped";

/** @see {@link ConformanceSkipReason} — the vocabulary is shared by every suite. */
export type MCPCheckSkipReason = ConformanceSkipReason;

/** @see {@link ConformanceRunOutcome} — the vocabulary is shared by every suite. */
export type MCPRunOutcome = ConformanceRunOutcome;

/**
 * Protocol era a conformance run targets. Derived once in
 * {@link NormalizedMCPConformanceConfig} from the pinned `protocolVersion`
 * (via `isStatelessProtocolVersion`): a stateless/2026-era pin ⇒ `"modern"`,
 * an absent or stateful pin ⇒ `"legacy"`. An absent pin therefore reproduces
 * byte-identical legacy behavior.
 */
export type MCPCheckEra = "legacy" | "modern";

/**
 * Era membership for a check: a NON-EMPTY list. Typing it as a non-empty tuple
 * is the second half of the §15.1 exhaustiveness guarantee — `CHECK_ERAS` is
 * already total over `MCPCheckId`, and this makes `[]` (a check that silently
 * applies to no era, i.e. is dead everywhere) a compile error too.
 */
export type MCPCheckEras = readonly [MCPCheckEra, ...MCPCheckEra[]];

/**
 * Era of every protocol version the SDK can be pinned to — the version half of
 * the §15.1 registry.
 *
 * `satisfies Record<McpProtocolVersion, MCPCheckEra>` makes this map TOTAL over
 * `MCP_PROTOCOL_VERSIONS`: adding a supported protocol version is therefore a
 * compile-time obligation to state which era's check set it runs, instead of
 * silently inheriting "unknown ⇒ legacy". Derivation from
 * `isStatelessProtocolVersion` is deliberately NOT used here — that predicate
 * answers "not on the stateful list", which is the wrong default for a version
 * nobody has classified yet.
 */
export const PROTOCOL_VERSION_ERAS = {
  "2025-03-26": "legacy",
  "2025-06-18": "legacy",
  "2025-11-25": "legacy",
  "2026-07-28": "modern",
} as const satisfies Record<McpProtocolVersion, MCPCheckEra>;

/** Every classified protocol version, for exhaustiveness assertions. */
export const MCP_PROTOCOL_VERSION_ERA_IDS = Object.keys(
  PROTOCOL_VERSION_ERAS
) as McpProtocolVersion[];

/**
 * Single source of truth mapping each check to the eras it applies to.
 * Consumed by BOTH tracks — the client-backed checks (via `eraGate` in the
 * runner) and the raw-HTTP checks (protocol/security/transport runners) —
 * so era membership is never duplicated or allowed to drift between them.
 * Phase 7 (modern MUST checks) reuses this map rather than re-deriving.
 *
 * Classification rationale:
 *   - Legacy-only checks assert 2025-era wire mechanics that do not exist in
 *     the sessionless 2026 era: the `initialize` handshake
 *     (`server-initialize`), the stateful session id + concurrent POST/SSE
 *     stream semantics (`server-sse-*`),
 *     and consistency/health probes (`capabilities-consistent`, `ping`) whose
 *     modern equivalents are Phase 7 work.
 *   - Both-era checks either self-skip on an unadvertised capability
 *     (`completion-complete`), probe without that gate to apply per-response
 *     grading (`completions-capability-declared`), or assert primitive
 *     surface / generic JSON-RPC behavior that is era-agnostic
 *     (`tools-list`, `tools-input-schemas-valid`, `prompts-list`,
 *     `resources-list`, `protocol-invalid-method-error`).
 *   - `tools-x-mcp-header-declarations-valid` is modern-only WITHOUT a
 *     `modern-` prefix: it belongs to the tools family (it judges tool
 *     definitions a `tools/list` already returned, sending no probe), but
 *     `x-mcp-header` has no meaning before 2026-07-28, so asserting it on a
 *     2025 run would invent a requirement the revision never stated.
 *
 * `localhost-host-rebinding-rejected` runs on BOTH eras: 2026-07-28 states the
 * Origin MUST and its 403 in the same words as 2025-11-25. On a modern run its
 * probe is a stateless `server/discover` instead of `initialize`.
 *
 * Phase 7 additions:
 *   - The `modern-*` checks are modern-only. On a legacy run they era-skip, so
 *     a legacy report keeps exactly the statuses it had before this phase.
 *   - `capabilities-consistent` is promoted to BOTH eras: the requirement
 *     ("what you advertise is what you expose") is unchanged by the era, only
 *     the transport that carries the advertisement is (initialize ⇒
 *     server/discover), so the id is preserved rather than renamed.
 *   - `server-initialize` and `ping` STAY legacy-only: `initialize` and `ping`
 *     were removed from the 2026 wire (a modern server answers -32601), so on
 *     a modern run they are era-skipped and `modern-client-handshake` /
 *     `modern-removed-methods-not-found` carry the equivalent evidence.
 *   - The three `modern-subscription-*` checks are modern-only for the
 *     strongest possible reason: `subscriptions/listen` does not exist on the
 *     2025 wire at all, so there is nothing for them to assert on a legacy
 *     run. They observe ONE real listen stream (see `raw-listen.ts`) and skip
 *     — never fail — when the server advertises nothing subscribable, refuses
 *     to open a stream, or keeps the subscription open past the observation
 *     window (a graceful close is server-initiated and cannot be induced by a
 *     client-side probe).
 */
export const CHECK_ERAS: Record<MCPCheckId, MCPCheckEras> = {
  "server-initialize": ["legacy"],
  ping: ["legacy"],
  "capabilities-consistent": ["legacy", "modern"],
  "server-sse-polling-session": ["legacy"],
  "server-sse-streams-functional": ["legacy"],
  // Client-to-server notifications, the GET stream endpoint and sessions were
  // all removed by 2026-07-28 (which leaves notification POST headers
  // undefined), so these three have nothing to assert on a modern run.
  "notification-post-accepted": ["legacy"],
  "get-stream-or-405": ["legacy"],
  "session-id-visible-ascii": ["legacy"],
  // The response-Content-Type MUST is stated identically by every revision.
  "post-response-content-type": ["legacy", "modern"],
  // Every revision, 2026-07-28 included, says servers MUST validate Origin.
  "localhost-host-rebinding-rejected": ["legacy", "modern"],
  "tools-list": ["legacy", "modern"],
  "tools-input-schemas-valid": ["legacy", "modern"],
  "tools-x-mcp-header-declarations-valid": ["modern"],
  "prompts-list": ["legacy", "modern"],
  "prompt-embedded-resource-uri-valid": ["legacy", "modern"],
  "prompt-embedded-resource-mime-type": ["legacy", "modern"],
  "prompt-embedded-resource-text-or-blob": ["legacy", "modern"],
  "resources-list": ["legacy", "modern"],
  "resource-custom-uri-scheme-rfc3986": ["legacy", "modern"],
  // logging/setLevel was removed in 2026-07-28; advertising logging does not
  // make this legacy method applicable to a modern server.
  "logging-set-level": ["legacy"],
  "logging-capability-declared": ["legacy", "modern"],
  "completion-complete": ["legacy", "modern"],
  "completions-capability-declared": ["legacy", "modern"],
  "protocol-invalid-method-error": ["legacy", "modern"],
  "modern-client-handshake": ["modern"],
  "modern-server-discover": ["modern"],
  "modern-declared-list-answered": ["modern"],
  "modern-result-type-present": ["modern"],
  "modern-result-type-known": ["modern"],
  "modern-cacheable-result-hints": ["modern"],
  "modern-cache-hint-coverage": ["modern"],
  "modern-cache-hint-values-valid": ["modern"],
  "modern-cache-scope-stable-across-pages": ["modern"],
  "modern-protocol-version-header-mismatch": ["modern"],
  "modern-method-header-mismatch": ["modern"],
  "modern-name-header-mismatch": ["modern"],
  "modern-unsupported-version-error": ["modern"],
  "modern-missing-method-header-rejected": ["modern"],
  "modern-header-names-case-insensitive": ["modern"],
  "modern-undeclared-capability-error": ["modern"],
  "modern-removed-methods-not-found": ["modern"],
  "modern-resource-not-found-invalid-params": ["modern"],
  "modern-resource-read-no-empty-contents": ["modern"],
  // The output schema MUST is in 2025-06-18, 2025-11-25 and 2026-07-28.
  // 2025-03-26 has no `outputSchema`: see CHECK_FIRST_PROTOCOL_VERSION.
  "modern-tool-output-schema-conformant": ["legacy", "modern"],
  "modern-logs-require-log-level": ["modern"],
  "modern-subscription-ack-precedes-notifications": ["modern"],
  "modern-subscription-filter-and-tagging": ["modern"],
  "wire-schema-valid": ["legacy", "modern"],
} as const satisfies Record<MCPCheckId, MCPCheckEras>;

/**
 * A check whose rule starts at a later revision than its era does. Eras are
 * coarse: "legacy" is every 2025 revision, and a rule can be younger than
 * that. Tools gained `outputSchema` in 2025-06-18, so on 2025-03-26 the
 * output schema check has nothing to grade.
 */
export const CHECK_FIRST_PROTOCOL_VERSION: Partial<
  Record<MCPCheckId, McpProtocolVersion>
> = {
  "modern-tool-output-schema-conformant": "2025-06-18",
  "resource-custom-uri-scheme-rfc3986": "2025-06-18",
};

/**
 * Whether `id` has anything to grade on a run pinned to `protocolVersion`:
 * the version's era is one of the check's, and the version is not older than
 * the check's rule. Revisions are dates, so they order as strings.
 */
export function checkRunsOnVersion(
  id: MCPCheckId,
  protocolVersion: McpProtocolVersion
): boolean {
  const eras: readonly MCPCheckEra[] = CHECK_ERAS[id];
  const first = CHECK_FIRST_PROTOCOL_VERSION[id];
  return (
    eras.includes(PROTOCOL_VERSION_ERAS[protocolVersion]) &&
    (first === undefined || protocolVersion >= first)
  );
}

export interface MCPCheckResult {
  id: MCPCheckId;
  category: MCPCheckCategory;
  title: string;
  description: string;
  status: MCPCheckStatus;
  /** Always set when `status` is `"skipped"`. */
  skipReason?: MCPCheckSkipReason;
  durationMs: number;
  error?: {
    message: string;
    details?: unknown;
  };
  details?: Record<string, unknown>;
}

/** The spec's `LoggingLevel` values, from least to most severe (syslog order). */
export const MCP_LOG_LEVELS = [
  "debug",
  "info",
  "notice",
  "warning",
  "error",
  "critical",
  "alert",
  "emergency",
] as const;

export type MCPLogLevel = (typeof MCP_LOG_LEVELS)[number];

export interface MCPConformanceConfig {
  /** Cancel this run and its active requests. */
  signal?: AbortSignal;
  /**
   * @internal set by a host that counts the run itself (the CLI, the
   * Inspector) and by suites for their inner runs. See `captureConformanceRun`.
   */
  __suppressTelemetry?: boolean;
  serverUrl: string;
  accessToken?: string;
  customHeaders?: Record<string, string>;
  checkTimeout?: number;
  categories?: MCPCheckCategory[];
  /**
   * Run only these checks. A retired id ({@link RETIRED_MCP_CHECK_IDS}) runs
   * the advice that replaced it. A removed id ({@link REMOVED_MCP_CHECK_IDS})
   * is dropped: nothing runs in its place.
   */
  checkIds?: (MCPCheckId | RetiredMCPCheckId | RemovedMCPCheckId)[];
  /**
   * Run only these advice probes (the readiness channel). Absent ⇒ every
   * advice. Unlike `checkIds`, an empty list means NO advice: advice never
   * decides the verdict, so turning all of it off is a real choice. An advice
   * left out never sends its probe, so the log level filtering advice, for
   * one, does not call the `logProbe` tool.
   */
  readinessIds?: MCPReadinessId[];
  fetchFn?: typeof fetch;
  clientName?: string;
  /**
   * Pinned MCP protocol version. Absent ⇒ legacy era, byte-identical to the
   * pre-era-awareness behavior. A known stateless value (e.g. `"2026-07-28"`)
   * selects the modern era: the client connects through the official Client's
   * version negotiation and era-scoped checks apply per {@link CHECK_ERAS}.
   * Validated at normalization via `isKnownProtocolVersion`.
   */
  protocolVersion?: McpProtocolVersion;
  /**
   * Tool the `modern-undeclared-capability-error` check may call to make the
   * server attempt an `input_required` round trip (MCP 2026-07-28 §12).
   *
   * Opt-in on purpose: the check has to actually EXECUTE a tool, and no
   * advertised metadata says which tool will ask for input, so guessing would
   * mean firing arbitrary side-effecting tools at the server under test.
   * Absent ⇒ the check reports a skip explaining what it needs.
   */
  inputRequiredProbe?: {
    toolName: string;
    arguments?: Record<string, unknown>;
  };
  /**
   * Tool the logging checks and advice may call to make the server emit log
   * records. Pick one that logs when asked, or the run shows little.
   * It must be safe to call repeatedly: `modern-logs-require-log-level` calls
   * it without a level and with debug, and the
   * `logging-capability-declared` check requests debug logs, and the
   * `readiness-log-level-filtering` advice calls it once more with `level`.
   * Opt-in for the same reason as
   * {@link MCPConformanceConfig.inputRequiredProbe}: no metadata says which
   * tool logs, and the check must not fire arbitrary side-effecting tools.
   *
   * Absent ⇒ logging checks that need the probe report could-not-run, except
   * that unrequested logs observed on an ordinary request still fail the
   * modern log-level check, and the advice is not produced.
   */
  logProbe?: {
    toolName: string;
    arguments?: Record<string, unknown>;
    /**
     * The level the filtering advice requests: the tool should log at this
     * level or above. Only the advice reads it. Absent ⇒ `"warning"`.
     */
    level?: MCPLogLevel;
  };
  /** Tool for S005; absent ⇒ use {@link MCPConformanceConfig.logProbe}. */
  loggingCapabilityProbe?: MCPLoggingCapabilityProbe;
  /**
   * Tool the `readiness-log-level-filtering` advice calls instead of
   * {@link MCPConformanceConfig.logProbe}, with its own arguments and level.
   * Same shape and the same opt-in rules. Absent ⇒ the advice uses `logProbe`.
   * Logging conformance checks use `logProbe`; the advice may override it.
   */
  logLevelFilteringProbe?: {
    toolName: string;
    arguments?: Record<string, unknown>;
    /** See {@link MCPConformanceConfig.logProbe}'s `level`. */
    level?: MCPLogLevel;
  };
  /**
   * Operator-supplied primitives that are SAFE TO EXECUTE, generalizing the
   * opt-in pattern {@link MCPConformanceConfig.inputRequiredProbe} and
   * {@link MCPConformanceConfig.logProbe} already use.
   *
   * WHY THIS IS OPT-IN AND STAYS OPT-IN. A whole family of requirements can
   * only be observed on a result the server produces by DOING something — a
   * tool's declared `outputSchema` binds its `structuredContent`, and
   * `CallToolResult` / `GetPromptResult` have shapes no listing can show. A
   * default run cannot reach any of it, because nothing in a tool's advertised
   * metadata says whether calling it charges a card or deletes a row, and a
   * conformance run that guessed would be an outage waiting to happen.
   *
   * So the operator names what is safe. Absent ⇒ the fixture-gated checks
   * report a skip that says exactly what they need, and the default run
   * behaves as it always has: no arbitrary tool is ever called.
   *
   * The probes also flow into the run-wide wire record, so supplying them
   * widens `wire-schema-valid`'s coverage to `CallToolResult` and
   * `GetPromptResult` — result shapes an unfixtured run never sees at all.
   */
  fixtures?: MCPConformanceFixtures;
  promptOverrides?: Partial<Record<MCPCheckId, MCPPromptOverride>>;
}

/** @see {@link MCPConformanceConfig.fixtures} */
export interface MCPConformanceFixtures {
  /** `tools/call` targets the operator declares safe to execute. */
  toolCalls?: Array<{
    toolName: string;
    arguments?: Record<string, unknown>;
  }>;
  /** `prompts/get` targets the operator declares safe to render. */
  promptGets?: Array<{
    promptName: string;
    arguments?: Record<string, string>;
  }>;
}

export interface NormalizedMCPConformanceConfig {
  signal?: AbortSignal;
  serverUrl: string;
  accessToken?: string;
  customHeaders?: Record<string, string>;
  checkTimeout: number;
  categories: MCPCheckCategory[];
  checkIds?: MCPCheckId[];
  /** See {@link MCPConformanceConfig.readinessIds}. Absent ⇒ every advice. */
  readinessIds?: MCPReadinessId[];
  fetchFn: typeof fetch;
  clientName: string;
  /** Validated protocol pin (see {@link MCPConformanceConfig.protocolVersion}). */
  protocolVersion?: McpProtocolVersion;
  /** Era derived from `protocolVersion`; absent pin ⇒ `"legacy"`. */
  era: MCPCheckEra;
  /** See {@link MCPConformanceConfig.inputRequiredProbe}. */
  inputRequiredProbe?: {
    toolName: string;
    arguments?: Record<string, unknown>;
  };
  /** See {@link MCPConformanceConfig.logProbe}. */
  logProbe?: {
    toolName: string;
    arguments?: Record<string, unknown>;
    level?: MCPLogLevel;
  };
  /** See {@link MCPConformanceConfig.loggingCapabilityProbe}. */
  loggingCapabilityProbe?: MCPLoggingCapabilityProbe;
  /** See {@link MCPConformanceConfig.logLevelFilteringProbe}. */
  logLevelFilteringProbe?: {
    toolName: string;
    arguments?: Record<string, unknown>;
    level?: MCPLogLevel;
  };
  /**
   * See {@link MCPConformanceConfig.fixtures}. Always present after
   * normalization (with empty arrays when the caller supplied none), so a check
   * reads `fixtures.toolCalls.length` rather than a chain of optionals.
   */
  fixtures: Required<MCPConformanceFixtures>;
  promptOverrides?: Partial<Record<MCPCheckId, MCPPromptOverride>>;
}

/**
 * What the client phase found on the server, handed to the raw track and the
 * readiness pass so neither has to re-discover it (and so a raw probe targets
 * a REAL primitive instead of a guessed name).
 */
export interface MCPServerSurfaceSnapshot {
  tools: Tool[];
  toolNames: string[];
  promptNames: string[];
  resourceUris: string[];
  resourceTemplateUris: string[];
  serverCapabilities?: Record<string, unknown>;
  /** Listings that failed, so their emptiness proves nothing. */
  unlisted?: SurfaceListing[];
}

/** The four listings the client phase reads into the surface. */
export type SurfaceListing =
  "tools" | "prompts" | "resources" | "resourceTemplates";

/** Readiness advice ids (Phase 7 §15.4). Never part of the pass/fail verdict. */
export const MCP_READINESS_IDS = [
  "readiness-tool-order-deterministic",
  "readiness-deprecated-feature-use",
  // Explicit session termination is SHOULD (client-side) / MAY (server-side)
  // on the 2025 revisions, and 405-on-GET/DELETE is the 2026 revision's
  // backward-compat SHOULD; neither can fail a run.
  "readiness-session-termination",
  // SEP-2243 makes `MCP-Protocol-Version` REQUIRED on every POST and lists its
  // absence as a validation-failure condition — but the same section says a
  // server supporting pre-2025-06-18 clients "MAY treat a request that omits
  // the header as protocol version 2025-03-26". Tolerating the omission is
  // therefore spec-legal, so it can only be advice.
  "readiness-protocol-version-header-required",
  // 2026-07-28: "Servers SHOULD include [io.modelcontextprotocol/serverInfo]
  // in every result's `_meta`, unless specifically configured not to do so".
  // The field is optional, so a server without it can only be advised.
  "readiness-server-identity",
  // 2026-07-28 removed protocol-level sessions. What it asks of a server that
  // still sends Mcp-Session-Id is a SHOULD ("do not mint or echo session IDs",
  // streamable-http.mdx:686-692), so it can only be advised.
  "readiness-no-session-id",
  // The core "Tool Names" rules (1–128 characters, a fixed character set,
  // unique within a server) are SHOULDs from 2025-11-25 on. Informational
  // until advice has a grading rubric.
  "readiness-tool-name-conventions",
  // The 2026-07-28 logging page says a server "MAY send" log notifications at
  // or above the requested level. Sending none is allowed, and lower-level logs
  // are only outside that MAY, so this is informational advice for the
  // operator who supplied a logging tool, never a violation.
  "readiness-log-level-filtering",
  "readiness-subscription-graceful-close",
] as const;

export type MCPReadinessId = (typeof MCP_READINESS_IDS)[number];

/**
 * Check ids an older SDK accepted that are no longer checks, each with the
 * advice that runs the same test now. Kept so configs and `--check-id` values
 * written for that SDK still run instead of failing as unknown.
 */
export const RETIRED_MCP_CHECK_IDS = {
  "modern-subscription-graceful-close": "readiness-subscription-graceful-close",
  "modern-no-session-id": "readiness-no-session-id",
  "modern-log-level-filtering": "readiness-log-level-filtering",
} as const satisfies Record<string, MCPReadinessId>;

export type RetiredMCPCheckId = keyof typeof RETIRED_MCP_CHECK_IDS;

/**
 * Check ids an older SDK accepted that were removed with nothing in their
 * place, each with the reason. Kept so a config or `--check-id` list written
 * for that SDK still runs its other checks instead of failing as unknown.
 *
 * `server-accepts-multiple-post-streams` (Multiple POST Streams) sent three
 * requests at once and failed the server unless all three were answered 2xx.
 * The only rule behind it is "The client MAY remain connected to multiple SSE
 * streams simultaneously", which permits something to the client. No 2025
 * revision requires a server to accept concurrent POSTs, so the check failed
 * servers for a requirement the spec does not state. Functional SSE Streams
 * still sends the same three requests and grades what the spec does ask of the
 * streams that come back.
 */
export const REMOVED_MCP_CHECK_IDS = {
  "localhost-host-valid-accepted":
    "MCP requires Origin validation and leaves the allowed origins to the server.",
  "server-accepts-multiple-post-streams":
    "It graded a rule that binds the client, not the server: the 2025 revisions only say the client MAY remain connected to multiple SSE streams.",
} as const satisfies Record<string, string>;

export type RemovedMCPCheckId = keyof typeof REMOVED_MCP_CHECK_IDS;

/**
 * The eras each advice can show up in, so a UI lists only the advice a pinned
 * run can produce. Mirrors the era guards in `readiness.ts`: an advice listed
 * for an era may still find nothing to say there (its probe decides).
 */
export const READINESS_ERAS: Record<MCPReadinessId, MCPCheckEras> = {
  "readiness-tool-order-deterministic": ["modern"],
  // Modern: removed capabilities. Legacy: a revision older than 2025-11-25.
  "readiness-deprecated-feature-use": ["legacy", "modern"],
  "readiness-session-termination": ["legacy", "modern"],
  "readiness-protocol-version-header-required": ["modern"],
  // The 2025 revisions carry `serverInfo` in `InitializeResult`, as a
  // required member: there it is a check's business, not advice.
  "readiness-server-identity": ["modern"],
  // The 2025 revisions have sessions.
  "readiness-no-session-id": ["modern"],
  // Legacy: only when the server negotiates 2025-11-25.
  "readiness-tool-name-conventions": ["legacy", "modern"],
  "readiness-log-level-filtering": ["modern"],
  "readiness-subscription-graceful-close": ["modern"],
};

/**
 * How strongly the spec states the advice. Everything on the readiness channel
 * is SHOULD/MAY strength by construction — a MUST belongs in
 * {@link MCP_CHECK_IDS}, where it can fail the run. "Deprecation Notice" is
 * for a field the spec marks deprecated without a SHOULD or MAY.
 */
export type MCPReadinessSpecStrength = "SHOULD" | "MAY" | "Deprecation Notice";

export interface MCPReadinessWarning {
  id: MCPReadinessId;
  title: string;
  /** Always `"warning"`: the readiness channel has no failure severity. */
  severity: "warning";
  specStrength: MCPReadinessSpecStrength;
  message: string;
  details?: Record<string, unknown>;
  /**
   * Report this observation without listing it as score advice.
   *
   * Readiness warnings are normally listed as advisories beside the score,
   * because a SHOULD a server ignores is a real (if non-fatal) shortfall. Some
   * observations are not that: the behavior they describe is either EXPLICITLY
   * PERMITTED by the spec (a MAY the server is entitled to take) or rests on a
   * non-normative example. Advice is worth 0 points either way.
   *
   * Absent ⇒ listed, so every existing warning stays an advisory.
   */
  informational?: boolean;
}

/**
 * A SHOULD/MAY the server already meets: the advice applied to this server,
 * was checked, and found nothing to change. Like a warning, it never affects
 * `passed` or any check status.
 */
export interface MCPPassedAdvice {
  id: MCPReadinessId;
  title: string;
  specStrength: MCPReadinessSpecStrength;
}

/** What one advice probe concluded, when the advice applied. */
export type MCPReadinessOutcome = MCPReadinessWarning | MCPPassedAdvice;

export interface MCPConformanceResult {
  /**
   * True ONLY when `outcome` is `"passed"`: every selected check either ran and
   * passed or was inapplicable to this server. A check that could not run keeps
   * this false, so a skip can never add up to a green run.
   */
  passed: boolean;
  outcome: MCPRunOutcome;
  /**
   * Present when `outcome` is `"incomplete"`: which checks did not run and what
   * the caller has to change to make them run.
   */
  incompleteReason?: string;
  serverUrl: string;
  /**
   * The revision this run was judged against: the caller's pin, or the
   * version the server negotiated when the run connected without one. Absent
   * when an unpinned run never connected (raw-only selection) — the run
   * established no version, and a score label must not invent one.
   */
  protocolVersion?: McpProtocolVersion;
  checks: MCPCheckResult[];
  summary: string;
  durationMs: number;
  categorySummary: Record<
    MCPCheckCategory,
    {
      total: number;
      passed: number;
      failed: number;
      /** Every skip, of either reason. */
      skipped: number;
      /** The subset of `skipped` that is `"could-not-run"`. */
      couldNotRun: number;
    }
  >;
  /**
   * Interoperability advice observed during the run (Phase 7 §15.4). These are
   * NON-MUST findings: they are reported so a server author can improve
   * real-world interop, and they NEVER affect `passed` or any check status.
   */
  readiness: MCPReadinessWarning[];
  /**
   * Advice the run checked and found nothing to change. Absent when there is
   * none. Advice that did not apply to this server is in neither list.
   */
  passedAdvice?: MCPPassedAdvice[];
  /**
   * WHICH QUESTIONS THIS RUN ASKED, and which build asked them — the frozen
   * scored-check manifest, the checker version, the revisions and (from the
   * wire-schema check) the schema digest. See `conformance-profile.ts`.
   *
   * Without it, `protocolVersion` + the check list were the only identity a
   * result carried, and two scores from two builds were incomparable by
   * construction: the check inventory grows, and a growing inventory silently
   * re-grades servers that never changed.
   *
   * Optional so every existing consumer and every stored report still reads;
   * a result without it has no pending bucket, which is exactly the
   * pre-profile behavior.
   */
  profile?: ConformanceProfileStamp;
}

export interface MCPConformanceSuiteConfig {
  name?: string;
  /** @internal set by a host that counts the run itself. See `captureConformanceRun`. */
  __suppressTelemetry?: boolean;
  serverUrl: string;
  defaults?: Partial<Omit<MCPConformanceConfig, "serverUrl">>;
  runs: Array<
    Partial<Omit<MCPConformanceConfig, "serverUrl">> & { label?: string }
  >;
}

export interface MCPConformanceSuiteResult {
  name: string;
  serverUrl: string;
  passed: boolean;
  results: Array<MCPConformanceResult & { label: string }>;
  summary: string;
  durationMs: number;
}

export interface MCPClientCheckContext {
  manager: MCPClientManager;
  client: ManagedMcpClient;
  serverId: string;
  config: NormalizedMCPConformanceConfig;
  initializationInfo: ReturnType<MCPClientManager["getInitializationInfo"]>;
  /** How long the connect (the initialize handshake) took, in ms. */
  connectDurationMs?: number;
  listingErrors?: ReadonlyMap<SurfaceListing, unknown>;
  availableTools: string[];
  availablePrompts: string[];
  /** Argument names each listed prompt declares, and the ones it marks `required`, keyed by prompt name. */
  promptArguments?: Readonly<Record<string, string[]>>;
  requiredPromptArguments?: Readonly<Record<string, string[]>>;
  availableResources: string[];
  availableResourceTemplates: string[];
  /** Listings that failed, so their emptiness proves nothing. */
  unlisted?: SurfaceListing[];
}

export interface RawHttpCheckContext {
  config: NormalizedMCPConformanceConfig;
  serverUrl: string;
  fetchFn: typeof fetch;
  /** Absent when the run selected raw-only checks and never connected. */
  surface?: MCPServerSurfaceSnapshot;
  /** The check that carries a failed connect, for raw checks it blocked. */
  connectFailedCheck?: { id: MCPCheckId; title: string };
  /**
   * The run-wide wire record every raw probe feeds (see
   * `wire-observations.ts`). Threaded on the CONTEXT rather than passed per
   * call so that recording happens at one seam inside `rawRequest` — a new
   * raw check is covered by construction and cannot forget to opt in.
   *
   * Optional because the raw harness is also driven directly by tests, which
   * have nothing to record into.
   */
  recorder?: WireObservationRecorder;
  /**
   * The `server/discover` answer the runner already has: on a raw-only 2026
   * pin it asks once, before the raw checks, whether the server refuses the
   * pin. The modern track grades this answer instead of sending its own.
   */
  discover?: RawHttpResult;
}

export interface MCPClientCheckDefinition {
  id: MCPCheckId;
  category: Extract<
    MCPCheckCategory,
    "core" | "tools" | "prompts" | "resources"
  >;
  title: string;
  description: string;
  /**
   * The capability the check lists. When the server's capabilities are known
   * and leave it out, the runner reports the check not applicable before it
   * runs: the client sends no list for an undeclared capability.
   */
  capability?: "tools" | "prompts" | "resources";
  run: (ctx: MCPClientCheckContext) => Promise<MCPCheckResult>;
}
