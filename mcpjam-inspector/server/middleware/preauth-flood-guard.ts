import { createHash } from "node:crypto";
import type { Context } from "hono";
import { rateLimitResponse } from "../lib/rate-limit-contract.js";
import { getRequestLocal, setRequestLocal } from "./request-local.js";

const CAPACITY = 500;
const REFILL_PER_MS = 50 / 1000;
const FULL_REFILL_MS = CAPACITY / REFILL_PER_MS;
const MAX_BUCKETS = 20_000;
const buckets = new Map<string, { tokens: number; refreshedAt: number }>();

setInterval(() => {
  const expiresBefore = Date.now() - FULL_REFILL_MS;
  for (const [key, bucket] of buckets) {
    if (bucket.refreshedAt > expiresBefore) break;
    buckets.delete(key);
  }
}, FULL_REFILL_MS).unref();

export function guardWorkosValidation(
  c: Context,
  bearer: string,
): Response | null {
  if (getRequestLocal(c, "preauthFloodGuardChecked")) return null;
  const key = createHash("sha256").update(bearer).digest("hex");
  const now = Date.now();
  const prior = buckets.get(key);
  const tokens = prior
    ? Math.min(
        CAPACITY,
        prior.tokens + Math.max(0, now - prior.refreshedAt) * REFILL_PER_MS,
      )
    : CAPACITY;
  if (tokens < 1) {
    return rateLimitResponse(c, {
      message: "Too many requests. Wait and try again.",
      waitMs: (1 - tokens) / REFILL_PER_MS,
      capacity: CAPACITY,
      reason: "preauth-flood",
    });
  }
  // Keep recently used buckets and bound memory even when callers vary keys.
  buckets.delete(key);
  if (buckets.size >= MAX_BUCKETS) {
    const first = buckets.keys().next();
    if (!first.done) buckets.delete(first.value);
  }
  buckets.set(key, { tokens: tokens - 1, refreshedAt: now });
  setRequestLocal(c, "preauthFloodGuardChecked", true);
  return null;
}
