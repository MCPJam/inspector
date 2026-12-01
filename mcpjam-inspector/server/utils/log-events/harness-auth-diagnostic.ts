export type HarnessAuthDiagnosticEvent = {
  diagnosticEvent:
    | "route"
    | "proxy_config"
    | "grant_origin"
    | "authorization"
    | "refresh";
  proxyMode?: "direct" | "relay" | "not-web-authorized";
  delivery?: "mcp-endpoint" | "host-tools";
  forwardingKind?: "pass-through" | "profiled" | "none";
  planReason?:
    | "forwarding flag off"
    | "organization not enrolled"
    | "runtime contract unqualified"
    | "plane is not web-authorized"
    | "scenario turn"
    | "eval iteration"
    | "journey run"
    | "local execution target"
    | "no host id"
    | "no servers selected"
    | "account routing"
    | "forwarding not admitted; configured route retained";
  configKind?:
    | "session-envelope-v4"
    | "per-turn-v2"
    | "lane-bound-v3"
    | "session-envelope-v5-or-v6"
    | "sealed-v1"
    | "sealed-other"
    | "unsealed-token"
    | "no-token";
  sameOrigin?: boolean;
  currentGrantValid?: boolean;
  requestStage?:
    | "session-auth"
    | "proxy-token-auth"
    | "proxy-turn-auth"
    | "admission-passed"
    | "turn-recheck"
    | "upstream"
    | "forwarding-refresh";
  denialReason?:
    | "none"
    | "session-handle-invalid"
    | "session-profile-missing"
    | "session-grant-missing"
    | "session-turn-denied"
    | "session-authority-unavailable"
    | "policy-mismatch"
    | "proxy-claims-rejected"
    | "proxy-turn-denied"
    | "turn-authority-unavailable"
    | "turn-advanced"
    | "upstream-failure"
    | "refresh-refused"
    | "refresh-timeout"
    | "refresh-connection-failed"
    | "refresh-closed"
    | "refresh-invalid-response"
    | "refresh-cancelled"
    | "refresh-not-requested"
    | "refresh-invalid-state"
    | "refresh-policy-mismatch"
    | "refresh-endpoint-unavailable"
    | "refresh-unavailable"
    | "refresh-configuration-rejected"
    | "refresh-reconnect-failed"
    | "refresh-failed";
  turnRelation?: "current" | "previous" | "unknown";
  refreshOutcome?:
    | "not-requested"
    | "started"
    | "acknowledged"
    | "refused"
    | "timeout"
    | "connection-failed"
    | "closed"
    | "invalid-response"
    | "cancelled"
    | "failed";
};
