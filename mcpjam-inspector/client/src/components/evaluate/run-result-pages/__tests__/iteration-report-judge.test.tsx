import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { GoalJudgeResult } from "@mcpjam/sdk/contract";
import type { EvalIteration, EvalSuiteRun } from "../../../evals/types";
import type { IterationDetails } from "../../../evals/iteration-details";
import { buildRunResultsMatrix } from "../../run-results-matrix-model";
import { IterationReport } from "../iteration-report";

vi.mock("@/hooks/use-actor-can-query", () => ({ useActorCanQuery: () => true }));
vi.mock("convex/react", () => ({ useQueries: () => ({}) }));
const requestGoalCompletion = vi.hoisted(() => vi.fn());
vi.mock("../../../evals/use-goal-completion", () => ({
  useGoalCompletion: () => ({ canRequest: true, requestGoalCompletion }),
}));
const selected = vi.hoisted(() => ({ run: null as EvalSuiteRun | null }));
vi.mock("../../../evals/use-selected-run", () => ({
  useSelectedRun: () => selected,
}));
vi.mock("../../../evals/iteration-details", () => ({
  IterationDetails: ({ scorecard }: ComponentProps<typeof IterationDetails>) =>
    scorecard?.render({
      envelope: null,
      trace: null,
      envelopeLoading: false,
      reviewActive: false,
      judgeHidden: false,
      onJudgeVisibilityChange: vi.fn(),
      scoresSection: null,
    }),
}));
vi.mock("../../case-scorecard/iteration-report-subscriber", async () => {
  const { TrialScorecard } =
    await import("../../case-scorecard/trial-scorecard");
  return { IterationReportScorecard: TrialScorecard };
});

const iteration: EvalIteration = {
  _id: "iteration-2",
  suiteRunId: "run",
  createdBy: "user",
  createdAt: 1,
  updatedAt: 2,
  iterationNumber: 2,
  status: "completed",
  result: "passed",
  actualToolCalls: [],
  tokensUsed: 0,
  testCaseSnapshot: {
    caseKey: "addition",
    title: "Addition",
    query: "Add 17 and 25",
    provider: "openai",
    model: "gpt-5.1",
    expectedToolCalls: [],
    expectedOutput: "Report the returned sum.",
  },
  judges: {
    goalCompletion: {
      status: "scored",
      verdict: {
        score: 1,
        passed: true,
        threshold: 0.7,
        model: "judge",
        explanation: "Reported the tool-provided 42.",
        gradedAt: 2,
      },
      stageDelivery: "applied",
    },
  },
};
/** The iteration, with the platform's answer for it. */
function judged(goalCompletion: GoalJudgeResult): EvalIteration {
  return { ...iteration, judges: { goalCompletion } };
}
const run: EvalSuiteRun = {
  _id: "run",
  suiteId: "suite",
  createdBy: "user",
  createdAt: 1,
  runNumber: 18,
  configRevision: "revision",
  configSnapshot: { tests: [] },
  status: "completed",
  goalCompletion: {
    summary: "Complete",
    generatedAt: 2,
    modelUsed: "judge",
    threshold: 0.7,
    cases: [
      {
        caseKey: "addition",
        iterationId: "iteration-1",
        score: 0,
        passed: false,
        reason: "Wrong sibling result",
        rubricHits: [],
      },
      {
        caseKey: "addition",
        iterationId: "iteration-2",
        score: 1,
        passed: true,
        reason: "Reported the tool-provided 42.",
        rubricHits: [],
      },
    ],
  },
};

function openReport(
  fullIterationPage = false,
  onEditJudge?: () => void,
  shown: EvalIteration = iteration,
  sourceProjectId?: string,
) {
  const target = buildRunResultsMatrix({
    run,
    runs: [],
    iterations: [shown],
    hostNamesById: new Map(),
  }).targets[0]!;
  render(
    <IterationReport
      fullIterationPage={fullIterationPage}
      iteration={shown}
      target={target}
      onEditJudge={onEditJudge}
      sourceProjectId={sourceProjectId}
    />,
  );
  if (fullIterationPage) {
    fireEvent.click(screen.getByRole("button", { name: /Outcome achieved/ }));
  }
  return within(
    screen
      .getAllByTestId("trial-scorecard-row")
      .find((row) => row.textContent?.includes("Outcome achieved"))!,
  );
}

beforeEach(() => {
  requestGoalCompletion.mockClear();
  selected.run = run;
});
afterEach(() => vi.unstubAllEnvs());

it("shows the selected iteration's judge result without score rows", () => {
  const outcome = openReport();
  expect(outcome.getByText(/100%/)).toBeVisible();
  expect(outcome.getByText("Reported the tool-provided 42.")).toBeVisible();
  expect(outcome.queryByText("Wrong sibling result")).not.toBeInTheDocument();
  expect(
    outcome.queryByText("No observation recorded."),
  ).not.toBeInTheDocument();
});

it("does not borrow a sibling verdict when this iteration was not judged", () => {
  selected.run = {
    ...run,
    goalCompletion: {
      ...run.goalCompletion!,
      cases: [run.goalCompletion!.cases[0]!],
    },
  };
  const outcome = openReport();
  expect(outcome.getByText("No observation recorded.")).toBeVisible();
  expect(outcome.queryByText("Wrong sibling result")).not.toBeInTheDocument();
});

it("leaves the result unmeasured while the selected run is loading", () => {
  selected.run = null;
  const outcome = openReport();
  expect(outcome.getByText("No observation recorded.")).toBeVisible();
});

it("shows the judge score and reason on the full iteration page", () => {
  const outcome = openReport(true);
  expect(outcome.getByText(/100%/)).toBeVisible();
  expect(outcome.getByText("Reported the tool-provided 42.")).toBeVisible();
});

it.each(["false", "true"])("keeps the signed-out judge report usable with Source build switch %s", (buildSwitch) => {
  vi.stubEnv("VITE_MCPJAM_EVAL_SOURCE_SESSION", buildSwitch);
  const outcome = openReport(true, undefined, iteration, "shared-project");
  expect(outcome.getByText("Reported the tool-provided 42.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "View source session" })).not.toBeInTheDocument();
});

it("shows no answer when the platform sent none", () => {
  const { judges: _judges, ...unanswered } = iteration;
  const outcome = openReport(false, undefined, unanswered);
  expect(outcome.queryByTestId("judge-answer-row")).toBeNull();
  expect(outcome.queryByText("Judging…")).toBeNull();
});

it("shows pending grading before the judge answers", () => {
  selected.run = {
    ...run,
    goalCompletionStatus: "pending",
    goalCompletion: undefined,
  };
  const outcome = openReport(
    false,
    undefined,
    judged({ status: "running", reason: null }),
  );
  expect(outcome.getByText("Judging…")).toBeVisible();
  expect(outcome.queryByText("Not measured")).toBeNull();
});

it("shows a re-grade as judging while the run still holds the earlier score", () => {
  const outcome = openReport(
    false,
    undefined,
    judged({ status: "running", reason: "regrade" }),
  );
  expect(outcome.getByText("Judging…")).toBeVisible();
  expect(outcome.queryByText(/100%/)).toBeNull();
});

it("shows a kept score while the run retries its other iterations", () => {
  // Retrying only the failed iterations leaves this one's score in place.
  selected.run = { ...run, goalCompletionStatus: "pending" };
  const outcome = openReport();
  expect(outcome.getByText(/100%/)).toBeVisible();
  expect(outcome.queryByText("Judging…")).toBeNull();
  expect(outcome.queryByText("Waiting for the judge.")).toBeNull();
});

it("says the judge is off when the run turned it off", () => {
  const outcome = openReport(
    false,
    undefined,
    judged({ status: "not_applicable", reason: "judge_off" }),
  );
  expect(outcome.getByText("Judge is off for this suite")).toBeVisible();
});

it("shows a failed judge separately from a failed outcome", () => {
  selected.run = {
    ...run,
    goalCompletionStatus: "failed",
    goalCompletion: undefined,
  };
  const outcome = openReport(
    false,
    undefined,
    judged({ status: "error", errorCode: "judge_failed" }),
  );
  expect(outcome.getByText(/could not grade/)).toBeVisible();
  fireEvent.click(outcome.getByRole("button", { name: "Retry" }));
  expect(requestGoalCompletion.mock.calls).toStrictEqual([
    [{ scope: "failed" }, true],
  ]);
});

it("explains the judge limit instead of retrying the same model", () => {
  const outcome = openReport(
    false,
    undefined,
    judged({ status: "error", errorCode: "judge_job_cap_reached" }),
  );
  expect(
    outcome.getByText(/judge spending limit.*smaller judge model/),
  ).toBeVisible();
  expect(outcome.queryByRole("button", { name: "Retry" })).toBeNull();
});

it("routes a capped required judge to suite settings and a new run", () => {
  selected.run = {
    ...run,
    goalCompletionStatus: "failed",
    goalCompletionErrorCode: "judge_job_cap_reached",
    configSnapshot: {
      tests: [],
      judgeConfig: { goalCompletion: { role: "required" } },
    },
  };
  const onEditJudge = vi.fn();
  const outcome = openReport(
    true,
    onEditJudge,
    judged({ status: "error", errorCode: "judge_job_cap_reached" }),
  );
  expect(
    outcome.getByText(/smaller judge model in suite settings.*new run/),
  ).toBeVisible();
  expect(outcome.queryByRole("button", { name: "Retry" })).toBeNull();
  fireEvent.click(outcome.getByRole("button", { name: "Open suite settings" }));
  expect(onEditJudge).toHaveBeenCalledOnce();
  expect(requestGoalCompletion).not.toHaveBeenCalled();
});

it("routes an organization-judge refusal to suite settings instead of retrying", () => {
  selected.run = {
    ...run,
    goalCompletionStatus: "failed",
    goalCompletionErrorCode: "org_keys_required",
    configSnapshot: {
      tests: [],
      judgeConfig: { goalCompletion: { role: "required" } },
    },
    goalCompletion: { ...run.goalCompletion!, cases: [] },
  };
  const onEditJudge = vi.fn();
  const outcome = openReport(
    true,
    onEditJudge,
    judged({ status: "error", errorCode: "org_keys_required" }),
  );

  expect(outcome.getByText(/Grading needs an organization judge model/)).toBeVisible();
  expect(outcome.queryByRole("button", { name: "Retry" })).toBeNull();
  fireEvent.click(outcome.getByRole("button", { name: "Open suite settings" }));
  expect(onEditJudge).toHaveBeenCalledOnce();
  expect(requestGoalCompletion).not.toHaveBeenCalled();
});

it("tells readers who cannot edit how to recover from the same refusal", () => {
  selected.run = {
    ...run,
    goalCompletionStatus: "failed",
    goalCompletionErrorCode: "org_keys_required",
    configSnapshot: {
      tests: [],
      judgeConfig: { goalCompletion: { role: "required" } },
    },
    goalCompletion: undefined,
  };
  const outcome = openReport(
    false,
    undefined,
    judged({ status: "error", errorCode: "org_keys_required" }),
  );
  expect(outcome.getByText(/Ask a suite editor/)).toBeVisible();
  expect(outcome.queryByRole("button", { name: "Open suite settings" })).toBeNull();
  expect(outcome.queryByRole("button", { name: "Retry" })).toBeNull();
});

it("directs advisory judge recovery to the run results", () => {
  selected.run = {
    ...run,
    goalCompletionStatus: "failed",
    goalCompletionErrorCode: "org_keys_required",
    goalCompletion: undefined,
  };
  const outcome = openReport(
    false,
    vi.fn(),
    judged({ status: "error", errorCode: "org_keys_required" }),
  );
  expect(outcome.getByText(/Choose one on the run results/)).toBeVisible();
  expect(outcome.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(outcome.queryByRole("button", { name: "Open suite settings" })).toBeNull();
});

it("updates the open report when the judge finishes after execution", () => {
  const target = buildRunResultsMatrix({
    run,
    runs: [],
    iterations: [iteration],
    hostNamesById: new Map(),
  }).targets[0]!;
  selected.run = {
    ...run,
    goalCompletionStatus: "pending",
    goalCompletion: undefined,
  };
  const report = (shown: EvalIteration) => (
    <IterationReport iteration={shown} target={target} />
  );
  const view = render(report(judged({ status: "running", reason: null })));
  expect(screen.getByText("Judging…")).toBeVisible();
  selected.run = run;
  view.rerender(report(iteration));
  expect(screen.getByText(/100%/)).toBeVisible();
  expect(screen.queryByText("Judging…")).toBeNull();
});

it("keeps an opted-out case out of pending grading", () => {
  const skipped = {
    ...judged({ status: "skipped", reason: "case_opted_out" }),
    testCaseSnapshot: {
      ...iteration.testCaseSnapshot!,
      judgeConfigOverride: { goalCompletion: { enabled: false } },
    },
  };
  selected.run = {
    ...run,
    goalCompletionStatus: "pending",
    goalCompletion: undefined,
  };
  const target = buildRunResultsMatrix({
    run,
    runs: [],
    iterations: [skipped],
    hostNamesById: new Map(),
  }).targets[0]!;
  render(<IterationReport iteration={skipped} target={target} />);
  expect(screen.getByText("Skipped for this case")).toBeVisible();
  expect(screen.queryByText("Judging…")).toBeNull();
});

it.each([
  ["completed", true],
  ["failed", false],
  ["cancelled", false],
] as const)(
  "waits for the judge on a %s iteration only when the judge grades it",
  (status, waits) => {
    const ended = {
      ...judged(
        waits
          ? { status: "running", reason: null }
          : { status: "not_applicable", reason: "not_completed" },
      ),
      status,
    };
    selected.run = {
      ...run,
      goalCompletionStatus: "pending",
      goalCompletion: undefined,
    };
    const target = buildRunResultsMatrix({
      run,
      runs: [],
      iterations: [ended],
      hostNamesById: new Map(),
    }).targets[0]!;
    render(<IterationReport iteration={ended} target={target} />);
    const outcome = within(
      screen
        .getAllByTestId("trial-scorecard-row")
        .find((row) => row.textContent?.includes("Outcome achieved"))!,
    );
    expect(outcome.queryByText("Waiting for the judge.") !== null).toBe(waits);
    expect(outcome.queryByText("Judging…") !== null).toBe(waits);
    if (!waits) {
      expect(outcome.getByText("Not run for this iteration")).toBeVisible();
    }
  },
);

it("offers no retry when grading failed on an iteration the judge never grades", () => {
  const ended = {
    ...judged({ status: "not_applicable", reason: "not_completed" }),
    status: "failed" as const,
  };
  selected.run = {
    ...run,
    goalCompletionStatus: "failed",
    goalCompletion: undefined,
  };
  const target = buildRunResultsMatrix({
    run,
    runs: [],
    iterations: [ended],
    hostNamesById: new Map(),
  }).targets[0]!;
  render(<IterationReport iteration={ended} target={target} />);
  expect(screen.queryByText(/could not grade/)).toBeNull();
  expect(screen.getByText("Not run for this iteration")).toBeVisible();
});
