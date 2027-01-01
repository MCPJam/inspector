import { checkProperty } from "@mcpjam/testing/property";
import { SdkErrorCode, SdkHttpError } from "@modelcontextprotocol/client";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildStrictLogRow } from "../../../shared/strict-log.js";
import {
  mapTargetServerError,
  webErrorFromRoute,
} from "../../routes/web/errors.js";
import { requestLogContextMiddleware } from "../request-log-context.js";

const { rows } = vi.hoisted(() => ({
  rows: new Array<Record<string, unknown>>(),
}));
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
  vi.stubEnv("AXIOM_TOKEN", "fixture");
  vi.stubEnv("DO_NOT_TRACK", "0");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("ENVIRONMENT", "prod");
});
afterEach(() => vi.unstubAllEnvs());

const upstream = "UPSTREAM_HTTP_ERROR";
const marker = "private.invalid";
const validation = "/api/web/servers/validate";

it("preserves a server's HTTP answer in the failed request sent to Axiom", async () => {
  const app = new Hono();
  app.use("/api/*", requestLogContextMiddleware);
  app.post(validation, (c) => {
    const failure = new SdkHttpError(
      SdkErrorCode.ClientHttpNotImplemented,
      "Error POSTing to endpoint (HTTP 500 Internal Server Error): " + marker,
      { status: 500, statusText: "Internal Server Error", text: marker },
    );
    return webErrorFromRoute(c, mapTargetServerError(failure));
  });
  const response = await app.request(validation, { method: "POST" });
  expect(response.status).toBe(424);
  expect(await response.json()).toMatchObject({ code: upstream });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    event: "http.request.failed",
    route: validation,
    statusCode: 424,
    errorCode: upstream,
  });
  expect(rows[0].fingerprint).toContain(":" + upstream);
  expect(JSON.stringify(rows)).not.toContain(marker);
});

it("admits only the web dependency failure label in its own context", async () => {
  const { cases, saw } = await checkProperty(
    (draw) => {
      const event = draw.pick([
        "http.request.failed",
        "http.request.completed",
        "route.operation.failed",
      ]);
      const route = draw.pick([
        validation,
        "/api/web/tools/list",
        "/api/v1/projects",
        "/api/web/" + marker,
      ]);
      const statusCode = draw.pick([424, 502]);
      const errorCode = draw.pick([
        upstream,
        upstream + marker,
        "SERVER_UNREACHABLE",
      ]);
      const row = buildStrictLogRow(
        event,
        { method: "POST", route },
        { statusCode, errorCode },
      );
      const allowed =
        errorCode === upstream &&
        statusCode === 424 &&
        event === "http.request.failed" &&
        (route === validation || route === "/api/web/tools/list");
      const control = errorCode === "SERVER_UNREACHABLE";
      draw.saw(allowed ? "retained" : control ? "control" : "omitted");
      const expected = control || allowed ? errorCode : undefined;
      expect(row.errorCode).toBe(
        expected ?? (event.endsWith(".failed") ? "unknown" : undefined),
      );
      expect(row.fingerprint).toContain(":" + (expected ?? "none"));
      expect(JSON.stringify(row)).not.toContain(marker);
    },
    { everyCase: true, maxCases: 72 },
  );
  expect(cases).toBe(72);
  expect(saw).toEqual({ retained: 2, control: 24, omitted: 46 });
});
