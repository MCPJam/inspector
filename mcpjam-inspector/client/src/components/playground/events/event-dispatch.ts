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
  eventName: string;
  instructions: string;
  enabled: boolean;
  afterSeq: number;
  agentScope: string;
  /** Saved with its conversation: each entry is claimed before its turn. */
  saved?: boolean;
  /** `mode` gives a test event the subscription's delivery mode. */
  subscription?: Pick<EventsSubscriptionView, "desiredState" | "observedState"> &
    Partial<Pick<EventsSubscriptionView, "mode">>;
}

function acceptsEvents(binding: EventBinding): boolean {
  const subscription = binding.subscription;
  return (
    !subscription ||
    (subscription.desiredState === "active" &&
      !["removing", "removed", "terminated"].includes(
        subscription.observedState,
      ))
  );
}

export interface EventAgent {
  /** The conversation and client: an event runs only where its watch belongs. */
  scope: string;
  /** The conversation (`chatSessionId`) whose saved watches load. */
  conversationId?: string;
  /** Whether the conversation has a turn, so it can be reopened after a reload. */
  hasMessages?: boolean;
  blockedReason: string | null;
  /**
   * `event` is what the turn records about the occurrence that started it.
   * Resolves true once the turn is admitted, and false, or throws, when it
   * refused before any turn started.
   */
  send: (
    text: string,
    isCurrent: () => boolean,
    event?: EventAtTurn,
  ) => Promise<boolean>;
}

/**
 * What became of one occurrence. `queued` is waiting to run, and its message
 * says why; `skipped` never reached the agent.
 */
export interface EventOutcome {
  status: "queued" | "sent" | "skipped" | "failed";
  message: string;
}

/** A saved watch's claim on an entry (`eventWatches:claimEvent`). */
export interface EventClaimResult {
  claimed: boolean;
  previousAfterSeq: number;
  reason?: "handled" | "paused" | "removed" | "retargeted";
}

/** What a waiting connection needs from the user, if anything. */
export interface EventQueueAction {
  kind: "catch-up" | "retry";
  count: number;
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

/** More than this many events that waited while away need the user's go. */
export const CATCH_UP_LIMIT = 3;
/** The feedback-loop guard: event turns per connection per rolling hour. */
export const HOURLY_LIMIT = 30;
/** Refused starts before an event needs the user. */
export const MAX_ATTEMPTS = 5;
const HOUR_MS = 3_600_000;
/**
 * Lets a replayed backlog arrive before deciding whether it needs a go: the
 * feed connects after the saved connections load, then replays.
 */
const CATCH_UP_SETTLE_MS = 5_000;
const RETRY_MS = 2_000;
const MAX_RETRY_MS = 30_000;
const LOCKED_RETRY_MS = 2_000;
/** A turn shows as busy within this; after it, assume it already ended. */
const TURN_START_MS = 3_000;
/**
 * A turn still busy after this releases the queue and the tab lock anyway, so
 * a stuck turn can't hold the conversation's events forever. At worst two
 * turns then overlap, which the thread's version check catches.
 */
const TURN_MAX_MS = 10 * 60_000;
/** How long the feed stays quiet before a quiet watch's position moves up. */
const QUIET_MS = 5_000;

interface Queued {
  id: string;
  entry: EventsFeedEntryView;
  localTest: boolean;
  key: string;
  /** This tab holds the claim: a retry sends without claiming again. */
  claimed?: boolean;
  attempts: number;
  /** After a refused start: no new attempt before this, and the next delay. */
  retryAt?: number;
  retryMs?: number;
  /** Set after MAX_ATTEMPTS refusals; the connection waits for Try again. */
  attention?: string;
  /** The reason last shown, so it is set once per change. */
  reason?: string;
}

const LOCKED = Symbol("locked");

/**
 * One event turn at a time per conversation across this browser's tabs, held
 * until the turn ends. Without Web Locks (tests, old browsers) each tab runs
 * on its own, as before.
 */
async function withTurnLock<T>(
  name: string,
  run: () => Promise<T>,
): Promise<T | typeof LOCKED> {
  // jsdom and older browsers have no Web Locks.
  const locks =
    typeof navigator === "undefined"
      ? undefined
      : (navigator.locks as LockManager | undefined);
  if (!locks) return run();
  return await locks.request(name, { ifAvailable: true }, async (lock) =>
    lock ? await run() : LOCKED,
  );
}

/** A connection that changed under an occurrence, so the occurrence can't run. */
const CHANGED: EventOutcome = {
  status: "skipped",
  message: "The event connection changed before this event ran.",
};

/**
 * One open Playground owns this dispatcher. It never creates hosted agent jobs.
 *
 * Occurrences wait in one queue and run one turn at a time, oldest first among
 * the connections that can run now, so order holds per connection and one
 * waiting connection never holds up another. A connection runs when its
 * conversation is open, the agent is free and its server is connected.
 * Nothing is skipped for being busy; pause is the only skip.
 *
 * A saved connection claims each entry before its turn (`claim`), so another
 * tab, or this one after a reload, never runs it twice. The tab that claimed
 * an entry keeps it through refusals and retries it itself; after
 * MAX_ATTEMPTS the connection asks for Try again. More than CATCH_UP_LIMIT
 * events that waited while the conversation was closed (`loadedAt`) wait for
 * the user's go, and HOURLY_LIMIT bounds a feedback loop.
 *
 * `watch` says when the agent changes, which wakes the queue and follows an
 * admitted turn to its end. The one timer only wakes it for a deadline: a
 * retry's backoff, the hourly limit, the catch-up check, a turn that never
 * showed, or a quiet feed.
 */
export function createEventDispatcher(options: {
  binding: (id: string) => EventBinding | undefined;
  agent: () => EventAgent | null;
  /** Calls `listener` whenever the agent changes; returns an unsubscribe. */
  watch?: (listener: () => void) => () => void;
  connected: (binding: EventBinding) => boolean;
  /** A new occurrence reached this binding, before it waits or runs. */
  received: (id: string, entry: EventsFeedEntryView) => void;
  /** What became of that occurrence, including why it is waiting. */
  result: (
    id: string,
    entry: EventsFeedEntryView,
    outcome: EventOutcome,
  ) => void;
  /** Resolves null for a binding that isn't saved; rejects when unreachable. */
  claim?: (
    binding: EventBinding,
    entry: EventsFeedEntryView,
  ) => Promise<EventClaimResult | null>;
  /** When a saved binding's conversation opened here; earlier entries waited. */
  loadedAt?: (binding: EventBinding) => number | undefined;
  /** Every binding, so quiet saved ones can move forward (`advance`). */
  bindings?: () => readonly EventBinding[];
  /** Moves a saved binding's position up to `seq`; it only moves forward. */
  advance?: (binding: EventBinding, seq: number) => Promise<unknown>;
  /** The queue changed, for the counts and actions. */
  changed?: () => void;
}) {
  let disposed = false;
  let lifecycle = 0;
  let running = false;
  let queue: Queued[] = [];
  /** The occurrence being claimed or sent; later arrivals queue behind it. */
  let inFlight: Queued | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timerAt = Infinity;
  let unwatch: (() => void) | undefined;
  /** The admitted turn the queue waits on, in its conversation's scope. */
  let turn: {
    scope: string;
    start: number;
    sawBusy: boolean;
    done: () => void;
  } | null = null;
  /** The newest entry the feed has seen, and when an entry last arrived. */
  let head: number | undefined;
  let lastEntryAt = 0;
  const seen = new Set<string>();
  const revisions = new Map<string, number>();
  const runs = new Map<string, number[]>();
  const approvedBefore = new Map<string, number>();
  /** Per binding: entries that waited while away since its conversation opened. */
  const backlogs = new Map<string, { since: number; count: number }>();
  const advanced = new Map<string, number>();

  /** Wakes the queue at `ms` from now, keeping an earlier wake. */
  const later = (ms: number) => {
    const delay = Math.max(0, ms);
    const at = Date.now() + delay;
    if (timer && timerAt <= at) return;
    if (timer) clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(() => {
      timer = undefined;
      timerAt = Infinity;
      checkTurn();
      moveQuiet();
      void pump();
    }, delay);
  };
  const remove = (item: Queued, forget = false) => {
    queue = queue.filter((queued) => queued !== item);
    if (forget) seen.delete(item.key);
    options.changed?.();
  };
  const settle = (item: Queued, outcome: EventOutcome) => {
    remove(item);
    options.result(item.id, item.entry, outcome);
  };
  const show = (item: Queued, reason: string) => {
    if (item.reason === reason) return;
    item.reason = reason;
    options.result(item.id, item.entry, { status: "queued", message: reason });
  };
  const recentRuns = (id: string, now: number) => {
    const kept = (runs.get(id) ?? []).filter((at) => now - at < HOUR_MS);
    runs.set(id, kept);
    return kept;
  };
  const isBacklog = (binding: EventBinding, item: Queued) => {
    const since = options.loadedAt?.(binding);
    return (
      !item.localTest &&
      since !== undefined &&
      item.entry.receivedAt < since &&
      item.entry.receivedAt >= (approvedBefore.get(binding.id) ?? -Infinity)
    );
  };
  /**
   * The binding's waiting entries that arrived while its conversation was
   * closed, once more than CATCH_UP_LIMIT of them have reached it. Counting
   * every one since it opened, run or not, means a late replay can't slip a
   * backlog past the hold a few entries at a time.
   */
  const heldBacklog = (binding: EventBinding) => {
    const since = options.loadedAt?.(binding);
    const counted = backlogs.get(binding.id);
    if (since === undefined || counted?.since !== since) return [];
    if (counted.count <= CATCH_UP_LIMIT) return [];
    return queue.filter(
      (queued) => queued.id === binding.id && isBacklog(binding, queued),
    );
  };
  /** Why the occurrence can no longer run, or null. */
  const stale = (binding: EventBinding, item: Queued): EventOutcome | null =>
    !binding.enabled
      ? { status: "skipped", message: "Paused before this event ran." }
      : !acceptsEvents(binding)
        ? {
            status: "skipped",
            message: "The event connection stopped before this event ran.",
          }
        : item.entry.logicalSubscriptionId !== binding.logicalId ||
            item.entry.name !== binding.eventName
          ? CHANGED
          : !item.localTest && !item.claimed && item.entry.seq <= binding.afterSeq
            ? { status: "sent", message: "Ran in another tab." }
            : null;
  /** Why everything waits, whichever connection it is for. */
  const agentReason = (binding: EventBinding, agent: EventAgent | null) =>
    !agent || agent.scope !== binding.agentScope
      ? "Waiting for this conversation to be open."
      : agent.blockedReason;
  /** Why this connection waits, or null if its head can run now. */
  const connectionReason = (
    binding: EventBinding,
    item: Queued,
    now: number,
  ): string | null => {
    if (item.attention) return item.attention;
    if (item.retryAt !== undefined && now < item.retryAt) {
      later(item.retryAt - now);
      return item.reason ?? "Waiting to try this event again.";
    }
    if (!options.connected(binding))
      return `Waiting for ${binding.serverName} to connect.`;
    const recent = recentRuns(binding.id, now);
    if (!item.localTest && recent.length >= HOURLY_LIMIT) {
      const next = recent[0] + HOUR_MS;
      later(next - now);
      return `This event connection ran ${HOURLY_LIMIT} events in the last hour. The next one can run at ${new Date(next).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;
    }
    if (isBacklog(binding, item)) {
      const since = options.loadedAt?.(binding) ?? now;
      if (now < since + CATCH_UP_SETTLE_MS) {
        later(since + CATCH_UP_SETTLE_MS - now);
        return "Checking for events that arrived while this conversation was closed.";
      }
      const held = heldBacklog(binding).length;
      if (held === 1)
        return "1 event arrived while this conversation was closed. Run it, or pause and resume this event connection to skip it.";
      if (held > 1)
        return `${held} events arrived while this conversation was closed. Run them, or pause and resume this event connection to skip them.`;
    }
    return null;
  };

  /**
   * A refused start: keep the claim and try again after a backoff, or, after
   * MAX_ATTEMPTS, ask the user and let other connections run ("next"). The
   * backoff is the occurrence's own, so a new arrival can't cut it short.
   */
  const refused = (item: Queued, reason: string): "next" | "wait" => {
    item.attempts += 1;
    if (item.attempts >= MAX_ATTEMPTS) {
      item.attention = `This event couldn't start: ${reason} Use Try again to run it.`;
      item.retryAt = undefined;
      show(item, item.attention);
      options.changed?.();
      return "next";
    }
    show(item, reason);
    item.retryMs = item.retryMs
      ? Math.min(item.retryMs * 2, MAX_RETRY_MS)
      : RETRY_MS;
    item.retryAt = Date.now() + item.retryMs;
    later(item.retryMs);
    return "wait";
  };

  function finishTurn() {
    const done = turn?.done;
    turn = null;
    done?.();
  }
  /**
   * Ends the turn the queue waits on once its own conversation shows it busy
   * and then free. Another conversation's state never ends it: the user may
   * have switched away while it runs.
   */
  function checkTurn() {
    if (!turn) return;
    const elapsed = Date.now() - turn.start;
    const agent = options.agent();
    const visible = agent?.scope === turn.scope;
    if (visible && agent.blockedReason) turn.sawBusy = true;
    else if (visible && turn.sawBusy) return finishTurn();
    if (visible && !turn.sawBusy && elapsed >= TURN_START_MS)
      return finishTurn();
    if (elapsed >= TURN_MAX_MS) return finishTurn();
    later(
      visible && !turn.sawBusy
        ? TURN_START_MS - elapsed
        : TURN_MAX_MS - elapsed,
    );
  }
  /** Waits for an admitted turn to show as busy and then finish. */
  function turnEnded(scope: string) {
    return new Promise<void>((done) => {
      turn = { scope, start: Date.now(), sawBusy: false, done };
      checkTurn();
    });
  }

  /**
   * Once the feed has been quiet for QUIET_MS, moves each saved binding with
   * nothing waiting up to the newest entry, so a quiet one doesn't replay the
   * inbox, or say events expired, on every load.
   */
  function moveQuiet() {
    const advance = options.advance;
    if (head === undefined || !advance || disposed) return;
    const quietFor = Date.now() - lastEntryAt;
    if (quietFor < QUIET_MS) return later(QUIET_MS - quietFor);
    const newest = head;
    for (const binding of options.bindings?.() ?? []) {
      if (
        !binding.saved ||
        !binding.enabled ||
        newest <= binding.afterSeq ||
        (advanced.get(binding.id) ?? -Infinity) >= newest ||
        queue.some((item) => item.id === binding.id)
      )
        continue;
      advanced.set(binding.id, newest);
      void advance(binding, newest).catch((error: unknown) => {
        // A refused move only costs a longer replay on the next load.
        console.warn("Couldn't save an event connection's position", error);
      });
    }
  }

  async function runItem(
    item: Queued,
    picked: EventBinding,
    revision: number,
    generation: number,
  ): Promise<"next" | "wait"> {
    let binding = picked;
    if (options.claim && !item.localTest && !item.claimed) {
      let claim: EventClaimResult | null;
      try {
        claim = await options.claim(binding, item.entry);
      } catch {
        return refused(item, "Couldn't reach MCPJam to start this event.");
      }
      // A saved connection never runs an entry it hasn't claimed.
      if (claim === null && binding.saved)
        return refused(item, "Couldn't claim this event before running it.");
      if (claim && !claim.claimed) {
        if (claim.reason === "removed") remove(item, true);
        else
          settle(
            item,
            claim.reason === "paused"
              ? { status: "skipped", message: "Paused before this event ran." }
              : claim.reason === "retargeted"
                ? CHANGED
                : { status: "sent", message: "Ran in another tab." },
          );
        return "next";
      }
      item.claimed = claim?.claimed === true;
    }
    if (disposed || lifecycle !== generation) return "next";
    // The connection may have changed while this waited for the tab lock or
    // the claim: run with its latest instructions, or not at all.
    if ((revisions.get(item.id) ?? 0) !== revision) {
      const latest = options.binding(item.id);
      const gone = latest ? stale(latest, item) : CHANGED;
      if (!latest || gone) {
        settle(item, gone ?? CHANGED);
        return "next";
      }
      binding = latest;
      revision = revisions.get(item.id) ?? 0;
    }
    const agent = options.agent();
    // Another conversation opened meanwhile: the occurrence waits for this one.
    if (!agent || agent.scope !== binding.agentScope) return "next";
    const isCurrent = () => {
      const latest = options.binding(item.id);
      return (
        !disposed &&
        lifecycle === generation &&
        latest?.enabled === true &&
        acceptsEvents(latest) &&
        (revisions.get(item.id) ?? 0) === revision &&
        options.connected(latest) &&
        options.agent()?.scope === agent.scope
      );
    };
    let sent = false;
    let error: unknown;
    try {
      sent = await agent.send(
        eventTurn(binding, item.entry),
        isCurrent,
        eventAtTurnFromFeedEntry(item.entry, binding.subscription?.mode),
      );
    } catch (thrown) {
      // A send throws before it admits a turn, so this is a refusal too.
      error = thrown;
    }
    if (!sent)
      return refused(
        item,
        error instanceof Error
          ? error.message
          : (options.agent()?.blockedReason ??
              "Waiting for the conversation to be ready."),
      );
    if (!item.localTest) recentRuns(binding.id, Date.now()).push(Date.now());
    settle(item, { status: "sent", message: "Event sent to agent" });
    await turnEnded(agent.scope);
    return "next";
  }

  /** The oldest occurrence that can run now; shows the rest why they wait. */
  function pick() {
    const agent = options.agent();
    const now = Date.now();
    const blocked = new Map<string, string>();
    const ordered = [
      ...queue.filter((item) => item.localTest),
      ...queue.filter((item) => !item.localTest),
    ];
    let next: { item: Queued; binding: EventBinding } | null = null;
    for (const item of ordered) {
      const binding = options.binding(item.id);
      if (!binding) {
        // Removed, or another conversation's saved watch: a saved one
        // replays from the inbox when its conversation opens.
        remove(item, true);
        continue;
      }
      const gone = stale(binding, item);
      if (gone) {
        settle(item, gone);
        continue;
      }
      const reason =
        blocked.get(item.id) ??
        agentReason(binding, agent) ??
        connectionReason(binding, item, now);
      if (reason) {
        blocked.set(item.id, reason);
        show(item, reason);
        continue;
      }
      if (!next && agent) next = { item, binding };
      else if (next && next.item !== item)
        show(item, "Waiting for the event before it to finish.");
    }
    return next;
  }

  async function pump() {
    if (disposed || running) return;
    running = true;
    try {
      while (!disposed) {
        const next = pick();
        if (!next) return;
        const { item, binding } = next;
        // Captured before any wait, so a change meanwhile is noticed.
        const revision = revisions.get(item.id) ?? 0;
        const generation = lifecycle;
        inFlight = item;
        let outcome: Awaited<ReturnType<typeof runItem>> | typeof LOCKED;
        try {
          outcome = await withTurnLock(
            `mcpjam-event-turn:${binding.agentScope}`,
            () => runItem(item, binding, revision, generation),
          );
        } finally {
          inFlight = null;
        }
        if (outcome === LOCKED) {
          show(item, "Running an event in another tab.");
          later(LOCKED_RETRY_MS);
          return;
        }
        if (outcome === "wait") return;
      }
    } finally {
      running = false;
    }
  }

  return {
    activate() {
      disposed = false;
      if (!unwatch && options.watch)
        unwatch = options.watch(() => {
          checkTurn();
          void pump();
        });
      void pump();
    },
    invalidate(id: string) {
      revisions.set(id, (revisions.get(id) ?? 0) + 1);
    },
    dispose() {
      disposed = true;
      lifecycle += 1;
      unwatch?.();
      unwatch = undefined;
      if (timer) clearTimeout(timer);
      timer = undefined;
      timerAt = Infinity;
      finishTurn();
    },
    /** Run what can run now: call when the agent, a server or a watch changes. */
    pump: () => void pump(),
    /** The newest entry the feed has seen; quiet saved bindings move up to it. */
    observe(seq: number) {
      head = head === undefined ? seq : Math.max(head, seq);
      lastEntryAt = Date.now();
      later(QUIET_MS);
    },
    /** How many occurrences of this binding wait to run. */
    queued: (id: string) => queue.filter((item) => item.id === id).length,
    /** What the user can do for a waiting binding: run a held backlog or retry. */
    action(id: string): EventQueueAction | null {
      const binding = options.binding(id);
      const items = queue.filter((item) => item.id === id);
      if (items.some((item) => item.attention))
        return { kind: "retry", count: items.length };
      const held = binding ? heldBacklog(binding).length : 0;
      return held > 0 ? { kind: "catch-up", count: held } : null;
    },
    /**
     * The user's go for a waiting binding: `catch-up` runs its held backlog,
     * `retry` tries an event that asked for Try again. Neither does the
     * other's job, so Try again never runs a backlog that waits for Run.
     */
    runQueued(id: string, kind: EventQueueAction["kind"]) {
      if (kind === "catch-up") approvedBefore.set(id, Date.now());
      else
        for (const item of queue)
          if (item.id === id) {
            item.attempts = 0;
            item.attention = undefined;
            item.retryAt = undefined;
            item.retryMs = undefined;
          }
      options.changed?.();
      void pump();
    },
    /**
     * Queues an occurrence for its binding. False when it doesn't belong to
     * it, was seen already, or the binding is paused.
     */
    async dispatch(
      id: string,
      entry: EventsFeedEntryView,
      localTest = false,
    ): Promise<boolean> {
      const binding = options.binding(id);
      if (
        disposed ||
        !binding?.enabled ||
        !acceptsEvents(binding) ||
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
      const since = localTest ? undefined : options.loadedAt?.(binding);
      if (since !== undefined && entry.receivedAt < since) {
        const counted = backlogs.get(id);
        backlogs.set(id, {
          since,
          count: counted?.since === since ? counted.count + 1 : 1,
        });
      }
      const item: Queued = { id, entry, localTest, key, attempts: 0 };
      // Inbox order, except never ahead of the occurrence already running.
      const at = localTest
        ? -1
        : queue.findIndex(
            (queued) =>
              queued !== inFlight &&
              !queued.localTest &&
              queued.entry.seq > entry.seq,
          );
      if (at === -1) queue.push(item);
      else queue.splice(at, 0, item);
      options.changed?.();
      void pump();
      return true;
    },
  };
}
