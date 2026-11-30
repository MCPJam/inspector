import type { HostExecutor } from "../../HostExecutor.js";
import { HostRunner } from "../../HostRunner.js";
import type { MCPClientManager } from "../../mcp-client-manager/MCPClientManager.js";
import type { Tool } from "../../mcp-client-manager/types.js";
import type { PromptResult } from "../../PromptResult.js";
import type { MethodHandlers } from "../context.js";
import type { hostRunnerMethods } from "../protocol/host-runner.js";
import { promptResultData } from "../wire.js";

/** Handle kinds that answer `HostExecutor.run`. */
export const EXECUTOR_KINDS = ["HostRunner", "HostExecutor"] as const;

export const hostRunnerHandlers: MethodHandlers<
  keyof typeof hostRunnerMethods
> = {
  async "HostRunner.new"({ config }, ctx) {
    const { tools, mcpClientManager, ...rest } = config;
    const runner = new HostRunner({
      ...rest,
      tools: ctx.get<Tool[]>(tools, "ToolList"),
      ...(mcpClientManager
        ? {
            mcpClientManager: ctx.get<MCPClientManager>(
              mcpClientManager,
              "MCPClientManager"
            ),
          }
        : {}),
    });
    return { handle: ctx.handles.put("HostRunner", runner) };
  },
  async "HostExecutor.run"({ self, message, options }, ctx) {
    const executor = ctx.get<HostExecutor>(self, ...EXECUTOR_KINDS);
    const context = options?.context?.map((ref) =>
      ctx.get<PromptResult>(ref, "PromptResult")
    );
    const { context: _refs, ...rest } = options ?? {};
    const result = await executor.run(message, {
      ...rest,
      ...(context ? { context } : {}),
    });
    return {
      handle: ctx.handles.put("PromptResult", result),
      data: promptResultData(result),
    };
  },
  async "PromptResult.toEvalResult"({ self, options }, ctx) {
    return ctx
      .get<PromptResult>(self, "PromptResult")
      .toEvalResult(options as Parameters<PromptResult["toEvalResult"]>[0]);
  },
};
