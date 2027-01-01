import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { once } from "node:events";
import { serve } from "@hono/node-server";
import { initServerSentry } from "../../sentry.js";
import { checkProperty } from "@mcpjam/testing/property";
import * as Sentry from "@sentry/node";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  INSPECTOR_SENTRY_CATALOG,
  withSentryBoundary,
} from "../../../shared/strict-sentry.js";
import { strictServerSentryOptions } from "../../utils/strict-sentry-options.js";
import { sentryRequestIdentityMiddleware } from "../../utils/sentry-request-identity.js";
import { requestLogContextMiddleware } from "../request-log-context.js";

enableMockTelemetry();

const { rows, config } = vi.hoisted(() => ({
  rows: new Array<Record<string, unknown>>(),
  config: { HOSTED_MODE: true },
}));
vi.mock("../../config.js", () => config);
vi.mock("@axiomhq/js", () => ({
  Axiom: class {
    ingest(_dataset: string, events: Record<string, unknown>[]) {
      rows.push(...events);
    }
  },
}));

const wire: string[] = [];
vi.mock(import("@sentry/node"), async (importOriginal) => {
  const sdk = await importOriginal();
  return {
    ...sdk,
    makeNodeTransport: (options) =>
      sdk.createTransport(options, async ({ body }) => {
        wire.push(
          typeof body === "string" ? body : new TextDecoder().decode(body),
        );
        return { statusCode: 200 };
      }),
  };
});
const route = "/api/v1/projects";
const app = new Hono();
app.use("*", sentryRequestIdentityMiddleware);
app.use("*", requestLogContextMiddleware);
app.use("*", async (c, next) => {
  c.set("workosUserId", "user_PRIVATE");
  if (c.req.header("outcome") === "429") return c.text("PRIVATE", 429);
  await next();
});
app.get(route, (c) => {
  for (const status of [401, 403, 404] as const) {
    if (c.req.header("outcome") === String(status))
      return c.text("PRIVATE", status);
  }
  return c.text("PRIVATE", c.req.header("fail") === "1" ? 503 : 200);
});
app.post(route, (c) => c.text("PRIVATE"));
app.get(route + "/:id", (c) =>
  c.text("PRIVATE", c.req.header("outcome") === "403" ? 403 : 200),
);
app.get("/api/web/guest-session", (c) => c.text("PRIVATE"));

beforeEach(() => {
  vi.stubEnv("AXIOM_TOKEN", "fixture");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("ENVIRONMENT", "prod");
  vi.stubEnv("DO_NOT_TRACK", "0");
  config.HOSTED_MODE = true;
  rows.length = 0;
  wire.length = 0;
});

function init(sampleRate = 1) {
  Sentry.init({
    sampleRate,
    dsn: "https://public@example.invalid/1",
    tracesSampleRate: 0,
    defaultIntegrations: false,
    transport: (options) =>
      withSentryBoundary(
        Sentry.makeNodeTransport(options),
        strictServerSentryOptions,
        () => false,
      ),
  });
}
afterEach(async () => {
  await Sentry.close(1000);
  vi.unstubAllEnvs();
});

it("serializes exactly one matching local root for each eligible projects GET", async () => {
  init();
  expect(INSPECTOR_SENTRY_CATALOG.routes).toContain(route);
  const incomingTrace = "a".repeat(32);
  const incomingSpan = "b".repeat(16);
  const { saw } = await checkProperty(
    async (draw) => {
      const path = draw.pick([
        route,
        route + "/PRIVATE",
        "/api/web/guest-session",
      ]);
      const method = draw.pick(["GET", "POST"]);
      const fail = draw.pick(["1", "0"]);
      const mode = draw.pick(["hosted", "local", "opted-out"]);
      config.HOSTED_MODE = mode !== "local";
      vi.stubEnv("DO_NOT_TRACK", mode === "opted-out" ? "1" : "0");
      rows.length = 0;
      wire.length = 0;
      const response = await app.request(path + "?query=PRIVATE", {
        method,
        headers: {
          fail,
          authorization: "Bearer PRIVATE",
          "sentry-trace": incomingTrace + "-" + incomingSpan + "-1",
          traceparent: "00-" + incomingTrace + "-" + incomingSpan + "-01",
        },
      });
      await Sentry.flush(1000);
      expect(response.headers.has("sentry-trace")).toBe(false);
      expect(response.headers.has("traceparent")).toBe(false);
      const eligible = mode === "hosted" && path === route && method === "GET";
      draw.saw(eligible ? "sent" : "skipped");
      expect(wire).toHaveLength(eligible ? 1 : 0);
      if (!eligible) return;
      expect(wire[0]).not.toContain("PRIVATE");
      expect(wire[0]).not.toContain(incomingTrace);
      expect(wire[0]).not.toContain(incomingSpan);
      const [, item, payload] = wire[0].split("\n");
      expect(JSON.parse(item)).toMatchObject({ type: "transaction" });
      const event = JSON.parse(payload);
      const row = rows.at(-1);
      expect(row?.statusCode).toBe(response.status);
      expect(event).toMatchObject({
        type: "transaction",
        transaction: route,
        spans: [],
        contexts: {
          trace: {
            op: "http.server",
            trace_id: row?.trace_id,
            span_id: row?.span_id,
          },
        },
      });
      expect(event).not.toHaveProperty("user");
      expect(event).not.toHaveProperty("request");
      expect(event.contexts.trace).not.toHaveProperty("parent_span_id");
      expect(event.timestamp - event.start_timestamp).toBeCloseTo(
        Number(row?.durationMs) / 1000,
        5,
      );
    },
    { everyCase: true, maxCases: 36 },
  );
  expect(saw).toEqual({ sent: 2, skipped: 34 });
});

it("respects an explicit server opt-out even though captureEvent only samples errors", async () => {
  init(0);
  await app.request(route);
  await Sentry.flush(1000);
  expect(wire).toHaveLength(0);
});

it("keeps the handler response and completion row if synchronous capture fails", async () => {
  init();
  const client = Sentry.getClient();
  if (!client) throw new Error("Expected Sentry test client");
  const capture = vi.spyOn(client, "captureEvent").mockImplementation(() => {
    throw new Error("PRIVATE");
  });
  try {
    for (const fail of ["0", "1"]) {
      const response = await app.request(route, { headers: { fail } });
      expect(response.status).toBe(fail === "0" ? 200 : 503);
      expect(await response.text()).toBe("PRIVATE");
      expect(rows.at(-1)?.statusCode).toBe(response.status);
      expect(JSON.stringify(rows)).not.toContain("PRIVATE");
    }
    expect(capture).toHaveBeenCalledTimes(2);
  } finally {
    capture.mockRestore();
  }
});

// Client reports can flush alongside a request. Count transaction envelopes
// independently, but check every packet for raw request data.
function transactions() {
  expect(wire.join("")).not.toContain("PRIVATE");
  return wire.filter(
    (packet) => JSON.parse(packet.split("\n")[1]).type === "transaction",
  );
}

function onlyTransaction() {
  const packets = transactions();
  expect(packets).toHaveLength(1);
  return JSON.parse(packets[0].split("\n")[2]);
}

it("keeps one local root on real HTTP even when the incoming trace was sampled", async () => {
  vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
  vi.stubEnv("SENTRY_ERROR_SAMPLE_RATE", "1");
  initServerSentry();
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Expected local port");
    const origin = "http://127.0.0.1:" + address.port;
    const remote = "a".repeat(32);
    const { saw } = await checkProperty(
      async (draw) => {
        const parent = draw.pick(["sampled", "unsampled", "absent"]);
        const path = draw.pick([
          route,
          route + "?filter=PRIVATE",
          "/api/v1/%70rojects",
        ]);
        const fail = draw.pick(["0", "1"]);
        draw.saw(parent);
        wire.length = 0;
        rows.length = 0;
        const headers = new Headers({ fail });
        if (parent !== "absent") {
          headers.set(
            "sentry-trace",
            remote +
              "-" +
              "b".repeat(16) +
              (parent === "sampled" ? "-1" : "-0"),
          );
        }
        const response = await fetch(origin + path, { headers });
        expect(await response.text()).toBe("PRIVATE");
        expect(response.status).toBe(fail === "0" ? 200 : 503);
        await Sentry.flush(1000);
        const payload = onlyTransaction();
        expect(payload.transaction).toBe(route);
        expect(wire.join("")).not.toContain(remote);
        expect(wire.join("")).not.toContain("b".repeat(16));
        expect(rows.at(-1)?.trace_id).not.toBe(remote);
        expect(rows.at(-1)?.span_id).not.toBe("b".repeat(16));
        expect(payload.contexts.trace).toMatchObject({
          trace_id: rows.at(-1)?.trace_id,
          span_id: rows.at(-1)?.span_id,
        });
      },
      { everyCase: true, maxCases: 18 },
    );
    expect(saw).toEqual({ sampled: 6, unsampled: 6, absent: 6 });

    for (const status of [401, 403, 404, 429]) {
      wire.length = 0;
      rows.length = 0;
      const response = await fetch(origin + route, {
        headers: {
          outcome: String(status),
          "sentry-trace": remote + "-" + "b".repeat(16) + "-1",
        },
      });
      expect(response.status).toBe(status);
      await response.text();
      await Sentry.flush(1000);
      const payload = onlyTransaction();
      expect(payload.transaction).toBe(route);
      expect(payload).not.toHaveProperty("sdkProcessingMetadata");
      expect(payload.contexts.trace).toMatchObject({
        trace_id: rows.at(-1)?.trace_id,
        span_id: rows.at(-1)?.span_id,
        data: { "http.response.status_code": status },
      });
    }
    // A sibling route still inherits the caller's sampling decision. The strict
    // serializer removes the concrete URL and Axiom keeps its local IDs.
    wire.length = 0;
    rows.length = 0;
    const sibling = await fetch(origin + route + "/PRIVATE?filter=PRIVATE", {
      headers: { "sentry-trace": remote + "-" + "b".repeat(16) + "-1" },
    });
    await sibling.text();
    await Sentry.flush(1000);
    expect(onlyTransaction().contexts.trace.trace_id).toBe(remote);
    expect(rows.at(-1)?.trace_id).not.toBe(remote);
    wire.length = 0;
    const denied = await fetch(origin + route + "/PRIVATE", {
      headers: {
        outcome: "403",
        "sentry-trace": remote + "-" + "b".repeat(16) + "-1",
      },
    });
    expect(denied.status).toBe(403);
    await denied.text();
    await Sentry.flush(1000);
    expect(transactions()).toHaveLength(0);
    expect(rows.at(-1)?.trace_id).not.toBe(remote);
  } finally {
    server.close();
  }
});
