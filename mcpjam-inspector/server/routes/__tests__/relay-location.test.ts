import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { gunzipSync } from "node:zlib";
import { checkProperty } from "@mcpjam/testing/property";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import {
  encodeCaptureContext,
  FULL_TELEMETRY_POLICY,
  TELEMETRY_CONTEXT_PROPERTY,
  type TelemetryPolicy,
} from "../../../shared/telemetry-privacy";
import { setTelemetryPolicyQueryForTests } from "../../services/telemetry-privacy-policy";
import { POSTHOG_PROJECT_KEY } from "../../utils/analytics";
import relayRoutes, { relayBodyLimit } from "../relay";
import { disableEventGeoip } from "../relay-privacy";

enableMockTelemetry();

afterEach(() => {
  setTelemetryPolicyQueryForTests(null);
  vi.unstubAllGlobals();
});

const marker = "SYNTHETIC_LOCATION";
const full = FULL_TELEMETRY_POLICY;
const masked: TelemetryPolicy = { ...full, recording: "masked" };
const idOnly: TelemetryPolicy = { ...full, identity: "id_only" };

function event(policy: TelemetryPolicy, field: string, set: string) {
  const person = {
    [field]: marker,
    deployment: "hosted",
    groups: [{ [field]: marker, tier: "free" }],
  };
  return {
    event: "$identify",
    [set]: person,
    properties: {
      token: POSTHOG_PROJECT_KEY,
      distinct_id: "fixture",
      [set]: person,
      [field]: marker,
      $geoip_disable: false,
      $ip_version: "unchanged",
      [TELEMETRY_CONTEXT_PROPERTY]: encodeCaptureContext({
        projectIds: ["project_fixture"],
        organizationIds: [],
        policy,
      }),
    },
  };
}

it("withholds explicit and derived location across a restricted request without dropping eligible metadata", async () => {
  const app = new Hono();
  app.use("/tlm/*", relayBodyLimit());
  app.route("/tlm", relayRoutes);
  const upstream = vi.fn<typeof globalThis.fetch>(
    async () => new Response('{"status":1}'),
  );
  vi.stubGlobal("fetch", upstream);
  const report = await checkProperty(
    async (draw) => {
      const mode = draw.pick([
        "live",
        "server",
        "queued",
        "masked",
        "id_only",
        "mixed",
        "reverse",
        "full",
      ]);
      const privateNetwork = { ...full, suppressClientLocation: true as const };
      setTelemetryPolicyQueryForTests(async () =>
        mode === "server" ? privateNetwork : full,
      );
      const field = draw.pick([
        "$ip",
        "$initial_ip",
        "$geoip_city_name",
        "$initial_geoip_latitude",
      ]);
      const set = draw.pick(["$set", "$set_once"]);
      const method = draw.pick(["POST", "GET"]);
      const policies =
        mode === "mixed"
          ? [full, masked]
          : mode === "reverse"
            ? [masked, full]
            : [
                mode === "masked"
                  ? masked
                  : mode === "id_only"
                    ? idOnly
                    : mode === "queued"
                      ? privateNetwork
                      : full,
              ];
      const batch = policies.map((policy) => event(policy, field, set));
      upstream.mockClear();
      const urlIn = new URL(
        "https://app.example/tlm/e/?ip=1&ver=1&%24ip=SYNTHETIC_LOCATION&%24ip=second&%24Initial_GeoIP_City_Name=derived",
      );
      const encoded = JSON.stringify({
        api_key: POSTHOG_PROJECT_KEY,
        [field]: marker,
        batch,
      });
      if (method === "GET") urlIn.searchParams.set("data", encoded);
      const response = await app.request(urlIn.href, {
        method,
        headers: {
          "content-type": "application/json",
          Authorization: "Bearer fixture",
          "x-mcpjam-telemetry-policy": mode === "live" ? "full-no-location" : "full",
          "x-forwarded-for": "203.0.113.1",
          "cf-connecting-ipv6": marker,
          "cf-ipcountry": marker,
          "x-original-forwarded-for": marker,
          "x-request-id": "diagnostic",
          "user-agent": "test-agent",
        },
        body: method === "POST" ? encoded : undefined,
      });
      expect(response.status).toBe(200);
      expect(upstream).toHaveBeenCalledTimes(1);
      const [url, options] = upstream.mock.calls[0];
      const search = new URL(String(url)).searchParams;
      const payload =
        options?.body instanceof Uint8Array
          ? gunzipSync(options.body).toString()
          : (search.get("data") ?? "");
      expect(options?.method).toBe(method);
      const sent = JSON.parse(payload);
      expect(sent.batch).toHaveLength(batch.length);
      expect(sent.api_key).toBe(POSTHOG_PROJECT_KEY);
      expect(search.get("ver")).toBe("1");
      const restricted = mode !== "full";
      if (restricted) {
        expect(search.has("ip")).toBe(false);
        expect(search.has("$ip")).toBe(false);
        expect(search.has("$Initial_GeoIP_City_Name")).toBe(false);
        const headers = new Headers(options?.headers);
        expect(headers.get("user-agent")).toBe("test-agent");
        expect(headers.get("x-request-id")).toBe("diagnostic");
        expect([...headers.values()]).not.toContain(marker);
        expect(headers.has("x-forwarded-for")).toBe(false);
        expect(headers.has("x-real-ip")).toBe(false);
        expect(payload).not.toContain(marker);
      } else {
        expect(sent[field]).toBe(marker);
      }
      for (const row of sent.batch) {
        const retained = restricted ? {} : { [field]: marker };
        const person = {
          ...retained,
          deployment: "hosted",
          groups: [{ ...retained, tier: "free" }],
        };
        expect(row[set]).toEqual(person);
        expect(row.properties[set]).toEqual(person);
        expect(row.properties.$ip_version).toBe("unchanged");
        expect(row.properties.$geoip_disable).toBe(restricted);
        expect(row.properties[field]).toBe(restricted ? undefined : marker);
      }
      draw.saw(mode);
      draw.saw(method);
    },
    { everyCase: true, maxCases: 128, maxMs: 1000 },
  );
  expect(report.saw).toEqual({
    masked: 16,
    id_only: 16,
    mixed: 16,
    reverse: 16,
    full: 16,
    server: 16,
    live: 16,
    queued: 16,
    POST: 64,
    GET: 64,
  });
});

it.each([{ batch: [] }, { batch: [null, 0, "not an event"] }])(
  "rejects a token-bearing envelope with no policy-bearing events",
  async ({ batch }) => {
    const app = new Hono();
    app.route("/tlm", relayRoutes);
    const upstream = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", upstream);
    const response = await app.request("/tlm/e/?ip=1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: POSTHOG_PROJECT_KEY,
        $ip: marker,
        batch,
      }),
    });
    expect(response.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  },
);

it.each([undefined, "full-no-location", "full", "strict"])(
  "withholds client location from SDK reads without a verified event policy (%s)",
  async (policy) => {
    const app = new Hono();
    app.route("/tlm", relayRoutes);
    const upstream = vi.fn<typeof globalThis.fetch>(
      async () => new Response("ok"),
    );
    vi.stubGlobal("fetch", upstream);
    for (const path of [
      `array/${POSTHOG_PROJECT_KEY}/config`,
      "static/array.js",
      "api/surveys/",
    ]) {
      const url = new URL(`https://app.example/tlm/${path}`);
      url.searchParams.set("token", POSTHOG_PROJECT_KEY);
      url.searchParams.set("ver", "3");
      url.searchParams.append("ip", "1");
      url.searchParams.append("ip", marker);
      url.searchParams.append("$IP", marker);
      url.searchParams.append("$initial_geoip_latitude", marker);
      const headers = new Headers({
        "user-agent": "test-agent",
        "x-request-id": "diagnostic",
        "cf-ipcountry": marker,
        "x-original-forwarded-for": marker,
      });
      if (policy) headers.set("x-mcpjam-telemetry-policy", policy);
      upstream.mockClear();
      expect((await app.request(url.href, { headers })).status).toBe(200);
      expect(upstream).toHaveBeenCalledOnce();
      const [sent, options] = upstream.mock.calls[0];
      const params = new URL(String(sent)).searchParams;
      expect(params.has("ip")).toBe(false);
      expect(params.toString()).not.toContain(marker);
      expect(params.get("token")).toBe(POSTHOG_PROJECT_KEY);
      expect(params.get("ver")).toBe("3");
      expect(Object.fromEntries(new Headers(options?.headers))).toEqual({
        "user-agent": "test-agent",
        "x-request-id": "diagnostic",
      });
    }
  },
);

it("strips metadata next to a replay without rewriting the recording", () => {
  const recording = Object.freeze([
    Object.freeze({
      type: 5,
      data: { tag: "ui", payload: { $ip: "opaque-control" } },
    }),
  ]);
  const row = {
    event: "$snapshot",
    properties: {
      $snapshot_data: recording,
      $set: { $ip: marker, deployment: "hosted" },
    },
  };
  disableEventGeoip(row);
  expect(row.properties.$snapshot_data).toBe(recording);
  expect(row.properties.$snapshot_data[0].data.payload.$ip).toBe(
    "opaque-control",
  );
  expect(row.properties.$set).toEqual({ deployment: "hosted" });
});
