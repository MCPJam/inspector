import { checkProperty } from "@mcpjam/testing/property";
import { evaluatePredicate, predicateSchema } from "../src/index";
import type { IterationTranscript, Predicate } from "../src/predicates/types";
import {
  compileMatchPatterns,
  encodeCallSubject,
  encodeResultSubject,
  MATCH_PATH_PATTERN,
  MATCH_PATTERN_FLAGS,
  matchBoundsError,
  matchPathError,
  matchPathFromKey,
  matchVerdict,
  parseMatchPath,
} from "../src/predicates/pattern-match";

const show = (value: unknown) => JSON.stringify(value);

const NOTHING_HAPPENED: IterationTranscript = {
  toolCalls: [],
  toolResults: [],
  capture: {
    toolResults: "complete",
    toolCallTimings: "absent",
    toolInventory: "absent",
  },
};

describe("rules", () => {
  it("are graded exactly when the schema would have stored them", async () => {
    // A rule can arrive without passing the schema. The two checks are written
    // apart, so each has to refuse what the other refuses.
    const report = await checkProperty(
      (draw) => {
        const field = <T>(fine: T, others: readonly unknown[]): unknown =>
          draw.choice(5) < 5 ? fine : draw.pick(others);
        const type = draw.pick(["toolInputMatches", "toolResultMatches"]);
        const long = (length: number) => "a".repeat(length);
        const rule = {
          type,
          toolName: field("t", [undefined, "", 5, null]),
          patterns: field(
            ["a"],
            [
              undefined,
              "a",
              [],
              Array(8).fill("a"),
              Array(9).fill("a"),
              [""],
              ["a", 5],
              [long(512)],
              [long(513)],
              ["("],
              ["a", "(?=a)"],
              ["(a)\\1"],
              ["(?<name>a)"],
            ],
          ),
          flags: field(undefined, [...MATCH_PATTERN_FLAGS, "", "g", "mi", 5]),
          path: field(undefined, ["/a", "/", "a", "/a/b", "/~2", 5]),
          min: field(undefined, [0, 1, 2, -1, 1.5, "1"]),
          max: field(undefined, [0, 1, 2, -1, 1.5, "1"]),
        };
        // As a stored row reads: untyped, and without the undefined fields.
        const given: Predicate = JSON.parse(show(rule));
        draw.note(show(given));
        const stored = predicateSchema.safeParse(given).success;
        const { status, reason } = evaluatePredicate(NOTHING_HAPPENED, given);
        draw.saw(`${type} ${stored ? "stored" : "refused"}`);
        if ((status === "error") === stored) return `graded as ${status}`;
        if (!stored && !reason) return "refused without a reason";
      },
      { runs: 4_000, seed: 3 },
    );
    expect(Object.keys(report.saw)).toHaveLength(4);
    for (const count of Object.values(report.saw))
      expect(count).toBeGreaterThan(200);
  });

  it("read each flag as JavaScript does, in text with Unix line endings", async () => {
    await checkProperty(
      (draw) => {
        const flags = draw.pick([undefined, ...MATCH_PATTERN_FLAGS]);
        const patterns = ["b", "a.b", "^b$", "a|c"].filter(() =>
          draw.choice(1),
        );
        const subject = draw.pick(["b", "B", "a b", "A\nb", "a\nB", "c", ""]);
        draw.note(show({ flags, patterns, subject }));
        const got = compileMatchPatterns(patterns, flags);
        if (!got.ok) return "every one of these compiles";
        const ours = got.compiled.map((pattern) => pattern.test(subject));
        const theirs = patterns.map((p) => new RegExp(p, flags).test(subject));
        if (show(ours) !== show(theirs)) return "the same answers, in order";
      },
      { everyCase: true, maxCases: 1_000 },
    );
  });
});

describe("matchVerdict", () => {
  it("decides only what every way the unread units could turn out agrees on", async () => {
    const report = await checkProperty(
      (draw) => {
        const matched = draw.choice(3);
        const unreadable = draw.choice(2);
        const unseen = draw.pick([0, 1, Infinity]);
        const min = draw.choice(4);
        const max = draw.pick([undefined, 0, 1, 2, 3, 4]);
        if (matchBoundsError(min, max, "call")) draw.skip();
        draw.note(show({ matched, unreadable, unseen, min, max }));

        // Above ten matches, one more never changes an answer.
        const most = Math.min(matched + unreadable + unseen, 10);
        const answers = new Set<string>();
        for (let count = matched; count <= most; count++)
          answers.add(count >= min && count <= (max ?? 10) ? "pass" : "fail");
        const right = answers.size > 1 ? "unscored" : [...answers][0]!;
        draw.saw(right);
        const got = matchVerdict({ matched, unreadable }, { min, max }, unseen);
        if (got !== right) return `the verdict is ${right}`;
      },
      { everyCase: true, maxCases: 2_000 },
    );
    for (const verdict of ["pass", "fail", "unscored"])
      expect(report.saw[verdict]).toBeGreaterThan(50);
  });

  it("accepts bounds exactly when some count passes and some count fails", async () => {
    await checkProperty(
      (draw) => {
        const min = draw.pick([undefined, 0, 1, 2, 3]);
        const max = draw.pick([undefined, 0, 1, 2, 3]);
        draw.note(show({ min, max }));
        const passes = [0, 1, 2, 3, 4].filter(
          (count) => count >= (min ?? 1) && count <= (max ?? 4),
        );
        const useful = passes.length > 0 && passes.length < 5;
        if ((matchBoundsError(min, max, "call") === undefined) !== useful)
          return "a check can go either way";
      },
      { everyCase: true, maxCases: 25 },
    );
  });
});

describe("match paths", () => {
  const LETTERS = ["a", "/", "~", "0", "1", "2"];

  it("reads back the key it was written from", async () => {
    await checkProperty(
      (draw) => {
        const key =
          draw.pick(LETTERS) +
          draw.list(4, () => draw.pick([...LETTERS, "é", " "])).join("");
        draw.note(show(key));
        const parsed = parseMatchPath(matchPathFromKey(key));
        if (!parsed.ok || parsed.key !== key) return "the key survives";
      },
      { runs: 5_000, seed: 1 },
    );
  });

  it("is accepted by the reader, the published pattern and the schema alike", async () => {
    const report = await checkProperty(
      (draw) => {
        const letter = () => draw.pick(["", ...LETTERS]);
        const path = [letter(), letter(), letter(), letter()].join("");
        draw.note(show(path));
        const parsed = parseMatchPath(path);
        if (parsed.ok !== (matchPathError(path) === undefined))
          return "the reader refuses what the check refuses";
        if (parsed.ok !== MATCH_PATH_PATTERN.test(path))
          return "the published pattern agrees";
        const rule = { type: "toolInputMatches", toolName: "t" };
        const stored = { ...rule, patterns: ["a"], path };
        if (parsed.ok !== predicateSchema.safeParse(stored).success)
          return "the schema agrees";
        if (!parsed.ok) return;
        draw.saw("accepted");
        if (matchPathFromKey(parsed.key) !== path)
          return "one key has one spelling";
      },
      { everyCase: true, maxCases: 4_000 },
    );
    expect(report.saw["accepted"]).toBeGreaterThan(100);
  });
});

describe("subjects", () => {
  const PAYLOADS = [undefined, null, "a", 1, [], [1], {}, { a: 1, b: "x" }];

  it("are the whole content when it fits the budget, and never a cut copy", async () => {
    const report = await checkProperty(
      (draw) => {
        const result = {
          text: draw.pick([undefined, "", "a", "a\nb"]),
          structuredContent: draw.pick(PAYLOADS),
          json: draw.pick([undefined, 2, { b: 2, a: 1 }]),
        };
        const budget = draw.choice(24);
        draw.note(show({ result, budget }));
        const parts = [result.text, result.structuredContent, result.json]
          .map((part, index) =>
            index > 0 && part !== undefined ? show(part) : part,
          )
          .filter((part) => part !== undefined);
        const whole = parts
          .join("\n")
          .replace('{"b":2,"a":1}', '{"a":1,"b":2}');
        const got = encodeResultSubject(result, undefined, budget);
        if (whole.length > budget) {
          draw.saw("too long");
          if (got.kind !== "unreadable" || got.reason !== "overBudget")
            return "content over the budget is unreadable";
        } else if (got.kind !== "subject" || got.text !== whole)
          return "content within the budget is read whole";
        const cut = { ...result, truncated: true };
        if (encodeResultSubject(cut, undefined, budget).kind !== "unreadable")
          return "content cut for storage is unreadable";
      },
      { everyCase: true, maxCases: 3_000 },
    );
    expect(report.saw["too long"]).toBeGreaterThan(300);
  });

  it("with a path, are only the value under that key of an object", async () => {
    const report = await checkProperty(
      (draw) => {
        const structuredContent = draw.pick(PAYLOADS);
        const json = draw.pick(PAYLOADS);
        const key = draw.pick(["a", "b", "0", "length", "constructor"]);
        const budget = draw.choice(2);
        draw.note(show({ structuredContent, json, key, budget }));
        const from = structuredContent === undefined ? json : structuredContent;
        const plain = `${from}` === "[object Object]";
        const value = plain
          ? Object.entries(from!).find(([k]) => k === key)
          : null;
        const text = value && String(value[1]);
        // Truncation marks the text, which a path never reads.
        const result = { text: "a", truncated: true, structuredContent, json };
        const subjects = [encodeResultSubject(result, key, budget)];
        if (structuredContent !== undefined && structuredContent !== null)
          subjects.push(encodeCallSubject(structuredContent, key, budget));
        for (const subject of subjects) {
          if (!text) {
            if (subject.kind !== "missing") return "no such key is missing";
          } else if (text.length > budget) {
            if (subject.kind !== "unreadable")
              return "a long value is unreadable";
          } else {
            draw.saw("read");
            if (subject.kind !== "subject" || subject.text !== text)
              return "the value is read as it is";
          }
        }
      },
      { everyCase: true, maxCases: 2_000 },
    );
    expect(report.saw["read"]).toBeGreaterThan(20);
  });
});
