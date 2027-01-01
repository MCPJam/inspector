import { checkProperty, type Property } from "@mcpjam/testing/property";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { itWithClock } from "../../../client/src/test/clock";
import {
  createServerCheckMiddleware,
  type CheckCoordinator,
  type CheckDecision,
} from "../mcp-egress-rate-limit.js";
import { requestLogContextMiddleware } from "../request-log-context.js";

const rows = vi.hoisted(() => new Array<Record<string, unknown>>());
vi.mock("../../config.js", () => ({ HOSTED_MODE: true }));
vi.mock("@axiomhq/js", () => ({
  Axiom: class {
    ingest(_dataset: string, events: Record<string, unknown>[]) {
      rows.push(...events);
    }
    async flush() {}
  },
}));

beforeEach(() => {
  vi.stubEnv("AXIOM_TOKEN", "fixture");
  vi.stubEnv("DO_NOT_TRACK", "0");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("ENVIRONMENT", "prod");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const validation = "/api/web/servers/validate";
const origin = "x-mcpjam-error-origin";
const ownership = (advance: (ms: number) => Promise<void>): Property => async (draw) => {
  rows.length = 0;
  const path = draw.pick([
    validation,
    "/api/web/servers/doctor",
    "/api/web/servers/canvas/refresh",
    "/api/v1/projects/p/servers/s/validate",
    "/api/v1/projects/p/servers/s/doctor",
  ]);
  const [scenario, status, queueFailure] = draw.pick([
    ["full", 429, true],
    ["expired", 429, true],
    ["waiting", 429, true],
    ["admit-error", 503, true],
    ["poll-error", 503, true],
    ["lease-lost", 503, true],
    ["lease-threw", 503, true],
    ["downstream-threw", 503, false],
    ["forged-429", 429, false],
    ["forged-503", 503, false],
    ["preempted", 409, false],
    ["success", 200, false],
    ["upstream", 503, false],
    ["lease-preempted", 409, false],
  ] as const);
  const losesLease = scenario === "lease-lost" || scenario === "lease-threw";
  const delayed = losesLease || scenario === "lease-preempted";
  const coordinator: CheckCoordinator = async (op) => {
    const decision = (state: CheckDecision["state"]) => ({
      state,
      active: 1,
      waiting: 0,
      expiresAt: Date.now() + 30_000,
    });
    if (op === "release") return decision("released");
    if (
      scenario === "admit-error" ||
      (scenario === "poll-error" && op === "poll")
    )
      throw new Error("private-marker");
    if (scenario === "poll-error") return decision("waiting");
    if (scenario === "lease-preempted" && op === "poll")
      return decision("preempted");
    if (losesLease && op === "poll") return decision("expired");
    if (
      scenario === "full" ||
      scenario === "expired" ||
      scenario === "waiting" ||
      scenario === "preempted"
    )
      return decision(scenario);
    return decision("active");
  };
  const app = new Hono();
  app.use("/api/*", requestLogContextMiddleware);
  const check = createServerCheckMiddleware(() => coordinator);
  app.use(path, (c, next) =>
    check(c, async () => {
      await next();
      if (scenario === "downstream-threw" || scenario === "lease-threw")
        throw new Error("private-marker");
    }),
  );
  app.post(path, async (c) => {
    if (delayed) await new Promise((resolve) => setTimeout(resolve, 1_100));
    // A replaced response can carry an earlier route's origin through Hono.
    if (
      scenario === "upstream" ||
      (path === validation && (delayed || scenario === "downstream-threw"))
    ) {
      c.header(origin, "user_server");
      c.set("webErrorMeta", {
        status: 503,
        code: "INTERNAL_ERROR",
        message: "private-marker",
        origin: "user_server",
      });
      return c.json(
        {
          origin: "mcpjam",
          details: { reason: "SERVER_CHECK_QUEUE_UNAVAILABLE" },
        },
        503,
      );
    }
    if (scenario === "forged-429" || scenario === "forged-503") {
      return c.json(
        {
          code: status === 429 ? "RATE_LIMITED" : "INTERNAL_ERROR",
          message: "private-marker",
          details: {
            reason:
              status === 429
                ? "SERVER_CHECK_QUEUE_FULL"
                : "SERVER_CHECK_QUEUE_UNAVAILABLE",
          },
          origin: "mcpjam",
          normalized: { connectFailure: { origin: "mcpjam" } },
        },
        status,
      );
    }
    return c.json({ ok: true });
  });
  const response = app.request(path, {
    method: "POST",
    body: "{}",
    headers: { [origin]: "mcpjam" },
  });
  await advance(scenario === "waiting" ? 30_001 : 1_101);
  const result = await response;
  const owned = path === validation && queueFailure;
  expect(result.status).toBe(status);
  const expected = owned
    ? "mcpjam"
    : scenario === "upstream"
      ? "user_server"
      : undefined;
  expect(result.headers.get(origin)).toBe(expected ?? null);
  if (owned) expect(result.headers.get("Retry-After")).toBe("2");
  const terminal = rows.filter(
    (row) =>
      row.event === "http.request.failed" ||
      row.event === "http.request.completed",
  );
  expect(terminal).toHaveLength(1);
  expect(terminal[0]).toMatchObject({
    event: status === 503 ? "http.request.failed" : "http.request.completed",
    statusCode: status,
  });
  if (path === validation) expect(terminal[0].route).toBe(validation);
  expect(terminal[0].origin).toBe(expected);
  expect(JSON.stringify(rows)).not.toContain("private-marker");
  draw.saw(expected ?? "unattributed");
  draw.saw(scenario);
};

itWithClock("attributes only verified hosted validation queue failures in responses and strict logs", async ({ advance }) => {
  const report = await checkProperty(ownership(advance), {
    everyCase: true,
    maxCases: 70,
  });
  expect(report.cases).toBe(70);
  expect(report.saw).toEqual({
    mcpjam: 7,
    user_server: 5,
    unattributed: 58,
    full: 5,
    expired: 5,
    waiting: 5,
    "admit-error": 5,
    "poll-error": 5,
    "lease-lost": 5,
    "lease-threw": 5,
    "downstream-threw": 5,
    "forged-429": 5,
    "forged-503": 5,
    preempted: 5,
    success: 5,
    upstream: 5,
    "lease-preempted": 5,
  });
});
