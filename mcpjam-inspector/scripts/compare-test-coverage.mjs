// Compare test-only changes on the same source tree. A higher percentage can
// hide a lost branch when an unrelated file gains coverage.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function read(dir, name) {
  return JSON.parse(readFileSync(join(dir, name), "utf8"));
}

function tests(dir) {
  const report = read(dir, "results.json");
  assert.ok(
    report.success && report.numPassedTests > 0,
    `No passing run in ${dir}`,
  );
  return report.testResults
    .flatMap((file) =>
      file.assertionResults.map((test) =>
        JSON.stringify([file.name, test.fullName, test.status]),
      ),
    )
    .sort();
}

function covered(dir) {
  const hits = new Map();
  for (const [path, file] of Object.entries(read(dir, "coverage-final.json"))) {
    for (const [key, locations] of [
      ["s", file.statementMap],
      ["f", file.fnMap],
      ["b", file.branchMap],
    ]) {
      for (const [id, counts] of Object.entries(file[key])) {
        const location = locations[id];
        for (const [arm, count] of [counts].flat().entries()) {
          // V8 can report negative branch counts after source mapping.
          if (!(count > 0)) continue;
          const slot = JSON.stringify([path, key, location, arm]);
          hits.set(slot, (hits.get(slot) ?? 0) + 1);
        }
      }
    }
  }
  assert.ok(hits.size, `Empty coverage in ${dir}`);
  return hits;
}

const [, , before, after] = process.argv;
assert.ok(before && after, "Pass the before and after report directories");
const baseline = tests(before);
assert.deepEqual(
  tests(after),
  baseline,
  "Test names, counts or outcomes changed",
);
const previous = covered(before);
const current = covered(after);
const lost = [...previous].filter(([slot, n]) => (current.get(slot) ?? 0) < n);
if (lost.length) {
  for (const [slot] of lost.slice(0, 10)) {
    const [path, key, location, arm] = JSON.parse(slot);
    const line =
      location.locations?.[arm]?.start.line ??
      location.loc?.start.line ??
      location.start.line;
    const kind = { s: "statement", b: "branch arm " + arm, f: "function" }[key];
    console.error(`${path}:${line} lost covered ${kind}`);
  }
  throw new Error(`Lost coverage at ${lost.length} locations`);
}
console.log(
  `${baseline.length} matching tests. All ${previous.size} covered locations retained.`,
);
