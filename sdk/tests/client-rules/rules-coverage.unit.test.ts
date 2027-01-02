/**
 * Keeps the "every MCPJam-only client rule is accounted for" claim true.
 *
 * Each test file in this folder accounts for rules by calling `ruleTest`,
 * `coveredBy` or `mayRule` (see `harness.ts`) with the rule id as the first
 * argument. This parses those files and checks that every rule in `rules.ts`
 * is accounted for by a real call (a comment, another string or a skipped
 * test does not count), that no file names a rule the catalog does not have,
 * and that every rule has a spec level.
 *
 * Rules MCPJam breaks have no test of the broken behavior. Each one is listed
 * below and shows up as a todo in the test report until it is fixed.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { declaredCalls } from "./harness.js";
import { levelOf, SPEC_LEVELS } from "./levels.js";
import { CLIENT_RULE_IDS, CLIENT_RULES } from "./rules.js";

const DIR = dirname(fileURLToPath(import.meta.url));
const ACCOUNTING_CALLEES = new Set(["ruleTest", "coveredBy", "mayRule"]);

/** Rules MCPJam breaks, with no passing test at all. Tracked under CQT-224. */
const BROKEN_TODAY: Record<string, string> = {
  C055: "tasks-conformance/evidence.ts reads a server's -32001 as a timeout",
  C261: "MCPClientManager and the raw protocol probe never send DELETE to end a session",
};

/**
 * Rules MCPJam breaks on one path while another path follows them. Only the
 * path that works is tested here. Tracked under CQT-224.
 */
const BROKEN_ON_ANOTHER_PATH: Record<string, string> = {
  C036: "the raw modern-result-type-present check accepts an unknown resultType",
  C053: "MCPClientManager still tries the HTTP+SSE GET after a 404 with a -32601 body",
  C086: "MCPClientManager.executeTool sends a plain call to a tool whose taskSupport is required",
  C197: "the exported startAuthorization goes on without code_challenge_methods_supported",
};

/** Rules MCPJam departs from on purpose, on one path. Only the other paths are tested here. */
const DELIBERATE_DEVIATIONS: Record<string, string> = {
  C198: "login accepts same-origin protected resource metadata for another path, for servers like Asana (src/oauth/resource-policy.ts)",
};

function accountedRules(): Map<string, string[]> {
  const seen = new Map<string, string[]>();
  for (const file of readdirSync(DIR)) {
    if (!file.endsWith(".test.ts") || file === "rules-coverage.unit.test.ts") {
      continue;
    }
    for (const call of declaredCalls(
      readFileSync(join(DIR, file), "utf8"),
      file
    )) {
      if (!ACCOUNTING_CALLEES.has(call.callee) || !/^C\d{3}$/.test(call.title))
        continue;
      seen.set(call.title, [...(seen.get(call.title) ?? []), file]);
    }
  }
  return seen;
}

describe("client rule catalog", () => {
  const seen = accountedRules();

  it("holds the 94 MCPJam-only client rules", () => {
    expect(CLIENT_RULE_IDS).toHaveLength(94);
  });

  it("accounts for every rule not broken today in some test file", () => {
    expect(
      CLIENT_RULE_IDS.filter((id) => !seen.has(id) && !(id in BROKEN_TODAY))
    ).toEqual([]);
  });

  it("still tests the working path of each rule broken or departed from on another path", () => {
    const partial = [
      ...Object.keys(BROKEN_ON_ANOTHER_PATH),
      ...Object.keys(DELIBERATE_DEVIATIONS),
    ];
    expect(partial.filter((id) => !seen.has(id))).toEqual([]);
  });

  it("marks every rule MUST, MUST NOT, SHOULD, SHOULD NOT or MAY", () => {
    for (const id of CLIENT_RULE_IDS) {
      expect(SPEC_LEVELS, id).toContain(levelOf(id));
    }
  });

  it("names no rule that is missing from the catalog", () => {
    expect([...seen.keys()].filter((id) => !(id in CLIENT_RULES))).toEqual([]);
  });

  it("(control) counts only active declarations, not comments, strings or skipped tests and suites", () => {
    const source = [
      '// ruleTest("C001", "in a comment", () => {});',
      'const example = \'ruleTest("C002", "inside a string", () => {})\';',
      'it.skip("C003 skipped", () => {});',
      'it.todo("C003 todo");',
      'it.skipIf(true)("C003 skipped if", () => {});',
      'describe.skip("a skipped suite", () => { ruleTest("C005", "in a skipped suite", () => {}); });',
      'describe("an active suite", () => { ruleTest("C006", "in an active suite", () => {}); });',
      'ruleTest("C004", "a real call", () => {});',
      'it("an active test", () => {});',
      'it.each([1])("an each test %s", () => {});',
    ].join("\n");
    expect(declaredCalls(source)).toEqual([
      { callee: "describe", title: "an active suite", exact: true },
      { callee: "ruleTest", title: "C006", exact: true },
      { callee: "ruleTest", title: "C004", exact: true },
      { callee: "it", title: "an active test", exact: true },
      { callee: "it", title: "an each test %s", exact: true },
    ]);
  });
});

describe("rules MCPJam breaks (no test of the broken behavior)", () => {
  for (const [id, why] of Object.entries(BROKEN_TODAY)) {
    it.todo(`${id} broken today: ${why}`);
  }
  for (const [id, why] of Object.entries(BROKEN_ON_ANOTHER_PATH)) {
    it.todo(`${id} broken on another path: ${why}`);
  }
  for (const [id, why] of Object.entries(DELIBERATE_DEVIATIONS)) {
    it.todo(`${id} departed from on purpose: ${why}`);
  }
});
