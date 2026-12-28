import type { MCPClientManager } from "@mcpjam/sdk";
import {
  resolvePluginExtensionBehavior,
  resolvePluginExtensions,
} from "@mcpjam/sdk/host-config/internal";
import type { RunAppCatalog, RunAppOpenIntent } from "../../shared/unattended-workspace";
import { entrypointIssues } from "../../shared/plugin-entry-checks";
import { pluginEntrypointPlan } from "../../shared/plugin-activation";
import { discoverAppEntrypoints } from "./plugin-host/discover-entrypoints";
import { pluginToolCallValidation } from "./plugin-host/tool-call-validation";
import { pluginResourceUri } from "./plugin-host/bindings";

export type RunAppCatalogHost = Parameters<typeof resolvePluginExtensions>[0];
type Server = RunAppCatalog["servers"][number];

/** Why an App could not be opened, in words a run's reader can act on. */
export class RunAppOpenError extends Error {}

/** Resolve the execution details from the run's current server declaration. */
export async function admitRunApp(
  manager: Pick<MCPClientManager, "listTools">,
  host: RunAppCatalogHost,
  workspaceId: string,
  intent: RunAppOpenIntent,
  signal?: AbortSignal,
) {
  const { enabled, capabilities } = resolvePluginExtensions(host);
  if (!enabled || !(intent.entrypoint === "global" ? capabilities.sidebarApps : capabilities.conversationPanels)) {
    throw new RunAppOpenError("This App entry point is unavailable.");
  }
  const { tools } = await manager.listTools(intent.serverId, undefined, { signal, cacheMode: "bypass" });
  signal?.throwIfAborted();
  const matches = tools.filter((tool) => tool.name === intent.toolName);
  const [tool] = matches;
  const behavior = resolvePluginExtensionBehavior(host);
  if (matches.length !== 1 || entrypointIssues(tool, behavior).hidden) throw new RunAppOpenError("This App entry point is unavailable.");
  pluginResourceUri(tool._meta);
  const { params } = pluginEntrypointPlan(tool,
    intent.entrypoint === "thread" ? { kind: "thread", threadId: workspaceId } : { kind: "global" }, behavior);
  const validateResult = pluginToolCallValidation(tool, params.arguments, () => new RunAppOpenError("This App entry point has an invalid declaration or result."));
  return { params, validateResult };
}

export async function readRunAppCatalog(
  manager: Pick<MCPClientManager, "getInitializationInfo" | "listTools">,
  servers: readonly { id: string; name: string }[],
  host: RunAppCatalogHost,
  signal?: AbortSignal,
): Promise<RunAppCatalog | undefined> {
  const { enabled, capabilities } = resolvePluginExtensions(host);
  if (!enabled || (!capabilities.sidebarApps && !capabilities.conversationPanels)) return;
  const behavior = resolvePluginExtensionBehavior(host);
  const rows = await Promise.all(servers.map(async ({ id, name }): Promise<Server> => {
    const server = { serverId: id, name };
    try {
      const { tools } = await manager.listTools(id, undefined, { signal });
      const { entries, serverIcons } = discoverAppEntrypoints(
        tools,
        behavior,
        (kind) => kind === "thread" ? capabilities.conversationPanels : capabilities.sidebarApps,
        manager.getInitializationInfo(id)?.serverVersion?.icons,
      );
      return { ...server, entries, icons: serverIcons };
    } catch {
      // A discovery failure is visible without removing other servers' launchers.
      signal?.throwIfAborted();
      return { ...server, failed: true, entries: [] };
    }
  }));
  return { servers: rows };
}
