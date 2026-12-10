import { hasToolCall, stepCountIs } from "ai";

import type { HostExecutor } from "../../HostExecutor.js";
import { HostRunner } from "../../HostRunner.js";
import type { MCPClientManager } from "../../mcp-client-manager/MCPClientManager.js";
import type { Tool } from "../../mcp-client-manager/types.js";
import { PromptResult } from "../../PromptResult.js";
import type { EvalResultInput } from "../../eval-reporting-types.js";
import type {
  DriverContext,
  MethodHandlers,
  MethodParams,
} from "../context.js";
import type { HandleRef } from "../protocol/common.js";
import type { hostRunnerMethods } from "../protocol/host-runner.js";
import { promptResultData } from "../wire.js";

/** Resolves the manager handle in runner options. */
function runnerObjects<T extends { mcpClientManager?: HandleRef }>(
  ctx: DriverContext,
  { mcpClientManager, ...rest }: T
): Omit<T, "mcpClientManager"> & { mcpClientManager?: MCPClientManager } {
  return {
    ...rest,
    ...(mcpClientManager && {
      mcpClientManager: ctx.get<MCPClientManager>(
        mcpClientManager,
        "MCPClientManager"
      ),
    }),
  };
}

type WireOverrides = MethodParams<"PromptResult.toEvalResult">["options"];

/**
 * Prompt overrides as `toEvalResult` and the reporter's prompt calls take
 * them; only the open widget-snapshot objects are narrowed.
 */
export function promptOverrides(values: WireOverrides) {
  if (!values) return undefined;
  const { widgetSnapshots, ...rest } = values;
  return {
    ...rest,
    ...(widgetSnapshots && {
      widgetSnapshots: widgetSnapshots as EvalResultInput["widgetSnapshots"],
    }),
  };
}

/** Handle kinds that answer `HostExecutor.run`. */
export const EXECUTOR_KINDS = ["HostRunner", "HostExecutor"] as const;

export const hostRunnerHandlers: MethodHandlers<
  keyof typeof hostRunnerMethods
> = {
  async "HostRunner.new"({ config }, ctx) {
    const { tools, ...rest } = config;
    const runner = new HostRunner({
      ...runnerObjects(ctx, rest),
      tools: ctx.get<Tool[]>(tools, "ToolList"),
    });
    return { handle: ctx.handles.put("HostRunner", runner) };
  },
  async "HostExecutor.run"({ self, message, options }, ctx, abortSignal) {
    const executor = ctx.get<HostExecutor>(self, ...EXECUTOR_KINDS);
    const { context: refs, stopWhen, ...rest } = options ?? {};
    const context = refs
      ? (Array.isArray(refs) ? refs : [refs]).map((ref) =>
          ctx.get<PromptResult>(ref, "PromptResult")
        )
      : undefined;
    const conditions = stopWhen
      ? (Array.isArray(stopWhen) ? stopWhen : [stopWhen]).map((condition) =>
          condition.kind === "stepCountIs"
            ? stepCountIs(condition.stepCount ?? 1)
            : hasToolCall(condition.toolName ?? "")
        )
      : undefined;
    const result = await executor.run(message, {
      ...rest,
      abortSignal,
      ...(context ? { context } : {}),
      ...(conditions ? { stopWhen: conditions } : {}),
    });
    abortSignal.throwIfAborted();
    return {
      handle: ctx.handles.put("PromptResult", result),
      data: promptResultData(result),
    };
  },
  async "HostRunner.withOptions"({ self, options }, ctx) {
    const { tools, ...rest } = options;
    const runner = ctx.get<HostRunner>(self, "HostRunner").withOptions({
      ...runnerObjects(ctx, rest),
      ...(tools ? { tools: ctx.get<Tool[]>(tools, "ToolList") } : {}),
    });
    return { handle: ctx.handles.put("HostRunner", runner) };
  },
  async "HostRunner.getReasoningEffort"({ self }, ctx) {
    return ctx.get<HostRunner>(self, "HostRunner").getReasoningEffort() ?? null;
  },
  async "PromptResult.new"({ error, latency, prompt, metadata }, ctx) {
    const result = PromptResult.error(error, latency, prompt, metadata);
    return { handle: ctx.handles.put("PromptResult", result) };
  },
  async "PromptResult.toEvalResult"({ self, options }, ctx) {
    return ctx
      .get<PromptResult>(self, "PromptResult")
      .toEvalResult(promptOverrides(options));
  },
};
