import type { MCPClientManager } from "@mcpjam/sdk";
import type {
  EventsListResponse,
  EventsSupportView,
} from "../../../shared/events-api.js";

function supportView(
  manager: MCPClientManager,
  serverId: string,
): {
  support: EventsSupportView;
  rawCapabilities?: Record<string, unknown>;
  protocolVersion?: string;
} {
  const support = manager.getEventsSupport(serverId);
  const captured = manager.getCapturedEventsCapability(serverId);
  const protocolVersion =
    manager.getNegotiatedProtocolVersion?.(serverId) ??
    captured?.protocolVersion;
  return {
    support: {
      handshakeObserved: support.handshakeObserved,
      declared: support.declared,
      ...(support.beta ? { beta: true } : {}),
      listChanged: support.listChanged,
      ...(support.capability ? { capability: support.capability } : {}),
      ...(support.source ? { source: support.source } : {}),
    },
    ...(captured?.rawCapabilities
      ? { rawCapabilities: captured.rawCapabilities }
      : {}),
    ...(protocolVersion ? { protocolVersion } : {}),
  };
}

export async function readEventCatalog(
  manager: MCPClientManager,
  serverId: string,
  cursor?: string,
): Promise<EventsListResponse> {
  const support = await manager.ensureEventsSupport(serverId);
  if (!support.declared) {
    // Nothing is sent to a server that did not declare events; the tab
    // still shows what the handshake DID carry.
    const undeclared: EventsListResponse = {
      events: [],
      ...supportView(manager, serverId),
    };
    return undeclared;
  }
  const result = await manager.listServerEvents(
    serverId,
    cursor ? { cursor: cursor } : undefined,
  );
  const response: EventsListResponse = {
    events: result.events as EventsListResponse["events"],
    ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
    ...supportView(manager, serverId),
  };
  return response;
}
