/**
 * MCPJam URLs for the local runtime: a subscription on one gets its slot from
 * the hosted inbox, and this copies that inbox's feed into the local journal,
 * where the Events tab and Playground already read from.
 */

import type {
  InboxAppendEntry,
  MemoryEventInbox,
  SubscriptionRecord,
} from "@mcpjam/sdk/events";
import type {
  EventsRejectionView,
  EventsSlotStateResponse,
} from "@/shared/events-api";
import { localBearerPerson } from "../../utils/latest-local-bearer.js";
import { logger } from "../../utils/logger.js";
import { HostedRelayFeed, type HostedFeedEntry } from "./hosted-relay-feed.js";
import { RelayInboxClient } from "./hosted-relay.js";
import { randomInboxId } from "./inbox-id.js";
import type {
  HostedRelay,
  HostedWebhookReceiver,
  WebhookReceiver,
} from "./receivers.js";
import { slotStateView } from "./views.js";

export interface HostedReceiverSubscription {
  record: SubscriptionRecord;
  receiver?: WebhookReceiver;
  /** The slot whose callback challenge the hosted inbox answered. */
  hostedVerified?: { slotId: string; at: number };
}

export interface HostedReceiversOptions<S extends HostedReceiverSubscription> {
  subscriptions: ReadonlyMap<string, S>;
  journal: () => MemoryEventInbox;
  /** `subscription` changed: tell whoever is watching. */
  publish: (subscription: S) => void;
  reject: (projectId: string, rejection: EventsRejectionView) => void;
  /** Step `subscription` now instead of after its backoff. */
  retry: (subscription: S) => void;
}

/** A feed entry as the local journal takes it, or `undefined` for other kinds. */
function journalEntryOf(entry: HostedFeedEntry): InboxAppendEntry | undefined {
  const { kind, eventId, name, timestamp, data, error } = entry;
  const cursor = entry.cursor ?? null;
  if (kind === "gap") return { type: "gap", cursor };
  if (kind === "terminated" && error) return { type: "terminated", error };
  if (kind === "event" && eventId && name && timestamp) {
    return { eventId, name, timestamp, data, cursor } as InboxAppendEntry;
  }
  return undefined;
}

const expectsDeliveries = ({ observedState }: SubscriptionRecord) =>
  observedState !== "paused" && observedState !== "removed";

export class HostedReceivers<S extends HostedReceiverSubscription> {
  /** One inbox per person and project, for this session of the local app. */
  private readonly relays = new Map<string, HostedRelay>();
  private closed = false;

  constructor(private readonly options: HostedReceiversOptions<S>) {}

  open(projectId: string, bearer: string): HostedWebhookReceiver {
    const key = JSON.stringify([projectId, localBearerPerson(bearer)]);
    let relay = this.relays.get(key);
    if (!relay) {
      const inbox = new RelayInboxClient({
        scope: "feed",
        projectId,
        sessionId: randomInboxId(),
        bearer,
      });
      const opened: HostedRelay = {
        inbox,
        feed: new HostedRelayFeed({
          inbox,
          onEntry: (entry) => this.onEntry(opened, entry),
          onDown: () => this.using(opened).forEach(this.options.publish),
          onRecovered: () => this.onRecovered(opened),
        }),
      };
      this.relays.set(key, opened);
      relay = opened;
    }
    return { kind: "hosted", insecure: false, relay };
  }

  close(): void {
    this.closed = true;
    for (const { feed } of this.relays.values()) feed.follow(false);
  }

  private using(relay: HostedRelay): S[] {
    return [...this.options.subscriptions.values()].filter(
      ({ receiver }) => receiver?.kind === "hosted" && receiver.relay === relay,
    );
  }

  /** Read `relay`'s feed only while a subscription can still get a delivery. */
  follow(relay: HostedRelay): void {
    relay.feed.follow(
      !this.closed &&
        this.using(relay).some(({ record }) => expectsDeliveries(record)),
    );
  }

  /** The subscription's own error, or that its deliveries can't be read now. */
  errorOf({ receiver, record }: S): SubscriptionRecord["lastError"] {
    const failure = receiver?.kind === "hosted" && receiver.relay.feed.failure;
    if (record.lastError || !failure || !expectsDeliveries(record)) {
      return record.lastError;
    }
    return { ...failure, message: "Couldn't read webhook events.", retryable: true };
  }

  private async onEntry(
    relay: HostedRelay,
    entry: HostedFeedEntry,
  ): Promise<void> {
    const record = this.using(relay).find(
      (subscription) => subscription.record.id === entry.logicalSubscriptionId,
    )?.record;
    // A server that ignores an unsubscribe can still reach the old slot.
    if (!record || entry.afterRemoval) return;
    const slotId = entry.slotId ?? undefined;
    if (entry.kind === "quarantined") {
      // Signed by the server, but not a payload the inbox could read.
      this.options.reject(record.projectId, {
        reason: entry.quarantineReason ?? "unreadable_payload",
        ...(slotId ? { slotId } : {}),
        at: entry.receivedAt,
        headerNames: [],
        bodyBytes: 0,
      });
      return;
    }
    const journalled = journalEntryOf(entry);
    // Every other kind is the inbox's own bookkeeping.
    if (!journalled) return;
    await this.options.journal().append({
      ...(slotId ? { slotId } : {}),
      logicalSubscriptionId: record.id,
      projectId: record.projectId,
      environmentId: record.environmentId,
      bindingKey: record.bindingKey,
      batchId: `hosted_${relay.inbox.inboxId}_${entry.seq}`,
      origin: "webhook",
      entries: [journalled],
    });
  }

  /** The relay works again: don't leave its subscriptions to a long backoff. */
  private onRecovered(relay: HostedRelay): void {
    for (const subscription of this.using(relay)) {
      this.options.publish(subscription);
      if (subscription.record.lastError?.retryable) {
        this.options.retry(subscription);
      }
    }
  }

  /** The hosted inbox answers the callback challenge, so ask it if it did. */
  async readVerification(subscription: S): Promise<void> {
    const { receiver, hostedVerified } = subscription;
    const { id, slotId } = subscription.record;
    if (receiver?.kind !== "hosted" || !slotId) return;
    if (hostedVerified?.slotId === slotId) return;
    try {
      const { lastVerificationAt: at } =
        await receiver.relay.inbox.slotState(slotId);
      if (!at || this.closed) return;
      subscription.hostedVerified = { slotId, at };
      this.options.publish(subscription);
    } catch (error) {
      // Shown as not verified yet; the next step asks again.
      logger.debug("[events-relay] slot state unavailable", {
        subscription: id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** What the hosted inbox knows about a slot, for "Check inbox". */
  async slotState({
    receiver,
    record,
  }: S): Promise<EventsSlotStateResponse | undefined> {
    if (receiver?.kind !== "hosted" || !record.slotId) return undefined;
    return slotStateView(await receiver.relay.inbox.slotState(record.slotId));
  }
}
