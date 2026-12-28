import type { ModelMessage } from "ai";
import type { PromptTurn, TestStep } from "@/shared/steps";

export function journeyPrompts(steps: TestStep[]) {
  // Legacy resolution inserts a blank query when there are no authored turns.
  if (steps.length === 1 && steps[0].kind === "prompt" && !steps[0].prompt)
    return [];
  return steps.flatMap((step) =>
    step.kind === "prompt" ? [step.prompt] : [],
  );
}

export function journeyVerdictTurns(
  authored: PromptTurn[],
  prefixLength: number,
  indices: ReadonlyMap<ModelMessage, number>,
) {
  const turns = authored.slice(0, prefixLength);
  // The hosted driver indexes the user message before each assistant call.
  // Tool results and other context can share that index.
  for (const [message, index] of indices) {
    if (
      index === turns.length &&
      message.role === "user" &&
      typeof message.content === "string"
    ) {
      turns.push({
        id: `simulation-${index - prefixLength + 1}`,
        prompt: message.content,
        expectedToolCalls: [],
      });
    }
  }
  return turns;
}
