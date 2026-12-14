import { isRequestTimeoutError } from "../../conformance-timeout.js";
import { extractNodeErrno } from "../../error-describer/node-errno.js";

/**
 * A request the run's own timer ended. `rawRequest` aborts without a reason,
 * so it surfaces as an `AbortError` once the run itself was not cancelled.
 */
export function isUnansweredRequest(error: unknown): boolean {
  return (
    isRequestTimeoutError(error) ||
    (error instanceof Error && error.name === "AbortError")
  );
}

/**
 * A request that never reached the server: fetch rejects it with a
 * `TypeError`, "fetch failed" in Node (with the errno, like `ECONNREFUSED`, in
 * its `cause`) and "Failed to fetch" in browsers. Any other `TypeError` is a
 * bug on our side, and must not read as an unreachable server.
 */
export function isUnreachable(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    (extractNodeErrno(error) !== undefined ||
      /^(fetch failed|failed to fetch)$/i.test(error.message))
  );
}
