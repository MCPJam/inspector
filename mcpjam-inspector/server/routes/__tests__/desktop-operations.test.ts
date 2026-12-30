import { Hono } from "hono";
import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDesktopOperations } from "../../../src/desktop-operations.js";
import { requestLogContextMiddleware } from "../../middleware/request-log-context.js";
import relay from "../relay.js";

const { rows } = vi.hoisted(() => ({
  rows: new Array<Record<string, unknown>>(),
}));
vi.mock("../../config.js", async (original) => ({
  ...(await original<typeof import("../../config.js")>()),
  HOSTED_MODE: true,
}));
vi.mock("@axiomhq/js", () => ({
  Axiom: class {
    ingest(_name: string, events: Record<string, unknown>[]) {
      rows.push(...events);
    }
    async flush() {}
  },
}));

const app = new Hono().route("/tlm", relay);
const valid = {
  trace_schema_version: 1,
  trace_id: "a".repeat(12) + "4aaa8" + "a".repeat(15),
  span_id: "b".repeat(16),
  operation: "desktop.start",
  desktop_release: "3.37.1",
  os: "win32",
  durationMs: 310,
  outcome: "ok",
};
function post(body: unknown) {
  return app.request("/tlm/desktop-operations", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
beforeEach(() => {
  vi.stubEnv("AXIOM_TOKEN", "fixture");
  vi.stubEnv("DO_NOT_TRACK", "0");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
  rows.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("carries a known dispatch through request middleware, client batch, hosted relay and Axiom adapter", async () => {
  const ops = createDesktopOperations(true, "3.37.1", "win32");
  const stop = ops.observe();
  const embedded = new Hono();
  embedded.use("/api/*", requestLogContextMiddleware);
  embedded.post("/api/mcp/tools/execute", (c) =>
    c.json({ error: "PRIVATE" }, 502),
  );
  const statuses: number[] = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const res = await app.request(new URL(url).pathname, options);
    statuses.push(res.status);
    return res;
  });
  try {
    const res = await embedded.request("/api/mcp/tools/execute?token=PRIVATE", {
      method: "POST",
      body: "PRIVATE",
    });
    expect(res.status).toBe(502);
    await ops.flush();
    expect(statuses).toEqual([202]);
    const collected = rows.filter((row) => row.event === "desktop.operation");
    expect(collected).toHaveLength(1);
    expect(collected[0]).toMatchObject({
      operation: "embedded.tools.execute",
      surface: "embedded",
      os: "win32",
      outcome: "server_error",
    });
    expect(JSON.stringify(collected)).not.toContain("PRIVATE");
  } finally {
    stop();
  }
});

it("accepts a closed desktop envelope, refuses a whole batch on untrusted fields", async () => {
  const report = await checkProperty(
    async (draw) => {
      const mutation = draw.pick([
        {},
        { url: "private" },
        { operation: "private" },
        { outcome: "private" },
        { desktop_release: "3.1.1-private" },
        { span_id: "0".repeat(16) },
        { parent_span_id: valid.span_id },
        { trace_id: "a".repeat(32) },
        { environment: "prod" },
        { durationMs: -1 },
        { os: "private" },
      ]);
      const os = draw.pick(["darwin", "win32"]);
      const allowed = !Object.keys(mutation).length;
      draw.saw(allowed ? "queued" : "rejected");
      rows.length = 0;
      const event = { ...valid, os, ...mutation };
      const res = await post([event]);
      expect(res.status).toBe(allowed ? 202 : 400);
      expect(rows).toHaveLength(allowed ? 1 : 0);
      if (allowed)
        expect(rows[0]).toMatchObject({
          ...valid,
          os,
          event: "desktop.operation",
          source: "desktop_relay",
          surface: "main",
        });
    },
    { everyCase: true, maxCases: 22, maxMs: 1000 },
  );
  expect(report.saw).toEqual({ queued: 2, rejected: 20 });
});

it("honors opt outs, bounds fanout and does not partially enqueue", async () => {
  expect((await post([valid, { ...valid, actor: "private" }])).status).toBe(
    400,
  );
  expect((await post(Array(17).fill(valid))).status).toBe(400);
  expect((await post([])).status).toBe(400);
  expect((await post(["a".repeat(18000)])).status).toBe(413);
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "true");
  expect((await post([valid])).status).toBe(403);
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
  vi.stubEnv("DO_NOT_TRACK", "1");
  expect((await post([valid])).status).toBe(403);
  expect(rows).toEqual([]);
});
