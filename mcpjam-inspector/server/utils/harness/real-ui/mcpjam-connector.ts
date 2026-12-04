/**
 * Which connectors on a vendor's site are MCPJam's own. MCPJam names its
 * connectors "MCPJam <label> <8 hex digits>", a name a person calling theirs
 * after MCPJam ("MCPJam", "MCPJam server") doesn't reach, and adds none under
 * any other. A name alone never makes a connector MCPJam's: its address must
 * be this run's forwarding endpoint too.
 */
import { WEB_CONNECTOR_PATH_PREFIX } from "@/shared/web-clients";

export const MCPJAM_CONNECTOR_PREFIX = "MCPJam";
/** The pattern of MCPJam's connector names, unanchored, for a role selector. */
export const MCPJAM_NAME = `${MCPJAM_CONNECTOR_PREFIX} (?:.+ )?[0-9a-f]{8}`;

export const isMcpjamName = (name: string) => new RegExp(`^${MCPJAM_NAME}$`).test(name);

/** `url` is an MCPJam forwarding endpoint on `origin`: `/mcp/<connectorId>` there. */
export function isForwardingEndpoint(url: string, origin: string): boolean {
  const prefix = `${origin}${WEB_CONNECTOR_PATH_PREFIX}/`;
  return url.startsWith(prefix) && /^[^/?#]+$/.test(url.slice(prefix.length));
}

/** The connector is MCPJam's by name and points at a forwarding endpoint on its own origin. */
export function isOwnConnector(connector: { name: string; url: string }): boolean {
  if (!URL.canParse(connector.url)) return false;
  const origin = new URL(connector.url).origin;
  return isMcpjamName(connector.name) && isForwardingEndpoint(connector.url, origin);
}
