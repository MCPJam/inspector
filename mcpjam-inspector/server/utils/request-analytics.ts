import { AsyncLocalStorage } from "node:async_hooks";
import type { Context, Next } from "hono";

// Some helpers report aggregate usage without a Hono context. Retain only
// the decision for async work started by this request, never its headers.
const suppressed = new AsyncLocalStorage<true>();

export function withRequestAnalytics(c: Context, next: Next): Promise<void> {
  return requestOptsOutOfAnalytics(c) ? suppressed.run(true, next) : next();
}

/**
 * Suppress optional product events before queuing them or detaching work.
 * An explicit opt-out wins if a proxy combines repeated headers. This is
 * request-local and does not affect authorization, metering or request logs.
 */
export function requestOptsOutOfAnalytics(c?: Context): boolean {
  if (suppressed.getStore()) return true;
  const headers = c?.req?.raw?.headers;
  if (!headers) return false;
  return ["DNT", "Sec-GPC"].some((name) =>
    headers.get(name)?.split(",").some((value) =>
      ["1", "true", "yes"].includes(value.trim().toLowerCase()),
    ),
  );
}
