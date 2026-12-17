import { z } from "zod";

import type { PromptOptions } from "../../HostExecutor.js";
import type { HostRunnerConfig } from "../../HostRunner.js";
import { MODEL_REASONING_EFFORTS } from "../../host-config/model-selection.js";
import type { CustomProvider, PromptResultData } from "../../types.js";
import {
  handleRef,
  handleResult,
  type Expect,
  type KeysCovered,
  type PassesThrough,
} from "./common.js";
import { promptOverrides } from "./reporting.js";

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
  | "mcpjamFallbackAuth"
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

/**
 * A `stopWhen` condition, sent as a descriptor because the AI SDK's are
 * functions: `hasToolCall` (with `toolName`) or `stepCountIs` (with
 * `stepCount`), the two the host-runner reference documents. One object
 * rather than a union, so every client generator gets one plain model.
 */
export const stopCondition = z
  .object({
    kind: z.enum(["hasToolCall", "stepCountIs"]),
    /** For `hasToolCall`: stop after the step that calls this tool. */
    toolName: z.string().optional(),
    /** For `stepCountIs`: stop after this many steps. */
    stepCount: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((condition, context) => {
    const field = condition.kind === "hasToolCall" ? "toolName" : "stepCount";
    if (condition[field] === undefined) {
      context.addIssue({
        code: "custom",
        path: [field],
        message: `${condition.kind} needs ${field}.`,
      });
    }
  })
  .meta({ id: "StopCondition" });

export const promptOptions = z
  .object({
    /** Earlier results (handles from `HostExecutor.run`) to continue from. */
    context: z.union([handleRef, z.array(handleRef)]).optional(),
    stopWhen: z.union([stopCondition, z.array(stopCondition)]).optional(),
    timeout: z
      .union([
        z.number().int().positive(),
        z
          .object({
            totalMs: z.number().int().positive().optional(),
            stepMs: z.number().int().positive().optional(),
            chunkMs: z.number().int().positive().optional(),
          })
          .strict(),
      ])
      .optional(),
    timeoutMs: z.number().int().positive().optional(),
    stopAfterToolCall: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .strict()
  .meta({ id: "PromptOptions" })
  .optional();

/** Signals can't cross a process boundary. */
type _PromptKeys = Expect<
  KeysCovered<
    NonNullable<z.infer<typeof promptOptions>>,
    PromptOptions,
    "abortSignal"
  >
>;

/**
 * What a prompt returned. Nested engine shapes (AI SDK messages, widget
 * snapshots, spans) are open objects; every object here accepts fields added
 * later, so an engine update never breaks an older client.
 */
const record = z.record(z.string(), z.unknown());
export const promptResultData = z
  .looseObject({
    prompt: z.string(),
    text: z.string(),
    messages: z.array(record),
    toolCalls: z.array(
      z
        .looseObject({ toolName: z.string(), arguments: record })
        .meta({ id: "ToolCall" })
    ),
    malformedToolCalls: z
      .array(
        z
          .looseObject({ toolName: z.string(), input: z.string() })
          .meta({ id: "MalformedToolCall" })
      )
      .optional(),
    usage: z
      .looseObject({
        inputTokens: z.number().int(),
        outputTokens: z.number().int(),
        totalTokens: z.number().int(),
      })
      .meta({ id: "TokenUsage" }),
    latency: z
      .looseObject({ e2eMs: z.number(), llmMs: z.number(), mcpMs: z.number() })
      .meta({ id: "LatencyBreakdown" }),
    error: z.string().optional(),
    provider: z.string().optional(),
    model: z.string().optional(),
    widgetSnapshots: z.array(record).optional(),
    spans: z.array(record).optional(),
    recordedContext: record.optional(),
  })
  .meta({ id: "PromptResultData" });

// A loose object's inferred type has an index signature; its shape doesn't.
type _ResultKeys = Expect<
  KeysCovered<typeof promptResultData.shape, PromptResultData, never>
>;

const runnerOptions = hostRunnerConfig
  .partial()
  .meta({ id: "HostRunnerOptions" });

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
    result: z.object({ handle: z.string(), data: promptResultData }),
  },
  /** A runner with some options replaced, as `HostRunner.withOptions`. */
  "HostRunner.withOptions": {
    params: z.object({ self: handleRef, options: runnerOptions }).strict(),
    result: handleResult,
  },
  "HostRunner.getReasoningEffort": {
    params: z.object({ self: handleRef }).strict(),
    result: z.enum(MODEL_REASONING_EFFORTS).nullable(),
  },
  /**
   * Creates an error result, as the static `PromptResult.error` does. Other
   * results come only from running a prompt.
   */
  "PromptResult.new": {
    params: z
      .object({
        error: z.string(),
        latency: z
          .union([
            z.number(),
            z.object({
              e2eMs: z.number(),
              llmMs: z.number(),
              mcpMs: z.number(),
            }),
          ])
          .optional(),
        prompt: z.string().optional(),
        metadata: z
          .object({
            provider: z.string().optional(),
            model: z.string().optional(),
          })
          .strict()
          .optional(),
      })
      .strict(),
    result: handleResult,
  },
  "PromptResult.toEvalResult": {
    params: z.object({ self: handleRef, options: promptOverrides }).strict(),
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
  _ResultKeys,
];
