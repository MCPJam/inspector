import { HOSTED_MODE } from "../config.js";
import { COMPLETED_TURN_RETRY_TTL_MS, HOSTED_PERSIST_RETRY_PREFIX } from "../../shared/persist-receipt.js";
import { createCompletedTurnTicket, readCompletedTurnTicket } from "./completed-turn-ticket.js";
import { abortable } from "./sessionSimulation/target-discovery.js";
import { randomUUID } from "node:crypto";
import { logger } from "../utils/logger.js";
import type { PersistChatOutcome } from "../utils/chat-ingestion.js";
import {
  readHostedInterruptedSave,
  writeHostedInterruptedSave,
  type InterruptedTurnLease,
} from "./hosted-interrupted-chat-save.js";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_ACTOR_BYTES = 16 * 1024 * 1024;
const MAX_RECORDS = 16;
const MAX_ACTOR_RECORDS = 2;
const LOCAL_RECOVERY_CLEANUP_TIMEOUT_MS = 15_000;
export type CompletedTurnOwner = { subject: string; projectId: string };
export function retryableIngest(outcome: PersistChatOutcome): boolean {
  if (outcome.outcome !== "failed") return false;
  const status = outcome.status;
  return status === undefined || status < 400 || status >= 500 || [401, 408, 425, 429].includes(status);
}

function preserveCommitEvidence(outcome: PersistChatOutcome, previous?: PersistChatOutcome): PersistChatOutcome {
  if (!previous || !("commitDisposition" in previous)) return outcome;
  const earlierCommit = previous.commitDisposition;
  if ((earlierCommit === "committed" || earlierCommit === "unknown") &&
    (outcome.outcome === "failed" || outcome.outcome === "conflict" || outcome.outcome === "skipped") &&
    outcome.commitDisposition !== "committed") {
    return { ...outcome, commitDisposition: earlierCommit };
  }
  return outcome;
}

export type InterruptedTurnOwner = CompletedTurnOwner & { chatSessionId: string; turnId: string };
type InterruptedReceipt = {
  outcome: PersistChatOutcome;
  expiresAt: number;
  pending?: { lease?: InterruptedTurnLease };
};
export type LocalRecoveryFinalizer = (
  outcome: PersistChatOutcome,
  bearer: string,
  signal: AbortSignal,
) => Promise<void>;
type RecordEntry = CompletedTurnOwner & {
  body: string;
  bytes: number;
  chatSessionId: string;
  turnId: string;
  busy: boolean;
  closed: boolean;
  result: Promise<PersistChatOutcome>;
  finish: (outcome: PersistChatOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
  controller: AbortController;
  finalizeRecovery?: LocalRecoveryFinalizer;
};
const unavailable = (): PersistChatOutcome => ({
  outcome: "failed",
  failureKind: "timeout",
});

/** Holds only the already-scrubbed ingest bytes, never execution or credentials. */
export class CompletedTurnPersistence {
  private records = new Map<string, RecordEntry>();
  private hostedRetries = new Set<string>();
  // Local recovery stays with this process. Hosted recovery also publishes the
  // receipt to the shared backend so the same request ID works on any replica.
  private interrupted = new Map<string, InterruptedReceipt>();

  async rememberInterrupted(owner: InterruptedTurnOwner, outcome: PersistChatOutcome, lease?: InterruptedTurnLease) {
    const key = JSON.stringify([owner.subject, owner.projectId, owner.chatSessionId, owner.turnId]);
    for (const [id, entry] of this.interrupted) {
      if (entry.expiresAt <= Date.now()) this.interrupted.delete(id);
    }
    if (this.interrupted.size >= 256 && !this.interrupted.has(key)) {
      const oldest = this.interrupted.keys().next();
      if (!oldest.done) this.interrupted.delete(oldest.value);
    }
    const entry: InterruptedReceipt = {
      outcome,
      expiresAt: Date.now() + COMPLETED_TURN_RETRY_TTL_MS,
      ...(HOSTED_MODE ? { pending: { lease } } : {}),
    };
    this.interrupted.set(key, entry);
    if (HOSTED_MODE) {
      // Hosted tickets carry the encrypted ingest. Cap how many remain in memory.
      let retained = 0;
      for (const [id, entry] of [...this.interrupted].reverse()) {
        if (entry.outcome.outcome !== "failed" || !entry.outcome.retryHandle) continue;
        if (++retained > MAX_RECORDS) {
          const { retryHandle, retryProjectId, ...failure } = entry.outcome;
          this.interrupted.set(id, { outcome: failure, expiresAt: entry.expiresAt });
        }
      }
      const registered = await this.publishInterrupted(owner, entry);
      // The browser may poll another replica. Retry registration here before
      // relying on a later poll to repair a transient failure.
      if (!registered && outcome.outcome === "failed" && outcome.retryHandle)
        return this.publishInterrupted(owner, entry);
      return registered;
    }
    return true;
  }

  async findInterrupted(owner: InterruptedTurnOwner) {
    const entry = this.interruptedEntry(owner);
    if (!HOSTED_MODE) return entry?.outcome;
    if (entry?.pending && !(await this.publishInterrupted(owner, entry))) return;
    return readHostedInterruptedSave(owner);
  }

  private async publishInterrupted(owner: InterruptedTurnOwner, entry: InterruptedReceipt) {
    const confirmed = await writeHostedInterruptedSave(owner, entry.outcome, entry.pending?.lease);
    if (confirmed) entry.pending = undefined;
    return confirmed;
  }

  private interruptedEntry(owner: InterruptedTurnOwner): InterruptedReceipt | undefined {
    const entry = this.interrupted.get(JSON.stringify([owner.subject, owner.projectId, owner.chatSessionId, owner.turnId]));
    return entry && entry.expiresAt > Date.now() ? entry : undefined;
  }

  register(
    owner: CompletedTurnOwner,
    body: string,
    chatSessionId: string,
    turnId: string,
    interrupted = false,
  ): string | undefined {
    if (HOSTED_MODE) return createCompletedTurnTicket({ ...owner, chatSessionId, turnId }, body, interrupted);
    const bytes = Buffer.byteLength(body);
    const records = [...this.records.values()];
    const own = records.filter((record) => record.subject === owner.subject);
    if (
      !owner.subject ||
      !owner.projectId ||
      !turnId ||
      bytes > MAX_BODY_BYTES ||
      records.length >= MAX_RECORDS ||
      own.length >= MAX_ACTOR_RECORDS ||
      records.reduce((sum, record) => sum + record.bytes, bytes) >
        MAX_TOTAL_BYTES ||
      own.reduce((sum, record) => sum + record.bytes, bytes) > MAX_ACTOR_BYTES
    )
      return;
    const id = randomUUID();
    const controller = new AbortController();
    let resolve!: (outcome: PersistChatOutcome) => void;
    const result = new Promise<PersistChatOutcome>((done) => {
      resolve = done;
    });
    const finish = (outcome: PersistChatOutcome) => {
      const record = this.records.get(id);
      if (!record || record.closed) return;
      record.closed = true;
      clearTimeout(record.timer);
      controller.abort();
      if (!record.busy) this.records.delete(id);
      resolve(outcome);
    };
    const timer = setTimeout(
      () => finish(unavailable()),
      COMPLETED_TURN_RETRY_TTL_MS,
    );
    timer.unref?.();
    this.records.set(id, {
      ...owner,
      body,
      bytes,
      chatSessionId,
      turnId,
      busy: false,
      closed: false,
      result,
      finish,
      timer,
      controller,
    });
    return id;
  }

  wait(id: string, finalizeRecovery?: LocalRecoveryFinalizer): Promise<PersistChatOutcome> {
    const record = this.records.get(id);
    if (!record) return Promise.resolve(unavailable());
    if (finalizeRecovery) record.finalizeRecovery = finalizeRecovery;
    return record.result;
  }

  cancel(id: string): void {
    this.records.get(id)?.finish(unavailable());
  }

  async retry(
    id: string,
    owner: CompletedTurnOwner & { chatSessionId: string; turnId: string },
    persist: (body: string, signal: AbortSignal) => Promise<PersistChatOutcome>,
    interrupted = false,
    getRecoveryBearer?: (signal: AbortSignal) => Promise<string>,
  ): Promise<PersistChatOutcome | "missing" | "busy" | "pending"> {
    if (id.startsWith(HOSTED_PERSIST_RETRY_PREFIX)) {
      const ticket = readCompletedTurnTicket(id, owner);
      if (!ticket) return "missing";
      if (this.hostedRetries.has(id)) return "busy";
      this.hostedRetries.add(id);
      try {
        const cached = await this.findInterrupted(owner);
        const recovering = interrupted || ticket.interrupted;
        if (recovering && !cached) return "pending";
        if (cached?.outcome === "saved" || cached?.outcome === "duplicate") return cached;
        const previous = cached?.outcome === "failed" && cached.retryHandle === id ? cached : undefined;
        const outcome = preserveCommitEvidence(
          await persist(ticket.body, AbortSignal.timeout(10_000)), previous,
        );
        if ((recovering || previous) && !retryableIngest(outcome) &&
            !(await this.rememberInterrupted(owner, outcome))) return "pending";
        return outcome;
      } finally {
        this.hostedRetries.delete(id);
      }
    }
    const record = this.records.get(id);
    // A guessed handle never changes the rightful owner's wait or claim.
    if (
      !record ||
      record.closed ||
      record.subject !== owner.subject ||
      record.projectId !== owner.projectId ||
      record.chatSessionId !== owner.chatSessionId ||
      record.turnId !== owner.turnId
    )
      return "missing";
    if (record.busy) return "busy";
    record.busy = true;
    const work = Promise.resolve().then(() =>
      persist(record.body, record.controller.signal),
    );
    const settled = () => {
      record.busy = false;
      if (record.closed) this.records.delete(id);
    };
    try {
      let outcome = await abortable(work, record.controller.signal);
      const previous = this.interruptedEntry(owner)?.outcome;
      if (interrupted || (previous?.outcome === "failed" && previous.retryHandle === id)) {
        outcome = preserveCommitEvidence(outcome, previous);
        if (retryableIngest(outcome)) return outcome;
        await this.rememberInterrupted(owner, outcome);
        // The retry deadline bounds ingest. Keep the confirmed receipt even if
        // the remaining local teardown runs past that deadline.
        record.finish(outcome);
        if (record.finalizeRecovery && getRecoveryBearer &&
          (outcome.outcome === "saved" || outcome.outcome === "duplicate")) {
          const signal = AbortSignal.timeout(LOCAL_RECOVERY_CLEANUP_TIMEOUT_MS);
          try {
            await record.finalizeRecovery(outcome, await getRecoveryBearer(signal), signal);
          } catch (error) {
            logger.warn("[chat-session-persistence] local recovery cleanup failed", {
              errorName: error instanceof Error ? error.name : typeof error,
            });
          }
        }
      } else {
        record.finish(outcome);
      }
      return outcome;
    } catch (error) {
      if (record.controller.signal.aborted) return unavailable();
      record.finish(unavailable());
      throw error;
    } finally {
      // Keep the handle busy through settlement and charge a non-cooperative
      // ingest to capacity until it finishes.
      void work.then(settled, settled);
    }
  }
}

export const completedTurnPersistence = new CompletedTurnPersistence();
