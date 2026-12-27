import { HOSTED_MODE } from "@/lib/config";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";
import {
  bundledHostCompatCatalog,
  getCatalogTemplate,
} from "@mcpjam/sdk/host-compat";
import { resolveEffectiveClientCapabilities } from "@/lib/effective-client";
import { withMcpAppsRendering } from "@/lib/host-capabilities";
import { WEB_CLIENT_TEMPLATE_IDS } from "@/shared/web-clients";
import { webClientVendorOfHost } from "@/lib/web-accounts/clients";
import { useHostCatalog } from "@/lib/host-compat/use-host-catalog";

/**
 * Resolver returning the effective `clientCapabilities` blob the render
 * gate should evaluate for a given tool, scoped to its server.
 *
 * Returning `undefined` means "no host config in scope" — preserves the
 * legacy `hostSupportsWidgetRendering(undefined) === true` behavior so
 * surfaces without a wrapping `ActiveHostCapsResolverScope` keep
 * rendering widgets (test fixtures, edge surfaces).
 *
 * Calls `resolveEffectiveClientCapabilities` from `lib/effective-client`,
 * the same function used by the connect path to build `initialize`. So
 * the gate cannot drift from what the server was actually initialized
 * with: per-server `clientCapabilities` overrides strip/add the UI
 * extension here exactly as they do at initialize-time.
 */
export type ActiveHostCapsResolver = (
  serverId?: string
) => Record<string, unknown> | undefined;

const NO_OP_RESOLVER: ActiveHostCapsResolver = () => undefined;

/**
 * Per-scope resolver that returns the effective `clientCapabilities` for
 * the active host + the tool's server. Mirrors
 * {@link ActiveMcpProfileContext} / {@link ScenarioHostCapabilitiesOverrideContext}:
 * a single Provider sets the value for whatever scope owns the host
 * config (scenario, eval suite, direct chat). Downstream readers call
 * {@link useActiveHostCapsResolver} and pass the tool's `serverId`.
 *
 * **`clientCapabilities` vs `hostCapabilities`:**
 *   - `clientCapabilities` is what the MCP client (the host) advertises
 *     to the SERVER in the base-protocol `initialize` exchange. The MCP
 *     UI extension lives here under
 *     `extensions["io.modelcontextprotocol/ui"]`.
 *   - `hostCapabilities` (handled by
 *     {@link ScenarioHostCapabilitiesOverrideProvider}) is what the host
 *     advertises to WIDGETS via the MCP Apps `ui/initialize` response.
 *
 * **Why a resolver and not a cached value:** the render gate must agree
 * with what `initialize` actually sent. `initialize` uses per-server
 * `resolveEffectiveClientCapabilities` from `lib/effective-client.ts`,
 * where a per-server override can strip or add the UI extension. Caching
 * host-level caps lets the renderer disagree with `initialize` for any
 * server with an override. Calling the same function at render time, with
 * the tool's `serverId`, keeps both sides in lockstep by construction.
 */
const ActiveHostCapsResolverContext =
  createContext<ActiveHostCapsResolver>(NO_OP_RESOLVER);

export const ActiveHostCapsResolverProvider =
  ActiveHostCapsResolverContext.Provider;

export function useActiveHostCapsResolver(): ActiveHostCapsResolver {
  return useContext(ActiveHostCapsResolverContext);
}

/** Whether the enclosing scope draws web client Apps, for a nested scope to inherit. */
const WebClientAppsContext = createContext(false);

/**
 * Saved servers by id. A server's own capability settings beat the host's in
 * `initialize`, so the gate reads the same configs the connect path did.
 */
export type CapsResolverServers = Readonly<
  Record<
    string,
    | { config: { clientCapabilities?: unknown; capabilities?: unknown } }
    | undefined
  >
>;

/**
 * Convenience wrapper that builds the resolver and provides it.
 *
 * Resolution:
 *   1. Looks up the tool's server config in `servers`.
 *   2. Passes `{ host, serverConfig }` to `resolveEffectiveClientCapabilities` —
 *      same call as the connect path, so the render gate and `initialize`
 *      always evaluate the same capability blob.
 *   3. Falls back to the template seed for `hostStyle` when no persisted
 *      `activeHost` is in scope — preserves prefs-only and hosted-scenario
 *      paths where the bootstrap doesn't carry full host capabilities.
 *
 * Apply once per chat surface root (analog to `ScenarioHostStyleProvider`).
 *
 * **Product note on per-server overrides:** a server with its own
 * `clientCapabilities` advertising the UI extension will render widgets
 * even when the host (e.g. Codex) strips it. This is intentional —
 * server-level override beats host identity, matching the precedence in
 * `resolveEffectiveClientCapabilities` and the inspector's role as a
 * conformance/test surface.
 */
export function ActiveHostCapsResolverScope({
  activeHost,
  hostStyle,
  servers,
  webClientApps: webClientAppsProp,
  children,
}: {
  activeHost?: HostConfigDtoV2 | null;
  hostStyle: string;
  /**
   * From the caller, so the scope reads no app-wide state: the Playground
   * passes app state's servers. Null resolves the host alone, as on the run
   * page, which saves no servers.
   */
  servers: CapsResolverServers | null;
  /**
   * Render a web client's MCP Apps here (the Playground only). Eval and
   * Sessions views leave it off, so a recorded run never mounts a second,
   * live copy of an App the vendor drew. Unset, a nested scope (a Compare
   * pane's client) inherits the enclosing scope's choice.
   */
  webClientApps?: boolean;
  children: ReactNode;
}) {
  const inheritedWebClientApps = useContext(WebClientAppsContext);
  const webClientApps = webClientAppsProp ?? inheritedWebClientApps;
  const catalogState = useHostCatalog();

  // Effective host. When the surface has no persisted active host
  // (prefs-only Chat tab, hosted scenario whose bootstrap doesn't carry
  // clientCapabilities yet), synthesize one from the template seed for
  // the current `hostStyle`. This keeps Codex etc. gating correctly even
  // without a Convex host record.
  const effectiveHost = useMemo<
    Pick<HostConfigDtoV2, "clientCapabilities"> & Partial<Pick<HostConfigDtoV2, "hostStyle" | "harness" | "agentLoop" | "mcpProfile">>
  >(() => {
    if (activeHost?.clientCapabilities) {
      return activeHost;
    }
    const catalog = catalogState.catalog ?? bundledHostCompatCatalog();
    return {
      hostStyle,
      clientCapabilities: getCatalogTemplate(catalog, hostStyle)
        ?.clientCapabilities ?? {},
    };
  }, [activeHost, catalogState.catalog, hostStyle]);

  const drawsWebClientApps =
    webClientApps &&
    (webClientVendorOfHost(effectiveHost) !== undefined ||
      Object.values<string>(WEB_CLIENT_TEMPLATE_IDS).includes(effectiveHost.hostStyle ?? hostStyle));

  const resolver = useMemo<ActiveHostCapsResolver>(() => {
    // Per-render memo: repeated `resolveCaps(serverId)` calls for the
    // same `serverId` inside one render (e.g. multiple tool parts from
    // the same server) reuse the result. The outer `useMemo` keys on
    // `(effectiveHost, servers)` so external changes invalidate.
    const cache = new Map<
      string | undefined,
      Record<string, unknown> | undefined
    >();
    return (serverId?: string) => {
      if (cache.has(serverId)) return cache.get(serverId);
      const serverConfig =
        serverId && servers ? servers[serverId]?.config ?? null : null;
      const caps = resolveEffectiveClientCapabilities({
        host: effectiveHost,
        serverConfig,
        localFormSupport: !HOSTED_MODE,
      }) as Record<string, unknown>;
      const drawn = drawsWebClientApps ? withMcpAppsRendering(caps) : caps;
      cache.set(serverId, drawn);
      return drawn;
    };
  }, [effectiveHost, servers, drawsWebClientApps]);

  return (
    <WebClientAppsContext.Provider value={webClientApps}>
      <ActiveHostCapsResolverProvider value={resolver}>
        {children}
      </ActiveHostCapsResolverProvider>
    </WebClientAppsContext.Provider>
  );
}
