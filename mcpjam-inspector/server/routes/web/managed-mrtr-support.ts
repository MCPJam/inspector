import type { MCPServerConfig, MrtrInputCollector } from "@mcpjam/sdk";

type ManagedMrtrConfig<T extends MCPServerConfig> = T extends MCPServerConfig
  ? Omit<T, "supportsMrtr" | "modernClientCapabilities"> &
      Pick<MCPServerConfig, "supportsMrtr" | "modernClientCapabilities"> & {
        managedMrtrCollectorUnavailable?: true;
        managedModernCapabilitiesForDiscovery: true;
      }
  : never;

export function withMrtrCollectorSupport<T extends MCPServerConfig>(
  config: T,
  collector: MrtrInputCollector | undefined,
  modernClientCapabilities?: Record<string, unknown>,
): ManagedMrtrConfig<T>;
export function withMrtrCollectorSupport(
  config: MCPServerConfig,
  collector: MrtrInputCollector | undefined,
  modernClientCapabilities?: Record<string, unknown>,
): MCPServerConfig & {
  managedMrtrCollectorUnavailable?: true;
  managedModernCapabilitiesForDiscovery: true;
} {
  if (!collector) {
    if (config.supportsMrtr === false) {
      return { ...config, managedModernCapabilitiesForDiscovery: true };
    }
    return {
      ...config,
      supportsMrtr: false,
      managedMrtrCollectorUnavailable: true,
      managedModernCapabilitiesForDiscovery: true,
    };
  }
  if (
    config.supportsMrtr === false ||
    config.modernClientCapabilities ||
    !modernClientCapabilities
  ) {
    return { ...config, managedModernCapabilitiesForDiscovery: true };
  }
  const effectiveCapabilities = {
    ...(config.clientCapabilities ?? modernClientCapabilities),
  };
  if (Object.hasOwn(modernClientCapabilities, "elicitation")) {
    effectiveCapabilities.elicitation = modernClientCapabilities.elicitation;
  } else {
    delete effectiveCapabilities.elicitation;
  }
  return {
    ...config,
    modernClientCapabilities: effectiveCapabilities,
    managedModernCapabilitiesForDiscovery: true,
  };
}
