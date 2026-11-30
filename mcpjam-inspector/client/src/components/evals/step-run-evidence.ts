import { stepTurnIndices, type TestStep } from "@/shared/steps";

export type StepRunEvidence = {
  prompt?: string;
  expectedOutput?: string;
  expectedToolCalls: unknown[];
  actualToolCalls: unknown[];
  toolMessages: Array<{ label: string; value: unknown }>;
};

type RecordValue = Record<string, unknown>;

function asRecord(value: unknown): RecordValue | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RecordValue)
    : undefined;
}

export function buildStepRunEvidence(
  steps: readonly TestStep[],
  trace: unknown,
): Map<string, StepRunEvidence> {
  const envelope = asRecord(trace);
  const prompts = Array.isArray(envelope?.prompts) ? envelope.prompts : [];
  const spans = Array.isArray(envelope?.spans) ? envelope.spans : [];
  const messages = Array.isArray(envelope?.messages) ? envelope.messages : [];
  const turnIndices = stepTurnIndices([...steps]);
  const evidence = new Map<string, StepRunEvidence>();

  steps.forEach((step, stepIndex) => {
    if (step.kind !== "prompt" && step.kind !== "toolCall") return;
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

    if (!summary && toolMessages.length === 0) return;
    evidence.set(step.id, {
      ...(typeof summary?.prompt === "string" ? { prompt: summary.prompt } : {}),
      ...(typeof summary?.expectedOutput === "string"
        ? { expectedOutput: summary.expectedOutput }
        : {}),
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
