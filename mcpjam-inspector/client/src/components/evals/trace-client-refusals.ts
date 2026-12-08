import type {
  TraceContentPart,
  TraceSourceMessage,
} from "@mcpjam/chat-ui/trace";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import {
  clientDenialResultOf,
  PERSONA_APPROVAL_DENIAL,
  RECORDED_APPROVAL_DENIAL,
  refusedCallText,
  SYNTHETIC_SESSION_APPROVAL_DENIAL,
} from "@/shared/tool-approval";
import type { TraceEnvelope } from "./trace-viewer-adapter";

function isPersonaDenialResult(output: unknown): boolean {
  let result = output;
  if (
    result && typeof result === "object" &&
    "type" in result && result.type === "error-text" &&
    "value" in result && typeof result.value === "string" &&
    result.value.startsWith("{")
  ) {
    try {
      result = JSON.parse(result.value);
    } catch {
      return false;
    }
  }
  if (!result || typeof result !== "object" ||
      !("isError" in result) || result.isError !== true ||
      !("content" in result) || !Array.isArray(result.content) ||
      result.content.length !== 1) {
    return false;
  }
  const [block]: unknown[] = result.content;
  return !!block && typeof block === "object" &&
    "type" in block && block.type === "text" &&
    "text" in block && block.text === PERSONA_APPROVAL_DENIAL;
}

function clientRefusalReason(
  part: TraceContentPart,
  spanRefused: boolean,
): string | undefined {
  for (const output of [part.output, part.result, part.error]) {
    const marked = clientDenialResultOf(output);
    if (marked) return refusedCallText(marked) ?? RECORDED_APPROVAL_DENIAL;
    if (isPersonaDenialResult(output)) return PERSONA_APPROVAL_DENIAL;
    if (!output || typeof output !== "object" || !("type" in output)) {
      if (
        typeof output === "string" &&
        (spanRefused ||
          output === SYNTHETIC_SESSION_APPROVAL_DENIAL ||
          output === PERSONA_APPROVAL_DENIAL)
      ) {
        return output;
      }
      continue;
    }
    if (output.type === "execution-denied") {
      return "reason" in output && typeof output.reason === "string"
        ? output.reason
        : RECORDED_APPROVAL_DENIAL;
    }
    // Older hosted runs saved only MCPJam's fixed approval message.
    if (
      output.type === "error-text" &&
      "value" in output &&
      typeof output.value === "string" &&
      (spanRefused ||
        output.value === SYNTHETIC_SESSION_APPROVAL_DENIAL ||
        output.value === PERSONA_APPROVAL_DENIAL)
    ) {
      return output.value;
    }
  }
  return spanRefused ? SYNTHETIC_SESSION_APPROVAL_DENIAL : undefined;
}

type Transcript = TraceEnvelope | TraceSourceMessage | TraceSourceMessage[] | null;

function isTraceMessage(
  trace: TraceEnvelope | TraceSourceMessage,
): trace is TraceSourceMessage {
  return "role" in trace && typeof trace.role === "string";
}

export function prepareClientRefusals(
  trace: Transcript,
  spans: EvalTraceSpan[],
): { trace: Transcript; refusedIds: Set<string> } {
  const refusedIds = new Set<string>();
  const spanRefusals = new Set(spans.flatMap((span) =>
    span.category === "tool" && span.clientDenial === "refused" && span.toolCallId
      ? [span.toolCallId]
      : [],
  ));

  const prepareMessage = (message: TraceSourceMessage): TraceSourceMessage => {
    if (
      (message.role !== "assistant" && message.role !== "tool") ||
      !Array.isArray(message.content)
    ) return message;
    let changed = false;
    const parts = message.content.filter(
      (part): part is TraceContentPart =>
        !!part && typeof part.type === "string",
    );
    const content = parts.map((part) => {
      if (part.type !== "tool-result" || !part.toolCallId) return part;
      const error = clientRefusalReason(part, spanRefusals.has(part.toolCallId));
      if (!error) return part;
      refusedIds.add(part.toolCallId);
      changed = true;
      return { ...part, error };
    });
    return changed ? { role: message.role, content } : message;
  };

  if (Array.isArray(trace)) return { trace: trace.map(prepareMessage), refusedIds };
  if (trace && "messages" in trace && Array.isArray(trace.messages)) {
    const messages = trace.messages.map(prepareMessage);
    return { trace: { ...trace, messages }, refusedIds };
  }
  if (trace && isTraceMessage(trace)) {
    return { trace: prepareMessage(trace), refusedIds };
  }
  return { trace, refusedIds };
}
