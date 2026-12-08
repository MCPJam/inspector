import { describe, expect, it } from "vitest";
import type { IterationGoalJudgeAnswer } from "@mcpjam/sdk/contract";
import type { JudgeCase } from "@/components/evals/goal-completion-presentation";
import {
  answerStateFromStatus,
  awaitingFromStatus,
} from "../case-scorecard/goal-judge-status";

const answer = (
  fields: Partial<IterationGoalJudgeAnswer> & {
    status: IterationGoalJudgeAnswer["status"];
  },
): IterationGoalJudgeAnswer => ({
  reason: null,
  errorCode: null,
  stageDelivery: null,
  ...fields,
});

const judgeCase = {
  caseKey: "case-a",
  score: 0.9,
  passed: true,
  reason: "Did it.",
  rubricHits: [],
} as unknown as JudgeCase;

const state = (
  a: IterationGoalJudgeAnswer,
  extra: { judgeCase?: JudgeCase | null; hidden?: boolean } = {},
) =>
  answerStateFromStatus({
    answer: a,
    judgeCase: extra.judgeCase ?? null,
    threshold: 0.7,
    gating: false,
    hidden: extra.hidden,
  }).kind;

describe("answerStateFromStatus", () => {
  it("maps each not-applicable reason onto the row's existing state", () => {
    const na = (reason: string) =>
      state(answer({ status: "not_applicable", reason }));
    expect(na("quick_run")).toBe("quickRun");
    expect(na("judge_off")).toBe("suiteOff");
    expect(na("case_opted_out")).toBe("skipped");
    expect(na("iteration_not_completed")).toBe("notRun");
    expect(na("no_anchor")).toBe("notRun");
  });

  it("shows queued and not-requested iterations as not run", () => {
    expect(state(answer({ status: "queued" }))).toBe("notRun");
    expect(state(answer({ status: "not_requested" }))).toBe("notRun");
  });

  it("shows Judging… during a re-grade instead of the previous score", () => {
    expect(
      state(answer({ status: "pending", reason: "regrade" }), { judgeCase }),
    ).toBe("judging");
  });

  it("waits for the run's verdict row before showing a score", () => {
    expect(state(answer({ status: "scored" }))).toBe("judging");
    expect(state(answer({ status: "scored" }), { judgeCase })).toBe("scored");
    expect(state(answer({ status: "error", errorCode: "cancelled" }))).toBe(
      "failed",
    );
  });

  it("withholds only a verdict from a blind label", () => {
    expect(
      state(answer({ status: "scored" }), { judgeCase, hidden: true }),
    ).toBe("withheld");
    expect(state(answer({ status: "queued" }), { hidden: true })).toBe(
      "notRun",
    );
  });
});

describe("awaitingFromStatus", () => {
  it("waits while grading and while a score is still on its way to User value", () => {
    expect(awaitingFromStatus(answer({ status: "pending" }))).toBe(true);
    expect(
      awaitingFromStatus(
        answer({ status: "scored", stageDelivery: "pending" }),
      ),
    ).toBe(true);
    expect(
      awaitingFromStatus(
        answer({ status: "scored", stageDelivery: "abandoned" }),
      ),
    ).toBe(false);
    expect(
      awaitingFromStatus(
        answer({ status: "not_applicable", reason: "iteration_not_completed" }),
      ),
    ).toBe(false);
  });
});
