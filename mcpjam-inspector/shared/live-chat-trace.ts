import type { ModelMessage } from "ai";
import type { EvalTraceBlobV1, EvalTraceSpan } from "./eval-trace";
import type { ResolvedModelRequestPayload } from "./model-request-payload";
import type { EventAtTurn } from "./event-at-turn";

export type LiveChatTraceUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** Reasoning (thinking) tokens, already counted in `outputTokens`. Absent when the provider reported none. */
  reasoningTokens?: number;
  /** Input tokens read from the provider's prompt cache, already counted in `inputTokens`. */
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
};

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * Converts an AI SDK `usage` / `totalUsage` object to the trace shape. Reads
 * the v6 detail objects (`outputTokenDetails.reasoningTokens`,
 * `inputTokenDetails.cacheReadTokens`) first and the older flat fields
 * (`reasoningTokens`, `cachedInputTokens`) second, the same order the
 * backend's `extractTokenUsageSnapshot` uses. A reported zero is kept; an
 * unreported field is left out.
 */
export function liveChatTraceUsageFromAiSdk(
  usage: unknown,
): LiveChatTraceUsage | undefined {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) {
    return undefined;
  }
  const record = usage as Record<string, unknown>;
  const outputDetails =
    record.outputTokenDetails && typeof record.outputTokenDetails === "object"
      ? (record.outputTokenDetails as Record<string, unknown>)
      : undefined;
  const inputDetails =
    record.inputTokenDetails && typeof record.inputTokenDetails === "object"
      ? (record.inputTokenDetails as Record<string, unknown>)
      : undefined;
  const next: LiveChatTraceUsage = {};
  const inputTokens = finiteNumber(record.inputTokens);
  if (inputTokens !== undefined) next.inputTokens = inputTokens;
  const outputTokens = finiteNumber(record.outputTokens);
  if (outputTokens !== undefined) next.outputTokens = outputTokens;
  const totalTokens = finiteNumber(record.totalTokens);
  if (totalTokens !== undefined) next.totalTokens = totalTokens;
  const reasoningTokens =
    finiteNumber(outputDetails?.reasoningTokens) ??
    finiteNumber(record.reasoningTokens);
  if (reasoningTokens !== undefined) next.reasoningTokens = reasoningTokens;
  const cachedInputTokens =
    finiteNumber(inputDetails?.cacheReadTokens) ??
    finiteNumber(record.cachedInputTokens);
  if (cachedInputTokens !== undefined)
    next.cachedInputTokens = cachedInputTokens;
  const cacheCreationInputTokens = finiteNumber(inputDetails?.cacheWriteTokens) ??
    finiteNumber(record.cacheCreationInputTokens);
  if (cacheCreationInputTokens !== undefined)
    next.cacheCreationInputTokens = cacheCreationInputTokens;
  return Object.keys(next).length > 0 ? next : undefined;
}

export type LiveChatTraceToolCall = {
  toolCallId?: string;
  toolName: string;
  arguments: Record<string, any>;
  serverId?: string;
};

export type LiveChatTraceSnapshot = {
  traceVersion: 1;
  promptIndex: number;
  messages: ModelMessage[];
  spans: EvalTraceSpan[];
  usage?: LiveChatTraceUsage;
  actualToolCalls?: LiveChatTraceToolCall[];
};

export type LiveChatTraceTurnSummary = {
  turnId: string;
  promptIndex: number;
  durationMs: number;
  usage?: LiveChatTraceUsage;
  actualToolCalls?: LiveChatTraceToolCall[];
};

export type PersistedRequestPayloadEntry = Omit<
  LiveChatTraceRequestPayloadEntry,
  "payload"
> & {
  payload: Partial<ResolvedModelRequestPayload>;
  inherits?: { system?: true; tools?: true };
};

export type LiveChatTraceRequestPayloadEntry = {
  truncated?: true;
  messageCount?: number;
  turnId: string;
  promptIndex: number;
  stepIndex: number;
  payload: ResolvedModelRequestPayload;
};

/** A turn an MCP event started: the event, and when the turn itself started. */
export type LiveChatTraceTurnEvent = {
  promptIndex: number;
  turnStartedAtMs?: number;
  event: EventAtTurn;
};

/** `turnEvents` for an envelope: each turn that carries an event, in prompt order. */
export function liveChatTraceTurnEvents(
  turns: ReadonlyArray<
    | { promptIndex: number; startedAtMs?: number; event?: EventAtTurn }
    | undefined
  >,
): LiveChatTraceTurnEvent[] {
  const turnEvents: LiveChatTraceTurnEvent[] = [];
  for (const turn of turns) {
    if (!turn?.event) continue;
    turnEvents.push({
      promptIndex: turn.promptIndex,
      ...(typeof turn.startedAtMs === "number" &&
      Number.isFinite(turn.startedAtMs)
        ? { turnStartedAtMs: turn.startedAtMs }
        : {}),
      event: turn.event,
    });
  }
  return turnEvents.sort((left, right) => left.promptIndex - right.promptIndex);
}

export type LiveChatTraceEnvelope = EvalTraceBlobV1 & {
  /** Messages combine turns whose original segment boundaries can differ. */
  projectedMessages?: true;
  usage?: LiveChatTraceUsage;
  actualToolCalls?: LiveChatTraceToolCall[];
  events?: LiveChatTraceEvent[];
  turns?: LiveChatTraceTurnSummary[];
  /** The turns an MCP event started; absent when none did. */
  turnEvents?: LiveChatTraceTurnEvent[];
  requestPayloads?: LiveChatTraceRequestPayloadEntry[];
  /**
   * Wall-clock bounds for the merged timeline (first turn_start through last span offset).
   * Used by TraceTimeline the same way as eval iteration timestamps.
   */
  traceStartedAtMs?: number;
  traceEndedAtMs?: number;
};

export type LiveChatTraceEvent =
  | {
      type: "turn_start";
      turnId: string;
      promptIndex: number;
      startedAtMs: number;
      engine?: "emulated" | "harness";
      harness?: string;
      /** The MCP event that started this turn, as its trace records it. */
      event?: EventAtTurn;
    }
  | {
      type: "text_delta";
      turnId: string;
      promptIndex: number;
      stepIndex: number;
      delta: string;
    }
  | {
      type: "tool_call";
      turnId: string;
      promptIndex: number;
      stepIndex: number;
      toolCallId: string;
      toolName: string;
      input: Record<string, unknown>;
      serverId?: string;
    }
  | {
      type: "tool_result";
      turnId: string;
      promptIndex: number;
      stepIndex: number;
      toolCallId: string;
      toolName: string;
      output?: unknown;
      errorText?: string;
      serverId?: string;
    }
  | {
      type: "request_payload";
      turnId: string;
      promptIndex: number;
      stepIndex: number;
      payload: ResolvedModelRequestPayload;
    }
  | {
      type: "trace_snapshot";
      turnId: string;
      promptIndex: number;
      snapshot: LiveChatTraceSnapshot;
    }
  | {
      type: "turn_finish";
      turnId: string;
      promptIndex: number;
      finishReason?: string;
      usage?: LiveChatTraceUsage;
    }
  | {
      type: "error";
      turnId: string;
      promptIndex: number;
      stepIndex?: number;
      errorText: string;
      /**
       * Whether the server already reported this failure to Sentry. Sent only
       * by surfaces with a capture policy (Ask MCPJam), so the client reports
       * exactly the failures the server did not.
       */
      captured?: boolean;
    }
  | {
      type: "context_compaction";
      turnId: string;
      promptIndex: number;
      stepIndex: number;
      loop: "hosted" | "in-process" | "sdk";
      trigger: "refusal" | "usage";
      model: string;
      messagesCovered: number;
      inputTokensBefore?: number;
      summaryTokens?: number;
      outcome: "success" | "failure";
    }
  | {
      // Transient idle-heartbeat. Emitted only while the stream has been
      // quiet, so LB/proxy idle timers don't sever the SSE connection during
      // long upstream provider waits. Consumers MUST ignore this event:
      // it does not represent any state change.
      type: "heartbeat";
      turnId: string;
      promptIndex: number;
    };

export function mergeLiveChatTraceUsage(
  base?: LiveChatTraceUsage,
  delta?: LiveChatTraceUsage,
): LiveChatTraceUsage | undefined {
  if (!base && !delta) {
    return undefined;
  }

  const next: LiveChatTraceUsage = {};
  const inputTokens = (base?.inputTokens ?? 0) + (delta?.inputTokens ?? 0);
  const outputTokens = (base?.outputTokens ?? 0) + (delta?.outputTokens ?? 0);
  const totalTokens = (base?.totalTokens ?? 0) + (delta?.totalTokens ?? 0);
  const reasoningTokens =
    (base?.reasoningTokens ?? 0) + (delta?.reasoningTokens ?? 0);
  const cachedInputTokens =
    (base?.cachedInputTokens ?? 0) + (delta?.cachedInputTokens ?? 0);
  if (base?.cacheCreationInputTokens !== undefined || delta?.cacheCreationInputTokens !== undefined) {
    next.cacheCreationInputTokens = (base?.cacheCreationInputTokens ?? 0) + (delta?.cacheCreationInputTokens ?? 0);
  }

  if (inputTokens > 0) {
    next.inputTokens = inputTokens;
  }
  if (outputTokens > 0) {
    next.outputTokens = outputTokens;
  }
  if (totalTokens > 0) {
    next.totalTokens = totalTokens;
  }
  if (reasoningTokens > 0) {
    next.reasoningTokens = reasoningTokens;
  }
  if (cachedInputTokens > 0) {
    next.cachedInputTokens = cachedInputTokens;
  }

  return Object.keys(next).length > 0 ? next : undefined;
}

export function getTraceSpansDurationMs(
  spans: EvalTraceSpan[] | null | undefined,
): number {
  if (!Array.isArray(spans) || spans.length === 0) {
    return 0;
  }

  return spans.reduce((max, span) => Math.max(max, span.endMs), 0);
}

export function rebaseTraceSpans(
  spans: EvalTraceSpan[] | null | undefined,
  offsetMs: number,
): EvalTraceSpan[] {
  if (!Array.isArray(spans) || spans.length === 0) {
    return [];
  }

  return spans.map((span) => ({
    ...span,
    startMs: span.startMs + offsetMs,
    endMs: span.endMs + offsetMs,
  }));
}

/** Expand within each turn; inherited fields never cross a turn boundary. */
export function expandPersistedRequestPayloads(
  entries: PersistedRequestPayloadEntry[],
): LiveChatTraceRequestPayloadEntry[] {
  const previous = new Map<string, ResolvedModelRequestPayload>();
  return entries.map((entry) => {
    const prior = previous.get(entry.turnId);
    const payload = {
      system: entry.inherits?.system
        ? (prior?.system ?? "")
        : (entry.payload.system ?? ""),
      tools: entry.inherits?.tools
        ? (prior?.tools ?? {})
        : (entry.payload.tools ?? {}),
      messages: entry.payload.messages ?? [],
    };
    previous.set(entry.turnId, payload);
    const { inherits: _inherits, ...expanded } = entry;
    return { ...expanded, payload };
  });
}

/** Blob/HTTP envelopes carry arrays; Convex actions carry lossless JSON. */
export function readTraceRequestPayloads(
  trace: unknown,
): LiveChatTraceRequestPayloadEntry[] {
  if (!trace || typeof trace !== "object" || Array.isArray(trace)) return [];
  const envelope = trace as {
    requestPayloads?: PersistedRequestPayloadEntry[];
    requestPayloadsJson?: string;
  };
  try {
    const entries =
      envelope.requestPayloads ??
      (envelope.requestPayloadsJson
        ? JSON.parse(envelope.requestPayloadsJson)
        : undefined);
    return Array.isArray(entries)
      ? expandPersistedRequestPayloads(entries)
      : [];
  } catch {
    return [];
  }
}
