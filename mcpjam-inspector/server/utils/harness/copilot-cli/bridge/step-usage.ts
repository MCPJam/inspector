import type { LanguageModelV4FinishReason } from "@ai-sdk/provider";
import type { SessionEvent } from "@github/copilot-sdk";

type UsageEvent = Extract<SessionEvent, { type: "assistant.usage" }>["data"];

function addTokens(total: number | undefined, tokens: number | undefined) {
  return tokens === undefined ? total : (total ?? 0) + tokens;
}

function usage(input: number | undefined, output: number | undefined) {
  return { inputTokens: { total: input }, outputTokens: { total: output } };
}

function stepFinishReason(
  raw: string | undefined,
): LanguageModelV4FinishReason {
  switch (raw) {
    case "tool_calls":
      return { unified: "tool-calls", raw };
    case "content_filter":
      return { unified: "content-filter", raw };
    case "length":
    case "stop":
      return { unified: raw, raw };
    default:
      return { unified: "other", raw };
  }
}

export function createCopilotStepUsage() {
  let stepInput: number | undefined;
  let stepOutput: number | undefined;
  let totalInput: number | undefined;
  let totalOutput: number | undefined;
  let rawFinishReason: string | undefined;
  return {
    record(data: UsageEvent) {
      stepInput = addTokens(stepInput, data.inputTokens);
      stepOutput = addTokens(stepOutput, data.outputTokens);
      totalInput = addTokens(totalInput, data.inputTokens);
      totalOutput = addTokens(totalOutput, data.outputTokens);
      rawFinishReason = data.finishReason;
    },
    takeStep(fallback: LanguageModelV4FinishReason) {
      const step = {
        usage: usage(stepInput, stepOutput),
        finishReason: rawFinishReason
          ? stepFinishReason(rawFinishReason)
          : fallback,
      };
      stepInput = undefined;
      stepOutput = undefined;
      rawFinishReason = undefined;
      return step;
    },
    total: () => usage(totalInput, totalOutput),
  };
}
