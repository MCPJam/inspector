import type { ChatHistoryStateSession } from "@/lib/apis/web/chat-history-api";

/**
 * How long Send waits to sync a resumed thread before reporting the sync as
 * failed. Without a bound, a stalled read held the message back indefinitely.
 */
export const PRESEND_SYNC_TIMEOUT_MS = 4_000;

/**
 * Whether the thread's live session subscription already holds what the
 * pre-send state read would return: the same history row and conversation, at
 * a version the persistence cursor has reached, with the visibility this turn
 * will send. Send then goes at once. While the subscription is paused (during
 * a stream) or has not delivered yet, this is false and Send reads the state
 * first, as before.
 *
 * Visibility is compared on its own because sharing and unsharing do not move
 * the version, and neither surface applies a live change that kept it: a tab
 * still holding "project" would otherwise send it and re-share a thread its
 * owner had just made private. Any value other than an exact match (including
 * a raw `workspace`) falls back to the read, which normalizes it.
 */
export function presendStateIsCurrent({
  activeHistorySessionId,
  chatSessionId,
  live,
  resumedVersion,
  visibility,
}: {
  activeHistorySessionId: string | null | undefined;
  chatSessionId: string | null | undefined;
  live:
    | Pick<
        ChatHistoryStateSession,
        "_id" | "chatSessionId" | "version" | "directVisibility"
      >
    | null
    | undefined;
  resumedVersion: number | null;
  /** The `directVisibility` this turn's request will carry. */
  visibility: ChatHistoryStateSession["directVisibility"];
}): boolean {
  return (
    Boolean(activeHistorySessionId) &&
    live != null &&
    live._id === activeHistorySessionId &&
    live.chatSessionId === chatSessionId &&
    live.directVisibility === visibility &&
    resumedVersion !== null &&
    live.version <= resumedVersion
  );
}

/** Bound the pre-send state read; expiry is a sync failure, never a detach. */
export function withPresendSyncTimeout<T>(
  read: Promise<T>,
  timeoutMs = PRESEND_SYNC_TIMEOUT_MS,
  operation = "Chat history sync",
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new Error(`${operation} took longer than ${timeoutMs} ms`)),
      timeoutMs,
    );
    read.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
