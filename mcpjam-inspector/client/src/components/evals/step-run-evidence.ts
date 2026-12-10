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
  if (typeof record.content === "string") return record.content.trim() ? record.content : undefined;
  if (!Array.isArray(record.content)) return undefined;
  const parts = record.content
    .map(asRecord)
    .filter((p) => p?.type === "text" && typeof p.text === "string" && p.text.trim())
    .map((p) => p!.text as string);
  return parts.length ? parts.join("\n") : undefined;
}

function lastAssistantText(slice: readonly unknown[]): string | undefined {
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
  userIndices: readonly number[],
): string | undefined {
  if (!messages.length) return undefined;
  let minIdx = Number.POSITIVE_INFINITY;
  let maxIdx = -1;
  for (const span of spans) {
    const r = asRecord(span);
    if (r?.promptIndex !== promptIndex) continue;
    if (typeof r.messageStartIndex === "number" && r.messageStartIndex >= 0) minIdx = Math.min(minIdx, r.messageStartIndex);
    if (typeof r.messageEndIndex === "number" && r.messageEndIndex >= 0) maxIdx = Math.max(maxIdx, r.messageEndIndex);
  }
  if (minIdx <= maxIdx) {
    const fromSpans = lastAssistantText(messages.slice(minIdx, maxIdx + 1));
    if (fromSpans) return fromSpans;
  }
  if (promptIndex >= 0 && promptIndex < userIndices.length) {
    return lastAssistantText(messages.slice(userIndices[promptIndex]! + 1, userIndices[promptIndex + 1] ?? messages.length));
  }
  return userIndices.length === 0 && promptIndex === 0 ? lastAssistantText(messages) : undefined;
}

export function buildStepRunEvidence(steps: readonly TestStep[], trace: unknown): Map<string, StepRunEvidence> {
  const envelope = asRecord(trace);
  const prompts = Array.isArray(envelope?.prompts) ? envelope.prompts : [];
  const spans = Array.isArray(envelope?.spans) ? envelope.spans : [];
  const messages = Array.isArray(envelope?.messages) ? envelope.messages : [];
  const userIndices = messages.reduce<number[]>((acc, m, i) => (asRecord(m)?.role === "user" ? [...acc, i] : acc), []);
  const turnIndices = stepTurnIndices([...steps]);
  const evidence = new Map<string, StepRunEvidence>();

  steps.forEach((step, stepIndex) => {
    if (step.kind === "interact") return;
    const promptIndex = turnIndices[stepIndex];
    const summary = prompts.map(asRecord).find((p) => p?.promptIndex === promptIndex);
    const toolCallIds = new Set(
      spans
        .map(asRecord)
        .filter((s) => s?.category === "tool" && (s.promptIndex === promptIndex || s.authoredStepId === step.id))
        .map((s) => s?.toolCallId)
        .filter((id): id is string => typeof id === "string"),
    );
    const toolMessages: StepRunEvidence["toolMessages"] = [];
    if (toolCallIds.size) {
      for (const message of messages) {
        const content = asRecord(message)?.content;
        if (!Array.isArray(content)) continue;
        for (const part of content) {
          const r = asRecord(part);
          if ((r?.type === "tool-call" || r?.type === "tool-result") && typeof r.toolCallId === "string" && toolCallIds.has(r.toolCallId)) {
            toolMessages.push({ label: r.type === "tool-call" ? "Tool request" : "Tool result", value: part });
          }
        }
      }
    }
    const observedResponse = observedResponseForPrompt(messages, spans, promptIndex, userIndices);
    if (!summary && toolMessages.length === 0 && !observedResponse) return;
    evidence.set(step.id, {
      ...(typeof summary?.prompt === "string" ? { prompt: summary.prompt } : {}),
      ...(typeof summary?.expectedOutput === "string" ? { expectedOutput: summary.expectedOutput } : {}),
      ...(observedResponse ? { observedResponse } : {}),
      expectedToolCalls: Array.isArray(summary?.expectedToolCalls) ? summary.expectedToolCalls : [],
      actualToolCalls: Array.isArray(summary?.actualToolCalls) ? summary.actualToolCalls : [],
      toolMessages,
    });
  });

  return evidence;
}
