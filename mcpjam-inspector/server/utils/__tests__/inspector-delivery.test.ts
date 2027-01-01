import { createHmac } from "node:crypto";
import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { desktopBatch } from "../../../shared/desktop-operation.js";
import { createDesktopOperations } from "../../../src/desktop-operations.js";
import { Hono } from "hono";
import { z } from "zod";
import type { RequestLogContext } from "../log-events.js";

const mocks = vi.hoisted(() => ({ hosted: true, ingest: vi.fn() }));
vi.mock("../../config.js", () => ({
  get HOSTED_MODE() {
    return mocks.hosted;
  },
}));
vi.mock("@axiomhq/js", () => ({
  Axiom: class {
    ingest = mocks.ingest;
    flush = async () => undefined;
  },
}));
vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

const key = "ab".repeat(32);
const send = vi.fn<typeof fetch>();
const context: RequestLogContext = {
  event: "http.request.completed",
  timestamp: "2026-01-01T00:00:00.000Z",
  environment: "prod",
  release: null,
  component: "http",
  requestId: "ab5fb35f-4604-4d5b-8724-fd2e69539cbe",
  route: "/api/web/*",
  method: "GET",
  authType: "unknown",
};
const desktop = {
  trace_schema_version: 1,
  trace_id: context.requestId.replaceAll("-", ""),
  span_id: "8abcdef123456789",
  desktop_release: "3.39.0",
  durationMs: 0,
  operation: "embedded.connect",
  os: "win32",
  outcome: "ok",
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  mocks.hosted = true;
  mocks.ingest.mockReset();
  send.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", send);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("ENVIRONMENT", "prod");
  vi.stubEnv("RAILWAY_ENVIRONMENT_NAME", "production");
  vi.stubEnv("AXIOM_TOKEN", "test-token");
  vi.stubEnv("DO_NOT_TRACK", "");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "");
  vi.stubEnv("JAMOS_INSPECTOR_KEY", key);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function snapshot(index: number) {
  const [url, init] = send.mock.calls[index];
  expect(url).toBe("https://jamos.mcpjam.com/telemetry/inspector-v1");
  expect(init).toMatchObject({ method: "POST", redirect: "error" });
  expect(new Headers(init?.headers).get("content-type")).toBe(
    "application/json",
  );
  expect(JSON.stringify(init)).not.toContain(key);
  const records = z
    .array(z.object({ payload: z.string(), signature: z.string() }).strict())
    .length(15)
    .parse(JSON.parse(String(init?.body)));
  const rows = records.map(({ payload, signature }) => {
    expect(signature).toBe(
      createHmac("sha256", key).update(payload).digest("hex"),
    );
    return z
      .object({
        event: z.literal("inspector_delivery_v1"),
        at: z.string().datetime(),
        boot: z.string().uuid(),
        component: z.enum([
          "inspector",
          "desktop_darwin",
          "desktop_win32",
          "desktop_linux",
        ]),
        counter: z.enum([
          "completed_total",
          "failed_total",
          "refused_total",
          "retried_total",
        ]),
        value: z.number().int().nonnegative(),
      })
      .strict()
      .parse(JSON.parse(payload));
  });
  expect(new Set(rows.map((row) => row.at)).size).toBe(1);
  expect(new Set(rows.map((row) => row.boot)).size).toBe(1);
  const counts = Object.fromEntries(
    rows.map((row) => [row.component + "." + row.counter, row.value]),
  );
  expect(Object.keys(counts)).toHaveLength(15);
  return { counts, boot: rows[0].boot, at: rows[0].at };
}

it("retains totals across lost acknowledgements and HTTP errors even when Axiom stalls or throws", async () => {
  const { logger, startInspectorDelivery, queueDesktopOperations } =
    await import("../logger.js");
  startInspectorDelivery();
  startInspectorDelivery();
  send
    .mockRejectedValueOnce(new Error("ack lost"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  const initial = snapshot(0);
  expect(Object.values(initial.counts).every((n) => n === 0)).toBe(true);
  const rejection = Promise.reject(new Error("ingest rejected"));
  const checkRejection = expect(rejection).rejects.toThrow("ingest rejected");
  mocks.ingest
    .mockImplementationOnce(() => {
      throw new Error("offline");
    })
    .mockReturnValueOnce(rejection)
    .mockReturnValue(new Promise(() => {}));
  expect(() =>
    logger.event("http.request.completed", context, { statusCode: 424 }),
  ).toThrow("offline");
  logger.event("http.request.failed", context, {
    statusCode: 503,
    errorCode: "unknown",
    errorMessage: "private",
  });
  await checkRejection;
  logger.event("http.request.completed", context, { statusCode: 401 });
  logger.event("http.stream.opened", context, { statusCode: 200 });
  for (const outcome of ["aborted", "errored", "completed"] as const) {
    logger.event("http.stream.closed", context, {
      statusCode: 200,
      durationMs: 1,
      outcome,
    });
  }
  expect(queueDesktopOperations([{ ...desktop, os: "other" }])).toBe(400);
  expect(queueDesktopOperations([{ ...desktop, raw: "private" }])).toBe(400);
  expect(
    queueDesktopOperations([
      desktop,
      { ...desktop, os: "darwin", outcome: "timeout" },
      { ...desktop, os: "linux", outcome: "cancelled" },
    ]),
  ).toBe(202);
  await vi.advanceTimersByTimeAsync(30000);
  const second = snapshot(1);
  expect(second.boot).toBe(initial.boot);
  expect(Date.parse(second.at) - Date.parse(initial.at)).toBe(30000);
  expect(second.counts).toEqual({
    ...initial.counts,
    "inspector.completed_total": 1,
    "inspector.failed_total": 3,
    "inspector.refused_total": 2,
    "desktop_win32.completed_total": 1,
    "desktop_darwin.failed_total": 1,
    "desktop_linux.refused_total": 1,
  });
  logger.event("http.request.completed", context, { statusCode: 200 });
  await vi.advanceTimersByTimeAsync(30000);
  expect(snapshot(2).counts).toEqual({
    ...second.counts,
    "inspector.completed_total": 2,
  });
  await vi.advanceTimersByTimeAsync(30000);
  expect(snapshot(3).counts).toEqual(snapshot(2).counts);
  expect(send).toHaveBeenCalledTimes(4);
  expect(mocks.ingest).toHaveBeenCalledTimes(9);
  await logger.flush();
  const calls = send.mock.calls.length;
  await vi.advanceTimersByTimeAsync(60000);
  expect(send).toHaveBeenCalledTimes(calls);
});

it("requires an explicit production server, exact literal key and active tracking", async () => {
  const {
    startInspectorDelivery,
    logger,
    silenceLoggerForEmbeddedUse,
    queueDesktopOperations,
  } = await import("../logger.js");
  for (const [name, value] of [
    ["NODE_ENV", "test"],
    ["ENVIRONMENT", "staging"],
    ["ENVIRONMENT", ""],
    ["RAILWAY_ENVIRONMENT_NAME", "preview"],
    ["JAMOS_INSPECTOR_KEY", ""],
    ["JAMOS_INSPECTOR_KEY", key.toUpperCase()],
    ["JAMOS_INSPECTOR_KEY", key + "\n"],
    ["JAMOS_INSPECTOR_KEY", key.slice(1)],
    ["DO_NOT_TRACK", "1"],
    ["MCPJAM_TELEMETRY_DISABLED", "true"],
  ]) {
    const old = process.env[name];
    vi.stubEnv(name, value);
    startInspectorDelivery();
    vi.stubEnv(name, old);
  }
  mocks.hosted = false;
  startInspectorDelivery();
  mocks.hosted = true;
  await vi.advanceTimersByTimeAsync(30000);
  expect(send).not.toHaveBeenCalled();
  startInspectorDelivery();
  vi.stubEnv("DO_NOT_TRACK", "1");
  expect(queueDesktopOperations([desktop])).toBe(403);
  logger.event("http.request.completed", context, { statusCode: 200 });
  await vi.advanceTimersByTimeAsync(30000);
  expect(send).toHaveBeenCalledTimes(1);
  vi.stubEnv("DO_NOT_TRACK", "");
  await vi.advanceTimersByTimeAsync(30000);
  expect(snapshot(1).counts).toEqual(snapshot(0).counts);
  silenceLoggerForEmbeddedUse();
  await logger.flush();
  expect(send).toHaveBeenCalledTimes(2);
});

it("counts actual Hono terminals exactly once without Axiom, and never counts open or health probes", async () => {
  vi.stubEnv("AXIOM_TOKEN", "");
  const { startInspectorDelivery, queueDesktopOperations, logger } =
    await import("../logger.js");
  const { requestLogContextMiddleware } =
    await import("../../middleware/request-log-context.js");
  const app = new Hono();
  app.use("/api/*", requestLogContextMiddleware);
  app.get("/api/health", (c) => c.text("ok"));
  app.get("/api/dependency", (c) => c.text("unavailable", 424));
  app.get("/api/error", (c) => c.text("error", 502));
  app.get("/api/denied", (c) => c.text("denied", 403));
  app.get("/api/stream/:mode", (c) => {
    const mode = c.req.param("mode");
    return c.body(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (mode === "error") controller.error(new Error("producer stopped"));
          else if (mode === "ok") controller.close();
        },
      }),
      200,
      { "Content-Type": "text/event-stream" },
    );
  });
  startInspectorDelivery();
  for (const path of ["health", "dependency", "error", "denied", "stream/ok"])
    await (await app.request("/api/" + path)).text();
  await expect((await app.request("/api/stream/error")).text()).rejects.toThrow(
    "producer stopped",
  );
  await (await app.request("/api/stream/abort")).body?.cancel();
  expect(queueDesktopOperations([desktop])).toBe(503);
  await vi.advanceTimersByTimeAsync(30000);
  expect(snapshot(1).counts).toEqual({
    ...snapshot(0).counts,
    "inspector.completed_total": 1,
    "inspector.failed_total": 3,
    "inspector.refused_total": 2,
    "desktop_win32.completed_total": 1,
  });
  expect(mocks.ingest).not.toHaveBeenCalled();
  await logger.flush();
});

it("aborts a stalled transport, resumes and flushes on shutdown", async () => {
  const { startInspectorDelivery, logger } = await import("../logger.js");
  send.mockImplementationOnce(
    (_url, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("timeout")),
        ),
      ),
  );
  startInspectorDelivery();
  await vi.advanceTimersByTimeAsync(1000);
  expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(29000);
  expect(send).toHaveBeenCalledTimes(2);
  logger.event("http.request.completed", context, { statusCode: 204 });
  await vi.advanceTimersByTimeAsync(100);
  await logger.flush();
  await logger.flush();
  expect(send).toHaveBeenCalledTimes(3);
  expect(snapshot(2).counts["inspector.completed_total"]).toBe(1);
});

it("partitions each validated desktop operation on every supported OS", async () => {
  const { createInspectorDelivery } = await import("../inspector-delivery.js");

  const parent_span_id = "9abcdef123456789";
  const startup = { operation: "renderer.startup", parent_span_id };
  const blocked = {
    ...startup,
    startup_trigger: "failure",
    startup_stage: "app_load/guest_session_failed",
  };
  const refused = {
    ...blocked,
    outcome: "blocked",
    startup_stage: "app_load/guest_session_refused",
  };
  const report = await checkProperty(
    async (draw) => {
      const os = draw.pick(["win32", "darwin", "linux"]);
      const [fields, expected] = draw.pick([
        [{ outcome: "ok" }, "completed"],
        [{ outcome: "timeout" }, "failed"],
        [{ outcome: "cancelled" }, "refused"],
        [{ outcome: "server_error" }, "failed"],
        [{ outcome: "client_error" }, "refused"],
        [{ outcome: "failed" }, "failed"],
        [{ outcome: "started", operation: "desktop.start.begin" }, "excluded"],
        [{ ...startup, outcome: "ready" }, "completed"],
        [{ ...blocked, outcome: "recovered" }, "completed"],
        [{ ...blocked, outcome: "blocked" }, "failed"],
        [refused, "refused"],
      ] as const);
      send.mockClear();
      const delivery = createInspectorDelivery(() => false);
      const retry = draw.pick([true, false]);
      const row = { ...desktop, os, ...fields };
      delivery?.desktop(
        desktopBatch.parse([retry ? { ...row, retry: 1 } : row]),
      );
      await vi.advanceTimersByTimeAsync(30000);
      const counters = snapshot(0).counts;
      const kind = retry ? "retried" : expected;
      if (kind !== "excluded") counters[`desktop_${os}.${kind}_total`] = 1;
      expect(snapshot(1).counts).toEqual(counters);
      await delivery?.stop();
      draw.saw(kind);
      draw.saw(os);
    },
    { everyCase: true, maxCases: 66 },
  );
  const systems = { win32: 22, darwin: 22, linux: 22 };
  const outcomes = {
    completed: 9,
    excluded: 3,
    retried: 33,
    failed: 12,
    refused: 9,
  };
  expect(report.saw).toEqual({ ...systems, ...outcomes });
});

it.each(["503", "timeout"])(
  "counts one desktop terminal after %s resends",
  async (mode) => {
    if (mode === "503") vi.stubEnv("AXIOM_TOKEN", "");
    const { startInspectorDelivery, queueDesktopOperations, logger } =
      await import("../logger.js");
    startInspectorDelivery();
    const ops = createDesktopOperations(true, "3.39.0", "darwin");
    const relay: typeof fetch = async (_url, init) => {
      const rows = desktopBatch.parse(JSON.parse(String(init?.body)));
      const status = queueDesktopOperations(rows);
      if (mode === "timeout" && !rows[0].retry)
        throw new Error("lost response");
      return new Response(null, { status });
    };
    for (let i = 0; i < 4; i++) send.mockImplementationOnce(relay);
    const start = ops.begin("desktop.start");
    start.attempt();
    start.end("ok");
    await ops.flush();
    expect(send).toHaveBeenCalledTimes(5);
    expect(mocks.ingest).toHaveBeenCalledTimes(mode === "timeout" ? 4 : 0);
    if (mode === "timeout") {
      const { trace_id, span_id } = start;
      expect(mocks.ingest.mock.calls[3][1]).toMatchObject([
        { trace_id, span_id, retry: 1 },
      ]);
    }
    await vi.advanceTimersByTimeAsync(30000);
    expect(snapshot(5).counts).toEqual({
      ...snapshot(0).counts,
      "desktop_darwin.completed_total": 1,
      "desktop_darwin.retried_total": 2,
    });
    await logger.flush();
  },
);

it("moves exactly the counter an HTTP terminal earns, and none for excluded events", async () => {
  const { createInspectorDelivery } = await import("../inspector-delivery.js");

  const report = await checkProperty(
    async (draw) => {
      const [statusCode, byStatus] = draw.pick([
        [undefined, "excluded"],
        ["200", "excluded"],
        [200.5, "excluded"],
        [99, "excluded"],
        [600, "excluded"],
        [100, "completed"],
        [399, "completed"],
        [400, "refused"],
        [423, "refused"],
        [424, "failed"],
        [425, "refused"],
        [498, "refused"],
        [499, "refused"],
        [500, "failed"],
        [599, "failed"],
      ] as const);
      const [event, outcome] = draw.pick([
        ["http.request.completed", undefined],
        ["http.request.failed", undefined],
        ["http.stream.closed", "completed"],
        ["http.stream.closed", "aborted"],
        ["http.stream.closed", "errored"],
        ["http.stream.closed", undefined],
        ["http.stream.opened", undefined],
      ] as const);
      let kind: "completed" | "failed" | "refused" | "excluded" = byStatus;
      if (event === "http.stream.opened") kind = "excluded";
      else if (event === "http.stream.closed" && byStatus !== "excluded") {
        if (outcome === "aborted") kind = "refused";
        else if (outcome === "errored" && statusCode !== 499) kind = "failed";
        // Without a known ending, only the status can still show a problem.
        else if (!outcome && byStatus !== "failed" && statusCode !== 499)
          kind = "excluded";
      }
      send.mockClear();
      const delivery = createInspectorDelivery(() => false);
      delivery?.http({ event, statusCode, outcome });
      await vi.advanceTimersByTimeAsync(30000);
      const counters = snapshot(0).counts;
      if (kind !== "excluded") counters[`inspector.${kind}_total`] = 1;
      expect(snapshot(1).counts).toEqual(counters);
      await delivery?.stop();
      draw.saw(kind);
    },
    { everyCase: true, maxCases: 105 },
  );
  expect(report.saw).toEqual({
    completed: 6,
    failed: 21,
    refused: 27,
    excluded: 51,
  });
});

it("leaves every counter unchanged while the configuration is disabled", async () => {
  const { createInspectorDelivery } = await import("../inspector-delivery.js");

  const report = await checkProperty(
    async (draw) => {
      const [name, value] = draw.pick([
        [undefined, undefined],
        ["opt-out callback", undefined],
        ["hosted mode", undefined],
        ["NODE_ENV", "test"],
        ["ENVIRONMENT", "staging"],
        ["ENVIRONMENT", undefined],
        ["RAILWAY_ENVIRONMENT_NAME", "preview"],
        ["DO_NOT_TRACK", "1"],
        ["MCPJAM_TELEMETRY_DISABLED", "true"],
      ] as const);
      const afterStart = draw.pick([true, false]);
      let silenced = false;
      const toggle = (off: boolean) => {
        if (name === "opt-out callback") silenced = off;
        else if (name === "hosted mode") mocks.hosted = !off;
        else if (name && off) vi.stubEnv(name, value);
      };
      const restore = () => {
        silenced = false;
        mocks.hosted = true;
        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("ENVIRONMENT", "prod");
        vi.stubEnv("RAILWAY_ENVIRONMENT_NAME", "production");
        vi.stubEnv("DO_NOT_TRACK", "");
        vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "");
      };
      send.mockClear();
      toggle(!afterStart);
      const delivery = createInspectorDelivery(() => silenced);
      toggle(afterStart);
      delivery?.http({ event: "http.request.completed", statusCode: 200 });
      delivery?.desktop(desktopBatch.parse([desktop]));
      restore();
      await vi.advanceTimersByTimeAsync(30000);
      if (name && !afterStart) {
        expect(delivery).toBeUndefined();
        expect(send).not.toHaveBeenCalled();
        draw.saw("never started");
      } else {
        const counters = snapshot(0).counts;
        if (!name) {
          counters["inspector.completed_total"] = 1;
          counters["desktop_win32.completed_total"] = 1;
        }
        expect(snapshot(1).counts).toEqual(counters);
        draw.saw(name ? "ignored" : "counted");
      }
      await delivery?.stop();
    },
    { everyCase: true, maxCases: 18 },
  );
  expect(report.saw).toEqual({ "never started": 8, ignored: 8, counted: 2 });
});
