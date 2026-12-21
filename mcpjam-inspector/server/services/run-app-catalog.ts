import type { MCPClientManager } from "@mcpjam/sdk";
import {
  resolvePluginExtensionBehavior,
  resolvePluginExtensions,
} from "@mcpjam/sdk/host-config/internal";
import type { RunAppCatalog, RunAppOpenIntent } from "../../shared/unattended-workspace";
import { entrypointIssues } from "../../shared/plugin-entry-checks";
import { pluginEntrypointPlan } from "../../shared/plugin-activation";
import { pluginMentionSearchTool } from "../../shared/plugin-mentions";
import { PluginSettingsError, pluginSettingsCapability } from "../../shared/plugin-settings";
import { pluginRuntimeProfile } from "../../shared/plugin-runtime-profile";
import { discoverAppEntrypoints } from "./plugin-host/discover-entrypoints";
import { pluginToolCallValidation } from "./plugin-host/tool-call-validation";
import { pluginResourceUri } from "./plugin-host/bindings";

export type RunAppCatalogHost = Parameters<typeof resolvePluginExtensions>[0];
type Server = RunAppCatalog["servers"][number];
type Tools = Awaited<ReturnType<MCPClientManager["listTools"]>>["tools"];

/** How the plugin extensions read a server's declarations: 2026-07-28 has no experimental fallback. */
export function pluginTransport(manager: Pick<MCPClientManager, "getInitializationInfo">, serverId: string) {
  return manager.getInitializationInfo(serverId)?.protocolVersion === "2026-07-28" ? "mrtr" as const : "legacy" as const;
}

/**
 * What the client page adds to a server's Apps, where the client shows it:
 * settings and @-mention search. A declaration MCPJam can't use adds
 * nothing, as in the Playground, whose Logs say why. File viewers wait for
 * a run to hold a file to open.
 */
function clientPageParts(
  tools: Tools,
  facts: { serverId: string; serverCapabilities: unknown; transport: "legacy" | "mrtr" },
  shown: ReturnType<typeof resolvePluginExtensions>["capabilities"],
): Pick<Server, "settings" | "mentions"> {
  let settings: Server["settings"];
  try {
    const capability = shown.settings && pluginSettingsCapability(facts.serverCapabilities, facts.transport);
    if (capability && tools.some(({ name }) => name === capability.readTool)) settings = {};
  } catch (error) {
    if (!(error instanceof PluginSettingsError)) throw error;
  }
  const mention = shown.mentions ? pluginMentionSearchTool({ ...facts, tools }, facts.serverId).tool : undefined;
  return {
    ...(settings && { settings }),
    ...(mention && { mentions: { toolName: mention.name } }),
  };
}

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
    throw new Error("This App entry point is unavailable.");
  }
  const { tools } = await manager.listTools(intent.serverId, undefined, { signal, cacheMode: "bypass" });
  signal?.throwIfAborted();
  const matches = tools.filter((tool) => tool.name === intent.toolName);
  const [tool] = matches;
  const behavior = resolvePluginExtensionBehavior(host);
  if (matches.length !== 1 || entrypointIssues(tool, behavior).hidden) throw new Error("This App entry point is unavailable.");
  pluginResourceUri(tool._meta);
  const { params } = pluginEntrypointPlan(tool,
    intent.entrypoint === "thread" ? { kind: "thread", threadId: workspaceId } : { kind: "global" }, behavior);
  const validateResult = pluginToolCallValidation(tool, params.arguments, () => new Error("This App entry point has an invalid declaration or result."));
  return { params, validateResult };
}

/** `parts`: the run draws the client page, which also offers settings and @-mentions. */
export async function readRunAppCatalog(
  manager: Pick<MCPClientManager, "getInitializationInfo" | "listTools">,
  servers: readonly { id: string; name: string }[],
  host: RunAppCatalogHost,
  signal?: AbortSignal,
  parts = false,
): Promise<RunAppCatalog | undefined> {
  const { enabled, capabilities } = resolvePluginExtensions(host);
  if (!enabled || (!capabilities.sidebarApps && !capabilities.conversationPanels)) return;
  const behavior = resolvePluginExtensionBehavior(host);
  const rows = await Promise.all(servers.map(async ({ id, name }): Promise<Server> => {
    const server = { serverId: id, name };
    try {
      const { tools } = await manager.listTools(id, undefined, { signal });
      const info = manager.getInitializationInfo(id);
      const { entries, serverIcons } = discoverAppEntrypoints(
        tools,
        behavior,
        (kind) => kind === "thread" ? capabilities.conversationPanels : capabilities.sidebarApps,
        info?.serverVersion?.icons,
      );
      if (parts) {
        const facts = { serverId: id, serverCapabilities: info?.serverCapabilities, transport: pluginTransport(manager, id) };
        return { ...server, ...clientPageParts(tools, facts, capabilities), entries, icons: serverIcons };
      }
      return { ...server, entries, icons: serverIcons };
    } catch {
      // A discovery failure is visible without removing other servers' launchers.
      signal?.throwIfAborted();
      return { ...server, failed: true, entries: [] };
    }
  }));
  return { servers: rows, ...(parts && capabilities.deepLinks && { deepLinks: pluginRuntimeProfile(host) }) };
}
