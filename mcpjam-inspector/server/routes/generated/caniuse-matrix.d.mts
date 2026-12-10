import type { HostCompatCatalog } from "@mcpjam/sdk/host-compat";

export function createCaniuseQueries(catalog: HostCompatCatalog): {
  listClients(): Record<string, unknown>;
  searchCapabilities(input: {
    query?: string;
    offset?: number;
    limit?: number;
  }): Record<string, unknown>;
  getSupport(input: {
    capability: string;
    clients?: string[];
    slice?: string;
  }): Record<string, unknown>;
};
