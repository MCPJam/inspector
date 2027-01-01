import type { MrtrInputCollector } from "@mcpjam/sdk";

type ManagedMrtrCollectorSources = {
  model: (serverId: string) => MrtrInputCollector | undefined;
  inlineForm: (serverId: string) => MrtrInputCollector | undefined;
  hosted?: (
    serverId: string,
    connectionKey: string,
  ) => MrtrInputCollector | undefined;
  harness: (
    serverId: string,
    organizationId?: string | null,
  ) => MrtrInputCollector | undefined;
  harnessUrlCapable: boolean;
  localForm?: (serverId: string) => MrtrInputCollector | undefined;
};

export function createManagedMrtrCollectorSelection(
  sources: ManagedMrtrCollectorSources,
) {
  const urlCapabilityByConnection = new Map<string, boolean>();

  return {
    collectorForServer(
      serverId: string,
      organizationId?: string | null,
      connectionId?: string,
    ) {
      const key = connectionId ?? serverId;
      const modelCollector = sources.model(serverId);
      if (modelCollector) {
        urlCapabilityByConnection.set(key, false);
        return modelCollector;
      }
      const inlineCollector = sources.inlineForm(serverId);
      if (inlineCollector) {
        urlCapabilityByConnection.set(key, false);
        return inlineCollector;
      }
      const hostedCollector = sources.hosted?.(serverId, key);
      if (hostedCollector) {
        urlCapabilityByConnection.set(key, true);
        return hostedCollector;
      }
      const harnessCollector = sources.harness(serverId, organizationId);
      if (harnessCollector) {
        urlCapabilityByConnection.set(key, sources.harnessUrlCapable);
        return harnessCollector;
      }
      urlCapabilityByConnection.delete(key);
      return sources.localForm?.(serverId);
    },
    urlCapableForConnection(serverId: string, connectionId?: string) {
      return urlCapabilityByConnection.get(connectionId ?? serverId) === true;
    },
  };
}
