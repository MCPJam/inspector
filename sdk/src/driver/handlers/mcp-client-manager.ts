import { MCPClientManager } from "../../mcp-client-manager/MCPClientManager.js";
import type {
  InputResponses,
  MrtrInputCollector,
} from "../../mcp-client-manager/mrtr-driver.js";
import type {
  MCPClientManagerOptions,
  MCPServerConfig,
  Tool,
} from "../../mcp-client-manager/types.js";
import type {
  DriverContext,
  MethodHandlers,
  MethodParams,
} from "../context.js";
import type { CallbackRef } from "../protocol/common.js";
import type { mcpClientManagerMethods } from "../protocol/mcp-client-manager.js";
import { serverConfigFromWire } from "./server-config.js";

const KIND = "MCPClientManager";

/**
 * An engine hook the engine never waits on (a logger), backed by a client
 * callback. A failed callback is reported on stderr, which the client shows.
 */
function notifier(
  ctx: DriverContext,
  ref: CallbackRef,
  name: string
): (event: unknown) => void {
  const call = ctx.callback(ref);
  return (event) => {
    call(event).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`mcpjam driver: the ${name} callback failed: ${reason}`);
    });
  };
}

type ManagerOptionParams = NonNullable<
  MethodParams<"MCPClientManager.new">["options"]
>;

function managerOptions(
  ctx: DriverContext,
  options: ManagerOptionParams | undefined
): MCPClientManagerOptions {
  const { negotiationOutcomeLogger, cacheEventLogger, rpcLogger, ...rest } =
    options ?? {};
  return {
    ...rest,
    ...(negotiationOutcomeLogger && {
      negotiationOutcomeLogger: notifier(
        ctx,
        negotiationOutcomeLogger,
        "negotiationOutcomeLogger"
      ),
    }),
    ...(cacheEventLogger && {
      cacheEventLogger: notifier(ctx, cacheEventLogger, "cacheEventLogger"),
    }),
    ...(rpcLogger && { rpcLogger: notifier(ctx, rpcLogger, "rpcLogger") }),
  };
}

function manager(ctx: DriverContext, self: { $handle: string }) {
  return ctx.get<MCPClientManager>(self, KIND);
}

export const mcpClientManagerHandlers: MethodHandlers<
  keyof typeof mcpClientManagerMethods
> = {
  async "MCPClientManager.new"({ servers, options }, ctx) {
    const configs: Record<string, MCPServerConfig> = {};
    for (const [serverId, config] of Object.entries(servers ?? {})) {
      configs[serverId] = serverConfigFromWire(ctx, config);
    }
    const created = new MCPClientManager(configs, managerOptions(ctx, options));
    return { handle: ctx.handles.put(KIND, created) };
  },
  async "MCPClientManager.connectToServer"({ self, serverId, config }, ctx) {
    await manager(ctx, self).connectToServer(
      serverId,
      serverConfigFromWire(ctx, config)
    );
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
    { self, serverId, toolName, args, options },
    ctx
  ) {
    return manager(ctx, self).executeTool(
      serverId,
      toolName,
      args ?? {},
      options
    );
  },
  async "MCPClientManager.pingServer"({ self, serverId, options }, ctx) {
    return manager(ctx, self).pingServer(serverId, options);
  },
  async "MCPClientManager.listResources"(
    { self, serverId, params, options },
    ctx
  ) {
    return manager(ctx, self).listResources(serverId, params, options);
  },
  async "MCPClientManager.readResource"(
    { self, serverId, params, options },
    ctx
  ) {
    return manager(ctx, self).readResource(serverId, params, options);
  },
  async "MCPClientManager.listPrompts"(
    { self, serverId, params, options },
    ctx
  ) {
    return manager(ctx, self).listPrompts(serverId, params, options);
  },
  async "MCPClientManager.getPrompt"({ self, serverId, params, options }, ctx) {
    return manager(ctx, self).getPrompt(serverId, params, options);
  },
  async "MCPClientManager.clearMrtrInputCollector"({ self, serverId }, ctx) {
    manager(ctx, self).clearMrtrInputCollector(serverId);
    return null;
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
