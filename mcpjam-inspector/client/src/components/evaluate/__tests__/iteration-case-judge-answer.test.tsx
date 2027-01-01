/**
 * The editor's answer row reads the platform's answer for the selected
 * iteration, and shows nothing when it can't get one.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { GoalJudgeResult } from "@mcpjam/sdk/contract";
import { IterationCaseJudgeAnswer } from "../case-scorecard/case-judge-answer";

const useQueriesMock = vi.hoisted(() =>
  vi.fn((_queries: Record<string, unknown>): Record<string, unknown> => ({})),
);
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useQueries: useQueriesMock,
}));
const canQuery = vi.hoisted(() => ({ value: true }));
vi.mock("@/hooks/use-actor-can-query", () => ({
  useActorCanQuery: () => canQuery.value,
}));
vi.mock("../../evals/use-goal-completion", () => ({
  useGoalCompletion: () => ({
    canRequest: false,
    requestGoalCompletion: vi.fn(),
  }),
}));

const scored: GoalJudgeResult = {
  status: "scored",
  verdict: {
    score: 0.82,
    passed: true,
    threshold: 0.7,
    model: null,
    explanation: "Stated the address.",
    gradedAt: 2,
  },
  stageDelivery: "applied",
};

beforeEach(() => {
  canQuery.value = true;
  useQueriesMock.mockReset();
  useQueriesMock.mockReturnValue({});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("IterationCaseJudgeAnswer", () => {
  it.each([undefined, "advisory"] as const)(
    "trusts the unresolved gate over the iteration role %s",
    (goalRole) => {
      useQueriesMock.mockReturnValue({
        goalJudge: {
          status: "error",
          errorCode: "judge_gate_unresolved",
          stageDelivery: null,
        },
      });
      render(
        <IterationCaseJudgeAnswer
          run={null}
          iterationId="it-1"
          goalRole={goalRole}
        />,
      );
      expect(screen.getByText("Not graded")).toBeVisible();
      expect(screen.getByText(/missing or invalid/)).toBeVisible();
    },
  );
  it.each([
    ["judge_job_cap_reached", /judge spending limit.*smaller judge model/],
    ["judge_gate_unresolved", /missing or invalid/],
    ["judge_context_limit", /context limit/],
  ] as const)("shows Not graded and a reason for %s", (errorCode, reason) => {
    useQueriesMock.mockReturnValue({
      goalJudge: { status: "error", errorCode, stageDelivery: null },
    });
    render(
      <IterationCaseJudgeAnswer
        run={null}
        iterationId="it-1"
        goalRole="required"
      />,
    );
    expect(screen.getByText("Not graded")).toBeVisible();
    expect(screen.getByText(reason)).toBeVisible();
    expect(screen.queryByTestId("judge-answer-word")).toBeNull();
  });
  it("shows the platform's answer for the selected iteration", () => {
    useQueriesMock.mockReturnValue({ goalJudge: scored });
    render(<IterationCaseJudgeAnswer run={null} iterationId="it-1" />);
    expect(useQueriesMock).toHaveBeenCalledWith({
      goalJudge: { query: expect.anything(), args: { iterationId: "it-1" } },
    });
    expect(useQueriesMock).toHaveBeenLastCalledWith({
      summary: {
        query: expect.anything(),
        args: { source: { iterationId: "it-1" } },
      },
    });
    expect(screen.getByTestId("judge-answer-word")).toHaveTextContent("Yes");
    expect(screen.getByText("82%")).toBeVisible();
  });

  it("shows the judge grading while the platform says so", () => {
    useQueriesMock.mockReturnValue({
      goalJudge: { status: "running", reason: "regrade" },
    });
    render(<IterationCaseJudgeAnswer run={null} iterationId="it-1" />);
    expect(screen.getByText("Judging…")).toBeVisible();
  });

  it("shows no row while the answer loads", () => {
    render(<IterationCaseJudgeAnswer run={null} iterationId="it-1" />);
    expect(screen.queryByTestId("judge-answer-row")).toBeNull();
  });

  it("shows no row when the deployment can't answer", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    useQueriesMock.mockReturnValue({
      goalJudge: new Error("Could not find public function"),
    });
    render(<IterationCaseJudgeAnswer run={null} iterationId="it-1" />);
    expect(screen.queryByTestId("judge-answer-row")).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("reads nothing before the actor may read", () => {
    canQuery.value = false;
    render(<IterationCaseJudgeAnswer run={null} iterationId="it-1" />);
    expect(useQueriesMock).toHaveBeenLastCalledWith({});
    expect(screen.queryByTestId("judge-answer-row")).toBeNull();
  });
});
