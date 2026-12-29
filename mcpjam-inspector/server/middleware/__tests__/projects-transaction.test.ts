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
const route = "/api/v1/projects";
const app = new Hono();
app.use("*", sentryRequestIdentityMiddleware);
app.use("*", requestLogContextMiddleware);
app.use("*", async (c, next) => {
  c.set("workosUserId", "user_PRIVATE");
  await next();
});
app.get(route, (c) =>
  c.text("PRIVATE", c.req.header("fail") === "1" ? 503 : 200),
);
app.post(route, (c) => c.text("PRIVATE"));
app.get(route + "/:id", (c) => c.text("PRIVATE"));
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
        Sentry.createTransport(options, async ({ body }) => {
          wire.push(
            typeof body === "string" ? body : new TextDecoder().decode(body),
          );
          return { statusCode: 200 };
        }),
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
