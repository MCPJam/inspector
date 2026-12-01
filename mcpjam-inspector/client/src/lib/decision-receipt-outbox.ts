import type { ClientActionReceipt } from "@mcpjam/sdk/contract";

/**
 * Writes the Playground's decision receipts onto the turn they belong to.
 *
 * A decision is made while its turn is still running, and the turn's trace is
 * saved only when the turn ends, so a receipt can't ride the trace itself.
 * The outbox holds it until the chat says the turn ended, then writes it
 * through `chatSessions:recordBrowserArtifacts`. That answers `null` while the
 * turn isn't saved, so the batch waits for the next flush; after
 * `maxAttempts` such answers it is dropped.
 */
export type WriteDecisionReceipts = (args: {
  chatSessionId: string;
  promptIndex: number;
  clientActions: ClientActionReceipt[];
}) => Promise<unknown>;

interface Batch {
  chatSessionId: string;
  promptIndex: number;
  receipts: ClientActionReceipt[];
  attempts: number;
}

export interface DecisionReceiptOutbox {
  add(chatSessionId: string, promptIndex: number, receipt: ClientActionReceipt): void;
  /** Writes what is queued. Call when a turn ends; concurrent calls share one pass. */
  flush(): Promise<void>;
  /** Receipts still waiting for the session's turns to be saved. */
  pending(chatSessionId: string): number;
}

export function createDecisionReceiptOutbox({
  write,
  maxAttempts = 10,
  onDropped,
}: {
  write: WriteDecisionReceipts;
  maxAttempts?: number;
  onDropped?: (reason: string, batch: { chatSessionId: string; promptIndex: number; count: number }) => void;
}): DecisionReceiptOutbox {
  const batches = new Map<string, Batch>();
  let running: Promise<void> | undefined;
  let again = false;

  function drop(key: string, batch: Batch, reason: string) {
    batches.delete(key);
    onDropped?.(reason, { chatSessionId: batch.chatSessionId, promptIndex: batch.promptIndex, count: batch.receipts.length });
  }

  async function pass() {
    for (const [key, batch] of [...batches]) {
      const receipts = [...batch.receipts];
      let result: unknown;
      try {
        result = await write({ chatSessionId: batch.chatSessionId, promptIndex: batch.promptIndex, clientActions: receipts });
      } catch (error) {
        drop(key, batch, error instanceof Error ? error.message : String(error));
        continue;
      }
      if (result === null) {
        batch.attempts += 1;
        if (batch.attempts >= maxAttempts) drop(key, batch, "the turn was not saved");
        continue;
      }
      // Receipts added while the write was in flight stay for the next flush.
      batch.receipts = batch.receipts.filter((receipt) => !receipts.includes(receipt));
      if (!batch.receipts.length) batches.delete(key);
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
    add(chatSessionId, promptIndex, receipt) {
      const key = JSON.stringify([chatSessionId, promptIndex]);
      const batch = batches.get(key);
      if (batch) batch.receipts.push(receipt);
      else batches.set(key, { chatSessionId, promptIndex, receipts: [receipt], attempts: 0 });
    },
    flush,
    pending(chatSessionId) {
      let count = 0;
      for (const batch of batches.values()) if (batch.chatSessionId === chatSessionId) count += batch.receipts.length;
      return count;
    },
  };
}
