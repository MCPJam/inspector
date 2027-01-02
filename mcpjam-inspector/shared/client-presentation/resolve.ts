/**
 * How a client presents itself on a surface: what it advertises to servers in
 * MCP `initialize`, the host context its Apps receive, and which built-in
 * tools its model gets. A sibling of KES-1060's
 * `resolveClientSessionCapabilities` (`shared/client-session/capabilities.ts`),
 * which decides which controls exist.
 *
 * The same client presents the same capabilities and host context on every
 * surface; only the model-tool policy follows the surface.
 */
import {
  applyPluginExtensionsToClientCapabilities,
  resolvePluginExtensions,
} from "@mcpjam/sdk/host-config/internal";
import {
  presentedHostContext,
  type PresentedHostContext,
} from "./host-context";
import {
  modelToolPolicy,
  type ModelToolPolicy,
  type PresentationSurface,
} from "./model-tools";

/**
 * The saved client (its host config) as stored. Every field is read
 * defensively, so a run's pinned snapshot and a turn's runtime config both
 * pass as they are.
 */
export interface PresentedClient {
  hostStyle?: unknown;
  harness?: unknown;
  mcpProfile?: unknown;
  clientCapabilities?: unknown;
  hostContext?: unknown;
}

export interface ClientPresentation {
  /**
   * What the client advertises in MCP `initialize`, before a turn installs
   * its own input handlers. Absent when the client declares none, so the
   * connection uses the SDK's defaults; `{}` advertises nothing.
   */
  mcpCapabilities: Record<string, unknown> | undefined;
  hostContext: PresentedHostContext;
  modelTools: ModelToolPolicy;
}

export function resolveClientPresentation(
  client: PresentedClient | null | undefined,
  surface: PresentationSurface,
): ClientPresentation {
  return {
    mcpCapabilities: presentedCapabilities(client ?? {}),
    hostContext: presentedHostContext(client ?? {}),
    modelTools: modelToolPolicy(surface),
  };
}

/**
 * The client's own capabilities, less the OpenAI form claims its plugin
 * extensions setting turns off.
 */
function presentedCapabilities(client: PresentedClient) {
  if (!isRecord(client.clientCapabilities)) return undefined;
  return applyPluginExtensionsToClientCapabilities(
    client.clientCapabilities,
    resolvePluginExtensions({
      hostStyle: typeof client.hostStyle === "string" ? client.hostStyle : null,
      harness: typeof client.harness === "string" ? client.harness : null,
      mcpProfile: isRecord(client.mcpProfile) ? client.mcpProfile : null,
    }),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
