import assert from "node:assert/strict";
import test from "node:test";
import { parseClimbTarget } from "../src/commands/climbs.js";

/**
 * A climb's finding target needs the finding's ID: the platform refuses a bare
 * `finding`, so the CLI refuses it before it calls, and its help never lists it.
 */

test("a target is a kind, or finding:<id>", () => {
  assert.deepEqual(parseClimbTarget("pass_rate"), { kind: "pass_rate" });
  assert.deepEqual(parseClimbTarget("tool_calls"), { kind: "tool_calls" });
  assert.deepEqual(parseClimbTarget("finding:p58bqw0g"), {
    kind: "finding",
    findingId: "p58bqw0g",
  });
});

test("a finding without its ID, or a kind with one, is a usage error", () => {
  for (const value of [
    "finding",
    "finding:",
    "pass_rate:abc",
    "finding:a:b",
    "goals",
  ]) {
    assert.throws(
      () => parseClimbTarget(value),
      (error: unknown) =>
        (error as { code?: string }).code === "USAGE_ERROR" &&
        /pass_rate, goal, tokens, tool_calls, or finding:<id>/.test(
          (error as Error).message,
        ),
      value,
    );
  }
});
