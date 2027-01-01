import { checkProperty } from "@mcpjam/testing/property";
import { expect, it, vi } from "vitest";
import { delay } from "@/lib/delay";
import { itWithClock } from "@/test/clock";
import { rebuildStrictPostHogEvent } from "@/shared/strict-posthog";
import {
  createConnectOutcomeTracker,
  resolveConnectFailureNormalized,
} from "@/lib/connect-outcome-telemetry";
import { preemptedCheck, serverCheckQueue } from "@/lib/server-check-queue";
import { validateHostedServer } from "@/lib/apis/web/servers-api";
import { WebApiError, webPost } from "@/lib/apis/web/base";
import { reconnectServer, testConnection } from "../mcp-api";

const { track, authFetch } = vi.hoisted(() => ({
  track: vi.fn(),
  authFetch: vi.fn(),
}));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/analytics", () => ({
  getAnalyticsOrganizationGroup: () => null,
  track,
}));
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
      }, null);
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
      expect(track.mock.calls).toEqual([["server_connect_outcome", props, null]]);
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
      expect(track.mock.calls).toEqual([["server_connect_outcome", props, null]]);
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

function checkOutcome(
  flow: string,
  result: Awaited<ReturnType<typeof testConnection>>,
  diagnostics: Record<string, unknown>,
) {
  track.mockClear();
  const tracker = createConnectOutcomeTracker(() => 0);
  const name = "private.invalid";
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
    ...diagnostics,
  };
  expect(track.mock.calls).toEqual([["server_connect_outcome", props, null]]);
  const projected = rebuildStrictPostHogEvent({
    event: "server_connect_outcome",
    properties: { ...track.mock.calls[0][1], $session_id: name },
  });
  expect(projected?.properties).toMatchObject(props);
  expect(projected?.properties).not.toHaveProperty("http_status");
  expect(JSON.stringify(projected)).not.toContain(name);
}

itWithClock(
  "reports dispatch for the failing POST attempt after throttling",
  async ({ advance }) => {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const retries = draw.choice(3);
        const flow = draw.pick(["connect", "reconnect"]);
        const sent = draw.pick([false, true]);
        let attempt = 0;
        authFetch
          .mockReset()
          .mockImplementation(
            async (_url: string, request: { onDispatch?: () => void }) => {
              if (attempt++ < retries) {
                request.onDispatch?.();
                return Response.json(
                  { code: "RATE_LIMITED" },
                  {
                    status: 429,
                    headers: { "Retry-After": "0" },
                  },
                );
              }
              if (sent) request.onDispatch?.();
              throw new TypeError("private.invalid");
            },
          );
        const pending =
          flow === "connect"
            ? testConnection(config, "server-id", options)
            : reconnectServer("server-id", config, options);
        await advance(10);
        const result = await pending;
        expect(attempt).toBe(retries + 1);
        expect(result).toMatchObject({
          success: false,
          error: "private.invalid",
        });
        const step = sent ? "connect" : "setup";
        checkOutcome(flow, result, {
          failure_step: step,
          failure_origin: "unknown",
          error_type: "type_error",
          error_slug: "internal/unknown",
        });
        draw.saw(step);
        if (retries) draw.saw("retried");
      },
      { everyCase: true, maxCases: 16, maxMs: 1000 },
    );
    expect(cases).toBe(16);
    expect(saw).toEqual({ setup: 8, connect: 8, retried: 12 });
  },
);

itWithClock(
  "keeps exhausted check queues separate from upstream failures",
  async ({ advance }) => {
    const jitter = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      const { cases, saw } = await checkProperty(
        async (draw) => {
          const flow = draw.pick(["connect", "reconnect", "outer"]);
          const reason = draw.pick(["FULL", "TIMEOUT", "UNAVAILABLE"]);
          const wait = draw.pick(["120", "2"]);
          const status = reason === "UNAVAILABLE" ? 503 : 429;
          const code = status === 429 ? "RATE_LIMITED" : "INTERNAL_ERROR";
          const verdict =
            wait === "120"
              ? draw.pick([
                  "absent", "trusted", "redirected", "normalized",
                  "forged", "wrong-code", "wrong-header",
                ])
              : "trusted";
          const confirmed = verdict === "trusted" || verdict === "normalized";
          const slow = reason === "TIMEOUT" && wait === "2";
          const started = Date.now();
          const attempts = new Map<AbortSignal, number>();
          authFetch
            .mockReset()
            .mockImplementation(
              async (
                _url: string,
                request: { onDispatch?: () => void; signal: AbortSignal },
              ) => {
                request.onDispatch?.();
                attempts.set(request.signal, Date.now() - started);
                if (slow) await delay(30_000, request.signal);
                const response = Response.json(
                  {
                    code: verdict === "wrong-code" ? "OTHER" : code,
                    message: "private.invalid",
                    ...((verdict === "normalized" || verdict === "forged") && {
                      normalized: {
                        slug: "provider/quota",
                        connectFailure: { origin: "user_server", upstreamStatus: 502 },
                      },
                    }),
                    details: { reason: "SERVER_CHECK_QUEUE_" + reason },
                    origin: "mcpjam",
                  },
                  { status, headers: { "Retry-After": wait } },
                );
                if (verdict !== "absent" && verdict !== "forged")
                  response.headers.set(
                    "x-mcpjam-error-origin",
                    verdict === "wrong-header" ? "ambiguous" : "mcpjam",
                  );
                if (verdict === "redirected")
                  Object.defineProperty(response, "redirected", {
                    value: true,
                  });
                return response;
              },
            );
          const pending =
            flow === "outer"
              ? serverCheckQueue
                  .run(
                    { ...options, identity: "connection-operation" },
                    (queueSignal) =>
                      reconnectServer("server-id", config, {
                        ...options,
                        queueSignal,
                      }),
                  )
                  .catch((error: unknown) => ({
                    success: false,
                    error: error instanceof Error ? error.message : "",
                    normalized: resolveConnectFailureNormalized(error),
                  }))
              : flow === "connect"
                ? testConnection(config, "server-id", options)
                : reconnectServer("server-id", config, options);
          await advance(slow ? 158_000 : 130_000);
          const result = await pending;
          expect(result).toMatchObject({
            success: false,
            error: confirmed
              ? "Server checks are still busy. Click Connect to retry."
              : "private.invalid",
          });
          if (slow) {
            expect([...attempts.values()]).toEqual([
              0, 32_000, 64_000, 96_000, 128_000,
            ]);
            draw.saw("slow");
          }
          expect(authFetch).toHaveBeenCalledTimes(
            wait === "120" ? 1 : slow ? 5 : 60,
          );
          checkOutcome(flow === "outer" ? "reconnect" : flow, result, {
            failure_step: confirmed && status === 429 ? "setup" : "connect",
            failure_origin: confirmed ? "mcpjam" : "unknown",
            error_type: "http",
            error_slug: "inspector/http_error",
            inspector_http_status: status,
          });
          draw.saw(reason);
          draw.saw(verdict);
          draw.saw(flow);
        },
        { everyCase: true, maxCases: 72, maxMs: 3000 },
      );
      expect(cases).toBe(72);
      expect(saw).toEqual({
        FULL: 24,
        TIMEOUT: 24,
        UNAVAILABLE: 24,
        connect: 24,
        reconnect: 24,
        outer: 24,
        absent: 9,
        trusted: 18,
        normalized: 9,
        forged: 9,
        "wrong-code": 9,
        "wrong-header": 9,
        redirected: 9,
        slow: 3,
      });
    } finally {
      jitter.mockRestore();
      authFetch.mockReset();
    }
  },
);

itWithClock(
  "still counts a logical dispatch once when the request succeeds on retry",
  async ({ advance }) => {
    const onDispatch = vi.fn();
    const onAttemptDispatch = vi.fn();
    const responses = [
      Response.json(
        { code: "RATE_LIMITED" },
        { status: 429, headers: { "Retry-After": "0" } },
      ),
      Response.json({ success: true }),
    ];
    for (const response of responses) {
      authFetch.mockImplementationOnce(
        async (_url: string, request: { onDispatch?: () => void }) => {
          request.onDispatch?.();
          return response;
        },
      );
    }
    const pending = webPost(
      "/api/web/servers/validate",
      {},
      {
        onDispatch,
        onAttemptDispatch,
      },
    );
    await advance(10);
    await expect(pending).resolves.toEqual({ success: true });
    expect(onDispatch).toHaveBeenCalledOnce();
    expect(onAttemptDispatch.mock.calls).toEqual([
      [false],
      [true],
      [false],
      [true],
    ]);
  },
);

itWithClock(
  "only the owning queue restarts a refused validation and cancellation wins at every wait",
  async ({ advance }) => {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const owned = draw.pick([true, false]);
        const refusal = draw.pick([true, false]);
        const abortAt = draw.pick([5000, 31000, 33000]);
        const controller = new AbortController();
        const signals: AbortSignal[] = [];
        authFetch
          .mockReset()
          .mockImplementation(
            async (
              _url: string,
              request: { signal: AbortSignal; onDispatch?: () => void },
            ) => {
              signals.push(request.signal);
              request.onDispatch?.();
              await delay(30_000, request.signal);
              return Response.json(
                {
                  code: "RATE_LIMITED",
                  details: {
                    reason: refusal ? "SERVER_CHECK_QUEUE_TIMEOUT" : "OTHER",
                  },
                },
                { status: 429, headers: { "Retry-After": "2", "x-mcpjam-error-origin": "mcpjam" } },
              );
            },
          );
        const pending = validateHostedServer(
          "server-id",
          undefined,
          undefined,
          owned ? context : { ...context, queueSignal: controller.signal },
          controller.signal,
        );
        await advance(abortAt);
        const reason = new DOMException("Cancelled", "AbortError");
        const rejected = expect(pending).rejects.toBe(reason);
        controller.abort(reason);
        await advance(160_000);
        await rejected;
        expect(signals).toHaveLength(abortAt === 33000 ? 2 : 1);
        if (signals.length === 2) {
          expect(signals[0] !== signals[1]).toBe(owned && refusal);
          draw.saw(owned && refusal ? "queue" : "generic");
        } else draw.saw("cancelled");
      },
      { everyCase: true, maxCases: 12, maxMs: 1000 },
    );
    expect(cases).toBe(12);
    expect(saw).toEqual({ queue: 1, generic: 3, cancelled: 8 });
  },
);

itWithClock(
  "preserves the abort reason while reading a partial validation body",
  async ({ advance }) => {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const status = draw.pick([200, 503]);
        const outcome = draw.pick(["timeout", "abort", "malformed", "valid"]);
        const controller = new AbortController();
        const abort = new DOMException("cancelled", "AbortError");
        let deadline: AbortSignal | undefined;
        authFetch.mockReset().mockImplementationOnce(
          async (
            _url: string,
            request: { signal: AbortSignal; onDispatch?: () => void },
          ) => {
            request.onDispatch?.();
            deadline = request.signal;
            if (outcome === "valid")
              return Response.json({ success: true }, { status });
            if (outcome === "malformed") return new Response("{", { status });
            return new Response(
              new ReadableStream({
                start(stream) {
                  stream.enqueue(new TextEncoder().encode("{"));
                  request.signal.addEventListener(
                    "abort",
                    () => stream.error(request.signal.reason),
                    { once: true },
                  );
                },
              }),
              { status },
            );
          },
        );
        const pending = validateHostedServer(
          "server-id",
          undefined,
          undefined,
          { ...context, queueSignal: controller.signal },
        ).catch((error: unknown) => error);
        await advance(1);
        if (outcome === "abort") controller.abort(abort);
        await advance(50_000);
        const result = await pending;
        if (outcome === "abort") expect(result).toBe(abort);
        else if (outcome === "timeout") {
          expect(result).toBe(deadline?.reason);
          expect(result).toMatchObject({ name: "TimeoutError" });
        } else if (status === 503) {
          expect(result).toBeInstanceOf(WebApiError);
          expect(result).toMatchObject({ status });
        } else {
          expect(result).toEqual(outcome === "valid" ? { success: true } : null);
        }
        expect(authFetch).toHaveBeenCalledOnce();
        draw.saw(outcome);
        draw.saw(String(status));
      },
      { everyCase: true, maxCases: 8, maxMs: 1000 },
    );
    expect(cases).toBe(8);
    expect(saw).toEqual({
      timeout: 2,
      abort: 2,
      malformed: 2,
      valid: 2,
      200: 4,
      503: 4,
    });
  },
);
