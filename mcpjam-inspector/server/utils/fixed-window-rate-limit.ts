/** Buckets kept before a new key first clears the ones whose window is over. */
const PRUNE_ABOVE = 5_000;

/**
 * A fixed-window limiter kept in this process, so a fleet's ceiling is `max`
 * times its replicas. `limited(key)` counts one request and says whether it is
 * over the window's limit.
 */
export function createFixedWindowRateLimit(options: {
  windowMs: number;
  max: number;
}) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    limited(key: string): boolean {
      const now = Date.now();
      const bucket = buckets.get(key);
      if (!bucket || now >= bucket.resetAt) {
        if (buckets.size > PRUNE_ABOVE) {
          for (const [other, { resetAt }] of buckets)
            if (now >= resetAt) buckets.delete(other);
        }
        buckets.set(key, { count: 1, resetAt: now + options.windowMs });
        return false;
      }
      bucket.count += 1;
      return bucket.count > options.max;
    },
    reset(): void {
      buckets.clear();
    },
  };
}
