import type { MCPServerConfig, MrtrInputCollector } from "@mcpjam/sdk";

type ManagedMrtrConfig<T extends MCPServerConfig> =
  Omit<T, "supportsMrtr" | "modernClientCapabilities"> &
  Pick<MCPServerConfig, "supportsMrtr" | "modernClientCapabilities"> & {
    managedMrtrCollectorUnavailable?: true;
  };

export function withMrtrCollectorSupport<T extends MCPServerConfig>(
  config: T,
  collector: MrtrInputCollector | undefined,
  modernClientCapabilities?: Record<string, unknown>,
): ManagedMrtrConfig<T> {
  if (!collector) {
    if (config.supportsMrtr === false) return config;
    return {
      ...config,
      supportsMrtr: false,
      managedMrtrCollectorUnavailable: true,
    };
  }
  if (
    config.supportsMrtr === false ||
    config.modernClientCapabilities ||
    !modernClientCapabilities
  ) {
    return config;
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
  };
}
