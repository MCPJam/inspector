import type { ComparePaneOption } from "@/stores/compare-pane-store";
import type { ServerWithName } from "@/hooks/use-app-state";
import { serverHasSignIn } from "@/components/connection/server-auth";
import { webPost } from "@/lib/apis/web/base";
import { loadEventsCatalog } from "@/lib/apis/mcp-events-api";
import type { EventsListResponse } from "@/shared/events-api";
import type { ServerEventCatalog } from "./PlaygroundEventsProvider";

export const LIVE_EVENTS_UNAVAILABLE =
  "Live events aren’t set up here. You can still send test data to this chat.";

type ManagedServer = {
  connectionStatus: "connected";
  serverId: string;
  source: string | null;
};
type EventServer = ServerWithName | ManagedServer;
export function eventServerHasSignIn(server?: EventServer) {
  return server && "config" in server ? serverHasSignIn(server) : false;
}

export function eventServers(
  servers: Record<string, ServerWithName>,
  pane?: ComparePaneOption,
): Record<string, EventServer> {
  if (!pane) return servers;
  const target = pane.events;
  if (!target || target.unavailable) return {};
  if (pane.environmentId) {
    const entries = target.environmentServers ?? [];
    return Object.fromEntries(
      entries.map(({ name, serverId, source }) => [
        name,
        { connectionStatus: "connected" as const, serverId, source },
      ]),
    );
  }
  return Object.fromEntries(
    Object.entries(servers).filter(([name]) => target.servers.includes(name)),
  );
}

export async function readCatalog(
  serverName: string,
  projectId: string | null,
  pane?: ComparePaneOption,
): Promise<ServerEventCatalog> {
  const server = pane?.events?.environmentServers?.find(
    (entry) => entry.name === serverName,
  );
  let liveDeliveryConfigured: boolean | undefined;
  const page = async (cursor?: string) => {
    if (!pane?.environmentId) return loadEventsCatalog(serverName, cursor);
    if (!server || !projectId || !pane.hostId)
      throw new Error(
        "Couldn’t load events for this pane. Reload Playground and try again.",
      );
    if (server.source === "plugin")
      throw new Error(
        "Plugin servers don’t support event subscriptions. Choose a project server.",
      );
    const query = new URLSearchParams({
      projectId,
      serverId: server.serverId,
      hostId: pane.hostId,
    });
    if (cursor) query.set("cursor", cursor);
    const result = await webPost<
      unknown,
      { serverId: string; catalog?: EventsListResponse; liveDeliveryConfigured?: boolean; error?: string }
    >(
      "/api/web/environments/" +
        encodeURIComponent(pane.environmentId) +
        "/events?" +
        query,
      pane.environmentOverrides ?? {},
    );
    if (result.serverId !== server.serverId || !result.catalog)
      throw new Error(
        result.error ?? "The server changed. Reload events and try again.",
      );
    liveDeliveryConfigured = result.liveDeliveryConfigured;
    return result.catalog;
  };
  try {
    const catalog = await page();
    let cursor = catalog.nextCursor;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const next = await page(cursor);
      catalog.events.push(...next.events);
      cursor = next.nextCursor;
    }
    return {
      serverName,
      catalog,
      ...(server ? { serverId: server.serverId, liveDeliveryConfigured } : {}),
    };
  } catch (error) {
    return {
      serverName,
      error:
        error instanceof Error
          ? error.message
          : "Couldn’t load events. Reconnect this server and try again.",
    };
  }
}
