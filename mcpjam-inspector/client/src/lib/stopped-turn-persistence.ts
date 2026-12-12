import { isPersistReceiptDataPart } from "@/shared/persist-receipt";
import type { PersistReceiptData } from "@/shared/persist-receipt";
import { z } from "zod";
import { delay } from "@ai-sdk/provider-utils";

type StopOwner = { subject: string; projectId: string };
export type StopScope = StopOwner & { chatSessionId: string };
const storagePrefix = "mcpjam:stopped-turn-saves:";
const savedRequests = z.array(z.object({
  turnId: z.string().min(1),
  expiresAt: z.number(),
  unconfirmed: z.literal(true).optional(),
}));
const recoveryWindowMs = 60_000;

type StorageSource = {
  open(): Storage | undefined;
  failed(error: unknown): void;
};

function readRequests(storage: StorageSource, key: string) {
  try {
    const raw = storage.open()?.getItem(key);
    if (!raw) return [];
    const parsed = savedRequests.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch (error) {
    storage.failed(error);
    return [];
  }
}

function writeRequests(storage: StorageSource, key: string, pending: z.infer<typeof savedRequests>) {
  try {
    if (pending.length) storage.open()?.setItem(key, JSON.stringify(pending));
    else storage.open()?.removeItem(key);
  } catch (error) {
    storage.failed(error);
  }
}

/** The browser can retry a stopped save using IDs it had before cancelling generation. */
export function createStoppedTurnRecovery(
  fetcher: typeof fetch,
  storage: StorageSource,
  notifyUnconfirmed?: (scope: StopScope, turnId: string) => boolean,
) {
  const active = new Map<string, Promise<PersistReceiptData | undefined>>();

  async function poll(scope: StopScope, turnId: string, expiresAt: number) {
    const signal = AbortSignal.timeout(Math.max(1, expiresAt - Date.now()));
    const body = JSON.stringify({ projectId: scope.projectId, chatSessionId: scope.chatSessionId, turnId });
    let backoffMs = 250;
    while (!signal.aborted && Date.now() < expiresAt) {
      try {
        const response = await fetcher("/api/web/chat-persistence", {
          method: "POST", headers: { "content-type": "application/json" }, body, signal,
        });
        if (response.status !== 202 && response.status !== 401 && response.status !== 409 &&
            response.status !== 429 && response.status < 500) {
          if (!response.ok) return;
          const part = { type: "data-persist-receipt", data: await response.json() };
          if (isPersistReceiptDataPart(part) && part.data.chatSessionId === scope.chatSessionId &&
              part.data.turnId === turnId) return part.data;
          return;
        }
      } catch (error) {
        if (signal.aborted || error instanceof SyntaxError) return;
        if (!(error instanceof TypeError)) throw error;
      }
      await delay(Math.min(backoffMs, Math.max(0, expiresAt - Date.now())));
      backoffMs = Math.min(4_000, backoffMs * 2);
    }
  }

  async function recover(scope: StopScope, stoppedRequestId?: string) {
    const key = storagePrefix + JSON.stringify([scope.subject, scope.projectId, scope.chatSessionId]);
    const requests = readRequests(storage, key);
    if (stoppedRequestId && !requests.some(({ turnId }) => turnId === stoppedRequestId)) {
      requests.push({ turnId: stoppedRequestId, expiresAt: Date.now() + recoveryWindowMs });
      writeRequests(storage, key, requests);
    }
    return Promise.all(requests.map(({ turnId, expiresAt, unconfirmed }) => {
      const id = JSON.stringify([key, turnId]);
      const pending = active.get(id);
      if (pending) return pending;
      const receiptPromise = unconfirmed ? Promise.resolve(undefined) : poll(scope, turnId, expiresAt);
      const work = receiptPromise.then((receipt) => {
        const failed = !receipt || receipt.outcome === "failed" || receipt.outcome === "conflict";
        const remaining = readRequests(storage, key).filter((entry) => entry.turnId !== turnId);
        if (failed && notifyUnconfirmed && !notifyUnconfirmed(scope, turnId)) {
          remaining.push({ turnId, expiresAt, unconfirmed: true });
        }
        writeRequests(storage, key, remaining);
        return receipt;
      }).finally(() => active.delete(id));
      active.set(id, work);
      return work;
    }));
  }

  async function recoverProject(owner: StopOwner) {
    const prefix = storagePrefix + JSON.stringify([owner.subject, owner.projectId]).slice(0, -1) + ",";
    const chats: string[] = [];
    try {
      const tab = storage.open();
      for (let i = 0; tab && i < tab.length; i++) {
        const key = tab.key(i);
        if (!key?.startsWith(prefix)) continue;
        const chatId = z.string().min(1).safeParse(JSON.parse(key.slice(prefix.length, -1)));
        if (chatId.success) chats.push(chatId.data);
      }
    } catch (error) {
      storage.failed(error);
    }
    await Promise.all(chats.map((chatSessionId) => recover({ ...owner, chatSessionId })));
  }

  return { recover, recoverProject };
}
