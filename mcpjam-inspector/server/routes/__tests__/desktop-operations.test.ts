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

it("carries one primary attempt through the real relay before any terminal span, then links first-document recovery", async () => {
  const ops = createDesktopOperations(true, "3.37.1", "darwin");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
    app.request(new URL(url).pathname, init),
  );
  const start = ops.begin("desktop.start");
  start.attempt();
  await ops.flush();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    operation: "desktop.start.begin",
    trace_id: start.trace_id,
    span_id: start.span_id,
    outcome: "started",
    surface: "main",
    durationMs: 0,
  });
  const load = ops.begin("renderer.load", start);
  const receive = ops.firstRenderer(load);
  const block = {
    startup_stage: "app_load/guest_session_failed",
    startup_trigger: "failure",
  };
  const message = {
    kind: "startup",
    phase: "state",
    stage: block.startup_stage,
    auth: "guest",
    version: "3.37.1",
    milestone: { outcome: "blocked", ...block },
  };
  receive({ ...message, version: "3.37.0" });
  receive({ ...message, operationId: "private" });
  receive(message);
  load.end("ok");
  start.end("ok");
  receive({ ...message, stage: "ready", milestone: { outcome: "ready" } });
  receive({
    ...message,
    stage: "ready",
    milestone: { outcome: "recovered", ...block, startup_trigger: "deadline" },
  });
  receive({
    ...message,
    stage: "ready",
    milestone: { outcome: "recovered", ...block },
  });
  await ops.flush();
  expect(rows.map((r) => r.outcome)).toEqual([
    "started",
    "blocked",
    "ok",
    "ok",
    "recovered",
  ]);
  expect(rows[3]).toMatchObject({
    operation: "desktop.start",
    span_id: start.span_id,
  });
  for (const i of [1, 4])
    expect(rows[i]).toMatchObject({
      operation: "renderer.startup",
      surface: "renderer",
      trace_id: start.trace_id,
      parent_span_id: load.span_id,
      ...block,
    });
  expect(JSON.stringify(rows)).not.toContain("private");
});

it("rejects impossible milestone fields even if the client bypasses the sender", async () => {
  const direct = {
    ...valid,
    operation: "renderer.startup",
    parent_span_id: "8" + "a".repeat(15),
    outcome: "ready",
  };
  const block = {
    startup_stage: "app_load/auth_pending",
    startup_trigger: "deadline",
  };
  for (const row of [
    { ...valid, outcome: "started" },
    { ...valid, operation: "desktop.start.begin", outcome: "started" },
    { ...valid, ...block },
    { ...direct, ...block },
    { ...direct, parent_span_id: undefined },
    { ...direct, outcome: "blocked" },
    { ...direct, outcome: "recovered", ...block, startup_stage: "private" },
    { ...direct, outcome: "recovered", ...block, startup_trigger: "private" },
  ])
    expect((await post([row])).status).toBe(400);
  expect(rows).toEqual([]);
  expect((await post([direct])).status).toBe(202);
  expect(rows).toHaveLength(1);
});
