import { SdkErrorCode, SdkHttpError } from "@modelcontextprotocol/client";
import { Hono } from "hono";
import { checkProperty } from "@mcpjam/testing/property";
import { expect, it, vi } from "vitest";
import { rebuildStrictPostHogEvent } from "@/shared/strict-posthog";
import { withConnectFailure } from "../../../../server/utils/connect-failure";
import { projectHostedRouteFailure } from "../../../../server/utils/hosted-route-failure";
import {
  ErrorCode,
  WebRouteError,
  mapTargetServerError,
  webErrorFromRoute,
} from "../../../../server/routes/web/errors";

const { authFetch, track } = vi.hoisted(() => ({
  authFetch: vi.fn(),
  track: vi.fn(),
}));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/session-token", () => ({ authFetch }));
vi.mock("@/lib/analytics", () => ({
  getAnalyticsOrganizationGroup: () => null,
  track,
}));
import { createConnectOutcomeTracker } from "@/lib/connect-outcome-telemetry";
import { reconnectServer, testConnection } from "../mcp-api";

it("keeps primary HTTP and network evidence together across the strict relay", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const primary = draw.pick([503, 401, 429, "ENETUNREACH"] as const);
      const fallback = draw.pick([405, 503, 401, 429]);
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
          error_slug:
            primary === 503
              ? "server/http_error"
              : primary === 429
                ? "server/rate_limited"
                : "auth/http_401",
          error_type: primary === 401 ? "auth" : "http",
        });
      }
      expect(JSON.stringify(outgoing)).not.toContain("private.invalid");
    },
    { everyCase: true, maxCases: 16, maxMs: 1000 },
  );
  expect(saw).toEqual({ 503: 4, 401: 4, 429: 4, ENETUNREACH: 4 });
});

async function strictValidationOutcome(
  routeError: WebRouteError,
  flow: "connect" | "reconnect",
  redirected = false,
) {
  const marker = "private.invalid";
  const app = new Hono().post("/api/web/servers/validate", (c) =>
    webErrorFromRoute(c, routeError),
  );
  authFetch.mockImplementationOnce(async (path: string) => {
    const response = await app.request(path, { method: "POST" });
    if (redirected)
      Object.defineProperty(response, "redirected", { value: true });
    return response;
  });
  const config = { url: "https://private.invalid" };
  const options = { projectId: "project", serverName: marker };
  const result =
    flow === "connect"
      ? await testConnection(config, "srv", options)
      : await reconnectServer("srv", config, options);
  expect(result.normalized?.slug).toBe("provider/quota");
  const tracker = createConnectOutcomeTracker(() => 0);
  tracker.observe({
    type: flow === "connect" ? "CONNECT_REQUEST" : "RECONNECT_REQUEST",
    name: marker,
    config,
  });
  track.mockClear();
  tracker.observe({
    type: "CONNECT_FAILURE",
    name: marker,
    error: result.error ?? "",
    normalized: result.normalized,
  });
  expect(track).toHaveBeenCalledTimes(1);
  const [event, properties] = track.mock.calls[0];
  expect(event).toBe("server_connect_outcome");
  return rebuildStrictPostHogEvent({ event, properties })?.properties;
}

it("uses the hosted refresh lease marker without guessing from the message or status", async () => {
  const { saw, cases } = await checkProperty(
    async (draw) => {
      const reason = draw.pick(["refresh_in_progress", "other", undefined]);
      const step = draw.pick(["setup", "connect"] as const);
      const flow = draw.pick(["reconnect", "connect"] as const);
      const marker = "private.invalid";
      const error = new WebRouteError(
        429,
        ErrorCode.RATE_LIMITED,
        `Credentials for "${marker}" are being refreshed by another request.`,
        { oauthUnavailableReason: reason, serverUrl: marker },
      ).withHeaders({ "Retry-After": "60" });
      const { routeError } = projectHostedRouteFailure(
        mapTargetServerError(error),
        error,
        undefined,
      );
      if (!routeError.normalized) throw new Error("Missing normalized error");
      routeError.normalized = withConnectFailure(
        routeError.normalized,
        error,
        step,
      );
      const outgoing = await strictValidationOutcome(routeError, flow);
      const refresh = reason === "refresh_in_progress" && step === "setup";
      const slug = refresh ? "inspector/http_error" : "provider/quota";
      expect(outgoing).toMatchObject({
        flow,
        inspector_http_status: 429,
        failure_step: step,
        failure_origin: "unknown",
        error_slug: slug,
      });
      if (step === "setup") expect(outgoing).not.toHaveProperty("http_status");
      else expect(outgoing?.http_status).toBe(429);
      expect(JSON.stringify(outgoing)).not.toContain(marker);
      expect(JSON.stringify(outgoing)).not.toContain("refresh_in_progress");
      draw.saw(slug);
    },
    { everyCase: true, maxCases: 12, maxMs: 1000 },
  );
  expect(cases).toBe(12);
  expect(saw).toEqual({ "inspector/http_error": 2, "provider/quota": 10 });
});

it("attributes a single 429 to the MCP transport only when the validation route confirms it", async () => {
  const { saw, cases } = await checkProperty(
    async (draw) => {
      const source = draw.pick([
        "transport",
        "provider",
        "oauth",
        "other_code",
        "redirect",
      ]);
      const step = draw.pick(["list_tools", "connect"] as const);
      const flow = draw.pick(["reconnect", "connect"] as const);
      const marker = "private.invalid";
      const refusal = new WebRouteError(429, ErrorCode.RATE_LIMITED, marker);
      const error =
        source === "oauth"
          ? refusal.withSetupFailureSource("oauth_refresh")
          : source === "provider"
            ? refusal
            : new SdkHttpError(
                SdkErrorCode.ClientHttpNotImplemented,
                "Error POSTing to endpoint (HTTP 429): private.invalid",
                { status: 429, statusText: "Too Many Requests", text: marker },
              );
      const { routeError } = projectHostedRouteFailure(
        mapTargetServerError(error),
        error,
        undefined,
      );
      if (!routeError.normalized) throw new Error("Missing normalized error");
      const diagnostics = withConnectFailure(
        routeError.normalized,
        error,
        step,
      );
      if (error instanceof SdkHttpError) {
        expect(routeError).toMatchObject({
          status: 424,
          code: "UPSTREAM_HTTP_ERROR",
        });
        expect(diagnostics.connectFailure?.upstreamStatus).toBe(429);
      }
      routeError.normalized = diagnostics;
      if (source === "other_code")
        routeError.code = ErrorCode.SERVER_UNREACHABLE;
      const outgoing = await strictValidationOutcome(
        routeError,
        flow,
        source === "redirect",
      );
      const slug =
        source === "transport" ? "server/rate_limited" : "provider/quota";
      expect(outgoing).toMatchObject({
        flow,
        error_slug: slug,
        failure_origin: "unknown",
        failure_step: source === "oauth" ? "setup" : step,
        inspector_http_status: routeError.status,
      });
      if (source === "oauth")
        expect(outgoing).not.toHaveProperty("http_status");
      else expect(outgoing?.http_status).toBe(429);
      expect(JSON.stringify(outgoing)).not.toContain(marker);
      draw.saw(slug);
    },
    { everyCase: true, maxCases: 20, maxMs: 1000 },
  );
  expect(cases).toBe(20);
  expect(saw).toEqual({ "server/rate_limited": 4, "provider/quota": 16 });
});
