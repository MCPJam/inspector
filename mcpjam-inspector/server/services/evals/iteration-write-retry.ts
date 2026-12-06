import { ConvexError } from "convex/values";

import { logger } from "../../utils/logger.js";
import {
  CONTROL_PLANE_WRITE_RETRY_POLICY,
  withRetry,
  type WithRetryPolicy,
} from "../../utils/run-supervisor/retry.js";

/**
 * Convex failures worth another try. Production masks an uncaught backend
 * failure, an exhausted OCC retry included, as a bare "[Request ID: …] Server
 * Error"; a dev deployment shows the OCC text. A validation error carries
 * detail after "Server Error" and is not retried: the deploy-skew fallback in
 * `writeIterationResult` reads it.
 */
const RETRYABLE_CONVEX_FAILURE =
  /Server Error$|changed while this mutation was being run/;

function isRetryableConvexFailure(error: unknown): error is Error {
  return (
    error instanceof Error &&
    !(error instanceof ConvexError) &&
    RETRYABLE_CONVEX_FAILURE.test(error.message.trim())
  );
}

/**
 * Write an iteration's terminal result, retrying transient failures.
 *
 * A failed terminal write leaves the iteration `running` until the stale-worker
 * sweep closes it (PLB-631: a burst of refused writes hit OCC on the run doc).
 * Repeating the write is safe: a terminal trace write locks the session, so a
 * repeat with the same prompt index is a no-op on the backend.
 */
export function retryIterationWrite<T>(
  iterationId: string,
  write: () => Promise<T>,
  policy: Partial<WithRetryPolicy> = {},
): Promise<T> {
  return withRetry(
    async () => {
      try {
        return await write();
      } catch (error) {
        // `classifyRetry` reads a 5xx as transient; Convex attaches no status.
        throw isRetryableConvexFailure(error)
          ? Object.assign(error, { status: 500 })
          : error;
      }
    },
    {
      ...CONTROL_PLANE_WRITE_RETRY_POLICY,
      onRetry: ({ attempt, delayMs }) =>
        logger.warn("[evals] Iteration write failed; retrying", {
          iterationId,
          attempt,
          delayMs,
        }),
      ...policy,
    },
  );
}
