import {
  createEventsConformanceInbox,
  type EventsConformanceReceiverPort,
  type MCPClientManager,
} from "@mcpjam/sdk";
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

export function receiveConformanceWebhook(
  manager: MCPClientManager,
  delivery: Parameters<Inbox["receive"]>[0] & {
    serverSegment: string;
    inboxId: string;
  },
) {
  const entry = runs.get(manager)?.get(delivery.inboxId);
  if (entry?.serverSegment !== delivery.serverSegment) return undefined;
  return entry.inbox.receive(delivery);
}

export function recordOversizedConformanceWebhook(
  manager: MCPClientManager,
  serverSegment: string,
  inboxId: string,
  slotId: string,
  bytes: number,
) {
  const entry = runs.get(manager)?.get(inboxId);
  if (entry?.serverSegment === serverSegment) entry.inbox.rejectOversized(slotId, bytes);
}
