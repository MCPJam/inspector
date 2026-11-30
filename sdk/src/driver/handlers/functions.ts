import {
  reasoningEffortProviderOptions,
  supportedReasoningEfforts,
} from "../../host-config/reasoning-effort.js";
import { releaseMcpjamModelLeases } from "../../mcpjam-model-lease.js";
import { createCustomProvider, parseLLMString } from "../../model-factory.js";
import type { MethodHandlers } from "../context.js";
import type { functionMethods } from "../protocol/functions.js";

export const functionHandlers: MethodHandlers<keyof typeof functionMethods> = {
  async "functions.parseLLMString"({ llmString, customProviderNames }) {
    return parseLLMString(
      llmString,
      customProviderNames ? new Set(customProviderNames) : undefined
    );
  },
  async "functions.createCustomProvider"({ config }) {
    return createCustomProvider(config);
  },
  async "functions.supportedReasoningEfforts"({ input }) {
    return supportedReasoningEfforts(input);
  },
  async "functions.reasoningEffortProviderOptions"(args) {
    return reasoningEffortProviderOptions(args) ?? null;
  },
  async "functions.releaseMcpjamModelLeases"() {
    await releaseMcpjamModelLeases();
    return null;
  },
};
