import { describe, expect, it } from "vitest";
import { resolveCaseAcceptancePolicy } from "../src/contract/case-acceptance-policy.js";

const goal = {
  defaultAcceptancePolicy: "expectedOutcome",
  expectedOutput: "Record saved",
  enabled: true,
  autoRun: true,
  suiteRequiresNoToolErrors: false,
  caseRequiresNoToolErrors: false,
} as const;

describe("hosted case acceptance policy", () => {
  it("leaves unmarked suites on their existing verdict path", () => {
    expect(
      resolveCaseAcceptancePolicy({
        ...goal,
        defaultAcceptancePolicy: undefined,
      })
    ).toBeUndefined();
  });

  it.each([
    {},
    { autoRun: false, suiteRole: "required" },
    { autoRun: false, suiteRole: "gating" },
  ] as const)("requires goal evidence for %j", (override) => {
    expect(resolveCaseAcceptancePolicy({ ...goal, ...override })).toEqual({
      goalCompletion: { role: "required" },
      toolExecution: { role: "advisory" },
    });
  });

  it.each([
    { expectedOutput: undefined },
    { expectedOutput: "  " },
    { enabled: false },
    { autoRun: false },
    { suiteRole: "advisory" },
    { suiteRole: "required", runRole: "advisory" },
    { suiteRole: "required", expectedOutput: undefined },
  ] as const)("requires clean tools for %j", (override) => {
    expect(resolveCaseAcceptancePolicy({ ...goal, ...override })).toEqual({
      goalCompletion: { role: "advisory" },
      toolExecution: { role: "required" },
    });
  });

  it.each([
    { suiteRequiresNoToolErrors: true },
    { caseRequiresNoToolErrors: true },
  ])("keeps both requirements for %j", (check) => {
    expect(resolveCaseAcceptancePolicy({ ...goal, ...check })).toEqual({
      goalCompletion: { role: "required" },
      toolExecution: { role: "required" },
    });
  });
});
