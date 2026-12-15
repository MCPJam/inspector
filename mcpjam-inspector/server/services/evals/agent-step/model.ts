import { generateText, type ModelMessage } from "ai";
import { extractFinalAssistantMessage } from "@/shared/eval-matching";
import { liveChatTraceUsageFromAiSdk } from "@/shared/live-chat-trace";
import { engineApprovalMode } from "@/shared/tool-approval";
import {
  modelDefinitionSupportsTemperature,
  modelSupportsTemperature,
} from "@/shared/types";
import type { InfraFailureEvidence } from "../../../utils/infra-failure-evidence";
import { runUnifiedAssistantTurn } from "../../../utils/turn-execution";
import type {
  HostedStepHandlerContext,
  LocalStepHandlerContext,
} from "../step-handlers";
import { addUsageTotals, type UsageTotals } from "../types";

/**
 * The agent step's model, on the path and billing of the case's prompt steps:
 * the run's provider call locally (admitted and written back like a prompt
 * turn for an organization's models), `/stream` attributed to the iteration
 * when hosted. The persona's route serves only goal runs.
 */
export type AgentStepModelRequest = { system: string; prompt: string; signal: AbortSignal };
export type AgentStepModelReply = { text: string; usage?: UsageTotals };
export type AgentStepModel = (request: AgentStepModelRequest) => Promise<AgentStepModelReply>;

/** One short JSON action per call. */
const MAX_OUTPUT_TOKENS = 1_024;

function anySignal(signal: AbortSignal, run?: AbortSignal): AbortSignal {
  return run ? AbortSignal.any([signal, run]) : signal;
}

/** Undefined on a model-free iteration, which has no model to call. */
export function localAgentStepModel(
  ctx: LocalStepHandlerContext,
): AgentStepModel | undefined {
  const { llmModel } = ctx;
  if (!llmModel) return undefined;
  return async ({ system, prompt, signal }) => {
    const messages: ModelMessage[] = [{ role: "user", content: prompt }];
    const model = (await ctx.beforeModelCall?.({ tools: {}, messages })) ?? llmModel;
    const abortSignal = anySignal(signal, ctx.abortSignal);
    try {
      const result = await generateText({
        model,
        system,
        messages,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        maxRetries: ctx.turnRetries,
        abortSignal,
        // A reasoning effort rules out a sampling temperature.
        ...(ctx.providerOptions
          ? { providerOptions: ctx.providerOptions }
          : modelSupportsTemperature(ctx.test.model)
            ? { temperature: 0 }
            : {}),
      });
      const usage = liveChatTraceUsageFromAiSdk(result.totalUsage);
      addUsageTotals(ctx.acc.accumulatedUsage, usage);
      await ctx.onModelCallSettled?.({
        outcome: "ok",
        ...(usage ? { usage } : {}),
        at: Date.now(),
      });
      return { text: result.text, ...(usage ? { usage } : {}) };
    } catch (error) {
      await ctx.onModelCallSettled?.({
        outcome: abortSignal.aborted ? "aborted" : "error",
        ...(abortSignal.aborted ? {} : { code: "provider_error" }),
        at: Date.now(),
      });
      throw error;
    }
  };
}

export function hostedAgentStepModel(
  ctx: HostedStepHandlerContext,
): AgentStepModel {
  return async ({ system, prompt, signal }) => {
    let engineError: { message: string; infra?: InfraFailureEvidence } | undefined;
    const turn = await runUnifiedAssistantTurn({
      runtime: {
        kind: "hosted",
        endpointPath: ctx.endpointPath,
        extraBodyFields: {
          ...ctx.extraBodyFields,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
        },
        ...(ctx.extraHeaders ? { extraHeaders: ctx.extraHeaders } : {}),
      },
      messages: [{ role: "user", content: prompt }],
      modelDefinition: { ...ctx.modelDefinition, id: ctx.modelId },
      systemPrompt: system,
      ...(modelDefinitionSupportsTemperature(ctx.modelDefinition)
        ? { temperature: 0 }
        : {}),
      tools: {},
      mcpClientManager: ctx.mcpClientManager,
      authContext: ctx.evalAuthContext,
      sourceType: "eval",
      origin: "eval",
      streamSink: "none",
      persistMode: "caller",
      approvalMode: engineApprovalMode("eval"),
      abortSignal: anySignal(signal, ctx.abortSignal),
      maxSteps: 1,
      onEngineError: (event: { message: string; infra?: InfraFailureEvidence }) => {
        engineError = event;
      },
    });
    // With the backend's typed evidence, which the runner's infra check reads.
    if (engineError) throw Object.assign(new Error(engineError.message), { infra: engineError.infra });
    const usage = turn.usage;
    addUsageTotals(ctx.acc.accumulatedUsage, usage);
    return {
      text: extractFinalAssistantMessage(turn.newMessages) ?? "",
      ...(usage ? { usage } : {}),
    };
  };
}
