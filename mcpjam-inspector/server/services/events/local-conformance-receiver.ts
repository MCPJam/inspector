import {
  createEventsConformanceInbox,
  type EventsConformanceReceiverPort,
  type MCPClientManager,
} from "@mcpjam/sdk";
import { MAX_DELIVERY_BODY_BYTES } from "@mcpjam/sdk/events";
import { localEventsServerSegment } from "@/shared/local-events-hooks";

type Inbox = ReturnType<typeof createEventsConformanceInbox>;
type Entry = { serverSegment: string; inbox: Inbox };

// The listener is shared with Playground. Only the run owns its inbox and slots.
const runs = new WeakMap<MCPClientManager, Map<string, Entry>>();

export function openLocalConformanceReceiver(
  manager: MCPClientManager,
  serverId: string,
  callbackBase: string,
): EventsConformanceReceiverPort {
  const inbox = createEventsConformanceInbox(callbackBase);
  const active = runs.get(manager) ?? new Map<string, Entry>();
  runs.set(manager, active);
  const id = inbox.inbox.inboxId;
  active.set(id, { serverSegment: localEventsServerSegment(serverId), inbox });
  return {
    ...inbox,
    async close() {
      active.delete(id);
      await inbox.close();
    },
  };
}

function inboxOf(
  manager: MCPClientManager,
  serverSegment: string,
  inboxId: string,
): Inbox | undefined {
  const entry = runs.get(manager)?.get(inboxId);
  return entry?.serverSegment === serverSegment ? entry.inbox : undefined;
}

/**
 * How large a body the receiver reads for this URL. A run reads past the
 * limit of a delivery, because its checks have to see the event that is too
 * large. The run's inbox still refuses it.
 */
export function maxWebhookBodyBytes(
  manager: MCPClientManager,
  serverSegment: string,
  inboxId: string,
): number {
  return inboxOf(manager, serverSegment, inboxId)
    ? 16 * MAX_DELIVERY_BODY_BYTES
    : MAX_DELIVERY_BODY_BYTES;
}

export function receiveConformanceWebhook(
  manager: MCPClientManager,
  delivery: Parameters<Inbox["receive"]>[0] & {
    serverSegment: string;
    inboxId: string;
  },
) {
  return inboxOf(manager, delivery.serverSegment, delivery.inboxId)?.receive(delivery);
}

export function recordOversizedConformanceWebhook(
  manager: MCPClientManager,
  serverSegment: string,
  inboxId: string,
  slotId: string,
  bytes: number,
) {
  inboxOf(manager, serverSegment, inboxId)?.rejectOversized(slotId, bytes);
}
