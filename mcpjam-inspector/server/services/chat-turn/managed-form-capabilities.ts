import { applyPluginExtensionsToClientCapabilities } from "@mcpjam/sdk/host-config/internal";
import { installedFormClientCapabilities } from "../plugin-host/owned-legacy.js";

type ManagedElicitationCapabilities = {
  clientCapabilities?: Record<string, unknown>;
  modernClientCapabilities?: Record<string, unknown>;
};

type PluginExtensions = Parameters<
  typeof applyPluginExtensionsToClientCapabilities
>[1];

type LegacyBinding = NonNullable<
  Parameters<typeof installedFormClientCapabilities>[1]["legacy"]
>;

export function installManagedFormCapabilities(
  elicitation: ManagedElicitationCapabilities,
  pluginExtensions: PluginExtensions | undefined,
  legacyBinding: LegacyBinding | undefined,
  mrtr: boolean,
) {
  const installedForms = {
    ...(legacyBinding ? { legacy: legacyBinding } : {}),
    mrtr,
  };
  const install = (capabilities: Record<string, unknown> | undefined) =>
    installedFormClientCapabilities(
      capabilities && pluginExtensions
        ? applyPluginExtensionsToClientCapabilities(
            capabilities,
            pluginExtensions,
          )
        : capabilities,
      installedForms,
      pluginExtensions?.capabilities.forms,
    );

  return {
    clientCapabilities: install(elicitation.clientCapabilities),
    modernClientCapabilities: elicitation.modernClientCapabilities
      ? install(elicitation.modernClientCapabilities)
      : undefined,
  };
}
