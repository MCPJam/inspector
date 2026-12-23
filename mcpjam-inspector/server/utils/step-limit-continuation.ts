export const STEP_LIMIT_NOTE =
  "I reached my step limit for this message. Send a message to continue.";

export const SWARM_STEP_LIMIT_NOTE =
  "I reached my step limit for this turn before finishing.";

const FINAL_STEP_BASE_INSTRUCTION =
  "This is your final step for this turn. Do not call any more tools. Give the best answer you can from the results you already have. Clearly state what is done, what is still unfinished, and the next step. If the task is complete, just answer.";

export const FINAL_STEP_CHAT_INSTRUCTION = `${FINAL_STEP_BASE_INSTRUCTION} If work remains, ask the user whether they want to continue with that next step.`;

export const FINAL_STEP_SWARM_INSTRUCTION = `${FINAL_STEP_BASE_INSTRUCTION} Do not ask whether to continue or wait for confirmation.`;

export function isClaudeModel(modelId: string, provider?: string): boolean {
  return provider === "anthropic" || modelId.startsWith("anthropic/");
}

export function resolveFinalStepInstruction(args: {
  isAutomaticFinalStep: boolean;
  hostStyle?: string;
  modelId: string;
  provider?: string;
  endpointPath?: string;
  sourceType?: string;
}): string | undefined {
  if (!args.isAutomaticFinalStep) return undefined;
  if (args.hostStyle !== "mcpjam") return undefined;
  if (!isClaudeModel(args.modelId, args.provider)) return undefined;
  if ((args.endpointPath ?? "/stream") === "/stream/org") return undefined;
  return args.sourceType === "direct"
    ? FINAL_STEP_CHAT_INSTRUCTION
    : FINAL_STEP_SWARM_INSTRUCTION;
}

export function resolveStepLimitNote(sourceType?: string): string {
  return sourceType === "swarm" || sourceType === "scenario"
    ? SWARM_STEP_LIMIT_NOTE
    : STEP_LIMIT_NOTE;
}
