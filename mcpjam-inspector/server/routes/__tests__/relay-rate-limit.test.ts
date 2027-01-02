import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const { relayEvent } = vi.hoisted(() => ({ relayEvent: vi.fn() }));

vi.mock("../../utils/request-logger.js", () => ({
  getSystemLogger: () => ({ event: relayEvent }),
}));

// The relay rate limiter only runs in hosted mode; HOSTED_MODE is a
// module-load-time const, so it has to be mocked before importing the route.
// Kept in its own file so the main relay tests run with the real (local)
// config.
vi.mock("../../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config.js")>();
  return { ...actual, HOSTED_MODE: true };
});

import { randomUUID } from "node:crypto";
import { LAUNCH_ID } from "../../../shared/launch-engagement.js";
import { POSTHOG_PROJECT_KEY } from "../../utils/analytics.js";
import {
  RELAY_BODY_READ_TIMEOUT_MS,
  RELAY_INGEST_LIMIT_PER_MIN,
  RELAY_MAX_CLIENT_BUFFERED_BYTES,
  RELAY_MOUNT_PREFIXES,
  RELAY_POOLED_INGEST_LIMIT_PER_MIN,
  RELAY_UNATTESTED_INGEST_LIMIT_PER_MIN,
} from "../relay.js";

enableMockTelemetry();

const ORIGINAL_FETCH = global.fetch;
const EDGE_SECRET = "edge-secret-for-tests";
const INGEST_LIMIT = RELAY_INGEST_LIMIT_PER_MIN;
// Edge secret configured: only requests from outside the edge are unattested.
const UNATTESTED_INGEST_LIMIT = RELAY_UNATTESTED_INGEST_LIMIT_PER_MIN;
// No edge secret: every request is unattested, and the pool keeps its size.
const POOLED_INGEST_LIMIT = 4 * RELAY_INGEST_LIMIT_PER_MIN;
const OVERALL_LIMIT = 600;

// A capture body for this deployment's project, so each request is one the
// relay forwards and only the limiter decides.
const CAPTURE_BODY = JSON.stringify({
  api_key: POSTHOG_PROJECT_KEY,
  batch: [
    {
      event: "$pageview",
      properties: { token: POSTHOG_PROJECT_KEY, distinct_id: "device-1" },
    },
  ],
});

// A fresh module per test, so each starts with empty rate-limit windows.
async function createTestApp() {
  vi.resetModules();
  const { default: relayRoutes, relayBodyLimit } = await import("../relay.js");
  const app = new Hono();
  for (const prefix of RELAY_MOUNT_PREFIXES) {
    app.use(`${prefix}/*`, relayBodyLimit());
    app.route(prefix, relayRoutes);
  }
  return app;
}

function capture(
  app: Hono,
  headers: Record<string, string>,
  origin = "http://localhost:6274",
) {
  return app.request(`${origin}/relay/i/v0/e/`, {
    method: "POST",
    body: CAPTURE_BODY,
    headers,
  });
}

function launchEvent(app: Hono, headers: Record<string, string>) {
  return app.request("http://localhost:6274/tlm/launch-engagement", {
    method: "POST",
    body: JSON.stringify({
      event_id: randomUUID(),
      launch_id: LAUNCH_ID,
      action: "shown",
      feature: "swarms",
      presentation: "card",
      prior_status: "unseen",
      audience: "guest",
    }),
    headers: { "content-type": "application/json", ...headers },
  });
}

function attested(ip: string, extra: Record<string, string> = {}) {
  return {
    "cf-connecting-ip": ip,
    "x-mcpjam-edge-secret": EDGE_SECRET,
    ...extra,
  };
}

describe("posthog relay rate limit (hosted mode)", () => {
  beforeEach(() => {
    relayEvent.mockClear();
    vi.stubEnv("MCPJAM_EDGE_SECRET", EDGE_SECRET);
    global.fetch = vi.fn().mockResolvedValue(new Response("ok"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    global.fetch = ORIGINAL_FETCH;
  });

  it("caps ingestion per attested client IP — rotating forwarding headers cannot reset the bucket", async () => {
    const app = await createTestApp();

    let lastRes: Response | undefined;
    for (let i = 0; i <= INGEST_LIMIT; i++) {
      lastRes = await capture(
        app,
        attested("203.0.113.7", {
          "X-Real-IP": `10.1.${Math.floor(i / 250)}.${i % 250}`,
          "X-Forwarded-For": `10.0.${Math.floor(i / 250)}.${i % 250}`,
        }),
      );
    }

    expect(lastRes?.status).toBe(429);
    expect(lastRes?.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(await lastRes!.json()).toEqual({ error: "rate_limited" });
    expect(vi.mocked(fetch).mock.calls.length).toBe(INGEST_LIMIT);

    // A different attested IP is a different bucket and still passes.
    const other = await capture(app, attested("203.0.113.8"));
    expect(other.status).toBe(200);
  });

  it("puts ingestion without an attested IP in one shared bucket, on every hostname", async () => {
    const app = await createTestApp();
    const origins = [
      "https://score.mcpjam.com",
      "https://caniuse.dev",
      "https://www.caniuse.dev",
      "https://inspector-production.up.railway.app",
    ];

    // Each request claims a different address, through headers a client can
    // write itself or with an edge secret that does not match.
    const unattested = (i: number): Record<string, string> => {
      const ip = `198.51.${Math.floor(i / 250)}.${i % 250}`;
      switch (i % 4) {
        case 0:
          return { "cf-connecting-ip": ip };
        case 1:
          return { "cf-connecting-ip": ip, "x-mcpjam-edge-secret": "forged" };
        case 2:
          return { "X-Real-IP": ip };
        default:
          return { "X-Forwarded-For": ip };
      }
    };

    for (let i = 0; i < UNATTESTED_INGEST_LIMIT; i++) {
      const origin = origins[i % origins.length];
      expect((await capture(app, unattested(i), origin)).status).toBe(200);
    }
    for (const origin of origins) {
      const refused = await capture(
        app,
        unattested(UNATTESTED_INGEST_LIMIT),
        origin,
      );
      expect(refused.status).toBe(429);
      expect(refused.headers.get("retry-after")).toMatch(/^\d+$/);
      expect(await refused.json()).toEqual({ error: "rate_limited" });
    }
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(UNATTESTED_INGEST_LIMIT);

    // An attested caller keeps its own bucket.
    const ok = await capture(app, attested("203.0.113.9"));
    expect(ok.status).toBe(200);
  });

  it("keeps each attested client's full budget while the shared bucket is spent", async () => {
    const app = await createTestApp();
    for (let i = 0; i < UNATTESTED_INGEST_LIMIT; i++) {
      expect((await capture(app, {})).status).toBe(200);
    }
    expect((await capture(app, {})).status).toBe(429);

    for (let i = 0; i < INGEST_LIMIT; i++) {
      expect((await capture(app, attested("203.0.113.10"))).status).toBe(200);
    }
    expect((await capture(app, attested("203.0.113.10"))).status).toBe(429);
  });

  it.each([undefined, "x-real-ip"])(
    "pools forged ingress headers without an edge secret (trusted header: %s)",
    async (trustedHeader) => {
      vi.stubEnv("MCPJAM_EDGE_SECRET", "");
      vi.stubEnv("MCPJAM_EDGE_SECRET_PREVIOUS", "");
      vi.stubEnv("MCPJAM_TRUSTED_CLIENT_IP_HEADER", trustedHeader);
      const app = await createTestApp();

      for (let i = 0; i < POOLED_INGEST_LIMIT; i++) {
        const claimedIp = `198.51.${Math.floor(i / 250)}.${i % 250}`;
        expect(
          (
            await capture(app, {
              "cf-connecting-ip": claimedIp,
              "x-real-ip": claimedIp,
            })
          ).status,
        ).toBe(200);
      }
      const refused = await capture(app, {
        "cf-connecting-ip": "203.0.113.254",
        "x-real-ip": "203.0.113.254",
      });
      expect(refused.status).toBe(429);
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(POOLED_INGEST_LIMIT);
    },
  );

  it("sizes the shared bucket by whether an edge secret is configured", () => {
    expect(RELAY_UNATTESTED_INGEST_LIMIT_PER_MIN).toBe(INGEST_LIMIT);
    expect(RELAY_POOLED_INGEST_LIMIT_PER_MIN).toBe(POOLED_INGEST_LIMIT);
  });

  it("charges launch events to the attested client's ingest window", async () => {
    const app = await createTestApp();
    const headers = attested("203.0.113.40");

    for (let i = 0; i < INGEST_LIMIT; i++) {
      expect((await launchEvent(app, headers)).status).toBe(204);
    }
    expect((await capture(app, headers)).status).toBe(429);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();

    // The other order: captures spend the window a launch event then meets.
    const other = attested("203.0.113.41");
    for (let i = 0; i < INGEST_LIMIT; i++) {
      expect((await capture(app, other)).status).toBe(200);
    }
    const refused = await launchEvent(app, other);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(await refused.json()).toEqual({ error: "rate_limited" });
  });

  it("charges unattested launch events to the shared bucket", async () => {
    const app = await createTestApp();

    for (let i = 0; i < UNATTESTED_INGEST_LIMIT; i++) {
      const claimed = { "cf-connecting-ip": `198.51.100.${i % 250}` };
      expect((await launchEvent(app, claimed)).status).toBe(204);
    }
    expect((await launchEvent(app, {})).status).toBe(429);
    expect((await capture(app, {})).status).toBe(429);
  });

  it("groups attested IPv6 clients by /64", async () => {
    const app = await createTestApp();

    for (let i = 0; i < INGEST_LIMIT; i++) {
      const ip = `2001:db8:1:2:${(i + 1).toString(16)}::${i % 7}`;
      expect((await capture(app, attested(ip))).status).toBe(200);
    }
    const refused = await capture(app, attested("2001:db8:1:2:ffff::1"));
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toMatch(/^\d+$/);

    // The neighbouring /64 is a different client.
    expect((await capture(app, attested("2001:db8:1:3::1"))).status).toBe(200);
  });

  it("keys an IPv4-mapped IPv6 client by its IPv4 address", async () => {
    const app = await createTestApp();
    const v4 = "203.0.113.50";
    const mapped = `::ffff:${v4}`;

    for (let i = 0; i < INGEST_LIMIT; i++) {
      const ip = i % 2 === 0 ? v4 : mapped;
      expect((await capture(app, attested(ip))).status).toBe(200);
    }
    expect((await capture(app, attested(v4))).status).toBe(429);
    expect((await capture(app, attested(mapped))).status).toBe(429);
    expect((await capture(app, attested("203.0.113.51"))).status).toBe(200);
  });

  it("flushes and resets intervals containing only rate-limit rejections", async () => {
    const app = await createTestApp();
    const { flushRelayStats } = await import("../relay.js");
    const headers = attested("203.0.113.31");

    for (let i = 0; i < INGEST_LIMIT; i++) {
      expect((await capture(app, headers)).status).toBe(200);
    }
    flushRelayStats();
    relayEvent.mockClear();

    for (let i = 0; i < 3; i++) {
      expect((await capture(app, headers)).status).toBe(429);
    }
    flushRelayStats();

    expect(relayEvent).toHaveBeenCalledOnce();
    expect(relayEvent).toHaveBeenCalledWith(
      "relay.stats",
      expect.objectContaining({ requests: 0, rateLimitRejects: 3 }),
    );
    relayEvent.mockClear();
    flushRelayStats();
    expect(relayEvent).not.toHaveBeenCalled();
  });

  it("keeps the coarser overall budget on non-ingest paths", async () => {
    const app = await createTestApp();
    const asset = () =>
      app.request("http://localhost:6274/relay/static/recorder.js", {
        headers: attested("203.0.113.30"),
      });

    for (let i = 0; i < OVERALL_LIMIT; i++) {
      expect((await asset()).status).toBe(200);
    }
    const refused = await asset();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(await refused.json()).toEqual({ error: "rate_limited" });
  });

  it("caps the bytes one client has buffered at once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const app = await createTestApp();
    const MIB = new Uint8Array(1024 * 1024);
    const perRequest = 17;
    expect(2 * perRequest * 1024 * 1024).toBeGreaterThan(
      RELAY_MAX_CLIENT_BUFFERED_BYTES,
    );
    // A replay body that sends 17 MiB and then never finishes arriving.
    const partial = (ip: string) =>
      app.request(
        new Request("http://localhost:6274/relay/s/", {
          method: "POST",
          headers: attested(ip),
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              for (let i = 0; i < perRequest; i++) controller.enqueue(MIB);
            },
          }),
          duplex: "half",
        } as RequestInit),
      );

    const held = [partial("203.0.113.20")];
    await new Promise((resolve) => setImmediate(resolve));
    const refused = await partial("203.0.113.20");
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: "relay_busy" });

    // Another client has its own share.
    let otherSettled = false;
    held.push(
      Promise.resolve(partial("203.0.113.21")).finally(() => {
        otherSettled = true;
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(otherSettled).toBe(false);
    expect((await capture(app, attested("203.0.113.21"))).status).toBe(200);

    await vi.advanceTimersByTimeAsync(RELAY_BODY_READ_TIMEOUT_MS);
    for (const response of await Promise.all(held)) {
      expect(response.status).toBe(408);
    }
    // Released once the reads end.
    expect((await capture(app, attested("203.0.113.20"))).status).toBe(200);
  });
});
