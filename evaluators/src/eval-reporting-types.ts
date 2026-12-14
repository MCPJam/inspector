export type EvalExpectedToolCall = {
  toolName: string;
  arguments?: Record<string, unknown>;
};

export type EvalTraceSpanCategory =
  | "step"
  | "llm"
  | "tool"
  | "error"
  | "connection"
  | "discovery";
export type EvalTraceSpanStatus = "ok" | "error";

/**
 * How MCPJam's own client made one MCP call, and why it failed, on that call's
 * span. Declared once for this repo; the backend's copy is
 * `convex/lib/mcpCallSpanFields.ts`, and a mirror pin keeps the names equal.
 * A field for MCP calls is added here, one member, and nowhere else.
 */
/** The access-token refreshes one tool call waited on. */
export type AuthRefreshSpanField = {
  /** Refreshes the call waited on, 1 or more. */
  count: number;
  /** Their total time in ms: the wait for the token, not the call sent again. */
  ms: number;
  /** At least one refresh produced no token. Never written `false`. */
  failed?: true;
};

/**
 * A tool call that stopped to wait for the user and finished in a later
 * request, which is its own trace. Both spans carry the reason and share the
 * tool call id.
 */
export type PauseSpanField = {
  reason: "approval" | "question" | "sign_in" | "scope_step_up";
  /** This span ended by stopping to wait. Not a failure. */
  paused?: true;
  /** This span ran after the wait. */
  resumed?: true;
  /** Ms from the pause to this run's start, 0 to 3,600,000; only with `resumed`. */
  waitMs?: number;
};

export type McpCallSpanFields = {
  /** The failure cause: a JSON-RPC code, an HTTP status or a named value. */
  errorType?: string;
  /** Who produced the failure signal, not who is at fault. */
  errorSource?: "server" | "tool" | "client" | "transport";
  mcpProtocolVersion?: string;
  /** `http` covers Streamable HTTP and the SSE fallback. */
  mcpTransport?: "stdio" | "http";
  /** Host of the dialed URL; never its path, query or credentials. */
  serverAddress?: string;
  serverPort?: number;
  /** First 16 hex of SHA-256 of the session id; the id itself is never stored. */
  mcpSessionHash?: string;
  mcpServerName?: string;
  mcpServerVersion?: string;
  authChallenge?: { kind: "http_401" | "http_403_insufficient_scope" | "tool_result_meta"; status?: 401 | 403 };
  /**
   * The W3C `traceparent` MCPJam's own engine sent on this `tools/call`,
   * naming this span's exported ids. Only MCPJam's engines set it.
   */
  traceparent?: string;
  /**
   * Ms a server's question waited on a person during this call. Absent when
   * no question was charged to it, which is not a wait of zero.
   */
  userWaitMs?: number;
  /** `tools/call` requests sent for this call; 0 when it failed before sending. */
  mcpRequestCount?: number;
  /** First 16 hex of SHA-256 of the task id; the id itself is never stored. */
  taskIdHash?: string;
  /** The task's status when the span ended, from the Tasks extension's list. */
  taskStatus?:
    | "working"
    | "input_required"
    | "completed"
    | "failed"
    | "cancelled"
    | "expired";
  /**
   * The token refreshes this call waited on. Absent does not mean no refresh
   * happened: some are never tied to a call (the backend's conventions doc).
   */
  authRefresh?: AuthRefreshSpanField;
  /**
   * The argument paths that break the tool's input schema, on a failed tool
   * span MCPJam's client checked. Empty means checked and clean; absent means
   * not checked.
   */
  invalidArguments?: string[];
  /** The wait for the user this call stopped for, or ran after. */
  pause?: PauseSpanField;
};

export type EvalTraceSpanInput = {
  id: string;
  parentId?: string;
  name: string;
  category: EvalTraceSpanCategory;
  startMs: number;
  endMs: number;
  promptIndex?: number;
  stepIndex?: number;
  status?: EvalTraceSpanStatus;
  toolCallId?: string;
  toolName?: string;
  toolOrigin?: "mcp" | "native" | "builtin" | "unknown";
  serverId?: string;
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  // Per-call cost evidence, on llm spans only. The full shape is the SDK's
  // `ModelCallCostEvidence`; evaluators sits below the SDK and cannot import
  // it, so this names the fields every record carries.
  cost?: {
    calculationVersion: number;
    currency: "USD";
    completeness: "complete" | "partial" | "unavailable";
    amountUsd?: number;
  };
  messageStartIndex?: number;
  messageEndIndex?: number;
  // GenAI harness metadata (step/llm spans). Mirror of inspector
  // shared/eval-trace.ts EvalTraceSpan; kept in parity via the shared fixture.
  finishReason?: string;
  provider?: string;
  responseId?: string;
  responseTimestamp?: string;
  ttfcMs?: number;
  /** Compatibility renames for the tools offered on this model call. */
  toolRenames?: Array<{
    originalName: string;
    modelName: string;
    registeredName?: string;
    reasons?: string[];
  }>;
  // MCP server-contract metadata (tool spans). JSON-RPC error code from a
  // failed tools/call (OTel rpc.response.status_code).
  mcpErrorCode?: number;
  // Harness evidence provenance (tool spans on harness runs): where the
  // recorded output came from, and whether the wire corroborates it. Mirror of
  // the inspector's `EvalTraceSpan`; see it for what each field claims. An SDK
  // producer normally leaves these absent — they describe MCPJam's own proxy
  // seam, which an externally-executed run does not have.
  outputSource?: "narration" | "evidence" | "reconstructed";
  wireCorroborated?: boolean;
  evidenceRequestId?: string;
  evidenceStatus?: "complete" | "incomplete";
} & McpCallSpanFields;

export type EvalTraceInput =
  | string
  | Array<{ role: string; content: unknown }>
  | {
      recordedContext?: unknown;
      widgetSnapshots?: unknown[];
      messages?: Array<{ role: string; content: unknown }>;
      spans?: EvalTraceSpanInput[];
      prompts?: unknown[];
      raw?: unknown;
    };
