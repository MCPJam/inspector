import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Predicate } from "@/shared/eval-matching";
import type { TestStep } from "@/shared/steps";
import type { EvalIteration } from "@/components/evals/types";
import { TrialScorecard } from "../case-scorecard/trial-scorecard";
import type { CaseScorecardInput } from "../case-scorecard/case-scorecard-model";

const steps: TestStep[] = [
  { id: "s1", kind: "prompt", prompt: "Who am I signed in as?" },
];

const authored: CaseScorecardInput = {
  steps,
  toolsChoice: "unset",
};

const evaluatorSteps: TestStep[] = [
  ...steps,
  {
    id: "a1",
    kind: "assert",
    assertion: { type: "toolCalledAtLeastOnce", toolName: "get_me" },
  },
  { id: "a2", kind: "assert", assertion: { type: "noToolErrors" } },
];

const authoredWithEvaluators: CaseScorecardInput = {
  steps: evaluatorSteps,
  toolsChoice: "unset",
  predicates: {
    mode: "extend",
    list: [{ type: "finalAssistantMessageNonEmpty" } as Predicate],
  },
};

function iteration(id = "it1"): EvalIteration {
  return { _id: id, status: "completed", result: "passed" } as EvalIteration;
}

function chain(userValueState: "notReached" | "failed" = "notReached") {
  return {
    status: "verified",
    firstFailedStage: "selection",
    stages: [
      { stage: "connection", state: "passed", reason: "observed" },
      { stage: "discovery", state: "passed", reason: "observed" },
      { stage: "selection", state: "failed", reason: "missingToolCall" },
      { stage: "call", state: "notReached", reason: "upstreamFailed" },
      { stage: "response", state: "notReached", reason: "upstreamFailed" },
      {
        stage: "userValue",
        state: userValueState,
        reason: userValueState === "failed" ? "judgeFailed" : "upstreamFailed",
        evidence:
          userValueState === "failed"
            ? { judgeReasons: ["Private judge rationale"] }
            : undefined,
      },
    ],
  } as never;
}

function renderInspector(
  overrides: Partial<Parameters<typeof TrialScorecard>[0]> = {},
) {
  return render(
    <TrialScorecard
      authored={authored}
      iteration={iteration()}
      steps={steps}
      presentation="inspector"
      {...overrides}
    />,
  );
}

const optionFor = (stage: string) =>
  screen
    .getAllByTestId("evaluator-result-option")
    .find((option) =>
      option.getAttribute("data-result-key")?.startsWith(`${stage}:`),
    )!;

describe("TrialScorecard inspector and chain views", () => {
  it("shows joined evaluator results by default and opens the selected detail", async () => {
    const user = userEvent.setup();
    renderInspector({ chain: chain() });

    expect(screen.getByRole("tab", { name: "Evaluator results" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(optionFor("connection")).toHaveAttribute("aria-pressed", "true");
    const discovery = optionFor("discovery");
    fireEvent.click(discovery);
    expect(discovery).toHaveAttribute("aria-pressed", "true");
    const inspector = screen.getByTestId("evaluator-result-inspector");
    const detail = within(inspector).getByTestId("trial-scorecard-row");
    expect(
      detail,
    ).toHaveAttribute(
      "data-row-key",
      discovery.getAttribute("data-result-key")?.replace(/^discovery:/, ""),
    );
    expect(detail).toHaveAttribute("data-state", "passed");

    await user.click(screen.getByRole("tab", { name: "User-value chain" }));
    expect(screen.getAllByTestId("stage-rail-item")).toHaveLength(6);
  });

  it("resets evaluator selection when the iteration changes", () => {
    const view = renderInspector({ iteration: iteration("it1"), chain: chain() });
    fireEvent.click(optionFor("selection"));
    expect(optionFor("selection")).toHaveAttribute("aria-pressed", "true");

    view.rerender(
      <TrialScorecard
        authored={authored}
        iteration={iteration("it2")}
        steps={steps}
        chain={chain()}
        presentation="inspector"
      />,
    );
    expect(optionFor("connection")).toHaveAttribute("aria-pressed", "true");
  });

  it("withholds judge output in the selected result inspector", () => {
    renderInspector({
      authored: authoredWithEvaluators,
      steps: evaluatorSteps,
      chain: chain("failed"),
      judgeHidden: true,
      judgeCase: {
        status: "completed",
        passed: false,
        score: 0.2,
        reason: "Private judge rationale",
      } as never,
      judgeSlot: <div data-testid="judge-panel">Judge score hidden</div>,
    });
    const judgeOption = screen
      .getAllByTestId("evaluator-result-option")
      .find((option) => option.textContent?.includes("Outcome achieved"))!;
    expect(judgeOption).toHaveTextContent("Hidden");
    fireEvent.click(judgeOption);

    const inspector = screen.getByTestId("evaluator-result-inspector");
    expect(within(inspector).getByTestId("judge-result-withheld")).toBeInTheDocument();
    expect(within(inspector).getByTestId("judge-panel")).toBeInTheDocument();
    expect(screen.queryByText("Private judge rationale")).toBeNull();
    expect(inspector.textContent).not.toContain("0.2");
  });

  it("shows chain read failures and retry in the chain view", async () => {
    const user = userEvent.setup();
    const onRetryChain = vi.fn();
    renderInspector({ chain: null, chainDisplay: "error", onRetryChain });
    expect(
      screen.queryByText(/Couldn't load this iteration's stage results/),
    ).toBeNull();

    await user.click(screen.getByRole("tab", { name: "User-value chain" }));
    const chainNotice = screen.getByTestId(
      "trial-scorecard-chain-unavailable",
    );
    expect(chainNotice).toHaveTextContent(
      /Couldn't load this iteration's stage results/,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetryChain).toHaveBeenCalledOnce();
  });
});
