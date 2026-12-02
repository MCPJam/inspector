import type { MCPJamHandlerOptions } from "../mcpjam-stream-handler.js";

export type AssistantTurnHandlerOptions = Pick<
  MCPJamHandlerOptions,
  | "turnTiming"
  | "priorConversationImageBase64Bytes"
  | "onHarnessPromptImageBytesAdmitted"
>;

export function harnessPromptImageBudgetHandlerOptions(
  options: AssistantTurnHandlerOptions,
) {
  return {
    ...(options.priorConversationImageBase64Bytes !== undefined
      ? {
          priorConversationImageBase64Bytes:
            options.priorConversationImageBase64Bytes,
        }
      : {}),
    ...(options.onHarnessPromptImageBytesAdmitted
      ? {
          onHarnessPromptImageBytesAdmitted:
            options.onHarnessPromptImageBytesAdmitted,
        }
      : {}),
  };
}
