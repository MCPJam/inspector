/**
 * The `chat.partial_turn.persist` log event, one per save of a stopped or
 * failed turn's trace. `reason: "no_session"` counts turns that had no saved
 * conversation to attach to, such as a new chat's first message. The
 * telemetry catalog reads payloads in this folder as it reads `log-events.ts`,
 * so these fields reach the log row.
 */
export type ChatPartialTurnPersistEvent = {
  result: "saved" | "skipped" | "failed";
  reason?:
    | "no_session"
    | "turn_already_saved"
    | "disabled"
    | "unsupported"
    | "no-convex-url"
    | "no-auth"
    | "no-session-id";
  failureKind?: "timeout" | "http_error" | "exception";
  /** The ingest's HTTP status, as on `chat.session.persist.failed`. */
  ingestStatusCode?: number;
  turnOutcome: "stopped" | "failed";
  sourceType?: "scenario" | "direct";
};
