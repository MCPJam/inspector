import {
  reasoningEffortProviderOptions,
  supportedReasoningEfforts,
} from "../../host-config/reasoning-effort.js";
import { evaluateToolCalls, resolveMatchOptions } from "../../matchers.js";
import { releaseMcpjamModelLeases } from "../../mcpjam-model-lease.js";
import { createCustomProvider, parseLLMString } from "../../model-factory.js";
import type { MethodHandlers } from "../context.js";
import type { functionMethods } from "../protocol/functions.js";

export const functionHandlers: MethodHandlers<keyof typeof functionMethods> = {
  async "functions.evaluateToolCalls"({ expected, actual, options }) {
    // `EvalToolCall` types `arguments` as required, but the docs let a call
    // leave it out, and the engine reads a missing one as `{}`.
    const calls = (list: typeof expected) =>
      list.map((call) => ({ ...call, arguments: call.arguments ?? {} }));
    return evaluateToolCalls(calls(expected), calls(actual), options);
  },
  async "functions.resolveMatchOptions"({ suite, testCase, runOverride }) {
    return resolveMatchOptions(suite, testCase, runOverride);
  },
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
