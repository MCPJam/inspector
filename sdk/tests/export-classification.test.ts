import { describe, expect, it } from "vitest";
import {
  compareExports,
  compareMemberTables,
  deferredItems,
  deferredSummary,
  parseExportsList,
} from "../scripts/export-classification.js";

describe("parseExportsList", () => {
  it("reads sorted entries and skips comments", () => {
    const list = parseExportsList(
      "# header\n.:EvalTest\tpython\n.:Host\tdeferred PS-1\nbrowser:x\tnot-applicable JavaScript runtime entry point\n"
    );
    expect(list.problems).toEqual([]);
    expect([...list.entries]).toEqual([
      [".:EvalTest", "python"],
      [".:Host", "deferred PS-1"],
      ["browser:x", "not-applicable JavaScript runtime entry point"],
    ]);
  });

  it("names malformed lines, unknown classifications, duplicates and misordering", () => {
    const { problems } = parseExportsList(
      ".:b\tpython\n.:a\tpython\n.:a\tpython\n.:c\tmaybe\n.:d python\n.:e\tdeferred\n"
    );
    expect(problems).toEqual([
      "exports.list:2: .:a is out of order; it sorts before .:b.",
      "exports.list:3: .:a is listed twice.",
      'exports.list:4: "maybe" isn\'t python, app-internal, "deferred <task>" or "not-applicable <reason>".',
      'exports.list:5: expected "<subpath>:<name><TAB><classification>", got ".:d python".',
      'exports.list:6: "deferred" isn\'t python, app-internal, "deferred <task>" or "not-applicable <reason>".',
    ]);
  });
});

describe("compareExports", () => {
  it("finds exports with no line and lines with no export", () => {
    const runtime = new Map([
      [".", ["EvalTest", "NewThing"]],
      ["events", ["EventsCoordinator"]],
    ]);
    const entries = new Map([
      [".:EvalTest", "python"],
      [".:Removed", "app-internal"],
      ["events:EventsCoordinator", "deferred PS-1"],
    ]);
    expect(compareExports(runtime, entries)).toEqual({
      unclassified: [".:NewThing"],
      stale: [".:Removed"],
    });
  });
});

describe("compareMemberTables", () => {
  it("requires a table for each python class and nothing else", () => {
    expect(
      compareMemberTables(["EvalTest", "HostRunner"], ["EvalTest", "Gone"])
    ).toEqual([
      "HostRunner is classified python but has no member table in src/driver/members.ts.",
      "src/driver/members.ts has a table for Gone, which exports.list doesn't classify as a python class.",
    ]);
  });
});

describe("deferredSummary", () => {
  it("lists deferred items for the job summary", () => {
    expect(deferredSummary([])).toContain("Nothing is deferred.");
    const summary = deferredSummary([".:Host (deferred PS-1)"]);
    expect(summary).toContain("1 deferred items");
    expect(summary).toContain("- `.:Host (deferred PS-1)`");
  });
});

describe("deferredItems", () => {
  it("lists deferred exports and members, and nothing else", () => {
    const list = parseExportsList(
      ".:Host\tdeferred PS-1\n.:HostRunner\tpython\n.:helper\tapp-internal\n"
    );
    const members = {
      HostRunner: {
        instance: { run: "python", getModel: "deferred PS-1" },
        static: { fromConfig: "deferred PS-2" },
      },
    };
    expect(deferredItems(list, members)).toEqual([
      ".:Host (deferred PS-1)",
      "HostRunner#getModel (deferred PS-1)",
      "HostRunner.fromConfig (deferred PS-2)",
    ]);
  });
});
