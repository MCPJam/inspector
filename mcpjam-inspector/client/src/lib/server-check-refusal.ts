export type QueueRefusal = { retryAfterMs?: unknown } & (
  | {
      status: 429;
      details: {
        reason: "SERVER_CHECK_QUEUE_FULL" | "SERVER_CHECK_QUEUE_TIMEOUT";
      };
    }
  | { status: 503; details: { reason: "SERVER_CHECK_QUEUE_UNAVAILABLE" } }
);

/**
 * A refusal the queue retries after `Retry-After`: busy (429) or the queue
 * coordinator briefly unreachable (503). Usually the MCP server was never
 * reached, but a 503 can also end a check that lost its lease mid-run, so a
 * retry may run that connection check again.
 */
export function isRetryableQueueRefusal(error: unknown): error is QueueRefusal {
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
