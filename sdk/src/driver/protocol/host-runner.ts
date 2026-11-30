import { z } from "zod";

import type { PromptOptions } from "../../HostExecutor.js";
import type { HostRunnerConfig } from "../../HostRunner.js";
import { MODEL_REASONING_EFFORTS } from "../../host-config/model-selection.js";
import type { CustomProvider } from "../../types.js";
import {
  handleRef,
  handleResult,
  type Expect,
  type KeysCovered,
  type PassesThrough,
} from "./common.js";

export const customProvider = z
  .object({
    name: z.string(),
    protocol: z.enum(["openai-compatible", "anthropic-compatible"]),
    baseUrl: z.string(),
    modelIds: z.array(z.string()),
    apiKey: z.string().optional(),
    apiKeyEnvVar: z.string().optional(),
    useChatCompletions: z.boolean().optional(),
  })
  .strict()
  .meta({ id: "CustomProvider" });

type _ProviderKeys = Expect<
  KeysCovered<z.infer<typeof customProvider>, CustomProvider, never>
>;
type _ProviderPasses = Expect<
  PassesThrough<z.infer<typeof customProvider>, CustomProvider>
>;

/** The `model`-based variant of `HostRunnerConfig` (no saved host). */
type ModelRunnerConfig = Extract<HostRunnerConfig, { host?: undefined }>;

export const hostRunnerConfig = z
  .object({
    model: z.string(),
    apiKey: z.string(),
    /** A handle from `MCPClientManager.getTools`: tools carry `execute`. */
    tools: handleRef,
    /** A handle from `MCPClientManager.new`. */
    mcpClientManager: handleRef.optional(),
    systemPrompt: z.string().optional(),
    temperature: z.number().optional(),
    reasoningEffort: z.enum(MODEL_REASONING_EFFORTS).optional(),
    maxSteps: z.number().int().positive().optional(),
    baseUrls: z
      .object({
        ollama: z.string().optional(),
        azure: z.string().optional(),
        anthropic: z.string().optional(),
        openai: z.string().optional(),
        bedrock: z.string().optional(),
        mcpjam: z.string().optional(),
      })
      .strict()
      .optional(),
    customProviders: z.record(z.string(), customProvider).optional(),
    injectOpenAiCompat: z.boolean().optional(),
    toolDescriptionOverrides: z.record(z.string(), z.string()).optional(),
    progressiveToolDiscoveryWhenUnset: z.literal("auto").optional(),
  })
  .strict()
  .meta({ id: "HostRunnerConfig" });

/**
 * Not carried: `host` (saved hosts, plan step 7) and the fields the Inspector
 * app uses internally (MCPJam leases and auth, the model factory override,
 * the policy-blocked tool list).
 */
type RunnerOmitted =
  | "host"
  | "mcpjamLeaseScope"
  | "mcpjamBaseUrl"
  | "mcpjamProject"
  | "mcpjamAuth"
  | "createLanguageModel"
  | "policyBlockedToolCallIds";

type _RunnerKeys = Expect<
  KeysCovered<
    z.infer<typeof hostRunnerConfig>,
    ModelRunnerConfig,
    RunnerOmitted
  >
>;
type _RunnerPasses = Expect<
  PassesThrough<
    z.infer<typeof hostRunnerConfig>,
    ModelRunnerConfig,
    "tools" | "mcpClientManager"
  >
>;

export const promptOptions = z
  .object({
    /** Earlier results (handles from `HostExecutor.run`) to continue from. */
    context: z.array(handleRef).optional(),
    timeoutMs: z.number().int().positive().optional(),
    stopAfterToolCall: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .strict()
  .meta({ id: "PromptOptions" })
  .optional();

/**
 * `stopWhen` descriptors and the AI SDK `timeout` object arrive with plan
 * step 7; signals can't cross.
 */
type _PromptKeys = Expect<
  KeysCovered<
    NonNullable<z.infer<typeof promptOptions>>,
    PromptOptions,
    "abortSignal" | "stopWhen" | "timeout"
  >
>;

export const hostRunnerMethods = {
  "HostRunner.new": {
    params: z.object({ config: hostRunnerConfig }).strict(),
    result: handleResult,
  },
  /**
   * Runs one prompt on a `HostRunner`, or on the executor an `EvalTest`
   * passes to `execute`. The result keeps a handle for `toEvalResult`.
   */
  "HostExecutor.run": {
    params: z
      .object({ self: handleRef, message: z.string(), options: promptOptions })
      .strict(),
    result: z.object({ handle: z.string(), data: z.unknown() }),
  },
  "PromptResult.toEvalResult": {
    params: z
      .object({
        self: handleRef,
        options: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
    result: z.unknown(),
  },
} as const;

/** Compile-time drift checks; see `KeysCovered` and `PassesThrough`. */
export type DriftChecks = [
  _ProviderKeys,
  _ProviderPasses,
  _RunnerKeys,
  _RunnerPasses,
  _PromptKeys,
];
