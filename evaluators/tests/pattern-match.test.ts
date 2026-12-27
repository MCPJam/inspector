import { evaluatePredicate } from "../src/index";
import {
  describeMatchExpectation,
  MAX_MATCH_PATH_CHARS,
  matchBoundsError,
  matchPathError,
  parseMatchPath,
} from "../src/predicates/pattern-match";

describe("parseMatchPath — a one-key RFC 6901 pointer", () => {
  it("reads the key after the slash", () => {
    expect(parseMatchPath("/elements")).toEqual({ ok: true, key: "elements" });
  });

  it("decodes ~1 to / and ~0 to ~", () => {
    expect(parseMatchPath("/a~1b")).toEqual({ ok: true, key: "a/b" });
    expect(parseMatchPath("/a~0b")).toEqual({ ok: true, key: "a~b" });
    expect(parseMatchPath("/~0~1")).toEqual({ ok: true, key: "~/" });
  });

  it("decodes ~1 before ~0, so ~01 is the two characters ~1", () => {
    // RFC 6901 §4: decoding ~0 first would turn "~01" into "~1" and then
    // into "/" — a key the author never wrote.
    expect(parseMatchPath("/~01")).toEqual({ ok: true, key: "~1" });
  });

  it("keeps a key that only looks like an index", () => {
    expect(parseMatchPath("/0")).toEqual({ ok: true, key: "0" });
  });

  it.each([
    ["", "omit path instead"],
    ["/", "2 to 257 characters"],
    [`/${"k".repeat(MAX_MATCH_PATH_CHARS)}`, "2 to 257 characters"],
    ["elements", 'starts with "/"'],
    ["/a/b", "exactly one top-level key"],
    ["/a/", "exactly one top-level key"],
    ["/a~2", "invalid escape"],
    ["/a~", "invalid escape"],
  ])("refuses %j (%s)", (path, message) => {
    const parsed = parseMatchPath(path);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? "" : parsed.message).toContain(message);
  });

  it("accepts a path at exactly the length limit", () => {
    const path = `/${"k".repeat(MAX_MATCH_PATH_CHARS - 1)}`;
    expect(path).toHaveLength(MAX_MATCH_PATH_CHARS);
    expect(matchPathError(path)).toBeUndefined();
  });

  it("reads an escaped key from a call's arguments", () => {
    const result = evaluatePredicate(
      { toolCalls: [{ toolName: "t", arguments: { "a/b": "Idea" } }] },
      {
        type: "toolInputMatches",
        toolName: "t",
        patterns: ["Idea"],
        path: "/a~1b",
      }
    );
    expect(result.passed).toBe(true);
  });
});

describe("counting sentences name the unit", () => {
  it.each([
    [{ min: 1, max: undefined }, "call", "at least 1 matching call(s)"],
    [{ min: 0, max: 0 }, "call", "no matching call"],
    [{ min: 2, max: 2 }, "result", "exactly 2 matching result(s)"],
    [{ min: 0, max: 3 }, "result", "at most 3 matching result(s)"],
    [{ min: 1, max: 3 }, "result", "1 to 3 matching results"],
  ] as const)("%j per %s reads %j", (bounds, unit, sentence) => {
    expect(describeMatchExpectation(bounds, unit)).toBe(sentence);
  });

  it("says which unit min 0 / max 0 refers to", () => {
    expect(matchBoundsError(0, undefined, "call")?.message).toContain(
      "no call matches"
    );
    expect(matchBoundsError(0, undefined, "result")?.message).toContain(
      "no result matches"
    );
  });
});
