/**
 * The gate every Events rule check passes before it probes, against the table
 * Lean checked (`sdk/verification/Conformance/EventsSetup.lean`).
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  gateRuleSetup,
  gradeRule,
} from "../../src/events-conformance/rules/setup.js";
import { loadFixtureTable, tableHeader, Verdict } from "./lean-table.js";
import { LeanRuleSetup } from "./events-rule-table.js";

const table = loadFixtureTable(
  "events-setup.json",
  z.object({
    ...tableHeader,
    fixtures: z
      .array(
        z.strictObject({
          id: z.string(),
          setup: LeanRuleSetup,
          expected: Verdict.nullable(),
        })
      )
      .min(1),
  })
);

describe("the Events rule check setup replays the Lean-checked table", () => {
  it.each(table.fixtures)("$id", ({ setup, expected }) => {
    expect(gateRuleSetup(setup)?.verdict ?? null).toBe(expected);
    // A closed gate wins over whatever the check itself would say.
    const graded = gradeRule(
      setup,
      () => ({ verdict: "failed", message: "graded" }),
      undefined
    );
    expect(graded.verdict).toBe(expected ?? "failed");
  });
});
