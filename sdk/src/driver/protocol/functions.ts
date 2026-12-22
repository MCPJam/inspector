import { z } from "zod";

import { MODEL_REASONING_EFFORTS } from "../../host-config/model-selection.js";
import type { SupportedReasoningEffortsInput } from "../../host-config/reasoning-effort.js";
import { RUNNABLE_HARNESS_IDS } from "../../host-config/types.js";
import type { EvalMatchOptions } from "../../matchers.js";
import type { createCustomProvider } from "../../model-factory.js";
import { type Expect, type KeysCovered } from "./common.js";

/**
 * Stateless engine functions. They read tables that change with the engine
 * (built-in providers, reasoning-effort support), so Python calls them here
 * instead of keeping copies. The Python SDK generates a module-level function
 * for each `functions.*` method.
 */
const customProviderInput = z
  .object({
    name: z.string(),
    protocol: z.enum(["openai-compatible", "anthropic-compatible"]),
    baseUrl: z.string(),
    /** A list, or one comma-separated string. */
    modelIds: z.union([z.string(), z.array(z.string())]),
    apiKey: z.string().optional(),
    apiKeyEnvVar: z.string().optional(),
    useChatCompletions: z.boolean().optional(),
  })
  .strict()
  .meta({ id: "CustomProviderInput" });

type _CustomProviderKeys = Expect<
  KeysCovered<
    z.infer<typeof customProviderInput>,
    Parameters<typeof createCustomProvider>[0],
    never
  >
>;

const supportedEffortsInput = z
  .object({
    route: z.enum(["direct", "hosted", "orgCloud", "org"]),
    providerKey: z.string(),
    modelId: z.string(),
    catalogEfforts: z.array(z.string()).optional(),
    harness: z.enum(RUNNABLE_HARNESS_IDS).optional(),
  })
  .strict()
  .meta({ id: "SupportedReasoningEffortsInput" });

type _SupportedEffortsKeys = Expect<
  KeysCovered<
    z.infer<typeof supportedEffortsInput>,
    SupportedReasoningEffortsInput,
    never
  >
>;

export const matchOptions = z
  .object({
    toolCallOrder: z.enum(["ignore", "strict", "superset"]).optional(),
    maxExtraToolCalls: z.number().int().min(0).nullable().optional(),
    allowExtraToolCalls: z.boolean().optional(),
    argumentMatching: z.enum(["exact", "partial", "ignore"]).optional(),
  })
  .strict()
  .meta({ id: "EvalMatchOptions" });

type _MatchOptionKeys = Expect<
  KeysCovered<z.infer<typeof matchOptions>, EvalMatchOptions, never>
>;

const evalToolCall = z
  .looseObject({
    toolName: z.string(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    failed: z.boolean().optional(),
  })
  .meta({ id: "EvalToolCall" });

export const functionMethods = {
  "functions.evaluateToolCalls": {
    params: z
      .object({
        expected: z.array(evalToolCall),
        actual: z.array(evalToolCall),
        options: matchOptions
          .extend({ isNegativeTest: z.boolean().optional() })
          .meta({ id: "EvaluateToolCallsOptions" })
          .optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "functions.resolveMatchOptions": {
    params: z
      .object({
        suite: matchOptions.optional(),
        testCase: matchOptions.optional(),
        runOverride: matchOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "functions.parseLLMString": {
    params: z
      .object({
        llmString: z.string(),
        customProviderNames: z.array(z.string()).optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "functions.createCustomProvider": {
    params: z.object({ config: customProviderInput }).strict(),
    result: z.unknown(),
  },
  "functions.supportedReasoningEfforts": {
    params: z.object({ input: supportedEffortsInput }).strict(),
    result: z.array(z.enum(MODEL_REASONING_EFFORTS)),
  },
  "functions.reasoningEffortProviderOptions": {
    params: z
      .object({
        providerKey: z.string(),
        modelId: z.string(),
        effort: z.enum(MODEL_REASONING_EFFORTS),
      })
      .strict(),
    result: z.unknown(),
  },
  "functions.releaseMcpjamModelLeases": {
    params: z.object({}).strict(),
    result: z.null(),
  },
} as const;

export type FunctionDriftChecks = [
  _CustomProviderKeys,
  _SupportedEffortsKeys,
  _MatchOptionKeys,
];
