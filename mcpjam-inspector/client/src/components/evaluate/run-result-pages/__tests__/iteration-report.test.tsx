import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import type { EvalIteration, EvalSuiteRun } from "../../../evals/types";
import { buildRunResultsMatrix } from "../../run-results-matrix-model";
import { IterationReport } from "../iteration-report";

const selected = vi.hoisted(() => ({ run: null as EvalSuiteRun | null }));
vi.mock("../../../evals/use-selected-run", () => ({
  useSelectedRun: () => ({
    run: selected.run,
    isLoading: false,
    isUnavailable: false,
  }),
}));
// The full report is covered elsewhere; here it only shows that it rendered.
type ScorecardMockContext = {
  envelope: null;
  trace: null;
  envelopeLoading: boolean;
  reviewActive: boolean;
  judgeHidden: boolean;
  onJudgeVisibilityChange: (hidden: boolean) => void;
  scoresSection: null;
};

vi.mock("../../../evals/iteration-details", () => ({
  IterationDetails: (props: {
    trialVerdictWord?: string;
    traceTabAppearance?: string;
    hostSnapshot?: { hostStyle: string } | null;
    scorecard?: { render: (context: ScorecardMockContext) => ReactNode };
  }) => (
    <div
      data-testid="iteration-details"
      data-tab-appearance={props.traceTabAppearance}
      data-host-style={props.hostSnapshot?.hostStyle ?? "none"}
    >
      {props.trialVerdictWord}
      {props.scorecard?.render({
        envelope: null,
        trace: null,
        envelopeLoading: false,
        reviewActive: false,
        judgeHidden: false,
        onJudgeVisibilityChange: () => {},
        scoresSection: null,
      })}
    </div>
  ),
}));
vi.mock("../../case-scorecard/iteration-report-subscriber", () => ({
  IterationReportScorecard: (props: { presentation?: string }) => (
    <div
      data-testid="iteration-report-scorecard"
      data-presentation={props.presentation}
    />
  ),
}));
vi.mock("../source-session-action", () => ({
  SourceSessionAction: ({ iterationId }: { iterationId: string }) => (
    <span data-testid="source-session-action">{iterationId}</span>
  ),
}));

const run = {
  _id: "run-1",
  suiteId: "suite-1",
  runNumber: 12,
  status: "completed",
  configSnapshot: { tests: [], environment: { servers: [] } },
} as EvalSuiteRun;

function iteration(patch: Partial<EvalIteration>): EvalIteration {
  return {
    _id: "it-1",
    suiteRunId: "run-1",
    status: "completed",
    result: "passed",
    actualToolCalls: [],
    tokensUsed: 0,
    createdBy: "u",
    createdAt: 1,
    iterationNumber: 2,
    updatedAt: 1,
    ...patch,
  };
}

function targetFor(row: EvalIteration, forRun: EvalSuiteRun = run) {
  return buildRunResultsMatrix({
    run: forRun,
    runs: [forRun],
    iterations: [row],
    hostNamesById: new Map(),
  }).targets[0];
}

describe("IterationReport", () => {
  afterEach(() => {
    selected.run = null;
  });

  it("shows only why, when the setup script failed and the agent never ran", () => {
    const row = iteration({
      status: "setup_failed",
      result: "failed",
      resultSource: "reported",
      metadata: {
        iterationScripts: {
          setup: { status: "failed", exitCode: 1, output: "busy" },
        },
      },
    });
    render(
      <IterationReport
        iteration={row}
        target={targetFor(row)}
        onEditScripts={vi.fn()}
      />,
    );
    expect(screen.getByTestId("iteration-setup-failed")).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit scripts" })).toBeVisible();
    expect(screen.queryByTestId("iteration-details")).toBeNull();
  });

  it("shows the run's failed setup script on an iteration it never started", () => {
    selected.run = {
      ...run,
      scriptResults: {
        runSetup: { status: "failed", exitCode: 127, output: "not found" },
      },
    };
    const row = iteration({ status: "setup_failed", result: "failed" });
    render(<IterationReport iteration={row} target={targetFor(row)} />);
    expect(
      screen.getByText(
        "The “Prepare the run” script stopped with an error, so no iteration started.",
      ),
    ).toBeVisible();
    expect(screen.queryByTestId("iteration-details")).toBeNull();
  });

  it("reports other setup failures in full, named Setup failed", () => {
    const row = iteration({
      status: "setup_failed",
      result: "failed",
      resultSource: "reported",
    });
    render(<IterationReport iteration={row} target={targetFor(row)} />);
    expect(screen.getByTestId("iteration-details")).toHaveTextContent(
      "Setup failed",
    );
  });

  it("opts into the inspector and larger tabs only on the full iteration page", () => {
    const row = iteration({});
    const { rerender } = render(
      <IterationReport
        iteration={row}
        target={targetFor(row)}
        fullIterationPage
      />,
    );
    expect(screen.getByTestId("iteration-details")).toHaveAttribute(
      "data-tab-appearance",
      "result",
    );
    expect(screen.getByTestId("iteration-report-scorecard")).toHaveAttribute(
      "data-presentation",
      "inspector",
    );
    expect(screen.getByTestId("source-session-action")).toHaveTextContent(
      row._id,
    );

    rerender(<IterationReport iteration={row} target={targetFor(row)} />);
    expect(screen.getByTestId("iteration-details")).toHaveAttribute(
      "data-tab-appearance",
      "segment",
    );
    expect(screen.getByTestId("iteration-report-scorecard")).toHaveAttribute(
      "data-presentation",
      "legacy",
    );
    expect(screen.queryByTestId("source-session-action")).toBeNull();
  });

  it("renders a Claude web run's chat in Claude's host", () => {
    const webRun = {
      ...run,
      client: {
        name: "Claude web",
        hostStyle: "web-claude",
        modelId: "claude-web/default",
        source: "attached_host",
      },
    } as EvalSuiteRun;
    const row = iteration({});
    render(<IterationReport iteration={row} target={targetFor(row, webRun)} />);
    expect(screen.getByTestId("iteration-details")).toHaveAttribute(
      "data-host-style",
      "claude",
    );
  });

  it("falls back to the vendor's chat for a web run with no client style", () => {
    const row = iteration({
      testCaseSnapshot: {
        title: "t",
        query: "q",
        provider: "claude-web",
        model: "claude-web/default",
        expectedToolCalls: [],
      },
    });
    render(<IterationReport iteration={row} target={targetFor(row)} />);
    expect(screen.getByTestId("iteration-details")).toHaveAttribute(
      "data-host-style",
      "claude",
    );
  });

  it("keeps a model client's run without a known style unresolved", () => {
    const row = iteration({});
    render(<IterationReport iteration={row} target={targetFor(row)} />);
    expect(screen.getByTestId("iteration-details")).toHaveAttribute(
      "data-host-style",
      "none",
    );
  });
});
