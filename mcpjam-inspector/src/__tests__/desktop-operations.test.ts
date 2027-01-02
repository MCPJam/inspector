import { afterEach, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { recordDesktopResponse } from "../../shared/desktop-response.js";
import { createDesktopOperations } from "../desktop-operations.js";
import { desktopBatch } from "../../shared/desktop-operation.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("keeps root and first renderer and server linked, never sends opt-outs, and retries with stable IDs", async () => {
  const report = await checkProperty(
    async (draw) => {
      const os = draw.pick(["win32", "darwin"]);
      const packaged = draw.pick([true, false]);
      const disable = draw.pick(["never", "before", "queued"]);
      const code = draw.pick([202, 403, 408, 503]);
      const send = vi.fn(
        async (_url: string, _options: RequestInit) =>
          new Response(null, { status: code }),
      );
      vi.stubGlobal("fetch", send);
      vi.stubEnv("DO_NOT_TRACK", disable === "before" ? "1" : "0");
      vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
      const ops = createDesktopOperations(packaged, "3.37.1", os);
      const root = ops.begin("desktop.start");
      const child = ops.begin("embedded.start", root);
      child.end("ok");
      child.end("failed");
      ops.begin("renderer.load", root).end("failed");
      root.end("ok");
      if (disable === "queued") vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "true");
      await ops.flush();
      const sent = packaged && disable === "never";
      draw.saw(sent ? "sent" : "silent");
      expect(send).toHaveBeenCalledTimes(
        sent ? (code === 503 || code === 408 ? 2 : 1) : 0,
      );
      if (!sent) return;
      const [url, options] = send.mock.calls[0];
      expect(url).toBe("https://app.mcpjam.com/tlm/desktop-operations");
      expect(options).toMatchObject({ credentials: "omit", redirect: "error" });
      const rows = desktopBatch.parse(JSON.parse(String(options.body)));
      expect(rows.map((r) => r.operation)).toEqual([
        "embedded.start",
        "renderer.load",
        "desktop.start",
      ]);
      expect(new Set(rows.map((r) => r.trace_id)).size).toBe(1);
      expect(new Set(rows.map((r) => r.span_id)).size).toBe(3);
      for (const row of rows.slice(0, 2))
        expect(row.parent_span_id).toBe(rows[2].span_id);
      expect(rows[2].parent_span_id).toBeUndefined();
      expect(rows.map((r) => r.outcome)).toEqual(["ok", "failed", "ok"]);
      if (code === 503 || code === 408) {
        draw.saw("retry");
        expect(JSON.parse(String(send.mock.calls[1][1].body))).toEqual(
          rows.map((row) => ({ ...row, retry: 1 })),
        );
      }
    },
    { everyCase: true, maxCases: 48 },
  );
  expect(report.saw).toEqual({ sent: 8, silent: 40, retry: 4 });
});

it("exports only matched requests and labels HTTP outcomes, not domain success", async () => {
  vi.stubEnv("DO_NOT_TRACK", "0");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
  const send = vi.fn(
    async (_url: string, _options: RequestInit) =>
      new Response(null, { status: 202 }),
  );
  vi.stubGlobal("fetch", send);
  const ops = createDesktopOperations(true, "3.37.1", "win32");
  const stop = ops.observe();
  recordDesktopResponse("/api/mcp/tools/execute", 200, 12);
  recordDesktopResponse("/api/mcp/connect", 408, 9);
  recordDesktopResponse("/api/mcp/chat", 200, 17, "aborted");
  recordDesktopResponse("/api/mcp/chat-v2", 200, 7, "errored");
  recordDesktopResponse("/api/mcp/tools/list", 502, 1);
  recordDesktopResponse("/api/oauth?token=PRIVATE", 400, 1);
  recordDesktopResponse("constructor", 403, 1);
  stop();
  await ops.flush();
  expect(send).toHaveBeenCalledTimes(1);
  const rows = desktopBatch.parse(
    JSON.parse(String(send.mock.calls[0][1].body)),
  );
  expect(rows.map((r) => [r.operation, r.outcome])).toEqual([
    ["embedded.tools.execute", "ok"],
    ["embedded.connect", "timeout"],
    ["embedded.chat", "cancelled"],
    ["embedded.chat", "failed"],
    ["embedded.tools.list", "server_error"],
  ]);
  expect(new Set(rows.map((r) => r.trace_id)).size).toBe(5);
});

it("keeps a bounded queue and reports failed and overflow rows on recovery", async () => {
  vi.stubEnv("DO_NOT_TRACK", "0");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
  let status = 403;
  const send = vi.fn(
    async (_url: string, _init: RequestInit) => new Response(null, { status }),
  );
  vi.stubGlobal("fetch", send);
  const ops = createDesktopOperations(true, "3.37.1", "darwin");
  for (let i = 0; i < 131; i++) ops.begin("desktop.start").end("ok");
  await ops.flush();
  expect(send).toHaveBeenCalledTimes(8);
  status = 202;
  ops.begin("desktop.start").end("ok");
  await ops.flush();
  const next = desktopBatch.parse(
    JSON.parse(String(send.mock.calls[8][1].body)),
  );
  expect(next[0].previous_drops).toBe(131);
});

it("holds a throttled batch, then rechecks consent before retry", async () => {
  vi.useFakeTimers();
  try {
    const send = vi.fn(
      async () =>
        new Response(null, { status: 429, headers: { "retry-after": "2" } }),
    );
    vi.stubGlobal("fetch", send);
    vi.stubEnv("DO_NOT_TRACK", "0");
    vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
    const ops = createDesktopOperations(true, "3.37.1", "win32");
    ops.begin("desktop.start").end("ok");
    const flushing = ops.flush();
    await vi.advanceTimersByTimeAsync(1500);
    expect(send).toHaveBeenCalledTimes(1);
    vi.stubEnv("DO_NOT_TRACK", "true");
    await vi.advanceTimersByTimeAsync(700);
    await flushing;
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("counts one initial attempt, block and terminal per renderer across repeated heartbeats", async () => {
  const report = await checkProperty(
    async (draw) => {
      const os = draw.pick(["win32", "darwin"]);
      const blocked = draw.pick([false, true]);
      const ready = draw.pick([false, true]);
      const missingReady = draw.pick([false, true]);
      const disabled = draw.pick([false, true]);
      const noise = draw.pick(["private", "wrong_stage", "extra"]);
      vi.stubEnv("DO_NOT_TRACK", disabled ? "1" : "0");
      vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
      const sent = vi.fn(
        async (_url: string, _options: RequestInit) =>
          new Response(null, { status: 202 }),
      );
      vi.stubGlobal("fetch", sent);
      const capture = vi.fn();
      const ops = createDesktopOperations(true, "3.37.1", os, capture);
      const root = ops.begin("desktop.start");
      root.attempt();
      root.attempt();
      const load = ops.begin("renderer.load", root);
      const receive = ops.firstRenderer(load);
      const reopened = ops.firstRenderer(ops.begin("renderer.load", root));
      const stage = "app_load/actor_pending";
      const message = {
        kind: "startup",
        phase: "state",
        stage,
        auth: "guest",
        version: "3.37.1",
      };
      const block = { startup_stage: stage, startup_trigger: "deadline" };
      reopened({ ...message, stage: "ready", milestone: { outcome: "ready" } });
      receive(message);
      receive({
        ...message,
        milestone:
          noise === "extra"
            ? { outcome: "blocked", ...block, extra: "private" }
            : noise === "wrong_stage"
              ? { outcome: "ready" }
              : { outcome: "blocked", ...block, startup_stage: "private" },
      });
      for (let i = 0; i < 2; i++)
        if (blocked)
          receive({ ...message, milestone: { outcome: "blocked", ...block } });
      const terminal = blocked
        ? { outcome: "recovered", ...block }
        : { outcome: "ready" };
      receive({
        ...message,
        stage: "ready",
        milestone: { ...terminal, prior_ready: true },
      });
      receive({
        ...message,
        milestone: { outcome: "blocked", ...block, prior_ready: true },
      });
      if (ready) {
        if (!missingReady)
          for (let i = 0; i < 2; i++)
            receive({ ...message, stage: "ready", milestone: terminal });
        for (let i = 0; i < 2; i++)
          receive({
            ...message,
            milestone: { ...terminal, prior_ready: true },
          });
        receive({ ...message, milestone: { outcome: "blocked", ...block } });
      }
      await ops.flush();
      expect(capture).not.toHaveBeenCalled();
      const rows = sent.mock.calls.flatMap(([, init]) =>
        desktopBatch.parse(JSON.parse(String(init.body))),
      );
      if (disabled) {
        draw.saw("silent");
        expect(rows).toEqual([]);
        return;
      }
      if (ready && missingReady) draw.saw("repaired");
      draw.saw(ready ? terminal.outcome : blocked ? "stuck" : "pending");
      expect(rows[0]).toMatchObject({
        trace_id: root.trace_id,
        span_id: root.span_id,
        operation: "desktop.start.begin",
        outcome: "started",
      });
      expect(rows.slice(1).map((r) => r.outcome)).toEqual([
        ...(blocked ? ["blocked"] : []),
        ...(ready ? [terminal.outcome] : []),
      ]);
      for (const row of rows.slice(1)) {
        expect(row).toMatchObject({
          trace_id: root.trace_id,
          parent_span_id: load.span_id,
          operation: "renderer.startup",
          ...(blocked ? block : {}),
        });
        expect(JSON.stringify(row)).not.toMatch(
          /private|guest|auth"|"version"|prior_ready/,
        );
      }
    },
    { everyCase: true, maxCases: 96 },
  );
  expect(report.cases).toBe(96);
  expect(report.skipped).toBe(0);
  expect(report.saw).toEqual({
    silent: 48,
    repaired: 12,
    pending: 12,
    stuck: 12,
    ready: 12,
    recovered: 12,
  });
});
