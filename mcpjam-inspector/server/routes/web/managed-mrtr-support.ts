import type { MCPServerConfig, MrtrInputCollector } from "@mcpjam/sdk";

export function withMrtrCollectorSupport(
  config: MCPServerConfig,
  collector: MrtrInputCollector | undefined,
  modernClientCapabilities?: Record<string, unknown>,
): MCPServerConfig {
  if (!collector) {
    if (config.supportsMrtr === false) return config;
    return { ...config, supportsMrtr: false };
  }
  if (
    config.supportsMrtr === false ||
    config.modernClientCapabilities ||
    !modernClientCapabilities
  ) {
    return config;
  }
  return { ...config, modernClientCapabilities };
}
