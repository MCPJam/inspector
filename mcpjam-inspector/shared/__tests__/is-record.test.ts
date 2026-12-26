import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import { asRecord, isPlainRecord, isRecord } from "../is-record";

function json(draw: Draw, depth = 3): unknown {
  const kind = draw.pick(["null", "scalar", "list", "object"]);
  if (kind === "null") return null;
  if (kind === "scalar") return draw.pick(["", "{}", 0, 1, false, true]);
  const child = () => (depth > 0 ? json(draw, depth - 1) : null);
  if (kind === "list") return draw.list(3, child);
  return Object.fromEntries(
    draw.list(3, () => [draw.pick(["a", "length", "__proto__"]), child()]),
  );
}

it("accepts exactly the JSON values written with braces", async () => {
  const report = await checkProperty(
    (draw) => {
      const text = JSON.stringify(json(draw));
      draw.note(text);
      const value: unknown = JSON.parse(text);
      const braces = text.startsWith("{");
      draw.saw(braces ? "object" : "other");
      if (isRecord(value) !== braces) return "isRecord follows the braces";
      if (isPlainRecord(value) !== braces) return "isPlainRecord follows them";
      if (asRecord(value) !== (braces ? value : undefined))
        return "asRecord returns the same object, or nothing";
    },
    { runs: 1_000, seed: 1 },
  );
  expect(report.saw.object).toBeGreaterThan(200);
  expect(report.saw.other).toBeGreaterThan(200);
});

class Point {
  x = 1;
}

/** What JSON cannot make. This is where the two checks differ. */
it.each([
  ["no prototype", Object.create(null), true, true],
  ["class instance", new Point(), true, false],
  ["inherits fields", Object.create({ x: 1 }), true, false],
  ["Date", new Date(0), true, false],
  ["Map", new Map(), true, false],
  ["Error", new Error("x"), true, false],
  ["bytes", new Uint8Array(1), true, false],
  ["array subclass", new (class extends Array {})(), false, false],
  ["function", () => 1, false, false],
  ["class", Point, false, false],
  ["undefined", undefined, false, false],
  ["symbol", Symbol("x"), false, false],
])("%s", (_name, value: unknown, record, plain) => {
  expect(isRecord(value)).toBe(record);
  expect(asRecord(value)).toBe(record ? value : undefined);
  expect(isPlainRecord(value)).toBe(plain);
});
