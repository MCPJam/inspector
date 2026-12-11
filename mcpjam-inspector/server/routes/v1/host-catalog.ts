/**
 * `GET /api/v1/host-catalog` — the stable public URL for the host-compat
 * catalog (CANI-2 data/engine split).
 *
 * The OSS SDK/CLI never learn a `*.convex.site` address: this route is the
 * one public host, proxying the backend's unauthenticated
 * `GET /public/host-catalog` (Convex `marketHostCatalog`) with an in-memory
 * cache. It ALWAYS returns a catalog:
 *
 *   - live fetch OK        → `source: "live"`,    `Cache-Control: max-age=300`
 *   - fetch fails, cache   → last good envelope (serve-stale-on-error)
 *   - fetch fails, nothing → bundled SDK catalog, `source: "bundled"`,
 *                            `no-store` (a local OSS install without Convex
 *                            env lands here and still gets verdicts)
 *
 * Tri-state discipline (runtime-skills.ts): a transient upstream failure is
 * never conflated with "no catalog" — the bundled fallback is an explicit,
 * labeled degradation, not an empty response.
 */
import { Hono } from "hono";
import {
  bundledHostCompatCatalog,
  hostCompatCatalogEnvelopeSchema,
  hydrateHostCompatCatalog,
  SUPPORTED_CATALOG_SCHEMA_VERSION,
  type HostCompatCatalog,
  type HostCompatCatalogEnvelope,
} from "@mcpjam/sdk/host-compat";
import { logger } from "../../utils/logger.js";

// The Zod-inferred envelope narrows `provenance` to the wire enum; the SDK's
// catalog type also admits `observed` (earned live, never published). Serve
// the SDK-typed catalog under the envelope's wire fields.
type CatalogEnvelope = Omit<HostCompatCatalogEnvelope, "catalog"> & {
  catalog: HostCompatCatalog;
};

const hostCatalog = new Hono();

const UPSTREAM_TIMEOUT_MS = 6_500;
const CACHE_TTL_MS = 300_000;
const DEGRADATION_WARN_THROTTLE_MS = 60_000;

type CachedEnvelope = { envelope: CatalogEnvelope; fetchedAt: number };

let cache: CachedEnvelope | null = null;
// Single-flight guard: at most one upstream refresh runs at a time. Concurrent
// requests past the TTL share it instead of stampeding the backend, and the
// one winner updates the cache (so two refreshes can't race to overwrite it).
let inflightRefresh: Promise<CatalogEnvelope | null> | null = null;
const lastDegradationWarnAtByReason = new Map<string, number>();

/** Test hook — reset module state between cases. */
export function resetHostCatalogCacheForTests(): void {
  cache = null;
  inflightRefresh = null;
  lastDegradationWarnAtByReason.clear();
}

function warnHostCatalogDegradation(
  reason:
    | "upstream_non_2xx"
    | "upstream_invalid_envelope"
    | "upstream_fetch_error"
    | "upstream_older_version"
    | "serve_stale"
    | "serve_bundled",
  details: Record<string, unknown> = {}
): void {
  const now = Date.now();
  const lastWarnAt = lastDegradationWarnAtByReason.get(reason) ?? 0;
  if (now - lastWarnAt < DEGRADATION_WARN_THROTTLE_MS) return;
  lastDegradationWarnAtByReason.set(reason, now);
  logger.warn("[host-catalog] degraded catalog path", {
    reason,
    ...details,
  });
}

function bundledEnvelope(): CatalogEnvelope {
  return {
    schemaVersion: SUPPORTED_CATALOG_SCHEMA_VERSION,
    // Version 0 = "not a backend publish"; consumers compare against >=1.
    version: 0,
    contentHash: "",
    publishedAt: 0,
    catalog: bundledHostCompatCatalog(),
    source: "bundled",
  };
}

async function fetchUpstreamEnvelope(
  convexUrl: string
): Promise<CatalogEnvelope | null> {
  // The abort deadline covers the whole exchange — `fetch` resolves on
  // headers, so the timer must stay armed through `response.json()`.
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(new URL("/public/host-catalog", convexUrl), {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      warnHostCatalogDegradation("upstream_non_2xx", {
        status: response.status,
      });
      return null;
    }
    const body: unknown = await response.json();
    // Validate before caching/serving — a malformed upstream payload must
    // degrade to stale/bundled, never be proxied through to consumers.
    const parsed = hostCompatCatalogEnvelopeSchema.safeParse(body);
    if (!parsed.success) {
      const schemaVersion =
        body !== null && typeof body === "object" && !Array.isArray(body)
          ? (body as { schemaVersion?: unknown }).schemaVersion
          : undefined;
      warnHostCatalogDegradation("upstream_invalid_envelope", {
        schemaVersion,
      });
      return null;
    }
    return {
      ...parsed.data,
      catalog: hydrateHostCompatCatalog(parsed.data.catalog),
      source: "live",
    };
  } catch (error) {
    warnHostCatalogDegradation("upstream_fetch_error", {
      error: error instanceof Error ? error.name : typeof error,
    });
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Refresh the cache from upstream, deduped so only one fetch is in flight at a
 * time. Returns the *effective* fresh envelope to serve, or null when the
 * fetch failed (caller then serves stale/bundled):
 *   - fetch OK, newer/equal version → cache it, return it
 *   - fetch OK, older out-of-order version → keep (and return) the newer
 *     cached one, so a lagged upstream reply is never served as fresh `live`
 *   - fetch failed → null
 */
function refreshCache(convexUrl: string): Promise<CatalogEnvelope | null> {
  if (!inflightRefresh) {
    inflightRefresh = fetchUpstreamEnvelope(convexUrl)
      .then((envelope) => {
        if (!envelope) return null;
        if (!cache || envelope.version >= cache.envelope.version) {
          cache = { envelope, fetchedAt: Date.now() };
        } else {
          // Upstream is healthy but returned an older version — keep the newer
          // cached content, but still refresh its TTL so we don't re-hit
          // upstream on every subsequent request (cache-thrash).
          warnHostCatalogDegradation("upstream_older_version", {
            upstreamVersion: envelope.version,
            cachedVersion: cache.envelope.version,
          });
          cache.fetchedAt = Date.now();
        }
        // Serve the freshest we hold — never the just-rejected older one.
        return cache.envelope;
      })
      .finally(() => {
        inflightRefresh = null;
      });
  }
  return inflightRefresh;
}

export async function readPublicHostCatalog(): Promise<{ envelope: CatalogEnvelope; cacheControl: string }> {
  const now = Date.now();
  if (cache && now - cache.fetchedAt < CACHE_TTL_MS) {
    return { envelope: cache.envelope, cacheControl: "public, max-age=300" };
  }

  const convexUrl = process.env.CONVEX_HTTP_URL;
  const envelope = convexUrl ? await refreshCache(convexUrl) : null;
  if (envelope) {
    return { envelope, cacheControl: "public, max-age=300" };
  }

  // Upstream unavailable: serve the last good envelope past its TTL rather
  // than downgrading consumers that already saw live data — but with
  // revalidation semantics so a downstream cache rechecks on the next request
  // instead of pinning this stale copy for another max-age window (which would
  // mask upstream recovery).
  if (cache) {
    warnHostCatalogDegradation("serve_stale", {
      version: cache.envelope.version,
      ageMs: now - cache.fetchedAt,
    });
    return { envelope: cache.envelope, cacheControl: "no-cache" };
  }

  warnHostCatalogDegradation("serve_bundled", {
    convexConfigured: Boolean(convexUrl),
  });
  return { envelope: bundledEnvelope(), cacheControl: "no-store" };
}

hostCatalog.get("/host-catalog", async (c) => {
  const { envelope, cacheControl } = await readPublicHostCatalog();
  return c.json(envelope, 200, { "Cache-Control": cacheControl });
});

export default hostCatalog;
