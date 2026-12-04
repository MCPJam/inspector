import { describe, it, expect } from "vitest";
import {
  getIterationResultDisplayLabel,
  getIterationResultBadgeClass,
  suitePassCriteriaCompactBadgeClassNames,
} from "../iteration-result-presentation";
import type { EvalIteration } from "../types";
import { computeIterationResult } from "../pass-criteria";

function baseIteration(overrides: Partial<EvalIteration> = {}): EvalIteration {
  return {
    _id: "i1",
    createdBy: "u",
    createdAt: 1,
    iterationNumber: 1,
    updatedAt: 2,
    status: "completed",
    result: "passed",
    actualToolCalls: [],
    tokensUsed: 0,
    testCaseSnapshot: {
      title: "T",
      query: "q",
      provider: "openai",
      model: "m",
      expectedToolCalls: [],
    },
    ...overrides,
  };
}

describe("getIterationResultDisplayLabel", () => {
  it("returns Running when status is running", () => {
    expect(
      getIterationResultDisplayLabel(
        baseIteration({ status: "running", result: "pending" }),
      ),
    ).toBe("Running");
  });

  it("returns Failed for a failed result", () => {
    expect(
      getIterationResultDisplayLabel(
        baseIteration({
          result: "failed",
          resultSource: "reported",
          status: "completed",
        }),
      ),
    ).toBe("Failed");
  });

  it("says an iteration left the recording, ahead of its reported failure", () => {
    const iteration = baseIteration({
      result: "failed",
      resultSource: "reported",
      status: "left_recording",
    });
    expect(getIterationResultDisplayLabel(iteration)).toBe("Left the recording");
    expect(computeIterationResult(iteration)).toBe("left_recording");
    expect(getIterationResultBadgeClass(iteration)).not.toContain("bg-outcome-fail");
  });
});

describe("getIterationResultBadgeClass", () => {
  it("uses the shared failure tone for failed", () => {
    expect(
      getIterationResultBadgeClass(
        baseIteration({
          result: "failed",
          resultSource: "reported",
          status: "completed",
        }),
      ),
    ).toContain("bg-outcome-fail/10");
  });
});

describe("suitePassCriteriaCompactBadgeClassNames", () => {
  it("uses the shared failure tone for a failed suite outcome", () => {
    const classes = suitePassCriteriaCompactBadgeClassNames("failed");
    expect(classes).toContain("bg-outcome-fail/10");
    expect(classes).toContain("text-[10px]");
  });

  it("uses the shared pass tone for passed and warning for passed_with_failures", () => {
    expect(suitePassCriteriaCompactBadgeClassNames("passed")).toContain(
      "bg-outcome-pass/10",
    );
    expect(
      suitePassCriteriaCompactBadgeClassNames("passed_with_failures"),
    ).toContain("bg-warning/50");
  });
});
