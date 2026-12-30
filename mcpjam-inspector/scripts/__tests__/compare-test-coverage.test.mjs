import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("equal totals cannot hide a different branch or a missing test", (t) => {
  const root = mkdtempSync(join(tmpdir(), "compare-coverage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function report(name, arms, titles) {
    const dir = join(root, name);
    mkdirSync(dir);
    const assertionResults = titles.map((fullName) => ({
      fullName,
      status: "passed",
    }));
    writeFileSync(
      join(dir, "results.json"),
      JSON.stringify({
        success: true,
        numPassedTests: titles.length,
        testResults: [{ name: "a.test.ts", assertionResults }],
      }),
    );
    writeFileSync(
      join(dir, "coverage-final.json"),
      JSON.stringify({
        "a.ts": {
          s: {},
          f: {},
          b: { 0: arms },
          branchMap: { 0: { loc: { start: { line: 2 } } } },
        },
      }),
    );
    return dir;
  }
  const script = fileURLToPath(
    new URL("../compare-test-coverage.mjs", import.meta.url),
  );
  const before = report("before", [1, 0], ["first", "second"]);
  const compare = (after) =>
    spawnSync(process.execPath, [script, before, after], { encoding: "utf8" });
  assert.equal(compare(report("more", [2, 1], ["second", "first"])).status, 0);
  const swapped = compare(report("swapped", [0, 1], ["first", "second"]));
  assert.equal(swapped.status, 1);
  assert.match(swapped.stderr, /a.ts:2 lost covered branch arm 0/);
  const negative = compare(report("negative", [-1, 1], ["first", "second"]));
  assert.equal(negative.status, 1);
  assert.match(negative.stderr, /a.ts:2 lost covered branch arm 0/);
  const fewer = compare(report("fewer", [1, 1], ["first"]));
  assert.equal(fewer.status, 1);
  assert.match(fewer.stderr, /Test names, counts or outcomes changed/);
});
