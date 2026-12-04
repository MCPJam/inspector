import { stepTurnIndices, type TestStep } from "@/shared/steps";

export type StepRunEvidence = {
  prompt?: string;
  expectedOutput?: string;
  observedResponse?: string;
  expectedToolCalls: unknown[];
  actualToolCalls: unknown[];
  toolMessages: Array<{ label: string; value: unknown }>;
};

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function extractAssistantText(message: unknown): string | undefined {
  const record = asRecord(message);
  if (record?.role !== "assistant") return undefined;
  if (typeof record.content === "string") {
    return record.content.trim() ? record.content : undefined;
  }
  if (!Array.isArray(record.content)) return undefined;
  const parts: string[] = [];
  for (const part of record.content) {
    const partRecord = asRecord(part);
    if (partRecord?.type === "text" && typeof partRecord.text === "string" && partRecord.text.trim()) {
      parts.push(partRecord.text);
    }
  }
  return parts.length ? parts.join("\n") : undefined;
}

function lastAssistantTextInSlice(slice: readonly unknown[]): string | undefined {
  for (let i = slice.length - 1; i >= 0; i -= 1) {
    const text = extractAssistantText(slice[i]);
    if (text) return text;
  }
  return undefined;
}

function observedResponseForPrompt(
  messages: readonly unknown[],
  spans: readonly unknown[],
  promptIndex: number,
  userMessageIndices: readonly number[],
): string | undefined {
  if (!messages.length) return undefined;

  let minIndex = Number.POSITIVE_INFINITY;
  let maxIndex = -1;
  for (const span of spans) {
    const record = asRecord(span);
    if (record?.promptIndex !== promptIndex) continue;
    if (typeof record.messageStartIndex === "number" && record.messageStartIndex >= 0) {
      minIndex = Math.min(minIndex, record.messageStartIndex);
    }
    if (typeof record.messageEndIndex === "number" && record.messageEndIndex >= 0) {
      maxIndex = Math.max(maxIndex, record.messageEndIndex);
    }
  }
  if (minIndex <= maxIndex) {
    const fromSpans = lastAssistantTextInSlice(messages.slice(minIndex, maxIndex + 1));
    if (fromSpans) return fromSpans;
  }

  if (promptIndex >= 0 && promptIndex < userMessageIndices.length) {
    const start = userMessageIndices[promptIndex]! + 1;
    const end = userMessageIndices[promptIndex + 1] ?? messages.length;
    return lastAssistantTextInSlice(messages.slice(start, end));
  }

  if (userMessageIndices.length === 0 && promptIndex === 0) {
    return lastAssistantTextInSlice(messages);
  }

  return undefined;
}

export function buildStepRunEvidence(
  steps: readonly TestStep[],
  trace: unknown,
): Map<string, StepRunEvidence> {
  const envelope = asRecord(trace);
  const prompts = Array.isArray(envelope?.prompts) ? envelope.prompts : [];
  const spans = Array.isArray(envelope?.spans) ? envelope.spans : [];
  const messages = Array.isArray(envelope?.messages) ? envelope.messages : [];
  const userMessageIndices: number[] = [];
  messages.forEach((message, index) => {
    if (asRecord(message)?.role === "user") {
      userMessageIndices.push(index);
    }
  });
  const turnIndices = stepTurnIndices([...steps]);
  const evidence = new Map<string, StepRunEvidence>();

  steps.forEach((step, stepIndex) => {
    if (step.kind === "interact") return;
    const promptIndex = turnIndices[stepIndex];
    const summary = prompts
      .map(asRecord)
      .find((prompt) => prompt?.promptIndex === promptIndex);
    const toolCallIds = new Set(
      spans
        .map(asRecord)
        .filter(
          (span) =>
            span?.category === "tool" &&
            (span.promptIndex === promptIndex || span.authoredStepId === step.id),
        )
        .map((span) => span?.toolCallId)
        .filter((id): id is string => typeof id === "string"),
    );
    const toolMessages: StepRunEvidence["toolMessages"] = [];

    if (toolCallIds.size) {
      for (const message of messages) {
        const content = asRecord(message)?.content;
        if (!Array.isArray(content)) continue;
        for (const part of content) {
          const record = asRecord(part);
          const id = record?.toolCallId;
          if (
            typeof record?.type === "string" &&
            (record.type === "tool-call" || record.type === "tool-result") &&
            typeof id === "string" &&
            toolCallIds.has(id)
          ) {
            toolMessages.push({
              label: record.type === "tool-call" ? "Tool request" : "Tool result",
              value: part,
            });
          }
        }
      }
    }

    const observedResponse = observedResponseForPrompt(
      messages,
      spans,
      promptIndex,
      userMessageIndices,
    );

    if (!summary && toolMessages.length === 0 && !observedResponse) return;
    evidence.set(step.id, {
      ...(typeof summary?.prompt === "string" ? { prompt: summary.prompt } : {}),
      ...(typeof summary?.expectedOutput === "string"
        ? { expectedOutput: summary.expectedOutput }
        : {}),
      ...(observedResponse ? { observedResponse } : {}),
      expectedToolCalls: Array.isArray(summary?.expectedToolCalls)
        ? summary.expectedToolCalls
        : [],
      actualToolCalls: Array.isArray(summary?.actualToolCalls)
        ? summary.actualToolCalls
        : [],
      toolMessages,
    });
  });

  return evidence;
}
