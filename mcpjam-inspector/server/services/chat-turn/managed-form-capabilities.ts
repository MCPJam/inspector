import {
  OPENAI_ELICITATION_EXTENSION,
  type MCPClientManager,
} from "@mcpjam/sdk";
import { installedFormClientCapabilities } from "../plugin-host/owned-legacy.js";
import { ownedPluginFormSchema } from "../plugin-host/owned-mrtr.js";

type ManagedElicitationCapabilities = {
  clientCapabilities?: Record<string, unknown>;
  modernClientCapabilities?: Record<string, unknown>;
};

type LegacyBinding = NonNullable<
  Parameters<typeof installedFormClientCapabilities>[1]["legacy"]
>;
type MrtrOptions = Parameters<MCPClientManager["setMrtrInputCollector"]>[2];

export function managedMrtrInputOptionsForServer(
  serverId: string,
  modelOptions: MrtrOptions,
  inlineFormServer: boolean,
): MrtrOptions {
  if (modelOptions || !inlineFormServer) return modelOptions;
  return {
    extensionClaims: [OPENAI_ELICITATION_EXTENSION],
    selectFormSchema: (params) => ownedPluginFormSchema(params, serverId),
  };
}

/**
 * The client's presented capabilities (`resolveClientPresentation`) with the
 * OpenAI form claims this turn's own handlers can answer, and no others.
 */
export function installManagedFormCapabilities(
  elicitation: ManagedElicitationCapabilities,
  forms: boolean | undefined,
  legacyBinding: LegacyBinding | undefined,
  mrtr: boolean,
) {
  const installedForms = {
    ...(legacyBinding ? { legacy: legacyBinding } : {}),
    mrtr,
  };
  const install = (capabilities: Record<string, unknown> | undefined) =>
    installedFormClientCapabilities(capabilities, installedForms, forms);

  return {
    clientCapabilities: install(elicitation.clientCapabilities),
    modernClientCapabilities: elicitation.modernClientCapabilities
      ? install(elicitation.modernClientCapabilities)
      : undefined,
  };
}
