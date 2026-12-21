import type { ProtocolCheckFeatureMap } from "./types.js";

/**
 * Protocol suite check → core feature ids. A check maps to a feature only when
 * a pass shows the feature works; checks a pass cannot tie to one row are
 * excluded with the reason beside them.
 */
export const PROTOCOL_CHECK_FEATURES = {
  "server-initialize": [
    "lifecycle.initialize",
    "lifecycle.version-negotiation",
    "server-info.name-version",
  ],
  ping: ["request-control.ping"],
  // Metadata can appear on any message and proves no single feature works.
  "meta-key-prefix-format": "excluded",
  "meta-key-prefix-label-edges": "excluded",
  "meta-key-prefix-label-chars": "excluded",
  "logging-set-level": ["request-control.logging-set-level"],
  "logging-capability-declared": ["request-control.logging"],
  // Sends ref/prompt when the server has prompts, else ref/resource, and only
  // grades the values array, so a pass says nothing about which reference.
  "completion-complete": ["completion.result-shape"],
  "completions-capability-declared": ["completion.capability"],
  // Grades the advertised capability set against the lists; the handshake
  // that carries the capabilities is the row it reflects on.
  "capabilities-consistent": [
    "lifecycle.initialize",
    "lifecycle.server-discover",
  ],
  // Message encoding applies to every feature, so no single row owns it.
  "messages-utf8-encoded": "excluded",
  // A key can appear on many different server messages and descriptors.
  "meta-key-name-edges": "excluded",
  "tools-list": ["tools.list"],
  "tools-input-schemas-valid": ["tools.input-schema"],
  "tools-x-mcp-header-declarations-valid": ["transport-behavior.x-mcp-header"],
  "prompts-list": ["prompts.list"],
  "prompt-embedded-resource-uri-valid": ["prompts.message-content"],
  "prompt-embedded-resource-mime-type": ["prompts.message-content"],
  "prompt-embedded-resource-text-or-blob": ["prompts.message-content"],
  "prompt-image-data-base64": ["prompts.message-content"],
  "prompt-audio-data-base64": ["prompts.message-content"],
  "prompt-image-mime-type-valid": ["prompts.message-content"],
  "prompt-audio-mime-type-valid": ["prompts.message-content"],
  "resources-list": ["resources.list"],
  "resource-uri-valid": ["resources.list"],
  "resource-custom-uri-scheme-rfc3986": ["resources.uri-schemes"],
  // Method-not-found is generic JSON-RPC error handling; no catalog row owns it.
  "protocol-invalid-method-error": "excluded",
  // Generic JSON-RPC response framing; no catalog row owns it either.
  "error-response-echoes-request-id": "excluded",
  // A late cancellation does not show the server stops work in progress.
  "late-cancellation-tolerated": "excluded",
  "protocol-version-header-invalid-rejected": [
    "transport-behavior.protocol-version-header",
  ],
  "localhost-host-rebinding-rejected": ["transport-behavior.origin-validation"],
  "server-sse-polling-session": ["transport-behavior.session-id"],
  "server-sse-streams-functional": ["transport.streamable-http"],
  "notification-post-accepted": ["transport.streamable-http"],
  // A pass shows how the server refuses, not that a feature works.
  "notification-refusal-http-error": "excluded",
  // A 405 passes too, so a pass shows a compliant endpoint, not a GET stream.
  "get-stream-or-405": ["transport.streamable-http"],
  "session-id-visible-ascii": ["transport-behavior.session-id"],
  "post-response-content-type": ["transport-behavior.response-mode"],
  "modern-client-handshake": [
    "lifecycle.era-detection",
    "server-info.name-version",
  ],
  "modern-server-discover": [
    "lifecycle.server-discover",
    "lifecycle.supported-versions",
  ],
  // Grades whichever of the three lists are declared, so a pass cannot tie to
  // one list row; like capabilities-consistent, which graded it before, it
  // reflects on the discovery that carries the declaration.
  "modern-declared-list-answered": ["lifecycle.server-discover"],
  "modern-result-type-present": ["tool-results.result-type"],
  "modern-result-type-known": ["tool-results.result-type"],
  "modern-input-required-only-on-mrtr-methods": ["mrtr.supported-requests"],
  "modern-no-server-requests-on-stream": ["transport.streamable-http"],
  "modern-cacheable-result-hints": ["caching.ttl-ms", "caching.cache-scope"],
  "modern-cache-hint-coverage": ["caching.ttl-ms", "caching.cache-scope"],
  "modern-cache-hint-values-valid": ["caching.ttl-ms", "caching.cache-scope"],
  "modern-cache-scope-stable-across-pages": ["caching.cache-scope"],
  "modern-protocol-version-header-mismatch": [
    "transport-behavior.protocol-version-header",
  ],
  "modern-method-header-mismatch": ["transport-behavior.method-name-headers"],
  "modern-name-header-mismatch": ["transport-behavior.method-name-headers"],
  "modern-param-header-mismatch": ["transport-behavior.x-mcp-header"],
  "modern-param-header-base64-decoded": ["transport-behavior.x-mcp-header"],
  "modern-param-header-missing-rejected": ["transport-behavior.x-mcp-header"],
  "modern-missing-name-header-error-code": [
    "transport-behavior.method-name-headers",
  ],
  "modern-param-header-not-expected-when-absent": [
    "transport-behavior.x-mcp-header",
  ],
  "progress-values-increase": ["request-control.progress"],
  "progress-token-from-active-request": ["request-control.progress"],
  "progress-only-while-in-progress": ["request-control.progress"],
  "modern-param-header-mismatch-rejected": ["transport-behavior.x-mcp-header"],
  "modern-unsupported-version-error": ["lifecycle.unsupported-version-error"],
  "modern-missing-method-header-rejected": [
    "transport-behavior.method-name-headers",
  ],
  "modern-missing-name-header-status": [
    "transport-behavior.method-name-headers",
  ],
  "modern-missing-version-header-rejected": [
    "transport-behavior.protocol-version-header",
  ],
  // Every request carries the required _meta fields, so no one row owns them.
  "modern-missing-client-capabilities-rejected": "excluded",
  "modern-missing-envelope-status-400": "excluded",
  "modern-missing-meta-rejected": "excluded",
  "modern-missing-protocol-version-rejected": "excluded",
  "modern-header-names-case-insensitive": [
    "transport-behavior.method-name-headers",
  ],
  "modern-undeclared-capability-error": [
    "lifecycle.missing-client-capability-error",
    "mrtr.declared-capabilities-only",
  ],
  "modern-input-requests-known-kinds": ["mrtr.input-request-types"],
  // A pass does not check the request kinds (S132 does), so it cannot show
  // the feature, and no row is only "asks with MRTR".
  "modern-server-requests-use-mrtr": "excluded",
  // A pass only shows the keys are unique, not the request kinds (S132), so
  // it cannot show the feature, and no row is only "keys are unique".
  "modern-input-request-keys-unique": "excluded",
  // A pass means several removed methods are gone; no single row owns that,
  // and mapping it to a removed feature would mark the feature supported.
  "modern-removed-methods-not-found": "excluded",
  "modern-resource-not-found-invalid-params": ["resources.not-found-error"],
  "modern-resource-read-no-empty-contents": ["resources.not-found-error"],
  "modern-tool-output-schema-conformant": [
    "tool-results.output-schema-conformance",
  ],
  // Fails only on logs without a requested level. A server that never logs
  // passes too (sending logs is a MAY), so a pass shows neither the messages
  // nor the per-request level.
  "modern-logs-require-log-level": "excluded",
  "modern-stream-notifications-relate-to-request": "excluded",
  "modern-subscription-ack-precedes-notifications": [
    "subscriptions.listen",
    "subscriptions.acknowledged",
  ],
  "modern-subscription-filter-and-tagging": ["subscriptions.subscription-id"],
  // Fails only on a server request. A stream that carries nothing, not even
  // an acknowledgement, passes too, so a pass does not show listen works.
  "modern-no-requests-on-listen-stream": "excluded",
  // Grades every message the run saw against the revision's schema; a failure
  // can come from any method, so it is not evidence for one feature.
  "wire-schema-valid": "excluded",
} as const satisfies ProtocolCheckFeatureMap;
