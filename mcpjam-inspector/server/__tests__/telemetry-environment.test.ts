import { checkProperty } from "@mcpjam/testing/property";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { getInspectorClientRuntimeConfig } from "../env.js";
import relayRoutes, { RELAY_MOUNT_PREFIXES } from "../routes/relay.js";
import { isAnalyticsDisabled } from "../utils/analytics.js";
import { resolveFeatureFlagSource } from "../utils/feature-flag-source.js";
import { isTrackingDisabled } from "../utils/logger.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("the browser, both relays and server senders agree on either opt-out", async () => {
  vi.stubEnv("MCPJAM_FEATURE_FLAGS_FILE", undefined);
  vi.stubEnv("MCPJAM_FEATURE_FLAGS", undefined);
  vi.stubEnv("VITE_DISABLE_POSTHOG_LOCAL", undefined);
  const values = [undefined, "0", "1", "true", "yes"];
  const report = await checkProperty(
    async (draw) => {
      const dnt = draw.pick(values);
      const disabled = draw.pick(values);
      const prefix = draw.pick([...RELAY_MOUNT_PREFIXES]);
      vi.stubEnv("DO_NOT_TRACK", dnt);
      vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", disabled);
      const out = [dnt, disabled].some((v) => v === "1" || v === "true");
      const upstream = vi.fn(async () => new Response("ok"));
      vi.stubGlobal("fetch", upstream);
      const app = new Hono().route(prefix, relayRoutes);
      const response = await app.request(`${prefix}/static/array.js`);
      expect({
        browser: getInspectorClientRuntimeConfig().doNotTrack,
        relay: response.status,
        sends: upstream.mock.calls.length,
        analytics: isAnalyticsDisabled(),
        logs: isTrackingDisabled(),
        flags: resolveFeatureFlagSource().kind,
      }).toEqual({
        browser: out ? true : undefined,
        relay: out ? 403 : 200,
        sends: out ? 0 : 1,
        analytics: out,
        logs: out,
        flags: out ? "off" : "posthog",
      });
      draw.saw(out ? "suppressed" : "enabled");
    },
    { everyCase: true, maxCases: 50 },
  );
  expect(report.saw).toEqual({ suppressed: 32, enabled: 18 });
});

it("keeps explicit local flag answers while online lookups are disabled", () => {
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "true");
  vi.stubEnv("MCPJAM_FEATURE_FLAGS_FILE", undefined);
  vi.stubEnv("MCPJAM_FEATURE_FLAGS", '{"fixture":true}');
  expect(resolveFeatureFlagSource()).toMatchObject({
    kind: "file",
    answers: { fixture: true },
  });
});
