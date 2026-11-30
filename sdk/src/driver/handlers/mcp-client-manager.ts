import { MCPClientManager } from "../../mcp-client-manager/MCPClientManager.js";
import type {
  InputResponses,
  MrtrInputCollector,
} from "../../mcp-client-manager/mrtr-driver.js";
import type { MCPServerConfig, Tool } from "../../mcp-client-manager/types.js";
import type { MethodHandlers } from "../context.js";
import type { mcpClientManagerMethods } from "../protocol/mcp-client-manager.js";

const KIND = "MCPClientManager";

export const mcpClientManagerHandlers: MethodHandlers<
  keyof typeof mcpClientManagerMethods
> = {
  async "MCPClientManager.new"({ servers, options }, ctx) {
    const manager = new MCPClientManager(
      (servers ?? {}) as Record<string, MCPServerConfig>,
      options ?? {}
    );
    return { handle: ctx.handles.put(KIND, manager) };
  },
  async "MCPClientManager.connectToServer"({ self, serverId, config }, ctx) {
    await ctx
      .get<MCPClientManager>(self, KIND)
      .connectToServer(serverId, config as MCPServerConfig);
    return null;
  },
  async "MCPClientManager.listServers"({ self }, ctx) {
    return ctx.get<MCPClientManager>(self, KIND).listServers();
  },
  async "MCPClientManager.listTools"({ self, serverId }, ctx) {
    return ctx.get<MCPClientManager>(self, KIND).listTools(serverId);
  },
  async "MCPClientManager.getTools"({ self, serverIds }, ctx) {
    // Tools carry an `execute` closure, so the list stays in the driver and
    // the client gets its definitions plus a handle to pass to HostRunner.
    const tools: Tool[] = await ctx
      .get<MCPClientManager>(self, KIND)
      .getTools(serverIds);
    return {
      handle: ctx.handles.put("ToolList", tools),
      tools: tools.map(({ execute: _execute, ...definition }) => definition),
    };
  },
  async "MCPClientManager.executeTool"(
    { self, serverId, toolName, args },
    ctx
  ) {
    return ctx
      .get<MCPClientManager>(self, KIND)
      .executeTool(serverId, toolName, args ?? {});
  },
  async "MCPClientManager.setMrtrInputCollector"(
    { self, serverId, collect, selectFormSchema, extensionClaims },
    ctx
  ) {
    const collectInClient = ctx.callback(collect);
    // The client sees the round's requests, not the opaque `requestState`,
    // which must never be logged.
    const collector: MrtrInputCollector = async ({ state, inputRequests }) =>
      (await collectInClient({
        method: state.method,
        round: state.round,
        inputRequests,
      })) as InputResponses;
    const select = selectFormSchema
      ? ctx.callback(selectFormSchema)
      : undefined;
    ctx
      .get<MCPClientManager>(self, KIND)
      .setMrtrInputCollector(serverId, collector, {
        ...(extensionClaims ? { extensionClaims } : {}),
        ...(select ? { selectFormSchema: (params) => select(params) } : {}),
      });
    return null;
  },
  async "MCPClientManager.disconnectServer"({ self, serverId }, ctx) {
    await ctx.get<MCPClientManager>(self, KIND).disconnectServer(serverId);
    return null;
  },
  async "MCPClientManager.disconnectAllServers"({ self }, ctx) {
    await ctx.get<MCPClientManager>(self, KIND).disconnectAllServers();
    return null;
  },
};
