import { PlatformApiClient } from "../../platform/client.js";
import {
  featureAvailabilityFromReport,
  type FeatureAvailability,
} from "../../platform/features.js";

/**
 * Which gated features are on for the caller behind `token`, for a server that
 * lists tools per caller.
 *
 * Any failure (the report route missing on an older deployment, a network
 * error, a refusal) reads as nothing on, so the caller sees only released
 * tools, which is what everyone saw before tool lists were per caller. Hiding
 * is cosmetic either way: the backend refuses each call on its own.
 *
 * Cached per token for a minute in this process, so a flag flip shows up on
 * the client's next tool list within that time. The key is the token's SHA-256,
 * so the cache never holds a bearer.
 */
export async function resolveCallerFeatures(options: {
  baseUrl: string;
  token: string;
  userAgent?: string;
  now?: () => number;
}): Promise<FeatureAvailability> {
  const now = (options.now ?? Date.now)();
  const key = await sha256Hex(options.token);
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return cached.features;

  const features = fetchFeatures(options);
  setEntry(key, { expiresAt: now + CACHE_TTL_MS, features });
  return features;
}

/** Empties the cache. For tests. */
export function clearCallerFeaturesCache(): void {
  cache.clear();
}

const CACHE_TTL_MS = 60_000;
// Bounds memory when many callers hit one process; the oldest entry goes first.
const CACHE_MAX_ENTRIES = 1_000;

const cache = new Map<
  string,
  { expiresAt: number; features: Promise<FeatureAvailability> }
>();

function setEntry(
  key: string,
  entry: { expiresAt: number; features: Promise<FeatureAvailability> }
): void {
  cache.delete(key);
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, entry);
}

async function fetchFeatures(options: {
  baseUrl: string;
  token: string;
  userAgent?: string;
}): Promise<FeatureAvailability> {
  const client = new PlatformApiClient({
    baseUrl: options.baseUrl,
    getAuth: () => options.token,
    ...(options.userAgent ? { userAgent: options.userAgent } : {}),
  });
  try {
    return featureAvailabilityFromReport(await client.getMyFeatures());
  } catch {
    // Nothing on: the caller is listed released tools only (see above).
    return {};
  }
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}
