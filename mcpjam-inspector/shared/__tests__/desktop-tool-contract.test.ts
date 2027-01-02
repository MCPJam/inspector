import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import { desktopBatch, desktopSurfaces } from "../desktop-operation.js";

const base = {
  trace_schema_version: 1,
  trace_id: "0123456789ab4cde8123456789abcdef",
  span_id: "8bbbbbbbbbbbbbbb",
  desktop_release: "3.39.0",
  os: "win32",
};
const transport = {
  ...base,
  span_id: "9aaaaaaaaaaaaaaa",
  operation: "embedded.tools.execute",
  durationMs: 45,
  outcome: "server_error",
};

it("accepts a retried Windows dispatch without losing its HTTP sibling", () => {
  const batch = [
    transport,
    {
      ...base,
      operation: "embedded.tool.begin",
      outcome: "started",
      durationMs: 0,
    },
    {
      ...base,
      operation: "embedded.tool.dispatch",
      outcome: "failed",
      durationMs: 27,
    },
  ].map((row) => ({ ...row, retry: 1 }));
  expect(desktopBatch.parse(batch)).toEqual(batch);
  expect(desktopSurfaces["embedded.tool.begin"]).toBe("embedded");
  expect(desktopSurfaces["embedded.tool.dispatch"]).toBe("embedded");
});

it("allows only Windows dispatch markers with the fields emitted at that stage", async () => {
  const { saw, cases, skipped } = await checkProperty(
    (draw) => {
      const operation = draw.pick([
        "embedded.tool.begin",
        "embedded.tool.dispatch",
      ]);
      const os = draw.pick(["win32", "darwin", "linux"]);
      const outcome = draw.pick([
        "started",
        "ok",
        "failed",
        "timeout",
        "cancelled",
        "client_error",
        "server_error",
        "ready",
        "blocked",
        "recovered",
      ]);
      const durationMs = draw.pick([0, 15]);
      const extra = draw.pick([
        {},
        { parent_span_id: transport.span_id },
        { startup_trigger: "deadline" },
        { toolName: "private" },
      ]);
      const retry = draw.pick([{}, { retry: 1 }]);
      const row = {
        ...base,
        operation,
        outcome,
        os,
        durationMs,
        ...extra,
        ...retry,
      };
      const begin = operation === "embedded.tool.begin";
      const valid =
        os === "win32" &&
        Object.keys(extra).length === 0 &&
        (begin
          ? durationMs === 0 && outcome === "started"
          : ["ok", "failed", "timeout", "cancelled"].includes(outcome));
      const previous = { ...transport, os };
      const batch = [previous, row];
      draw.saw(!valid ? "refused" : begin ? "begin" : "dispatch");
      expect(desktopBatch.safeParse([previous]).success).toBe(true);
      const parsed = desktopBatch.safeParse(batch);
      expect(parsed.success).toBe(valid);
      if (parsed.success) expect(parsed.data).toEqual(batch);
    },
    { everyCase: true, maxCases: 960 },
  );
  expect({ cases, skipped, saw }).toEqual({
    cases: 960,
    skipped: 0,
    saw: { begin: 2, dispatch: 16, refused: 942 },
  });
});
