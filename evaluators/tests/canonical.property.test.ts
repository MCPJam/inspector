import { isDeepStrictEqual } from "node:util";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { canonicalJson, canonicalJsonBounded } from "../src/contract/canonical";

const STRINGS = [
  "",
  "plain",
  'quote " and \\ backslash',
  "newline\n tab\t nul\u0000 bell\u0007",
  "unicode é ü 中文",
  "emoji 😀 and a lone surrogate \ud800",
  "line separator \u2028 paragraph \u2029",
  "__proto__",
  ...["Z", "a", "é"],
];
const NUMBERS = [
  ...[0, -0, 1, -1, 0.1, 1e21, 1e-7, -1.5e-300, 123456789.123],
  ...[Number.MAX_SAFE_INTEGER, Number.MIN_VALUE],
];

/** A value JSON can hold, in the order it was built or the reverse. */
function drawValue(
  draw: Draw,
  depth = 0,
): { value: unknown; reversed: unknown } {
  const { value, reversed } = drawOnce(draw, depth);
  // One object in two places is not a circle.
  return draw.choice(9) === 9
    ? { value: [value, value], reversed: [reversed, reversed] }
    : { value, reversed };
}

function drawOnce(
  draw: Draw,
  depth: number,
): { value: unknown; reversed: unknown } {
  const kind = depth > 3 ? draw.choice(3) : draw.choice(5);
  if (kind < 4) {
    const value = [
      () => null,
      () => draw.choice(1) === 1,
      () => draw.pick(NUMBERS),
      () => draw.pick(STRINGS),
    ][kind]!();
    return { value, reversed: value };
  }
  if (kind === 4) {
    const items = draw.list(4, () =>
      draw.choice(9) === 9
        ? { value: undefined, reversed: undefined }
        : drawValue(draw, depth + 1),
    );
    const value = items.map((item) => item.value);
    const reversed = items.map((item) => item.reversed);
    // Trailing holes read as undefined.
    if (draw.choice(9) === 9) value.length = reversed.length += 2;
    return { value, reversed };
  }
  const entries = draw.list(4, () => {
    const item = draw.choice(9) === 9 ? undefined : drawValue(draw, depth + 1);
    return [draw.pick(STRINGS), item] as const;
  });
  const build = (list: typeof entries, side: "value" | "reversed") => {
    const record: Record<string, unknown> = Object.create(
      draw.choice(9) === 9 ? null : Object.prototype,
    );
    for (const [key, item] of list)
      Object.defineProperty(record, key, {
        value: item?.[side],
        enumerable: true,
        configurable: true,
        writable: true,
      });
    return record;
  };
  const once = [...new Map(entries)];
  return {
    value: build(once, "value"),
    reversed: build([...once].reverse(), "reversed"),
  };
}

describe("canonicalJson", () => {
  // Stored hashes depend on this exact text, in every locale.
  it("sorts keys by code unit and keeps every array slot", () => {
    const value = {
      é: "x",
      a: { y: undefined, b: [{ d: 1, c: 2 }] },
      z: Object.assign([1], { 2: 3 }),
      Z: -0,
    };
    const json = '{"Z":0,"a":{"b":[{"c":2,"d":1}]},"z":[1,null,3],"é":"x"}';
    expect(canonicalJson(value)).toBe(json);
    expect(canonicalJsonBounded(value, Infinity)).toEqual({ ok: true, json });
  });

  it("says what JSON says, whatever order the keys were written in", async () => {
    await checkProperty(
      (draw) => {
        const { value, reversed } = drawValue(draw);
        const text = canonicalJson(value);
        draw.note(text);
        if (canonicalJson(reversed) !== text) return "key order never matters";
        if (canonicalJson(JSON.parse(text)) !== text)
          return "reading it back changes nothing";
        const same = JSON.parse(JSON.stringify(value));
        if (!isDeepStrictEqual(JSON.parse(text), same))
          return "it holds what JSON holds";
      },
      { runs: 3_000, seed: 1 },
    );
  });

  it("is written byte for byte by the bounded writer, or not at all", async () => {
    await checkProperty(
      (draw) => {
        const { value } = drawValue(draw);
        const json = canonicalJson(value);
        draw.note(json);
        for (const budget of [json.length, json.length + 1, Infinity]) {
          const got = canonicalJsonBounded(value, budget);
          if (!got.ok || got.json !== json) return "what fits is the same";
        }
        const short = canonicalJsonBounded(value, json.length - 1);
        if (short.ok || short.reason !== "overBudget")
          return "one character less is refused, not cut";
      },
      { runs: 3_000, seed: 2 },
    );
  });
});
