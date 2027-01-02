import { canonicalizeHostConfigV2 } from "@mcpjam/sdk/host-config/internal";
import { stableStringifyJson } from "@/lib/client-config";
import {
  cloneHostTemplateInput,
  hostConfigInputsEqual,
  type HostConfigInputV2,
} from "@/lib/client-config-v2";

/** Saved configs have no template baseline: every present value may be deliberate. */
export function addHostTemplateDefaults(
  template: unknown,
  previous: HostConfigInputV2,
): HostConfigInputV2 {
  const latest = cloneHostTemplateInput(template);
  const saved = structuredClone(previous);
  const latestProfile = latest.mcpProfile;
  const savedProfile = saved.mcpProfile;
  const latestApps = latestProfile?.apps;
  const savedApps = savedProfile?.apps;
  const latestExtensions = latestApps?.pluginExtensions;
  const savedExtensions = savedApps?.pluginExtensions;
  const extensions = savedExtensions ?? latestExtensions;
  return {
    ...saved,
    // Capability payloads can use empty objects or arrays as an explicit value.
    // Only the known sparse profile maps below merge their individual keys.
    clientCapabilities: {
      ...latest.clientCapabilities,
      ...saved.clientCapabilities,
    },
    ...(latestProfile || savedProfile
      ? {
          mcpProfile: {
            ...latestProfile,
            ...savedProfile,
            profileVersion: 1,
            ...(latestApps || savedApps
              ? {
                  apps: {
                    ...latestApps,
                    ...savedApps,
                    ...(latestApps?.mcpAppsOverrides ||
                    savedApps?.mcpAppsOverrides
                      ? {
                          mcpAppsOverrides: {
                            ...latestApps?.mcpAppsOverrides,
                            ...savedApps?.mcpAppsOverrides,
                          },
                        }
                      : {}),
                    ...(extensions
                      ? {
                          pluginExtensions: {
                            ...extensions,
                            ...(latestExtensions?.capabilities ||
                            savedExtensions?.capabilities
                              ? {
                                  capabilities: {
                                    ...latestExtensions?.capabilities,
                                    ...savedExtensions?.capabilities,
                                  },
                                }
                              : {}),
                          },
                        }
                      : {}),
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}

/**
 * "Update to latest": the client behaves the way the catalog says, even where
 * it saved another value. Only what the user brought to the client stays: its
 * model and instructions, tool approval, servers, tools, computer and look.
 */
export function applyHostTemplate(
  template: unknown,
  previous: HostConfigInputV2,
): HostConfigInputV2 {
  const latest = cloneHostTemplateInput(template);
  const saved = structuredClone(previous);
  return {
    ...latest,
    hostStyle: saved.hostStyle,
    modelId: saved.modelId,
    modelSelection: saved.modelSelection,
    systemPrompt: saved.systemPrompt,
    systemPromptDefault: saved.systemPromptDefault,
    temperature: saved.temperature,
    requireToolApproval: saved.requireToolApproval,
    serverIds: saved.serverIds,
    optionalServerIds: saved.optionalServerIds,
    serverConnectionOverrides: saved.serverConnectionOverrides,
    builtInToolIds: saved.builtInToolIds,
    computer: saved.computer,
    browserProfileId: saved.browserProfileId,
    localBrowserEnabled: saved.localBrowserEnabled,
    harness: saved.harness,
    agentLoop: saved.agentLoop,
    chatUiOverride: saved.chatUiOverride,
    connectionDefaults: {
      ...latest.connectionDefaults,
      // Custom headers can carry the user's credentials.
      headers: {
        ...latest.connectionDefaults.headers,
        ...saved.connectionDefaults.headers,
      },
    },
    hostContext: {
      ...latest.hostContext,
      // The theme follows the app, not the catalog.
      ...(saved.hostContext.theme === undefined
        ? {}
        : { theme: saved.hostContext.theme }),
    },
  };
}

/** The bytes a draft is saved as, or undefined when it cannot be saved. */
function savedForm({
  // Kept as is: an older client can hold a legacy selection, which loads fine
  // but which the canonicalizer refuses.
  modelSelection,
  ...draft
}: HostConfigInputV2): string | undefined {
  try {
    return stableStringifyJson({
      ...canonicalizeHostConfigV2({
        ...draft,
        chatUiOverride: draft.chatUiOverride && { ...draft.chatUiOverride },
      }),
      modelSelection,
    });
  } catch {
    // A half-edited draft, or a catalog value newer than this build.
    return undefined;
  }
}

/**
 * Whether two drafts save as the same client. Saving sorts lists and drops
 * empty values, so a saved client can look different from its catalog entry.
 */
export function savesAsSameClient(
  a: HostConfigInputV2,
  b: HostConfigInputV2,
): boolean {
  if (hostConfigInputsEqual(a, b)) return true;
  const saved = savedForm(a);
  return saved !== undefined && saved === savedForm(b);
}
