import type { HostCompatCatalog } from "@mcpjam/sdk/host-compat";

/** The caller named something the catalog doesn't have. */
export class CaniuseInputError extends Error {}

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
