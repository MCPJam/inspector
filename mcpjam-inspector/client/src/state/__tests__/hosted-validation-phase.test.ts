import { checkProperty } from "@mcpjam/testing/property";
import { expect, it, vi } from "vitest";
import { createConnectOutcomeTracker } from "@/lib/connect-outcome-telemetry";
import { preemptedCheck } from "@/lib/server-check-queue";
import { validateHostedServer } from "@/lib/apis/web/servers-api";
import { WebApiError } from "@/lib/apis/web/base";
import { reconnectServer, testConnection } from "../mcp-api";

const { track, authFetch } = vi.hoisted(() => ({
  track: vi.fn(),
  authFetch: vi.fn(),
}));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/analytics", () => ({ track }));
vi.mock("@/lib/session-token", () => ({ authFetch }));

it("keeps the validation phase and error class without guessing an upstream cause", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const flow = draw.pick(["connect", "reconnect"]);
      const dispatched = draw.pick([false, true]);
      const queued = draw.pick([false, true]);
      const typed = draw.pick([false, true]);
      const message = "Failed to fetch";
      authFetch.mockImplementationOnce(
        async (url: string, options: { onDispatch?: () => void }) => {
          expect(url).toBe("/api/web/servers/validate");
          if (dispatched) options.onDispatch?.();
          throw typed ? new TypeError(message) : new Error(message);
        },
      );
      const config = { url: "https://private.example/mcp" };
      const name = "private-server";
      const options = {
        projectId: "private-project",
        serverName: name,
        ...(queued ? {} : { queueSignal: new AbortController().signal }),
      };
      const tracker = createConnectOutcomeTracker(() => 0);
      tracker.observe({
        type: flow === "connect" ? "CONNECT_REQUEST" : "RECONNECT_REQUEST",
        config,
        name,
      });
      const result = flow === "connect"
        ? await testConnection(config, "server-id", options)
        : await reconnectServer("server-id", config, options);
      expect(result).toMatchObject({ success: false, error: message });
      tracker.observe({
        type: "CONNECT_FAILURE",
        name,
        error: message,
        normalized: result.normalized,
      });
      const step = dispatched ? "connect" : "setup";
      draw.saw(step);
      expect(track).toHaveBeenLastCalledWith("server_connect_outcome", {
        outcome: "failure",
        flow,
        hosted: true,
        transport: "http",
        duration_ms: 0,
        failure_step: step,
        failure_origin: "unknown",
        error_type: typed ? "type_error" : "error",
        error_slug: "internal/unknown",
      });
    },
    { everyCase: true, maxCases: 16, maxMs: 100 },
  );
  expect(saw).toEqual({ setup: 8, connect: 8 });
});

const config = { url: "https://example.test/mcp" };
const options = { projectId: "project", serverName: "shared" };
const context = { ...options, serverId: "server-id" };

function rejectAfterDispatch(error: Error) {
  return async (_url: string, request: { onDispatch?: () => void }) => {
    request.onDispatch?.();
    throw error;
  };
}

it("gives each caller of a shared request the same failed phase", async () => {
  const error = new TypeError("Failed to fetch");
  authFetch.mockClear().mockImplementationOnce(rejectAfterDispatch(error));
  const direct = validateHostedServer("server-id", undefined, undefined, context);
  const [first, second] = await Promise.all([
    testConnection(config, "server-id", options),
    testConnection(config, "server-id", options),
    expect(direct).rejects.toBe(error),
  ]);
  expect(authFetch).toHaveBeenCalledTimes(1);
  for (const result of [first, second]) {
    expect(result.normalized).toMatchObject({
      connectFailure: { step: "connect", errorType: "type_error" },
    });
  }
});

it("resets the phase when a dispatched request is preempted and setup fails on retry", async () => {
  authFetch
    .mockClear()
    .mockImplementationOnce(rejectAfterDispatch(preemptedCheck()))
    .mockRejectedValueOnce(new TypeError("Failed to fetch"));
  const result = await testConnection(config, "server-id", options);
  expect(authFetch).toHaveBeenCalledTimes(2);
  expect(result.normalized).toMatchObject({
    connectFailure: { step: "setup", errorType: "type_error" },
  });
});

it("keeps the original error card interpretation for each caller of a shared failure", async () => {
  authFetch.mockImplementationOnce(rejectAfterDispatch(new Error("HTTP 429")));
  const [connect, reconnect] = await Promise.all([
    testConnection(config, "server-id", options),
    reconnectServer("server-id", config, options),
  ]);
  expect(connect.normalized?.slug).toBe("provider/quota");
  expect(reconnect.normalized?.slug).toBe("server/rate_limited");
});

it("rethrows the original queue refusal and WebApiError for existing callers", async () => {
  const refusal = preemptedCheck();
  const queueSignal = new AbortController().signal;
  authFetch.mockImplementationOnce(rejectAfterDispatch(refusal));
  await expect(
    testConnection(config, "server-id", { ...options, queueSignal }),
  ).rejects.toBe(refusal);
  const error = new WebApiError(502, null, "Request failed");
  authFetch.mockImplementationOnce(rejectAfterDispatch(error));
  await expect(
    validateHostedServer("server-id", undefined, undefined, context),
  ).rejects.toBe(error);
});

it("distinguishes a bare Inspector 502 without guessing origin from its status or body", async () => {
  const { rebuildStrictPostHogEvent } = await import("@/shared/strict-posthog");
  const { saw, cases } = await checkProperty(
    async (draw) => {
      const flow = draw.pick(["connect", "reconnect"]);
      const verdict = draw.pick(["mcpjam", "user_server", ""]);
      const redirected = draw.pick([true, false]);
      const html = draw.pick([true, false]);
      const response = new Response(
        html ? "<html>private.invalid</html>" : JSON.stringify({ origin: "mcpjam", message: "private.invalid" }),
        { status: 502, headers: { "x-mcpjam-error-origin": verdict } },
      );
      Object.defineProperty(response, "redirected", { value: redirected });
      authFetch.mockResolvedValueOnce(response);
      const result = flow === "connect"
        ? await testConnection(config, "server-id", options)
        : await reconnectServer("server-id", config, options);
      track.mockClear();
      const tracker = createConnectOutcomeTracker(() => 0);
      const name = "private.invalid";
      tracker.observe({ type: flow === "connect" ? "CONNECT_REQUEST" : "RECONNECT_REQUEST", config, name });
      tracker.observe({ type: "CONNECT_FAILURE", name, normalized: result.normalized, error: result.error ?? "" });
      const origin = !redirected && verdict === "mcpjam" ? "mcpjam" : "unknown";
      draw.saw(origin);
      const props = {
        outcome: "failure", flow, hosted: true, transport: "http", duration_ms: 0,
        error_slug: "inspector/http_error", error_type: "http", failure_step: "connect",
        failure_origin: origin, inspector_http_status: 502,
      };
      expect(track.mock.calls).toEqual([["server_connect_outcome", props]]);
      const projected = rebuildStrictPostHogEvent({ event: "server_connect_outcome", properties: { ...props, $session_id: name } });
      expect(projected?.properties).toMatchObject(props);
      expect(JSON.stringify(projected)).not.toContain(name);
    }, { everyCase: true, maxCases: 24, maxMs: 1000 },
  );
  expect(cases).toBe(24);
  expect(saw).toEqual({ mcpjam: 4, unknown: 20 });
});

it("keeps a bare Inspector 429 separate from reported provider and MCP server limits", async () => {
  const { describeError } = await import("@mcpjam/sdk/browser");
  const { rebuildStrictPostHogEvent } = await import("@/shared/strict-posthog");
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const flow = draw.pick(["reconnect", "connect"]);
      const source = draw.pick(["limiter", "html", "provider", "server"]);
      const upstream = source === "provider" || source === "server";
      const normalized = upstream
        ? describeError(new Error("HTTP 429"), {
            surface: source === "server" ? "mcpServer" : "provider",
          })
        : undefined;
      const body = {
        code: "RATE_LIMITED",
        message: "Too many requests. Slow down and retry.",
        origin: "user_server",
        normalized,
      };
      const name = "private.invalid";
      const response = new Response(
        source === "html" ? name : JSON.stringify(body),
        { status: 429, headers: { "Retry-After": "60" } },
      );
      authFetch.mockResolvedValueOnce(response);
      const result =
        flow === "connect"
          ? await testConnection(config, "server-id", options)
          : await reconnectServer("server-id", config, options);
      const card =
        source === "server" ? "server/rate_limited" : "provider/quota";
      expect(result.normalized?.slug).toBe(card);
      track.mockClear();
      const tracker = createConnectOutcomeTracker(() => 0);
      tracker.observe({
        type: flow === "connect" ? "CONNECT_REQUEST" : "RECONNECT_REQUEST",
        config,
        name,
      });
      tracker.observe({
        type: "CONNECT_FAILURE",
        name,
        normalized: result.normalized,
        error: result.error ?? "",
      });
      const props = {
        outcome: "failure",
        flow,
        hosted: true,
        transport: "http",
        duration_ms: 0,
        error_slug: upstream ? card : "inspector/http_error",
        error_type: "http",
        failure_step: "connect",
        failure_origin: "unknown",
        inspector_http_status: 429,
        ...(upstream ? { http_status: 429 } : {}),
      };
      expect(track.mock.calls).toEqual([["server_connect_outcome", props]]);
      const projected = rebuildStrictPostHogEvent({
        event: "server_connect_outcome",
        properties: { ...props, $session_id: name },
      });
      expect(projected?.properties).toMatchObject(props);
      if (!upstream)
        expect(projected?.properties).not.toHaveProperty("http_status");
      expect(JSON.stringify(projected)).not.toContain(name);
      draw.saw(source);
    },
    { everyCase: true, maxCases: 8, maxMs: 1000 },
  );
  expect(cases).toBe(8);
  expect(saw).toEqual({ limiter: 2, html: 2, provider: 2, server: 2 });
});
