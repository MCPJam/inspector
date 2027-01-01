export type QueueRefusal = { retryAfterMs?: unknown } & (
  | {
      status: 429;
      details: {
        reason: "SERVER_CHECK_QUEUE_FULL" | "SERVER_CHECK_QUEUE_TIMEOUT";
      };
    }
  | { status: 503; details: { reason: "SERVER_CHECK_QUEUE_UNAVAILABLE" } }
);

// A downstream response can have the same status and reason as the queue.
// Keep the original details for the error card without letting either the
// direct queue or an outer owner retry that response.
const unverifiedRefusals = new WeakSet<Error>();

export function excludeQueueRetry(error: Error) {
  unverifiedRefusals.add(error);
}

export function queueRetryExcluded(error: unknown): boolean {
  return error instanceof Error && unverifiedRefusals.has(error);
}

export function isPreemptedCheck(error: unknown): boolean {
  const candidate = error as { status?: number; details?: { reason?: string } } | null;
  return candidate?.status === 409 &&
    candidate.details?.reason === "SERVER_CHECK_PREEMPTED" &&
    !queueRetryExcluded(error);
}

export function hasQueueReason(reason: unknown): boolean {
  return reason === "SERVER_CHECK_PREEMPTED" ||
    reason === "SERVER_CHECK_QUEUE_FULL" ||
    reason === "SERVER_CHECK_QUEUE_TIMEOUT" ||
    reason === "SERVER_CHECK_QUEUE_UNAVAILABLE";
}

/**
 * A refusal the queue retries after `Retry-After`: busy (429) or the queue
 * coordinator briefly unreachable (503). Usually the MCP server was never
 * reached, but a 503 can also end a check that lost its lease mid-run, so a
 * retry may run that connection check again.
 */
export function isRetryableQueueRefusal(error: unknown): error is QueueRefusal {
  if (queueRetryExcluded(error)) return false;
  const candidate = error as {
    status?: number;
    details?: { reason?: string };
  } | null;
  const reason = candidate?.details?.reason ?? "";
  return (
    (candidate?.status === 429 &&
      ["SERVER_CHECK_QUEUE_FULL", "SERVER_CHECK_QUEUE_TIMEOUT"].includes(
        reason,
      )) ||
    (candidate?.status === 503 && reason === "SERVER_CHECK_QUEUE_UNAVAILABLE")
  );
}
