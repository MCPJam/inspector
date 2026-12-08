/**
 * The shapes a server's saved conformance settings take: the checks a run
 * covers and the tools those checks may call. Types only, so
 * `conformance-settings.ts` re-exports them and every importer keeps its path.
 */
import type {
  MCPAppsCheckId,
  MCPCheckId,
  MCPLogLevel,
  MCPOAuthReadinessId,
  MCPReadinessId,
  MCPTasksCheckId,
  MCPTasksReadinessId,
  MCPTasksToolCheckId,
  McpProtocolVersion,
} from "@mcpjam/sdk/browser";
import type { ConformancePromptOverrides } from "./conformance-prompt-overrides";

/** "auto" ⇒ no pin: the run adopts whatever version the server negotiates. */
export type ProtocolVersionPin = "auto" | McpProtocolVersion;

/** A tool named as safe for a protocol check to call, with its arguments. */
export interface ConformanceProbe {
  toolName: string;
  arguments?: Record<string, unknown>;
  /**
   * Used by the log level filtering advice when it receives `logProbe` or
   * `logLevelOverride`. Absent means the SDK's default, `warning`.
   */
  level?: MCPLogLevel;
  /**
   * `tasksProbe` only: the answers `tasks/update` sends when the task asks
   * for input, keyed by `inputRequests` key. Absent means the update
   * acknowledgement check is not applicable.
   */
  inputResponses?: Record<string, unknown>;
}

/**
 * The tools the checks that must call one may use: `logProbe` for logging
 * checks and the log level filtering advice, `inputRequiredProbe` for the
 * undeclared-capability check, `toolCallProbe` for the output-schema check,
 * `progressProbe` for the progress values check, `tasksProbe` for the Tasks
 * checks that need a created task.
 */
export interface ConformanceProbes {
  logProbe?: ConformanceProbe;
  inputRequiredProbe?: ConformanceProbe;
  toolCallProbe?: ConformanceProbe;
  progressProbe?: ConformanceProbe;
  tasksProbe?: ConformanceProbe;
  tasksOverrides?: Partial<Record<MCPTasksToolCheckId, ConformanceProbe>>;
  /**
   * The log level filtering advice's own tool, used instead of `logProbe`.
   * Absent means the advice uses `logProbe`. Kept on this browser, like
   * `tasksOverrides`.
   */
  logLevelOverride?: ConformanceProbe;
  /** The logging-capability check's tool, used instead of `logProbe`. */
  loggingCapabilityProbe?: ConformanceProbe;
  /** The stream-notifications check's tool, used instead of `logProbe`. */
  streamNotificationsProbe?: ConformanceProbe;
  /**
   * The missing Mcp-Name error code check's tool, used instead of
   * `toolCallProbe`. Saved with the server, like `loggingCapabilityProbe`.
   */
  missingNameHeaderErrorCodeProbe?: ConformanceProbe;
  /**
   * The prompt each prompt check renders, keyed by check id. Saved with the
   * server in Convex, never in browser storage.
   */
  promptOverrides?: ConformancePromptOverrides;
  /**
   * The OAuth check `oauth_insufficient_scope_403`: a tool that needs
   * `scope`, which the check leaves out of the token. Saved with the server,
   * like `loggingCapabilityProbe`.
   */
  insufficientScopeProbe?: InsufficientScopeProbe;
}

/** A tool, plus the scope to leave out of the token before calling it. */
export interface InsufficientScopeProbe extends ConformanceProbe {
  scope?: string;
}

/**
 * The checks a run covers. A missing list runs the whole suite, so a check
 * added later still runs; an empty one, or `oauth: false`, leaves the suite
 * out. OAuth runs as one flow, so it RUNS all or nothing; `oauthUnscored`
 * names steps that still run but do not count toward the score.
 */
export interface ConformanceSelection {
  protocol?: MCPCheckId[];
  /**
   * The protocol suite's advice, which costs no points. Missing runs all of
   * it; empty runs none. It runs only with the protocol suite, so only when
   * at least one protocol check is picked.
   */
  protocolAdvice?: MCPReadinessId[];
  apps?: MCPAppsCheckId[];
  tasks?: MCPTasksCheckId[];
  /** The Tasks suite's advice, read like `protocolAdvice`. */
  tasksAdvice?: MCPTasksReadinessId[];
  oauth?: boolean;
  /** The OAuth suite's advice, read like `protocolAdvice`. */
  oauthAdvice?: MCPOAuthReadinessId[];
  /** OAuth steps that run with the flow but are left out of the score. */
  oauthUnscored?: string[];
}
