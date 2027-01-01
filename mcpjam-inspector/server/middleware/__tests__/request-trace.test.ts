import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { checkProperty } from "@mcpjam/testing/property";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestLogContextMiddleware } from "../request-log-context.js";
import * as logEvents from "../../utils/log-events.js";
import { logger } from "../../utils/logger.js";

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
    async flush() {}
  },
}));

beforeEach(() => {
  rows.length = 0;
  config.HOSTED_MODE = true;
  vi.stubEnv("AXIOM_TOKEN", "fixture");
  vi.stubEnv("DO_NOT_TRACK", "0");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("ENVIRONMENT", "prod");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const forged = {
  trace_id: "a".repeat(32),
  span_id: "b".repeat(16),
  parent_span_id: "c".repeat(16),
  trace_schema_version: 99,
  appVersion: "999.888.777",
};
const app = new Hono();
app.use("/api/*", requestLogContextMiddleware);
app.get("/api/:mode", (c) => {
  const mode = c.req.param("mode");
  if (mode === "health") return c.text("ok");
  if (!c.var.requestLogContext) throw new Error("missing context");
  const context = { ...c.var.requestLogContext, ...forged };
  logger.event("chat.secrets.undelivered", context, {
    ...forged,
    secretCount: 1,
    isScenarioSession: false,
  });
  if (mode === "stream")
    return c.body("ok", 200, { "Content-Type": "text/event-stream" });
  return c.text("ok", mode === "failed" ? 503 : mode === "denied" ? 403 : 200);
});

it("keeps one local root through every terminal path and ignores caller IDs", async () => {
  const version = vi.spyOn(logEvents, "resolveAppVersion");
  const report = await checkProperty(
    async (draw) => {
      const mode = draw.pick(["ok", "denied", "failed", "stream"]);
      const incoming = draw.pick([
        `00-${forged.trace_id}-${forged.span_id}-01`,
        "invalid",
        "",
      ]);
      const candidate = draw.pick([
        "3.37.0",
        "3.37.0-rc.1",
        "3.37.0-private/text",
        "3.37.0-" + "a".repeat(60),
      ]);
      version.mockReturnValue(candidate);
      const valid = candidate === "3.37.0" || candidate === "3.37.0-rc.1";
      draw.saw(valid ? "retained" : "omitted");
      draw.saw(mode);
      const request = async () => {
        rows.length = 0;
        const response = await app.request("/api/" + mode, {
          headers: { traceparent: incoming, "sentry-trace": incoming },
        });
        await response.text();
        expect(response.headers.has("traceparent")).toBe(false);
        expect(response.headers.has("sentry-trace")).toBe(false);
        expect(rows).toHaveLength(mode === "stream" ? 3 : 2);
        const root = rows[0];
        expect(root.trace_id).toMatch(/^(?!0{32}$)[a-f0-9]{32}$/);
        expect(root.span_id).toMatch(/^(?!0{16}$)[a-f0-9]{16}$/);
        expect(root.trace_id).not.toBe(forged.trace_id);
        expect(root.span_id).not.toBe(forged.span_id);
        for (const row of rows) {
          expect(row).toMatchObject({
            trace_id: root.trace_id,
            span_id: root.span_id,
            requestId: response.headers.get("x-request-id"),
            trace_schema_version: 1,
          });
          expect(row).not.toHaveProperty("parent_span_id");
          if (valid) expect(row.appVersion).toBe(candidate);
          else expect(row).not.toHaveProperty("appVersion");
        }
        expect(rows.at(-1)).toMatchObject({
          event:
            mode === "failed"
              ? "http.request.failed"
              : mode === "stream"
                ? "http.stream.closed"
                : "http.request.completed",
          statusCode: response.status,
          durationMs: expect.any(Number),
          ...(mode === "stream" ? { outcome: "completed" } : {}),
        });
        return root;
      };

      // A replay must exercise uniqueness without a previous draw.
      const first = await request();
      const second = await request();
      expect(second.trace_id).not.toBe(first.trace_id);
      expect(second.span_id).not.toBe(first.span_id);
      expect(second.requestId).not.toBe(first.requestId);
      draw.saw("distinct pair");
    },
    { everyCase: true, maxCases: 48 },
  );
  expect(report.saw).toEqual({
    "distinct pair": 48,
    ok: 12,
    denied: 12,
    failed: 12,
    stream: 12,
    retained: 24,
    omitted: 24,
  });
});

it("keeps health checks and opted-out requests out of Axiom", async () => {
  await app.request("/api/health");
  vi.stubEnv("DO_NOT_TRACK", "1");
  await app.request("/api/ok");
  expect(rows).toHaveLength(0);
});

it("keeps local and free-form logs outside the hosted trace contract", async () => {
  config.HOSTED_MODE = false;
  await app.request("/api/ok");
  config.HOSTED_MODE = true;
  logger.info("fixture", forged);
  expect(rows).toHaveLength(3);
  for (const row of rows)
    for (const key of Object.keys(forged)) expect(row).not.toHaveProperty(key);
});
