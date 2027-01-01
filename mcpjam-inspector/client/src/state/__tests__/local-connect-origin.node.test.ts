import { describeError } from "@mcpjam/sdk/browser";
import { checkProperty } from "@mcpjam/testing/property";
import { expect, it, vi } from "vitest";
import {
  createConnectOutcomeTracker,
  resolveConnectFailureNormalized,
} from "@/lib/connect-outcome-telemetry";
import { rebuildStrictPostHogEvent } from "@/shared/strict-posthog";
import { reconnectServer, testConnection } from "../mcp-api";

const { authFetch, track } = vi.hoisted(() => ({
  authFetch: vi.fn(),
  track: vi.fn(),
}));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: false }));
vi.mock("@/lib/analytics", () => ({
  getAnalyticsOrganizationGroup: () => null,
  track,
}));
vi.mock("@/lib/session-token", () => ({ authFetch }));
vi.mock("@/lib/feature-flags", () => ({ isFeatureEnabled: () => false }));

it("keeps primary evidence through strict local egress and leaves mock errors unattributed", async () => {
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const flow = draw.pick(["connect", "reconnect"] as const);
      const source = draw.pick(["remote", "mock", "network"] as const);
      const challenge =
        source === "network" ||
        (source === "remote" && draw.pick([true, false]));
      const status = source === "network" ? undefined : draw.pick([500, 503]);
      const origin =
        source === "mock"
          ? undefined
          : source === "network"
            ? "network"
            : "user_server";
      const step = source === "network" ? "reach" : "connect";
      const slug =
        source === "network" ? "transport/fetch_failed" : "server/http_error";
      const config = { url: "https://private.invalid/mcp" };
      const name = "private-server";
      const normalized = {
        ...describeError(new Error("private.invalid")),
        slug: challenge ? "auth/http_401" : slug,
        rawCode: challenge ? 401 : status,
        connectFailure: {
          step,
          origin,
          errorType: "error",
          ...(challenge && {
            primaryAttempt: true,
            causeSlug: slug,
            upstreamStatus: status,
          }),
        },
      };
      authFetch
        .mockReset()
        .mockResolvedValueOnce(
          Response.json(
            { success: false, error: "private.invalid", normalized },
            { status: challenge ? 401 : 500 },
          ),
        );
      const options = { projectId: "project", serverName: name };
      const result =
        flow === "connect"
          ? await testConnection(config, "srv", options)
          : await reconnectServer("srv", config, options);
      const tracker = createConnectOutcomeTracker(() => 0);
      tracker.observe({
        type: flow === "connect" ? "CONNECT_REQUEST" : "RECONNECT_REQUEST",
        name,
        config,
      });
      track.mockClear();
      tracker.observe({
        type: "CONNECT_FAILURE",
        name,
        error: result.error,
        normalized:
          flow === "connect"
            ? result.normalized
            : resolveConnectFailureNormalized(result, result.error),
      });
      expect(track).toHaveBeenCalledTimes(1);
      const [event, properties] = track.mock.calls[0];
      expect(event).toBe("server_connect_outcome");
      const outgoing = rebuildStrictPostHogEvent({
        event,
        properties,
      })?.properties;
      expect(outgoing).toMatchObject({
        outcome: "failure",
        flow,
        hosted: false,
        transport: "http",
        inspector_http_status: challenge ? 401 : 500,
        failure_origin: origin ?? "unknown",
        failure_step: step,
        error_slug: slug,
      });
      if (status === undefined)
        expect(outgoing).not.toHaveProperty("http_status");
      else expect(outgoing?.http_status).toBe(status);
      expect(JSON.stringify(outgoing)).not.toContain("private.invalid");
      expect(JSON.stringify(outgoing)).not.toContain(name);
      draw.saw(source);
    },
    { everyCase: true, maxCases: 14, maxMs: 1000 },
  );
  expect(cases).toBe(14);
  expect(saw).toEqual({ remote: 8, mock: 4, network: 2 });
});
