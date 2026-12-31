export const LOCAL_EVENTS_HOOKS_PATH = "/api/mcp/events/hooks";
export const LOCAL_EVENTS_HOOK_ROUTE = "/hooks/:serverId/i/:inboxId/s/:slotId";

/** Escape dot segments so URL parsers preserve the server's name. */
export function localEventsServerSegment(serverId: string): string {
  return serverId === "." || serverId === ".." || serverId.startsWith("~")
    ? `~${serverId}`
    : serverId;
}

const HOOK_PATH = /^\/api\/mcp\/events\/hooks\/[^/]+\/i\/[a-z2-7]+\/s\/([a-z2-7]+)$/;

/**
 * Keep the Host exception confined to the signed receiver: a POST, or the GET
 * of a server that followed a 302 to a conformance run's trap URL. A tunnel
 * passes its own name in `Host` for both.
 */
export function isLocalEventsHookRequest(method: string, path: string): boolean {
  const slotId = HOOK_PATH.exec(path)?.[1];
  if (slotId === undefined) return false;
  return method === "POST" || (method === "GET" && slotId.startsWith("trap"));
}
