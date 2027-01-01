/**
 * Sending a request again after the API turned it away with 429.
 *
 * A 429 means the API did not act on the request, so sending it again is safe
 * for any method, writes included, with the same idempotency key. Only a short
 * wait is waited out: the API's per-key burst limit asks for a second or two,
 * and a command that makes twenty calls, such as `climbs round`, runs into it
 * on its own. A longer Retry-After, such as a daily quota's, is the caller's
 * to handle, so that error is thrown at once.
 */

/** Zero or fractional seconds could otherwise spin until the deadline. */
const SUBSECOND_RETRIES = 2;

/** The longest Retry-After, in seconds, waited out inside one call. */
export const RATE_LIMIT_RETRY_MAX_WAIT_SECONDS = 5;

/**
 * How long to wait before sending a refused request again, in milliseconds,
 * or undefined to throw its error now: not a 429, no Retry-After, a wait over
 * the limit, or no retries left.
 */
export function rateLimitRetryDelayMs(
  error: { status: number; retryAfter?: number },
  retries: number,
  maxRetries?: number
): number | undefined {
  if (error.status !== 429) return undefined;
  const seconds = error.retryAfter;
  if (seconds === undefined || seconds > RATE_LIMIT_RETRY_MAX_WAIT_SECONDS) {
    return undefined;
  }
  const limit = maxRetries ?? (seconds < 1 ? SUBSECOND_RETRIES : undefined);
  if (limit !== undefined && retries >= limit) return undefined;
  return seconds * 1000;
}

/** Resolves after `ms`, or rejects with the signal's reason once it aborts. */
export function waitUnlessAborted(
  ms: number,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
