import { describe, expect, it } from "vitest";
import {
  GOAL_JUDGE_NOT_APPLICABLE_REASONS,
  goalJudgeResultSchema,
  type GoalJudgeResult,
} from "../src/contract/goal-judge-result.js";

const verdict = {
  score: 0.8,
  passed: true,
  threshold: 0.7,
  model: "judge-model",
  explanation: "The agent booked the meeting.",
  gradedAt: 1_700_000_000_000,
};

const results: GoalJudgeResult[] = [
  { status: "scored", verdict, stageDelivery: "applied" },
  { status: "scored", verdict },
  { status: "error", errorCode: "judge_error", stageDelivery: null },
  { status: "running", reason: "regrade" },
  { status: "running", reason: null },
  { status: "queued" },
  { status: "not_requested" },
  { status: "skipped", reason: "case_opted_out" },
  ...GOAL_JUDGE_NOT_APPLICABLE_REASONS.map((reason) => ({
    status: "not_applicable" as const,
    reason,
  })),
];

describe("goal judge result contract", () => {
  it.each(results.map((result) => [JSON.stringify(result), result]))(
    "parses %s",
    (_, result) => {
      expect(goalJudgeResultSchema.parse(result)).toEqual(result);
    }
  );

  it.each([
    ["a score without its verdict", { status: "scored" }],
    ["an error without its code", { status: "error" }],
    ["an unknown status", { status: "graded" }],
    ["an unknown reason", { status: "not_applicable", reason: "later" }],
    [
      "a verdict with a text score",
      { status: "scored", verdict: { ...verdict, score: "0.8" } },
    ],
    [
      "an unknown stage delivery",
      { status: "scored", verdict, stageDelivery: "sent" },
    ],
  ])("rejects %s", (_, result) => {
    expect(goalJudgeResultSchema.safeParse(result).success).toBe(false);
  });
});
