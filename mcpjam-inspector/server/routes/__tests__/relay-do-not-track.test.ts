import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gunzipSync } from "node:zlib";
import { checkProperty } from "@mcpjam/testing/property";
import { Hono } from "hono";
vi.mock("../../utils/request-logger.js", () => ({
  getSystemLogger: () => ({ event: vi.fn() }),
}));
import relayRoutes, { RELAY_MOUNT_PREFIXES, relayBodyLimit } from "../relay";

const token = "phc_dTOPniyUNU2kD8Jx8yHMXSqiZHM8I91uWopTMX6EBE9";

function connectOutcome() {
  return JSON.stringify({
    api_key: token,
    batch: [
      {
        event: "server_connect_outcome",
        properties: {
          token,
          distinct_id: "PRIVATE_ACTOR",
          $session_id: "PRIVATE_SESSION",
          server_name: "PRIVATE_SERVER",
          error_message: "PRIVATE_ERROR",
          outcome: "failure",
          flow: "reconnect",
          error_slug: "inspector/http_error",
          inspector_http_status: 429,
          failure_step: "setup",
          failure_origin: "unknown",
        },
      },
    ],
  });
}

function relayApp() {
  const app = new Hono();
  for (const prefix of RELAY_MOUNT_PREFIXES) {
    app.use(`${prefix}/*`, relayBodyLimit());
    app.route(prefix, relayRoutes);
  }
  return app;
}

beforeEach(() => {
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", undefined);
  vi.stubEnv("DO_NOT_TRACK", undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the relay under DO_NOT_TRACK", () => {
  it("honors the browser's most restrictive header on both mounts without disabling the next request", async () => {
    vi.stubEnv("DO_NOT_TRACK", "0");
    const upstream = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", upstream);
    const app = relayApp();
    const report = await checkProperty(
      async (draw) => {
        const prefix = draw.pick([...RELAY_MOUNT_PREFIXES]);
        const header = draw.pick(["DNT", "Sec-GPC"]);
        const value = draw.pick(["1", "0, TRUE", "yes, 0", "0"]);
        const suppressed = value !== "0";
        const send = (signal: string) =>
          app.request(`${prefix}/e/`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              DNT: "0",
              "Sec-GPC": "0",
              [header]: signal,
            },
            body: connectOutcome(),
          });
        upstream.mockClear();
        const response = await send(value);
        expect(response.status).toBe(suppressed ? 403 : 200);
        expect(upstream).toHaveBeenCalledTimes(suppressed ? 0 : 1);
        if (suppressed)
          expect(await response.json()).toEqual({
            error: "telemetry_disabled",
          });
        expect((await send("0")).status).toBe(200);
        expect(upstream).toHaveBeenCalledTimes(suppressed ? 1 : 2);
        draw.saw(suppressed ? "suppressed" : "enabled");
      },
      { everyCase: true, maxCases: 16, maxMs: 1000 },
    );
    expect(report.saw).toEqual({ suppressed: 12, enabled: 4 });
  });

  it.each([
    ["DO_NOT_TRACK", "1"],
    ["DO_NOT_TRACK", "true"],
    ["MCPJAM_TELEMETRY_DISABLED", "1"],
    ["MCPJAM_TELEMETRY_DISABLED", "true"],
  ])(
    "forwards nothing on either mount when %s=%s",
    async (name, value) => {
      vi.stubEnv(name, value);
      const upstream = vi.fn(async () => new Response("ok"));
      vi.stubGlobal("fetch", upstream);
      const app = relayApp();

      for (const prefix of RELAY_MOUNT_PREFIXES) {
        for (const request of [
          new Request(`http://localhost${prefix}/static/array.js`),
          new Request(`http://localhost${prefix}/array/${token}/config`),
          new Request(`http://localhost${prefix}/e/`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: connectOutcome(),
          }),
          new Request(`http://localhost${prefix}/launch-engagement`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          }),
        ]) {
          const response = await app.request(request);
          expect(response.status, request.url).toBe(403);
          await expect(response.json()).resolves.toEqual({
            error: "telemetry_disabled",
          });
        }
      }
      expect(upstream).not.toHaveBeenCalled();
    },
  );

  it("still forwards when DO_NOT_TRACK holds any other value", async () => {
    vi.stubEnv("DO_NOT_TRACK", "0");
    const upstream = vi.fn(async () => new Response("console.log(1)"));
    vi.stubGlobal("fetch", upstream);

    const response = await relayApp().request(
      "http://localhost/tlm/static/array.js",
    );

    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);

    const event = await relayApp().request("http://localhost/tlm/e/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: connectOutcome(),
    });
    expect(event.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(2);
    const [url, init] = vi.mocked(fetch).mock.calls[1];
    if (!(init?.body instanceof Uint8Array)) {
      throw new Error("Expected a compressed capture batch");
    }
    const body = gunzipSync(init.body).toString("utf8");
    expect(body + url).not.toContain("PRIVATE_");
    expect(JSON.parse(body)).toEqual({
      api_key: token,
      batch: [
        {
          event: "server_connect_outcome",
          uuid: expect.any(String),
          timestamp: expect.any(String),
          properties: {
            token,
            app_version: expect.any(String),
            distinct_id: "strict",
            $process_person_profile: false,
            $geoip_disable: true,
            outcome: "failure",
            flow: "reconnect",
            error_slug: "inspector/http_error",
            inspector_http_status: 429,
            failure_step: "setup",
            failure_origin: "unknown",
          },
        },
      ],
    });
  });
});
