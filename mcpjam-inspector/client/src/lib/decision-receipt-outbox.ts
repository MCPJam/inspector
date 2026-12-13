import type { ClientActionReceipt } from "@mcpjam/sdk/contract";

/**
 * Writes what the person did in a Playground chat onto the turn it belongs
 * to: their decision receipts, and their clicks and typing in apps.
 *
 * A decision is made while its turn is still running, and the turn's trace is
 * saved only when the turn ends, so a receipt can't ride the trace itself.
 * The outbox holds it until the chat says the turn ended, then writes it
 * through `chatSessions:recordBrowserArtifacts`. That answers `null` while the
 * turn isn't saved, so the batch waits for the next flush; after
 * `maxAttempts` such answers it is dropped. A write that throws drops its
 * batch at once. Dropped items are counted per chat (`lost`), so a recording
 * that lost some can't pass for a complete one.
 */
export type WriteDecisionReceipts = (args: {
  chatSessionId: string;
  promptIndex: number;
  clientActions: ClientActionReceipt[];
}) => Promise<unknown>;

interface Batch<T> {
  chatSessionId: string;
  promptIndex: number;
  items: T[];
  attempts: number;
}

export interface TurnOutbox<T> {
  add(chatSessionId: string, promptIndex: number, item: T): void;
  /** Writes what is queued. Call when a turn ends; concurrent calls share one pass. */
  flush(): Promise<void>;
  /** Items still waiting for the session's turns to be saved. */
  pending(chatSessionId: string): number;
  /** Items dropped for the session: their write was refused, or their turn was never saved. */
  lost(chatSessionId: string): number;
}

export type DecisionReceiptOutbox = TurnOutbox<ClientActionReceipt>;

interface OutboxOptions {
  maxAttempts?: number;
  onDropped?: (reason: string, batch: { chatSessionId: string; promptIndex: number; count: number }) => void;
}

export function createDecisionReceiptOutbox({
  write,
  ...options
}: OutboxOptions & { write: WriteDecisionReceipts }): DecisionReceiptOutbox {
  return createTurnOutbox<ClientActionReceipt>({
    ...options,
    write: (chatSessionId, promptIndex, clientActions) => write({ chatSessionId, promptIndex, clientActions }),
  });
}

/** The outbox for any one kind of item; `maxPerWrite` splits a turn's items across writes. */
export function createTurnOutbox<T>({
  write,
  maxAttempts = 10,
  maxPerWrite = Infinity,
  onDropped,
}: OutboxOptions & {
  write: (chatSessionId: string, promptIndex: number, items: T[]) => Promise<unknown>;
  maxPerWrite?: number;
}): TurnOutbox<T> {
  const batches = new Map<string, Batch<T>>();
  const dropped = new Map<string, number>();
  let running: Promise<void> | undefined;
  let again = false;

  function drop(key: string, batch: Batch<T>, reason: string) {
    batches.delete(key);
    dropped.set(batch.chatSessionId, (dropped.get(batch.chatSessionId) ?? 0) + batch.items.length);
    onDropped?.(reason, { chatSessionId: batch.chatSessionId, promptIndex: batch.promptIndex, count: batch.items.length });
  }

  async function pass() {
    for (const [key, batch] of [...batches]) {
      while (batch.items.length) {
        const items = batch.items.slice(0, maxPerWrite);
        let result: unknown;
        try {
          result = await write(batch.chatSessionId, batch.promptIndex, items);
        } catch (error) {
          drop(key, batch, error instanceof Error ? error.message : String(error));
          break;
        }
        if (result === null) {
          batch.attempts += 1;
          if (batch.attempts >= maxAttempts) drop(key, batch, "the turn was not saved");
          break;
        }
        // Items added while the write was in flight go in the next write.
        batch.items = batch.items.filter((item) => !items.includes(item));
        if (!batch.items.length) batches.delete(key);
      }
    }
  }

  function flush(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    // Cleared in the same step the loop exits, so a flush called after the
    // last pass starts a new loop instead of setting `again` on a finished one.
    running = (async () => {
      try {
        do {
          again = false;
          await pass();
        } while (again && batches.size);
      } finally {
        running = undefined;
      }
    })();
    return running;
  }

  return {
    add(chatSessionId, promptIndex, item) {
      const key = JSON.stringify([chatSessionId, promptIndex]);
      const batch = batches.get(key);
      if (batch) batch.items.push(item);
      else batches.set(key, { chatSessionId, promptIndex, items: [item], attempts: 0 });
    },
    flush,
    pending(chatSessionId) {
      let count = 0;
      for (const batch of batches.values()) if (batch.chatSessionId === chatSessionId) count += batch.items.length;
      return count;
    },
    lost: (chatSessionId) => dropped.get(chatSessionId) ?? 0,
  };
}
