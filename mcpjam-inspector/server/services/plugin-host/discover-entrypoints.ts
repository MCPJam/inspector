import {
  pluginEntrypointKinds,
  pluginEntrypointTitle,
  pluginQuickAction,
  type PluginEntrypointTool,
} from "../../../shared/plugin-activation.js";
import {
  entrypointIssues,
  quickActionsShown,
  type EntrypointBehavior,
} from "../../../shared/plugin-entry-checks.js";
import { pluginResourceUri } from "./bindings.js";
import { pluginIconMetadata, type PluginIconMetadata } from "../../../shared/plugin-icons.js";

/** The same bounded icon presentation for every file/entrypoint catalog. */
export function discoveryIcons(serverInfoIcons: unknown) {
  let budget = 512 * 1024;
  const take = (icons: PluginIconMetadata["toolIcons"]) =>
    icons.slice(0, 4).filter((icon) => {
      if (icon.src.length > budget) return false;
      budget -= icon.src.length;
      return true;
    });
  const serverIcons = take(pluginIconMetadata([], serverInfoIcons).serverIcons);
  return {
    serverIcons,
    toolIcons: (icons: unknown) =>
      take(pluginIconMetadata(icons, []).toolIcons),
  };
}

export type AppEntrypointKind = "thread" | "global" | "quick-action";

/** The launcher catalog is shared by Playground and an authorized run. */
export function discoverAppEntrypoints(
  tools: readonly PluginEntrypointTool[],
  behavior: EntrypointBehavior | undefined,
  allowed: (kind: AppEntrypointKind) => boolean,
  serverInfoIcons: unknown,
) {
  const icons = discoveryIcons(serverInfoIcons);
  const hidden: string[] = [];
  const entries = tools.flatMap((tool) => {
    const kinds = pluginEntrypointKinds(tool).filter(allowed);
    if (!kinds.length) return [];
    try {
      pluginResourceUri(tool._meta);
    } catch {
      // A tool without a valid UI resource has no App launcher.
      return [];
    }
    const issues = entrypointIssues(tool, behavior);
    if (issues.hidden) {
      hidden.push(tool.name);
      return [];
    }
    const action = quickActionsShown(behavior) ? pluginQuickAction(tool) : undefined;
    const toolIcons = icons.toolIcons(tool.icons);
    const common = { toolName: tool.name, ...(toolIcons.length ? { toolIcons } : {}) };
    return [
      ...kinds.map((kind) => ({
        ...common,
        title: pluginEntrypointTitle(tool),
        kind,
        ...(issues.unopenable ? { unopenable: issues.unopenable } : {}),
      })),
      ...(action && allowed("quick-action")
        ? [{ ...common, title: action.title, kind: "quick-action" as const }]
        : []),
    ];
  });
  return { entries, hidden, serverIcons: icons.serverIcons };
}
