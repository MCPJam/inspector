import type { MCPClientManager } from "@mcpjam/sdk";
import {
  resolvePluginExtensionBehavior,
  resolvePluginExtensions,
} from "@mcpjam/sdk/host-config/internal";
import type { RunAppCatalog } from "../../shared/unattended-workspace";
import { discoverAppEntrypoints } from "./plugin-host/discover-entrypoints";

export type RunAppCatalogHost = Parameters<typeof resolvePluginExtensions>[0];
type Server = RunAppCatalog["servers"][number];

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
