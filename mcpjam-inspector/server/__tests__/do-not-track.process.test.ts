/**
 * DO_NOT_TRACK and MCPJAM_FEATURE_FLAGS_FILE, proven on the real server.
 *
 * Each case boots `server/index.ts` in a child process under a deny-mode
 * network guard (`test/support/deny-network.mjs`) that records and refuses
 * every DNS lookup and socket connect to a non-loopback destination, then
 * uses it the way a browser would and shuts it down with SIGTERM.
 *
 * Opted out, nothing reaches PostHog, Axiom or Sentry at boot, where hosted
 * mode reports its missing service credential through the logger; not in use,
 * where the browser asks for its flags and posts to the `/tlm` relay; and not
 * at shutdown, which flushes analytics — and the flags served come from the
 * flag file. A broken flag file is reported on stderr at boot, in production
 * and without verbose logging. The control boots the same server without the
 * opt-out and shows
 * the guard sees PostHog, Axiom and Sentry attempts, so silence above is a result
 * rather than a guard that sees nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  removeScratch,
  startGuardedServer,
  type GuardedServer,
  type NetworkAttempt,
} from "../test/support/guarded-server.js";

/** An anonymous posthog-js id (UUID v7), the identity `/api/web/flags` serves without a bearer. */
const VISITOR = "01926f5a-1c2b-7d3e-8f4a-5b6c7d8e9f01";

const FLAG_FILE = JSON.stringify({
  "evaluate-enabled": true,
  "guest-credit-wall-copy": "treatment",
  "registry-enabled": false,
  "not-a-client-flag": true,
});

const isTelemetryVendor = ({ target }: NetworkAttempt) =>
  /(^|\.)(posthog\.com|sentry\.io|axiom\.co)$/i.test(target);

const AXIOM_FIXTURE = { AXIOM_TOKEN: "fixture-only", AXIOM_CLEAN_DATASET: "test" };

/** Use the server the way a browser does, touching every telemetry path. */
async function exercise(server: GuardedServer) {
  const get = (path: string, init?: RequestInit) =>
    fetch(`${server.baseUrl}${path}`, init);
  const root = await get("/");
  const document = await root.text();
  const direct = await get("/index.html");
  const index = await direct.text();
  const flags = await (
    await get(`/api/web/flags?distinct_id=${VISITOR}&platform=web`)
  ).json();
  const relay = await Promise.all([
    get("/tlm/static/array.js"),
    get("/relay/static/array.js"),
    get("/tlm/e/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "$pageview", properties: {} }),
    }),
  ]);
  return {
    document,
    index,
    caching: [root, direct].map((res) => res.headers.get("cache-control")),
    flags,
    relay: await Promise.all(
      relay.map(async (response) => ({
        status: response.status,
        body: await response.text(),
      })),
    ),
  };
}

describe("a hosted server under DO_NOT_TRACK", () => {
  let optedOut: GuardedServer;
  let control: GuardedServer;
  let brokenFlags: GuardedServer;
  let brokenFlagsBootOutput: string;
  let brokenFlagsServed: unknown;
  let optedOutUse: Awaited<ReturnType<typeof exercise>>;
  let optedOutBoot: NetworkAttempt[];
  let optedOutExit: number | null;
  let controlAttempts: NetworkAttempt[];

  beforeAll(async () => {
    const started = await Promise.allSettled([
      startGuardedServer({
        env: {
          ...AXIOM_FIXTURE,
          DO_NOT_TRACK: "1",
          MCPJAM_FEATURE_FLAGS_FILE: "flags.json",
        },
        files: { "flags.json": FLAG_FILE },
      }),
      startGuardedServer({ env: AXIOM_FIXTURE }),
      startGuardedServer({
        env: {
          DO_NOT_TRACK: "1",
          MCPJAM_FEATURE_FLAGS_FILE: "flags.json",
        },
        files: { "flags.json": "{ not json" },
      }),
    ]);
    // Keep every server that booted, so afterAll stops it even when another
    // failed to start; then report the failure.
    [optedOut, control, brokenFlags] = started.map((result) =>
      result.status === "fulfilled" ? result.value : undefined,
    ) as GuardedServer[];
    const failure = started.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    brokenFlagsBootOutput = brokenFlags.output();
    brokenFlagsServed = await (
      await fetch(
        `${brokenFlags.baseUrl}/api/web/flags?distinct_id=${VISITOR}&platform=web`,
      )
    ).json();
    await brokenFlags.stop();
    optedOutBoot = optedOut.attempts();
    optedOutUse = await exercise(optedOut);
    await exercise(control);
    optedOutExit = await optedOut.stop();
    await control.stop();
    controlAttempts = control.attempts();
  }, 180_000);

  afterAll(async () => {
    for (const server of [optedOut, control, brokenFlags]) {
      if (!server) continue;
      await server.stop();
      removeScratch(server);
    }
  });

  it("blocks all three vendors at boot, in use, and at shutdown", () => {
    expect(optedOutBoot.filter(isTelemetryVendor)).toEqual([]);
    expect(optedOutExit, optedOut.output()).toBe(0);
    expect(optedOut.attempts().filter(isTelemetryVendor)).toEqual([]);
  });

  it("refuses everything sent to the relay, on both mounts", () => {
    for (const response of optedOutUse.relay) {
      expect(response.status).toBe(403);
      expect(JSON.parse(response.body)).toEqual({ error: "telemetry_disabled" });
    }
  });

  it("tells the browser through the runtime config it serves", () => {
    const runtimeConfig = /window\.__MCP_RUNTIME_CONFIG__=(\{.*?\});/.exec(
      optedOutUse.document,
    );
    expect(runtimeConfig, optedOutUse.document).not.toBeNull();
    expect(JSON.parse(runtimeConfig?.[1] ?? "null")).toMatchObject({
      doNotTrack: true,
    });
  });

  it("injects the same opt-out on a direct index request", () => {
    expect(optedOutUse.index).toContain('"doNotTrack":true');
    expect(optedOutUse.caching).toEqual(["no-store", "no-store"]);
  });

  it("keeps both documents, flag lookups, relay and shutdown quiet with only the MCPJam opt-out", async () => {
    const server = await startGuardedServer({
      env: {
        MCPJAM_TELEMETRY_DISABLED: "1",
        ...AXIOM_FIXTURE,
      },
    });
    try {
      const result = await exercise(server);
      expect(result.document).toContain('"doNotTrack":true');
      expect(result.index).toContain('"doNotTrack":true');
      expect(result.caching).toEqual(["no-store", "no-store"]);
      expect(result.flags).toEqual({ flags: {} });
      expect(result.relay.map((r) => r.status)).toEqual([403, 403, 403]);
      expect(await server.stop()).toBe(0);
      expect(server.attempts().filter(isTelemetryVendor)).toEqual([]);
    } finally {
      await server.stop();
      removeScratch(server);
    }
  }, 120_000);

  it("serves only allowlisted flag-file answers", () => {
    expect(optedOutUse.flags).toEqual({
      flags: {
        "guest-credit-wall-copy": "treatment",
        "registry-enabled": false,
      },
    });
  });

  it("prints a broken flag file's problem at boot, without verbose logging", () => {
    expect(brokenFlagsBootOutput).toContain(
      "[flags] MCPJAM_FEATURE_FLAGS_FILE is not valid JSON, so every feature flag is off. Fix the file and restart.",
    );
  });

  it("serves every flag off from a broken flag file", () => {
    expect(brokenFlagsServed).toEqual({ flags: {} });
  });

  it("the enabled control attempts to reach PostHog, Sentry and Axiom", () => {
    const vendors = controlAttempts.filter(isTelemetryVendor).map((a) => a.target);
    expect(vendors.some((host) => /(^|\.)posthog\.com$/i.test(host)), control.output()).toBe(true);
    expect(vendors.some((host) => /(^|\.)sentry\.io$/i.test(host)), control.output()).toBe(true);
    expect(vendors.some((host) => /(^|\.)axiom\.co$/i.test(host))).toBe(true);
  });
});
