import type { Context } from "hono";
import { ErrorCode } from "../routes/web/errors.js";

/**
 * Bounded, and refuses new keys when full. Keys come from headers a client can
 * write, so made-up addresses would otherwise grow the table without end, and
 * dropping the oldest key instead would let them reset their own budget.
 */
const MAX_KEYS = 10_000;
const SWEEP_EVERY_MS = 5 * 60_000;

export interface FixedWindow {
  /**
   * Counts one request against `key`. Returns `null` when it is within
   * `limit`, else the whole seconds after which the key may try again.
   */
  charge(key: string, limit: number): number | null;
  reset(): void;
}

/**
 * Counts requests per key in windows that start at the key's first request.
 * Lives in this process: each replica counts on its own.
 */
export function createFixedWindow(
  windowMs: number,
  maxKeys = MAX_KEYS,
): FixedWindow {
  const windows = new Map<string, { count: number; windowStart: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of windows) {
      if (now - entry.windowStart > windowMs * 2) windows.delete(key);
    }
  }, SWEEP_EVERY_MS).unref();
  const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

  return {
    charge(key, limit) {
      const now = Date.now();
      const entry = windows.get(key);
      if (!entry) {
        if (windows.size >= maxKeys) return seconds(windowMs);
        windows.set(key, { count: 1, windowStart: now });
        return null;
      }
      if (now - entry.windowStart >= windowMs) {
        entry.count = 1;
        entry.windowStart = now;
        return null;
      }
      if (entry.count >= limit) {
        return seconds(entry.windowStart + windowMs - now);
      }
      entry.count++;
      return null;
    },
    reset: () => windows.clear(),
  };
}

export function rateLimited(
  c: Context,
  message: string,
  retryAfterSeconds: number,
): Response {
  return c.json({ code: ErrorCode.RATE_LIMITED, message }, 429, {
    "Retry-After": String(retryAfterSeconds),
  });
}
