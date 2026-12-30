import { Hono } from "hono";
import { checkProperty } from "@mcpjam/testing/property";
import { expect, it, vi } from "vitest";
import { rebuildStrictPostHogEvent } from "@/shared/strict-posthog";
import { withConnectFailure } from "../../../../server/utils/connect-failure";
import { projectHostedRouteFailure } from "../../../../server/utils/hosted-route-failure";
import { mapTargetServerError, webErrorFromRoute } from "../../../../server/routes/web/errors";

const { authFetch, track } = vi.hoisted(() => ({
  authFetch: vi.fn(),
  track: vi.fn(),
}));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/session-token", () => ({ authFetch }));
vi.mock("@/lib/analytics", () => ({ track }));
import { createConnectOutcomeTracker } from "@/lib/connect-outcome-telemetry";
import { testConnection } from "../mcp-api";

it("keeps primary HTTP and network evidence together across the strict relay", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const primary = draw.pick([503, 401, "ENETUNREACH"] as const);
      const fallback = draw.pick([405, 503, 401]);
      const transport = (status: number) =>
        Object.assign(new Error("private.invalid"), {
          name: "SdkHttpError",
          status,
        });
      const error = Object.assign(
        new Error("Combined", { cause: transport(fallback) }),
        {
          streamableCause: typeof primary === "number"
            ? transport(primary)
            : Object.assign(new Error("private.invalid"), { code: primary }),
        },
      );
      const { routeError } = projectHostedRouteFailure(
        mapTargetServerError(error),
        error,
        undefined,
      );
      if (!routeError.normalized) throw new Error("Missing normalized error");
      const displayed = routeError.normalized;
      routeError.normalized = withConnectFailure(displayed, error, "list_tools");
      expect(routeError.normalized).toMatchObject(displayed);
      const app = new Hono().post("/api/web/servers/validate", (c) =>
        webErrorFromRoute(c, routeError),
      );
      authFetch.mockImplementationOnce((path: string) =>
        app.request(path, { method: "POST" }),
      );
      const result = await testConnection(
        { url: "https://private.invalid" },
        "srv",
        { projectId: "project" },
      );
      createConnectOutcomeTracker().observe({
        type: "CONNECT_FAILURE",
        name: "srv",
        error: routeError.message,
        normalized: result.normalized,
      });
      const [event, properties] = track.mock.calls.at(-1) ?? [];
      expect(event).toBe("server_connect_outcome");
      const outgoing = rebuildStrictPostHogEvent({ event, properties })?.properties;
      draw.saw(String(primary));
      expect(outgoing?.inspector_http_status).toBe(routeError.status);
      if (primary === "ENETUNREACH") {
        expect(outgoing).toMatchObject({
          failure_origin: "network",
          failure_step: "reach",
          error_type: "network",
          error_slug: "transport/fetch_failed",
        });
        expect(outgoing).not.toHaveProperty("http_status");
      } else {
        expect(outgoing).toMatchObject({
          http_status: primary,
          failure_origin: primary === 503 ? "user_server" : "unknown",
          error_slug: primary === 503 ? "server/http_error" : "auth/http_401",
          error_type: primary === 503 ? "http" : "auth",
        });
      }
      expect(JSON.stringify(outgoing)).not.toContain("private.invalid");
    },
    { everyCase: true, maxCases: 9, maxMs: 1000 },
  );
  expect(saw).toEqual({ 503: 3, 401: 3, ENETUNREACH: 3 });
});
