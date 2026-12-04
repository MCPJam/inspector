import { COMPLETED_TURN_RETRY_TTL_MS, HOSTED_PERSIST_RETRY_PREFIX } from "../../shared/persist-receipt.js";
import type { UIMessageChunk } from "ai";
import { completedTurnPersistence, type LocalRecoveryFinalizer } from "../services/completed-turn-persistence.js";
import {
  writePersistReceipt,
  type PersistChatOutcome,
} from "./chat-ingestion.js";

const UNKNOWN_RESULT_MARKER_RETRY_DELAYS_MS = [250, 750] as const;

/** Keep the original finalizer and its lease alive while fresh auth saves only these bytes. */
export async function finishPendingPersist(
  outcome: PersistChatOutcome | void,
  writer: { write: (chunk: UIMessageChunk) => void } | undefined,
  context: { chatSessionId: string; turnId?: string },
  signal?: AbortSignal,
  finalizeRecovery?: LocalRecoveryFinalizer,
): Promise<PersistChatOutcome | void> {
  if (outcome?.outcome !== "failed" || !outcome.retryHandle) return outcome;
  // A hosted retry can land on another replica; its receipt completes on the client.
  if (outcome.retryHandle.startsWith(HOSTED_PERSIST_RETRY_PREFIX)) return outcome;
  if (!writer) {
    completedTurnPersistence.cancel(outcome.retryHandle);
    return outcome;
  }
  const cancel = () => completedTurnPersistence.cancel(outcome.retryHandle!);
  if (signal?.aborted) {
    cancel();
    return { outcome: "failed", failureKind: "exception" };
  }
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const result = completedTurnPersistence.wait(outcome.retryHandle, finalizeRecovery);
    writePersistReceipt(writer, outcome, context);
    return await result;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

export async function retryUnknownResultMarker(markUnknown: () => Promise<void>): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await markUnknown();
      return;
    } catch (error) {
      const delayMs = UNKNOWN_RESULT_MARKER_RETRY_DELAYS_MS[attempt];
      if (delayMs === undefined) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export async function markRetainedTurnUnknownAfterPersistFailure(
  outcome: PersistChatOutcome | void,
  markUnknown: () => Promise<void>,
  onError: (error: unknown) => void,
): Promise<void> {
  if (outcome?.outcome === "saved") return;
  if (!deferCompletedTurnLeaseRelease(outcome, markUnknown, onError)) {
    await markUnknown().catch(onError);
  }
}

/** Keep the original sidecar lease until a cross-replica retry has had its bounded window. */
export function deferCompletedTurnLeaseRelease(
  outcome: PersistChatOutcome | void,
  release: () => Promise<void>,
  onError: (error: unknown) => void,
): boolean {
  if (outcome?.outcome !== "failed" || !outcome.retryHandle?.startsWith(HOSTED_PERSIST_RETRY_PREFIX)) return false;
  const timer = setTimeout(() => { void release().catch(onError); }, COMPLETED_TURN_RETRY_TTL_MS);
  timer.unref?.();
  return true;
}
