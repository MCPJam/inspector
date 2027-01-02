import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { gunzipSync } from "node:zlib";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { POSTHOG_PROJECT_KEY as token } from "../../../shared/posthog-project";
import relayRoutes, { relayBodyLimit } from "../relay";

enableMockTelemetry();

vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  HOSTED_MODE: true,
}));

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["caniuse.dev", "caniuse.dev", true],
  ["www.caniuse.dev", "www.caniuse.dev", true],
  ["caniuse.dev", "app.mcpjam.com", false],
  ["score.mcpjam.com", "score.mcpjam.com", false],
  ["caniuse.dev.example.org", "caniuse.dev.example.org", false],
] as const)("strict capture on %s from %s", async (host, origin, allowed) => {
  const upstream = vi.fn(
    async (_url: string, _init: RequestInit) => new Response("ok"),
  );
  vi.stubGlobal("fetch", upstream);
  const app = new Hono();
  app.use("/tlm/*", relayBodyLimit());
  app.route("/tlm", relayRoutes);
  const properties = {
    token,
    $host: "caniuse.dev",
    $current_url: "https://caniuse.dev/?q=SENTINEL",
    $session_id: "SENTINEL",
    reason: "SENTINEL",
  };
  const result = await app.request(`https://${host}/tlm/i/v0/e/`, {
    method: "POST",
    headers: {
      host,
      origin: `https://${origin}`,
      "x-forwarded-host": "caniuse.dev",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      api_key: token,
      batch: ["$pageview", "host_catalog_degraded", "$pageleave"].map(
        (event) => ({ event, properties }),
      ),
    }),
  });
  expect(result.status).toBe(200);
  expect(upstream).toHaveBeenCalledOnce();
  const body = gunzipSync(
    Buffer.from(upstream.mock.calls[0][1].body as Uint8Array),
  ).toString();
  expect(body).not.toContain("SENTINEL");
  const { batch } = JSON.parse(body);
  const common = {
    token,
    app_version: expect.any(String),
    distinct_id: "strict",
    $geoip_disable: true,
    $process_person_profile: false,
  };
  const site = allowed ? { $host: host } : {};
  expect(
    batch.map(
      ({ event, properties }: { event: string; properties: unknown }) => [
        event,
        properties,
      ],
    ),
  ).toEqual([
    ["$pageview", { ...common, ...site, $pathname: "/" }],
    ...(allowed ? [["host_catalog_degraded", { ...common, ...site }]] : []),
    ["$pageleave", { ...common, $pathname: "/" }],
  ]);
});
