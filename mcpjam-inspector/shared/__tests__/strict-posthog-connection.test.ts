import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import { applyEventPolicy } from "../../server/routes/relay-privacy";
import { rebuildStrictPostHogEvent } from "../strict-posthog";
import { CONSERVATIVE_TELEMETRY_POLICY } from "../telemetry-privacy";

const secret = "https://private.example/mcp?key=PRIVATE_SENTINEL";
const metadata = {
  token: expect.stringMatching(/^phc_/),
  app_version: expect.any(String),
  distinct_id: "strict",
  $process_person_profile: false,
  $geoip_disable: true,
};

it("keeps a desktop click and its classified failure through the strict relay", () => {
  const platform = "mac";
  for (const [event, properties] of [
    ["connecting_server", { location: "servers_tab", platform }],
    [
      "server_connect_outcome",
      {
        platform,
        hosted: false,
        outcome: "failure",
        flow: "connect",
        transport: "http",
        duration_ms: 582,
        http_status: 401,
        error_slug: "auth/http_401",
        failure_step: "sign_in",
        sign_in_reason: "consent_required",
        failure_origin: "unknown",
        error_type: "auth",
      },
    ],
  ] as const) {
    expect(
      applyEventPolicy(
        {
          event,
          properties: {
            ...properties,
            server_name: secret,
            error_message: secret,
            $current_url: secret,
            $set: { email: secret },
          },
        },
        CONSERVATIVE_TELEMETRY_POLICY,
        null,
      ),
    ).toEqual({
      event,
      timestamp: expect.any(String),
      uuid: expect.any(String),
      properties: { ...metadata, ...properties },
    });
  }
});

it("only counts clicks from known Connect controls", async () => {
  const { saw } = await checkProperty(
    (draw) => {
      const event = "connecting_server";
      const location = draw.pick([
        "active_server_selector",
        "json_import_modal",
        "playground_tools_rail",
        "servers_tab",
      ]);
      const invalid = draw.pick([
        undefined,
        null,
        secret,
        [location],
        { location },
      ]);
      const allowed = draw.pick([true, false]);
      const actual = rebuildStrictPostHogEvent({
        event,
        properties: {
          location: allowed ? location : invalid,
          platform: secret,
        },
      });
      draw.saw(allowed ? "allowed" : "rejected");
      expect(actual).toEqual(
        allowed ? { event, properties: { ...metadata, location } } : null,
      );
    },
    { everyCase: true, maxCases: 40, maxMs: 100 },
  );
  expect(saw).toEqual({ allowed: 20, rejected: 20 });
});

it("retains only bounded dimensions and rejects invalid outcome or flow", async () => {
  const { saw } = await checkProperty(
    (draw) => {
      const event = "server_connect_outcome";
      const outcome = draw.pick(["failure", "timeout", "success", "cancelled"]);
      const flow = draw.pick(["connect", "reconnect", "background"]);
      const valid = {
        outcome,
        flow,
        transport: draw.pick(["http", "stdio"]),
        platform: draw.pick(["npm", "docker", "mac", "win", "web", "electron"]),
        hosted: draw.pick([false, true]),
        duration_ms: draw.choice(1_000_000),
        http_status: draw.pick([100, 599, 200, 500]),
        inspector_http_status: draw.pick([100, 599, 200, 500]),
        error_slug: "internal/unknown",
        error_type: "network",
        failure_step: "reach",
        failure_origin: draw.pick(["user_server", "network", "mcpjam", "unknown"]),
      };
      const field = draw.pick(Object.keys(valid));
      const invalid = draw.pick([
        secret,
        [secret],
        { message: secret },
        null,
        undefined,
        -1,
        1.2,
        1_000_001,
        ...(field.endsWith("http_status") ? [99, 600, 404.5] : []),
      ]);
      const properties = { ...valid, [field]: invalid, [secret]: secret };
      const actual = rebuildStrictPostHogEvent({ event, properties });
      if (field === "outcome" || field === "flow") {
        draw.saw("rejected");
        expect(actual).toBeNull();
      } else {
        draw.saw(outcome);
        const expected = Object.fromEntries(
          Object.entries(valid).filter(([key]) => key !== field),
        );
        expect(actual?.properties).toEqual({ ...metadata, ...expected });
      }
    },
    { runs: 500, seed: 742, maxMs: 100 },
  );
  for (const branch of [
    "rejected",
    "success",
    "failure",
    "timeout",
    "cancelled",
  ])
    expect(saw[branch]).toBeGreaterThan(0);
});
