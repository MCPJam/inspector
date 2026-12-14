import type { McpProtocolVersion } from "../mcp-client-manager/mcp-protocol-version.js";
import type { MCPCheckId } from "./types.js";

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
 *   - The `modern-subscription-*` checks and
 *     `modern-no-requests-on-listen-stream` are modern-only for the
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
  "meta-key-prefix-format": ["legacy", "modern"],
  "meta-key-prefix-label-edges": ["legacy", "modern"],
  "meta-key-prefix-label-chars": ["legacy", "modern"],
  "capabilities-consistent": ["legacy", "modern"],
  "messages-utf8-encoded": ["legacy", "modern"],
  "meta-key-name-edges": ["legacy", "modern"],
  "server-sse-polling-session": ["legacy"],
  "server-sse-streams-functional": ["legacy"],
  // Client-to-server notifications, the GET stream endpoint and sessions were
  // all removed by 2026-07-28 (which leaves notification POST headers
  // undefined), so these three have nothing to assert on a modern run.
  "notification-post-accepted": ["legacy"],
  // Every revision says how a notification the server cannot accept is
  // refused. On 2026-07-28 the check sends its own notification.
  "notification-refusal-http-error": ["legacy", "modern"],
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
  "prompt-image-data-base64": ["legacy", "modern"],
  "prompt-audio-data-base64": ["legacy", "modern"],
  "prompt-image-mime-type-valid": ["legacy", "modern"],
  "prompt-audio-mime-type-valid": ["legacy", "modern"],
  "resources-list": ["legacy", "modern"],
  "resource-uri-valid": ["legacy", "modern"],
  "resource-custom-uri-scheme-rfc3986": ["legacy", "modern"],
  // logging/setLevel was removed in 2026-07-28; advertising logging does not
  // make this legacy method applicable to a modern server.
  "logging-set-level": ["legacy"],
  "logging-capability-declared": ["legacy", "modern"],
  "completion-complete": ["legacy", "modern"],
  "completions-capability-declared": ["legacy", "modern"],
  "protocol-invalid-method-error": ["legacy", "modern"],
  "error-response-echoes-request-id": ["legacy", "modern"],
  "late-cancellation-tolerated": ["legacy"],
  // The 2025 rule: HTTP 400 for a bad version header. 2026-07-28 states it
  // with its own error code (`modern-unsupported-version-error`).
  "protocol-version-header-invalid-rejected": ["legacy"],
  "modern-client-handshake": ["modern"],
  "modern-server-discover": ["modern"],
  "modern-declared-list-answered": ["modern"],
  "modern-result-type-present": ["modern"],
  "modern-result-type-known": ["modern"],
  "modern-input-required-only-on-mrtr-methods": ["modern"],
  "modern-no-server-requests-on-stream": ["modern"],
  "modern-cacheable-result-hints": ["modern"],
  "modern-cache-hint-coverage": ["modern"],
  "modern-cache-hint-values-valid": ["modern"],
  "modern-cache-scope-stable-across-pages": ["modern"],
  "modern-protocol-version-header-mismatch": ["modern"],
  "modern-method-header-mismatch": ["modern"],
  "modern-name-header-mismatch": ["modern"],
  "modern-param-header-mismatch": ["modern"],
  "modern-param-header-base64-decoded": ["modern"],
  "modern-param-header-missing-rejected": ["modern"],
  "modern-missing-name-header-error-code": ["modern"],
  "modern-param-header-not-expected-when-absent": ["modern"],
  "progress-values-increase": ["legacy", "modern"],
  "progress-token-from-active-request": ["legacy", "modern"],
  "progress-only-while-in-progress": ["legacy", "modern"],
  "modern-param-header-mismatch-rejected": ["modern"],
  "modern-unsupported-version-error": ["modern"],
  "modern-missing-method-header-rejected": ["modern"],
  "modern-missing-name-header-status": ["modern"],
  "modern-missing-version-header-rejected": ["modern"],
  "modern-missing-envelope-status-400": ["modern"],
  "modern-missing-client-capabilities-rejected": ["modern"],
  "modern-missing-meta-rejected": ["modern"],
  "modern-missing-protocol-version-rejected": ["modern"],
  "modern-header-names-case-insensitive": ["modern"],
  "modern-undeclared-capability-error": ["modern"],
  "modern-input-requests-known-kinds": ["modern"],
  "modern-server-requests-use-mrtr": ["modern"],
  "modern-input-request-keys-unique": ["modern"],
  "modern-removed-methods-not-found": ["modern"],
  "modern-resource-not-found-invalid-params": ["modern"],
  "modern-resource-read-no-empty-contents": ["modern"],
  // The output schema MUST is in 2025-06-18, 2025-11-25 and 2026-07-28.
  // 2025-03-26 has no `outputSchema`: see CHECK_FIRST_PROTOCOL_VERSION.
  "modern-tool-output-schema-conformant": ["legacy", "modern"],
  "modern-logs-require-log-level": ["modern"],
  "modern-stream-notifications-relate-to-request": ["modern"],
  "modern-subscription-ack-precedes-notifications": ["modern"],
  "modern-subscription-filter-and-tagging": ["modern"],
  "modern-no-requests-on-listen-stream": ["modern"],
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
  // 2025-03-26 has no MCP-Protocol-Version header.
  "protocol-version-header-invalid-rejected": "2025-06-18",
  "meta-key-prefix-label-chars": "2025-06-18",
  "resource-custom-uri-scheme-rfc3986": "2025-06-18",
  "meta-key-prefix-format": "2025-06-18",
  "meta-key-prefix-label-edges": "2025-06-18",
  "meta-key-name-edges": "2025-06-18",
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
