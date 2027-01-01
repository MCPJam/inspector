import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, expect, it, vi } from "vitest";
import { itWithClock } from "../../client/src/test/clock";
import { desktopBatch } from "../../shared/desktop-operation.js";
import { createDesktopOperations } from "../desktop-operations.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

itWithClock(
  "retries only locally refused startup evidence, preserving first observation time",
  async ({ advance }) => {
    const report = await checkProperty(
      async (draw) => {
        const scenario = draw.pick(["ready", "blocked", "recovered"]);
        const fill = draw.pick([0, 127, 128]);
        const repeat = draw.pick([false, true]);
        const optedOut = draw.pick([false, true]);
        vi.stubEnv("DO_NOT_TRACK", "0");
        vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
        const send = vi.fn(
          async (_url: string, _init: RequestInit) =>
            new Response(null, { status: 202 }),
        );
        vi.stubGlobal("fetch", send);
        const ops = createDesktopOperations(true, "3.37.1", "darwin");
        const root = ops.begin("desktop.start");
        root.attempt();
        await ops.flush();
        const load = ops.begin("renderer.load", root);
        const receive = ops.firstRenderer(load);
        for (let i = 0; i < fill; i++) ops.begin("embedded.connect").end("ok");
        const stage = "app_load/auth_pending";
        const message = {
          kind: "startup",
          phase: "state",
          stage,
          auth: "guest",
          version: "3.37.1",
        };
        const block = { startup_stage: stage, startup_trigger: "deadline" };
        const blocked = {
          ...message,
          milestone: { outcome: "blocked", ...block },
        };
        const milestone =
          scenario === "ready"
            ? { outcome: "ready" }
            : { outcome: "recovered", ...block };
        const terminal = { ...message, stage: "ready", milestone };
        const last =
          scenario === "blocked"
            ? blocked
            : { ...message, milestone: { ...milestone, prior_ready: true } };
        await advance(10);
        if (scenario !== "ready") receive(blocked);
        await advance(10);
        if (scenario !== "blocked") receive(terminal);
        if (repeat) receive(last);
        await ops.flush();
        await advance(15000);
        if (optedOut) vi.stubEnv("DO_NOT_TRACK", "1");
        receive(last);
        vi.stubEnv("DO_NOT_TRACK", "0");
        receive(last);
        await ops.flush();
        receive(last);
        await ops.flush();
        const rows = send.mock.calls.flatMap(([, init]) =>
          desktopBatch.parse(JSON.parse(String(init.body))),
        );
        const expected = [
          ...(scenario === "ready" ? [] : [["blocked", 10]]),
          ...(scenario === "blocked" ? [] : [[scenario, 20]]),
        ];
        const accepted = 128 - fill;
        const lost = Math.max(0, expected.length - accepted);
        const startup = rows.filter(
          (row) => row.operation === "renderer.startup",
        );
        expect(startup.map((row) => [row.outcome, row.durationMs])).toEqual(
          optedOut ? expected.slice(0, accepted) : expected,
        );
        expect(
          rows.reduce((sum, row) => sum + (row.previous_drops ?? 0), 0),
        ).toBe(lost);
        for (const row of startup) {
          expect(row.trace_id).toBe(root.trace_id);
          expect(row.parent_span_id).toBe(load.span_id);
          if (scenario !== "ready") expect(row).toMatchObject(block);
        }
        draw.saw(!lost ? "accepted" : optedOut ? "disabled" : "repaired");
      },
      { everyCase: true, maxCases: 36 },
    );
    expect(report.saw).toEqual({ accepted: 20, disabled: 8, repaired: 8 });
  },
);

it("leaves ambiguous delivery retries to the dispatcher after local acceptance", async () => {
  vi.stubEnv("DO_NOT_TRACK", "0");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
  let status = 202;
  const send = vi.fn(
    async (_url: string, _init: RequestInit) => new Response(null, { status }),
  );
  vi.stubGlobal("fetch", send);
  const ops = createDesktopOperations(true, "3.37.1", "win32");
  const root = ops.begin("desktop.start");
  root.attempt();
  await ops.flush();
  const receive = ops.firstRenderer(ops.begin("renderer.load", root));
  const heartbeat = {
    kind: "startup",
    phase: "state",
    stage: "ready",
    auth: "guest",
    version: "3.37.1",
    milestone: { outcome: "ready" },
  };
  status = 503;
  receive(heartbeat);
  await ops.flush();
  status = 202;
  receive(heartbeat);
  root.end("ok");
  await ops.flush();
  const rows = send.mock.calls.flatMap(([, init]) =>
    desktopBatch.parse(JSON.parse(String(init.body))),
  );
  expect(rows.map((row) => row.operation)).toEqual([
    "desktop.start.begin",
    "renderer.startup",
    "renderer.startup",
    "desktop.start",
  ]);
  expect(rows[2]).toEqual({ ...rows[1], retry: 1 });
  expect(rows[3].previous_drops).toBe(1);
});
