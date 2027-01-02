import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { checkProperty } from "@mcpjam/testing/property";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestLogContextMiddleware } from "../request-log-context.js";
import catalog from "../../routes/v1/catalog.js";
import { logger } from "../../utils/logger.js";

enableMockTelemetry();

const { rows, config, sentry, analytics } = vi.hoisted(() => ({
  rows: new Array<Record<string, unknown>>(),
  config: { HOSTED_MODE: true },
  sentry: vi.fn(),
  analytics: vi.fn(),
}));
vi.mock("../../config.js", () => config);
vi.mock("../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "fixture",
}));
vi.mock("../../utils/analytics.js", () => ({
  captureServerEventForActor: analytics,
}));
vi.mock("@sentry/node", () => ({
  isEnabled: () => true,
  getClient: () => undefined,
  getSpanStatusFromHttpCode: () => ({ message: "ok" }),
  captureEvent: sentry,
}));
vi.mock("@axiomhq/js", () => ({
  Axiom: class {
    ingest(_dataset: string, events: Record<string, unknown>[]) {
      rows.push(...events);
    }
  },
}));

const origin = "https://rt-http.mcpjam.com";
const id = "b1773189-8e56-43fa-93f4-cc0d41415066";
const forged = "0ed27cf2-6d70-4380-a7bc-7214575b4fec";
const path = "/api/v1/projects?organizationId=private-query";
const app = new Hono();
app.use("/api/*", requestLogContextMiddleware);
app.use("/api/*", async (c, next) => {
  c.set("analyticsUserId", "fixture");
  await next();
  if (!c.var.requestLogContext) throw new Error("missing request context");
  logger.event(
    "chat.secrets.undelivered",
    { ...c.var.requestLogContext, ...{ backend_request_id: forged } },
    {
      secretCount: 1,
      isScenarioSession: false,
    },
  );
});
app.route("/api/v1", catalog);

beforeEach(() => {
  config.HOSTED_MODE = true;
  vi.stubEnv("DO_NOT_TRACK", "0");
  vi.stubEnv("AXIOM_TOKEN", "fixture");
  vi.stubEnv("ENVIRONMENT", "prod");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("CONVEX_HTTP_URL", origin);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function read(
  header: string | null,
  final: string,
  status: number,
  route = path,
  method = "GET",
) {
  rows.length = 0;
  analytics.mockClear();
  sentry.mockClear();
  const body = { items: [] };
  const upstream = vi.fn(async (target: URL, init: RequestInit) => {
    const response = Response.json(body, {
      status,
      headers: header === null ? {} : { "x-request-id": header },
    });
    Object.defineProperties(response, {
      url: {
        value:
          final === "changed"
            ? target.origin + target.pathname
            : final === "missing"
              ? ""
              : target.href,
      },
      redirected: { value: final === "redirect" },
    });
    return response;
  });
  vi.stubGlobal("fetch", upstream);
  const response = await app.request(route, {
    method,
    headers: {
      "x-request-id": forged,
      backend_request_id: forged,
      traceparent: forged,
      // A caller who need not opt in to analytics.
      "cf-ipcountry": "US",
    },
  });
  expect(response.status).toBe(status);
  if (method === "GET") expect(await response.json()).toEqual(body);
  expect(upstream).toHaveBeenCalledOnce();
  const [target, init] = upstream.mock.calls[0];
  expect(target.href).not.toContain(forged);
  expect(init.method).toBe("GET");
  expect(init.headers).toEqual({ Authorization: "Bearer fixture" });
  expect(init.body).toBeUndefined();
  const local = response.headers.get("x-request-id");
  expect(local).toBeTruthy();
  expect(local).not.toBe(id);
  expect(local).not.toBe(forged);
  expect(response.headers.has("backend_request_id")).toBe(false);
  expect(
    JSON.stringify([sentry.mock.calls, analytics.mock.calls]),
  ).not.toContain(id);
  expect(JSON.stringify(rows)).not.toContain(forged);
  expect(JSON.stringify(rows)).not.toContain("private-query");
  return local;
}

it("joins only direct production projects reads to a strict backend UUIDv4", async () => {
  const report = await checkProperty(
    async (draw) => {
      const configured = draw.pick([
        origin,
        origin + "/",
        origin + ".invalid",
        "http://rt-http.mcpjam.com",
        origin + "/custom",
        "https://fixture@rt-http.mcpjam.com",
      ]);
      const final = draw.pick(["direct", "redirect", "changed", "missing"]);
      const header = draw.pick([
        id,
        null,
        id.replace("43fa", "53fa"),
        id.replace("93f4", "73f4"),
        id + ", " + id,
        "private-token",
      ]);
      const status = draw.pick([200, 503]);
      vi.stubEnv("CONVEX_HTTP_URL", configured);
      const local = await read(header, final, status);
      expect(rows).toHaveLength(2);
      const [other, terminal] = rows;
      expect(other).not.toHaveProperty("backend_request_id");
      expect(terminal).toMatchObject({
        event:
          status === 200 ? "http.request.completed" : "http.request.failed",
        requestId: local,
        trace_id: other.trace_id,
        span_id: other.span_id,
      });
      expect(sentry).toHaveBeenCalledOnce();
      expect(analytics).toHaveBeenCalledOnce();
      const linked =
        (configured === origin || configured === origin + "/") &&
        final === "direct" &&
        header === id;
      draw.saw(linked ? "linked" : "omitted");
      if (linked) expect(terminal.backend_request_id).toBe(id);
      else expect(terminal).not.toHaveProperty("backend_request_id");
    },
    { everyCase: true, maxCases: 288, maxMs: 2000 },
  );
  expect(report.saw).toEqual({ linked: 4, omitted: 284 });
});

it("keeps opt-outs, local, staging, HEAD and adjacent reads outside the join", async () => {
  vi.stubEnv("DO_NOT_TRACK", "1");
  await read(id, "direct", 200);
  expect(rows).toHaveLength(0);
  vi.stubEnv("DO_NOT_TRACK", "0");
  config.HOSTED_MODE = false;
  await read(id, "direct", 200);
  expect(JSON.stringify(rows)).not.toContain(id);
  config.HOSTED_MODE = true;
  vi.stubEnv("ENVIRONMENT", "staging");
  await read(id, "direct", 200);
  expect(JSON.stringify(rows)).not.toContain(id);
  vi.stubEnv("ENVIRONMENT", "prod");
  await read(id, "direct", 200, path, "HEAD");
  expect(JSON.stringify(rows)).not.toContain(id);
  await read(id, "direct", 200, "/api/v1/me");
  expect(JSON.stringify(rows)).not.toContain(id);
});
