import { randomUUID } from "node:crypto";
import { OpenAISettingsReadResultSchema } from "@openai/mcp-extensions/server";
import type { MCPClientManager } from "@mcpjam/sdk";
import { resolvePluginExtensionBehavior } from "@mcpjam/sdk/host-config/internal";
import { mcpAppToolResultSchema } from "@mcpjam/sdk/widget-runtime";
import type { SessionView } from "../../shared/client-session/types";
import { pluginEntrypointPlan } from "../../shared/plugin-activation";
import { parsePluginMentionItems, pluginMentionQuerySchema } from "../../shared/plugin-mentions";
import {
  parsePluginSettingsDocument,
  parsePluginSettingsSet,
  parsePluginSettingsUpdate,
  pluginSettingsCapability,
} from "../../shared/plugin-settings";
import type { RunAppCatalog, RunAppPartIntent } from "../../shared/unattended-workspace";
import { settingsToolValidation } from "./plugin-host/settings-catalog";
import { pluginToolCallValidation } from "./plugin-host/tool-call-validation";
import { pluginTransport, type RunAppCatalogHost } from "./run-app-catalog";

type OpenApp = SessionView["apps"]["open"][number];
type Tool = Awaited<ReturnType<MCPClientManager["listTools"]>>["tools"][number];

/** A settings tab's id. An App's is its tool call's, so the prefix keeps them apart. */
const settingsTab = (serverId: string) => `settings:${serverId}`;

/**
 * The client page's App parts besides opening an App: quick actions, settings
 * and @-mention search. Each runs the server's own tools as the Playground's
 * plugin host does, as a call the person makes, and keeps what the page shows
 * in the run's App catalog: open settings' documents and a search's results.
 */
export function createRunAppParts(input: {
  manager: Pick<MCPClientManager, "listTools" | "getInitializationInfo">;
  host: RunAppCatalogHost;
  catalog: () => RunAppCatalog | undefined;
  /** A call the person makes through the page, under the run's App tool policy. */
  call: (serverId: string, name: string, args: Record<string, unknown>) => Promise<unknown>;
  /**
   * Readies the App a quick action's tool has, before its call: it refuses
   * when the page can't open another App, and then shows the call's result.
   * A tool with no App has nothing to show.
   */
  show: (serverId: string, toolName: string) => (args: Record<string, unknown>, result: unknown) => Promise<void>;
  signal?: AbortSignal;
}) {
  const { manager, call, signal } = input;
  /** The server whose settings the side panel shows in its App's place. */
  let shown: string | undefined;
  const row = (serverId: string) => {
    const server = input.catalog()?.servers.find((each) => each.serverId === serverId);
    if (!server) throw new Error("This App is unavailable.");
    return server;
  };
  // Each part runs from the server's current declarations, as opening an App does.
  const named = async (serverId: string, name: string): Promise<Tool> => {
    const { tools } = await manager.listTools(serverId, undefined, { signal, cacheMode: "bypass" });
    const [tool, ...others] = tools.filter((each) => each.name === name);
    if (!tool || others.length) throw new Error("This App is unavailable.");
    return tool;
  };
  /** The server whose settings tab `id` is, while they're open. */
  const openSettings = (id: string) => input.catalog()?.servers
    .find(({ serverId, settings }) => settingsTab(serverId) === id && settings?.document !== undefined);

  async function quickAction(serverId: string, toolName: string) {
    const source = await named(serverId, toolName);
    const { params } = pluginEntrypointPlan(source, { kind: "quick-action", requestId: randomUUID() },
      resolvePluginExtensionBehavior(input.host));
    const target = await named(serverId, params.name);
    const check = pluginToolCallValidation(target, params.arguments,
      () => new Error("This quick action has an invalid declaration or result."));
    const show = input.show(serverId, params.name);
    const result = await call(serverId, params.name, params.arguments);
    check(result);
    await show(params.arguments, result);
  }

  /** The settings tool's structured result, checked against its declared schemas. */
  async function settingsCall(serverId: string, tool: Tool, args: Record<string, unknown>) {
    const check = settingsToolValidation(tool, args);
    const result = await call(serverId, tool.name, args);
    check(result);
    return mcpAppToolResultSchema.parse(result).structuredContent;
  }

  async function settings(serverId: string, set: Readonly<Record<string, string | number | boolean>> | undefined) {
    const server = row(serverId);
    const capability = pluginSettingsCapability(
      manager.getInitializationInfo(serverId)?.serverCapabilities, pluginTransport(manager, serverId));
    if (!server.settings || !capability) throw new Error("This server has no settings.");
    // Opening reads the settings; a save changes the open ones, as the Playground's editor does.
    let document = set ? server.settings.document : undefined;
    document ??= await settingsCall(serverId, await named(serverId, capability.readTool), {});
    const { fields } = parsePluginSettingsDocument(document);
    if (set) {
      const update = await named(serverId, capability.updateTool);
      const values = parsePluginSettingsUpdate(fields,
        await settingsCall(serverId, update, parsePluginSettingsSet(fields, { set })));
      document = { ...OpenAISettingsReadResultSchema.parse(document), values };
    }
    server.settings = { document };
    shown = serverId;
  }

  async function mention(serverId: string, query: string) {
    const server = row(serverId);
    const toolName = server.mentions?.toolName;
    if (!toolName) throw new Error("This server has no mention search.");
    const items = parsePluginMentionItems(await call(serverId, toolName, pluginMentionQuerySchema.parse({ query })));
    server.mentions = { toolName, found: { query, items } };
  }

  return {
    run(intent: RunAppPartIntent): Promise<void> {
      if (intent.kind === "quick-action") return quickAction(intent.serverId, intent.toolName);
      if (intent.kind === "settings") return settings(intent.serverId, intent.set);
      return mention(intent.serverId, intent.query);
    },
    /** The side panel's tabs: the run's Apps, then each open settings, shown in place of the App. */
    tabs(apps: readonly OpenApp[]): OpenApp[] {
      const open = (input.catalog()?.servers ?? []).filter(({ settings }) => settings?.document !== undefined);
      return [
        ...apps.map((app) => (shown ? { ...app, active: false } : app)),
        ...open.map(({ serverId, name }) => ({
          id: settingsTab(serverId), serverId, title: `${name} settings`, active: shown === serverId, kind: "settings" as const,
        })),
      ];
    },
    /** Shows a settings tab; false when `id` names none. */
    select(id: string): boolean {
      const server = openSettings(id);
      if (!server) return false;
      shown = server.serverId;
      return true;
    },
    /** Closes a settings tab; false when `id` names none. */
    close(id: string): boolean {
      const server = openSettings(id);
      if (!server) return false;
      server.settings = {};
      if (shown === server.serverId) shown = undefined;
      return true;
    },
    /** True while settings show in the App's place. */
    showing: () => shown !== undefined,
    /** An App is about to show, so settings give way; true when they were showing. */
    hide(): boolean {
      const was = shown !== undefined;
      shown = undefined;
      return was;
    },
  };
}
export type RunAppParts = ReturnType<typeof createRunAppParts>;
