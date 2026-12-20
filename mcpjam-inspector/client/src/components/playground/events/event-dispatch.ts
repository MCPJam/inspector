import { withPresendSyncTimeout } from "@/lib/chat-history-presend";
import type {
  EventsFeedEntryView,
  EventsSubscriptionView,
} from "@/shared/events-api";
import { renderPlaygroundEventTurn } from "@/shared/event-turn-parts";
import {
  eventAtTurnFromFeedEntry,
  type EventAtTurn,
} from "@/shared/event-at-turn";
import { renderUserContextText } from "@/shared/user-context-message";

export interface EventBinding {
  id: string;
  subscriptionId: string;
  logicalId: string;
  serverName: string;
  serverId?: string;
  eventName: string;
  instructions: string;
  enabled: boolean;
  afterSeq: number;
  agentScope: string;
  /** `mode` gives a test event the subscription's delivery mode. */
  subscription?: Pick<
    EventsSubscriptionView,
    "desiredState" | "observedState"
  > &
    Partial<Pick<EventsSubscriptionView, "mode">>;
}

function acceptsEvents(binding: EventBinding): boolean {
  const subscription = binding.subscription;
  return (
    !subscription ||
    (subscription.desiredState === "active" &&
      ["active", "pending"].includes(subscription.observedState))
  );
}

export interface EventAgent {
  scope: string;
  blockedReason: string | null;
  /** Includes the send lease before React renders the streaming state. */
  isBusy?: () => boolean;
  /** `event` is what the turn records about the occurrence that started it. */
  send: (
    text: string,
    isCurrent: () => boolean,
    event?: EventAtTurn,
  ) => Promise<boolean>;
}

/** What became of one occurrence. A skipped one never reached the agent. */
export interface EventOutcome {
  status: "queued" | "sent" | "skipped" | "failed";
  message: string;
}

/**
 * User-authored instructions and received data have distinct, visible roles.
 * The event context header makes the chat show the turn as an event card, not
 * as a message the user typed, both live and after the chat is reopened.
 */
export function eventTurn(
  binding: EventBinding,
  entry: EventsFeedEntryView,
): string {
  return renderUserContextText({
    kind: "event",
    subject: binding.eventName,
    body: renderPlaygroundEventTurn({
      eventName: binding.eventName,
      serverName: binding.serverName,
      instructions: binding.instructions,
      event: entry,
    }),
  });
}

async function verifyDelivery(check: () => Promise<boolean>) {
  try {
    return await withPresendSyncTimeout(check(), 5000, "Event access check");
  } catch {
    return false;
  }
}

/** One open Playground owns this dispatcher. It never creates hosted agent jobs. */
export function createEventDispatcher(options: {
  binding: (id: string) => EventBinding | undefined;
  agent: () => EventAgent | null;
  connected: (binding: EventBinding) => boolean;
  authorize?: (binding: EventBinding) => Promise<boolean>;
  /** A new occurrence reached this binding, before it is sent or skipped. */
  received: (id: string, entry: EventsFeedEntryView) => void;
  /** What became of that occurrence. */
  result: (
    id: string,
    entry: EventsFeedEntryView,
    outcome: EventOutcome,
  ) => void;
}) {
  let disposed = false;
  let lifecycle = 0;
  let inFlight = false;
  const seen = new Set<string>();
  const revisions = new Map<string, number>();
  type Job = {
    id: string;
    entry: EventsFeedEntryView;
    revision: number;
    localTest: boolean;
    scope: string;
  };
  const queue: Job[] = [];

  function skip(job: Job, message: string) {
    options.result(job.id, job.entry, { status: "skipped", message });
    return false;
  }

  function enqueue(job: Job, front = false) {
    if (job.localTest)
      return skip(
        job,
        "Wait for this reply to finish, then trigger the test again.",
      );
    if (queue.length >= 100)
      return skip(
        job,
        "This chat’s queue is full. Send the event again after the current replies finish.",
      );
    if (front) queue.unshift(job);
    else queue.push(job);
    options.result(job.id, job.entry, {
      status: "queued",
      message: "Waiting for the current reply to finish.",
    });
    return false;
  }

  function drain() {
    if (disposed || inFlight || !queue.length || options.agent()?.isBusy?.())
      return;
    const next = queue.shift()!;
    void deliver(next);
  }

  async function deliver(job: Job): Promise<boolean> {
    const binding = options.binding(job.id);
    const agent = options.agent();
    if (
      !binding?.enabled ||
      !acceptsEvents(binding) ||
      binding.logicalId !== job.entry.logicalSubscriptionId ||
      job.revision !== (revisions.get(job.id) ?? 0) ||
      binding.agentScope !== job.scope ||
      agent?.scope !== job.scope ||
      !options.connected(binding) ||
      agent.blockedReason
    ) {
      queueMicrotask(drain);
      return skip(
        job,
        agent?.blockedReason ??
          "The chat or subscription changed. Check the subscription in Events, then send the event again.",
      );
    }
    const { id, entry, revision } = job;
    const generation = lifecycle;
    const isCurrent = () => {
      const latest = options.binding(id);
      return (
        !disposed &&
        lifecycle === generation &&
        latest?.enabled === true &&
        acceptsEvents(latest) &&
        (revisions.get(id) ?? 0) === revision &&
        options.connected(binding) &&
        latest.agentScope === job.scope &&
        options.agent()?.scope === job.scope &&
        latest.logicalId === binding.logicalId
      );
    };
    inFlight = true;
    try {
      const { authorize } = options;
      const allowed =
        !binding.subscription ||
        !authorize ||
        (await verifyDelivery(() => authorize(binding)));
      // A model edit keeps the chat, but replaces its send callback.
      const current = options.agent();
      if (disposed || generation !== lifecycle) return false;
      if (
        !allowed ||
        !isCurrent() ||
        !current ||
        (current.blockedReason && !current.isBusy?.())
      ) {
        options.result(id, entry, {
          status: "skipped",
          message:
            (allowed && current?.blockedReason) ||
            "Couldn’t verify this subscription. Check its status in Events.",
        });
        return false;
      }
      if (current.isBusy?.()) return enqueue(job, true);
      const sent = await current.send(
        eventTurn(binding, entry),
        isCurrent,
        eventAtTurnFromFeedEntry(entry, binding.subscription?.mode),
      );
      if (!sent && isCurrent() && options.agent()?.isBusy?.())
        return enqueue(job, true);
      if (!disposed && generation === lifecycle)
        options.result(
          id,
          entry,
          sent
            ? { status: "sent", message: "Event sent to agent" }
            : {
                status: "failed",
                message:
                  "Event data was not sent. Check the conversation, then use Trigger event to start a new test.",
              },
        );
      return sent;
    } catch (error) {
      if (!disposed && generation === lifecycle)
        options.result(id, entry, {
          status: "failed",
          message:
            error instanceof Error
              ? error.message
              : "Couldn't send event data to the agent. Try again.",
        });
      return false;
    } finally {
      if (generation === lifecycle) {
        inFlight = false;
        drain();
      }
    }
  }

  return {
    drain,
    activate() {
      disposed = false;
    },
    invalidate(id: string) {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].id === id)
          skip(
            queue.splice(i, 1)[0],
            "The subscription changed before this event was delivered.",
          );
      }
      revisions.set(id, (revisions.get(id) ?? 0) + 1);
    },
    dispose() {
      disposed = true;
      queue.length = 0;
      inFlight = false;
      lifecycle += 1;
    },
    async dispatch(
      id: string,
      entry: EventsFeedEntryView,
      localTest = false,
    ): Promise<boolean> {
      const binding = options.binding(id);
      if (
        disposed ||
        !binding?.enabled ||
        entry.kind !== "event" ||
        entry.quarantined ||
        entry.idConflict ||
        entry.afterRemoval ||
        entry.logicalSubscriptionId !== binding.logicalId ||
        entry.name !== binding.eventName ||
        (!localTest && entry.seq <= binding.afterSeq)
      )
        return false;
      const key = JSON.stringify([
        id,
        entry.namespace,
        entry.eventId ?? entry.seq,
      ]);
      if (seen.has(key)) return false;
      seen.add(key);
      // Bounded replay guard. The feed separately deduplicates sequence numbers.
      if (seen.size > 5000) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      options.received(id, entry);
      const job = {
        id,
        entry,
        revision: revisions.get(id) ?? 0,
        localTest,
        scope: binding.agentScope,
      };
      const agent = options.agent();
      if (!acceptsEvents(binding))
        return skip(
          job,
          "This subscription is stopped. Check its status in Events before trying again.",
        );
      if (!agent || agent.scope !== binding.agentScope)
        return skip(
          job,
          "Agent or conversation changed. Resume this event to connect it here.",
        );
      if (!options.connected(binding))
        return skip(
          job,
          "Occurrence skipped. Reconnect the server, then use Trigger event to test with new event data.",
        );
      if (inFlight || queue.length || agent.isBusy?.()) return enqueue(job);
      return deliver(job);
    },
  };
}
