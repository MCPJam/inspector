import { ErrorCode, WebRouteError } from "./errors.js";

/**
 * Bound a whole conformance run by wall-clock, not just its individual legs.
 * Losing the race rejects with a 504 so the route always answers inside the
 * hosted budget. Cancellable runs abort their active work at the same deadline.
 */
export async function withHostedDeadline<T>(
  run: Promise<T>,
  deadlineMs: number,
  message: string,
  controller?: AbortController,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new WebRouteError(504, ErrorCode.TIMEOUT, message);
      reject(error);
      controller?.abort(error);
    }, deadlineMs);
  });
  try {
    return await Promise.race([run, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
