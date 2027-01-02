import { enableMockTelemetry } from "../../../test/support/mock-telemetry.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

// Mock the billing classifier so these tests never mutate the shared hosted
// catalog cache, and so we can assert the proxy only ingests on fresh fetches.
vi.mock("../../../services/hosted-model-catalog.js", () => ({
  ingestHostedCatalogIds: vi.fn(),
}));

// The real reporter and logger run: the assertion is on what reaches Sentry.
// Only the transports are stubbed.
const { captureExceptionMock } = vi.hoisted(() => ({
  captureExceptionMock: vi.fn(),
}));

vi.mock("@sentry/node", () => ({
  captureException: captureExceptionMock,
  captureMessage: vi.fn(),
  withScope: (callback: (scope: unknown) => unknown) => callback({}),
}));

vi.mock("@axiomhq/js", () => ({
  Axiom: vi.fn().mockImplementation(function () {
    return {
      ingest: vi.fn(),
      flush: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

import models, { __resetModelsCacheForTests } from "../models.js";
import { ingestHostedCatalogIds } from "../../../services/hosted-model-catalog.js";
import {
  INSPECTOR_SENTRY_CATALOG,
  rebuildSentryEvent,
} from "../../../../shared/strict-sentry.js";

enableMockTelemetry();

const ingestMock = vi.mocked(ingestHostedCatalogIds);

function mount(): Hono {
  const app = new Hono();
  app.route("/api/mcp/models", models);
  return app;
}

const okCatalog = (items: unknown[]) =>
  new Response(JSON.stringify({ items }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

describe("GET /api/mcp/models (catalog proxy)", () => {
  const originalFetch = global.fetch;
  const originalConvexUrl = process.env.CONVEX_HTTP_URL;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    process.env.CONVEX_HTTP_URL = "https://backend.test";
    __resetModelsCacheForTests();
    ingestMock.mockClear();
    captureExceptionMock.mockReset();
    fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    __resetModelsCacheForTests();
    if (originalConvexUrl === undefined) delete process.env.CONVEX_HTTP_URL;
    else process.env.CONVEX_HTTP_URL = originalConvexUrl;
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("normalizes the backend page and serves the memo within the TTL", async () => {
    fetchMock.mockResolvedValueOnce(okCatalog([{ id: "openai/gpt-4o" }]));
    const app = mount();

    const first = await app.request("/api/mcp/models");
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      ok: true,
      data: [{ id: "openai/gpt-4o" }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Fresh fetch feeds the billing classifier.
    expect(ingestMock).toHaveBeenCalledTimes(1);
    expect(ingestMock).toHaveBeenCalledWith(["openai/gpt-4o"]);

    // Second request within the TTL is served from memory — no upstream call,
    // no re-ingest (the ids are unchanged).
    const second = await app.request("/api/mcp/models");
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({
      ok: true,
      data: [{ id: "openai/gpt-4o" }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ingestMock).toHaveBeenCalledTimes(1);
  });

  it("passes each row's catalog_observed_at through to the picker", async () => {
    // The picker footer's "Catalog updated" date is read from this field, so
    // the proxy must hand rows over untouched rather than pick fields.
    const row = { id: "openai/gpt-4o", catalog_observed_at: 1_790_000_000_000 };
    fetchMock.mockResolvedValueOnce(okCatalog([row]));

    const res = await mount().request("/api/mcp/models");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, data: [row] });
  });

  it("returns 500 when CONVEX_HTTP_URL is not configured", async () => {
    delete process.env.CONVEX_HTTP_URL;
    const res = await mount().request("/api/mcp/models");
    expect(res.status).toBe(500);
    expect((await res.json()).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 502 when the backend fails and there is no cached catalog", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("upstream boom", { status: 503 }),
    );
    const res = await mount().request("/api/mcp/models");
    expect(res.status).toBe(502);
    expect((await res.json()).ok).toBe(false);
  });

  it("reports the backend's HTTP status under a key the Sentry boundary keeps", async () => {
    // A shell with the telemetry opt-out set would skip the capture entirely.
    vi.stubEnv("DO_NOT_TRACK", "");
    fetchMock.mockResolvedValueOnce(new Response("", { status: 503 }));
    await mount().request("/api/mcp/models");

    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
    const [captured, options] = captureExceptionMock.mock.calls[0]! as [
      Error,
      { extra?: Record<string, unknown>; tags?: Record<string, string> },
    ];

    // The strict boundary rebuilds every event from an allowlist; a status
    // under any other key reaches Sentry as nothing.
    const sent = rebuildSentryEvent(
      {
        exception: {
          values: [{ type: captured.name, value: captured.message }],
        },
        extra: options.extra,
        tags: options.tags,
      },
      INSPECTOR_SENTRY_CATALOG,
    ) as { extra: Record<string, unknown> };
    expect(sent.extra.httpStatus).toBe(503);
  });

  it("serves the last-good catalog when the backend fails after the memo goes stale", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(okCatalog([{ id: "anthropic/claude" }]));
    const app = mount();

    const primed = await app.request("/api/mcp/models");
    expect(await primed.json()).toEqual({
      ok: true,
      data: [{ id: "anthropic/claude" }],
    });

    // Age the memo past the 60s TTL so the next request re-fetches upstream.
    vi.advanceTimersByTime(61_000);
    fetchMock.mockResolvedValueOnce(
      new Response("upstream boom", { status: 503 }),
    );

    const stale = await app.request("/api/mcp/models");
    expect(stale.status).toBe(200);
    expect(await stale.json()).toEqual({
      ok: true,
      data: [{ id: "anthropic/claude" }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("coalesces concurrent cache misses into a single upstream fetch", async () => {
    // Gate the fetch so all three requests are in flight before it resolves.
    let resolveFetch!: (r: Response) => void;
    const gate = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    fetchMock.mockReturnValueOnce(gate);
    const app = mount();

    const inflight = [
      app.request("/api/mcp/models"),
      app.request("/api/mcp/models"),
      app.request("/api/mcp/models"),
    ];
    // Let every handler reach `await inflightRefresh` before the fetch resolves.
    await new Promise((r) => setTimeout(r, 0));
    resolveFetch(okCatalog([{ id: "openai/gpt-4o" }]));

    const results = await Promise.all(inflight);
    for (const res of results) {
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true,
        data: [{ id: "openai/gpt-4o" }],
      });
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not overwrite last-good with an empty catalog", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(okCatalog([{ id: "anthropic/claude" }]));
    const app = mount();
    await app.request("/api/mcp/models"); // prime the cache

    // Memo goes stale, then the backend returns an (invalid) empty catalog.
    vi.advanceTimersByTime(61_000);
    fetchMock.mockResolvedValueOnce(okCatalog([]));

    const res = await app.request("/api/mcp/models");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      data: [{ id: "anthropic/claude" }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns 502 on an empty catalog when there is no cached catalog", async () => {
    fetchMock.mockResolvedValueOnce(okCatalog([]));
    const res = await mount().request("/api/mcp/models");
    expect(res.status).toBe(502);
    expect((await res.json()).ok).toBe(false);
    // An empty payload must not be ingested into the billing classifier.
    expect(ingestMock).not.toHaveBeenCalled();
  });

  it("settles and serves last-good when the upstream fetch rejects (e.g. timeout)", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(okCatalog([{ id: "openai/gpt-4o" }]));
    const app = mount();
    await app.request("/api/mcp/models"); // prime the cache

    // Memo goes stale, then the upstream stalls out — the bounded fetch rejects
    // (AbortSignal.timeout surfaces as a rejection), which must not wedge the
    // shared in-flight promise: the request settles and serves last-good.
    vi.advanceTimersByTime(61_000);
    fetchMock.mockRejectedValueOnce(
      new DOMException("The operation timed out.", "TimeoutError"),
    );

    const res = await app.request("/api/mcp/models");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      data: [{ id: "openai/gpt-4o" }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
