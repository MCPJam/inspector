import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  buildEvaluationConfigSnapshot,
  finalizeScoreResult,
  resolveScoreDefinition,
  type ScoreDefinition,
} from "@mcpjam/sdk/contract";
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

const codeEvaluatorDefinition: ScoreDefinition = {
  scorerId: "code:check_totals",
  idSource: "explicit",
  scorerVersion: "1",
  implementationHash: "impl-check-totals",
  label: "Invoice totals add up",
  deterministic: true,
  passThreshold: 1,
  role: "required",
  onError: "fail",
  onSkipped: "fail",
};

function iterationWithCodeEvaluator(
  config = buildEvaluationConfigSnapshot([codeEvaluatorDefinition]),
  score = finalizeScoreResult(resolveScoreDefinition(codeEvaluatorDefinition), {
    kind: "scored",
    value: 1,
    rationale: "Every invoice total matches its items",
  }),
): EvalIteration {
  return {
    ...iteration("it-code"),
    metadata: { evaluationConfig: config, scores: [score] },
  };
}

function iteration(id = "it1"): EvalIteration {
  return { _id: id, status: "completed", result: "passed" } as EvalIteration;
}

function chain(
  userValueState: "notReached" | "failed" | "notApplicable" = "notReached",
) {
  const userValueNotApplicable = userValueState === "notApplicable";
  return {
    status: "verified",
    firstFailedStage: userValueNotApplicable ? null : "selection",
    stages: [
      { stage: "connection", state: "passed", reason: "observed" },
      { stage: "discovery", state: "passed", reason: "observed" },
      {
        stage: "selection",
        state: userValueNotApplicable ? "passed" : "failed",
        reason: userValueNotApplicable ? "observed" : "missingToolCall",
      },
      {
        stage: "call",
        state: userValueNotApplicable ? "passed" : "notReached",
        reason: userValueNotApplicable ? "observed" : "upstreamFailed",
      },
      {
        stage: "response",
        state: userValueNotApplicable ? "passed" : "notReached",
        reason: userValueNotApplicable ? "observed" : "upstreamFailed",
      },
      {
        stage: "userValue",
        state: userValueState,
        reason:
          userValueState === "failed"
            ? "judgeFailed"
            : userValueState === "notReached"
              ? "upstreamFailed"
              : undefined,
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
      {...overrides}
    />,
  );
}

describe("TrialScorecard inspector and chain views", () => {
  it("includes persisted suite code evaluators in selectable results and the required tally", () => {
    renderInspector({ iteration: iterationWithCodeEvaluator() });

    const codeOption = screen
      .getAllByTestId("evaluator-result-option")
      .find((option) =>
        option.getAttribute("data-result-key")?.includes("code:check_totals"),
    );
    expect(codeOption).toBeDefined();
    expect(codeOption).toHaveTextContent("Invoice totals add up");
    expect(codeOption).toHaveAttribute("data-role", "required");
    expect(screen.getByTestId("required-evaluator-count")).toHaveTextContent(
      /\b1\s*\/\s*1\b/,
    );
    fireEvent.click(codeOption!);
    const detail = screen.getByTestId("trial-scorecard-row");
    expect(detail).toHaveAttribute("data-role", "required");
    expect(detail).toHaveAttribute("data-state", "passed");
    expect(detail).toHaveTextContent("Pass threshold 1");
    expect(detail).toHaveTextContent("Every invoice total matches its items");
  });

  it("preserves a recorded not-applicable code result outside the measured tally", () => {
    const score = finalizeScoreResult(
      resolveScoreDefinition(codeEvaluatorDefinition),
      { kind: "not_applicable", rationale: "No invoice total was recorded" },
    );
    renderInspector({ iteration: iterationWithCodeEvaluator(undefined, score) });

    const codeOption = screen
      .getAllByTestId("evaluator-result-option")
      .find((option) =>
        option.getAttribute("data-result-key")?.includes("code:check_totals"),
      );
    expect(codeOption).toBeDefined();
    expect(codeOption).toHaveAttribute("data-role", "required");
    expect(codeOption).toHaveAttribute("data-result-state", "notApplicable");
    fireEvent.click(codeOption!);

    const detail = screen.getByTestId("trial-scorecard-row");
    expect(detail).toHaveAttribute("data-role", "required");
    expect(detail).toHaveAttribute("data-state", "notApplicable");
    expect(detail).toHaveTextContent("No invoice total was recorded");
    expect(screen.getByTestId("required-evaluator-count")).not.toHaveTextContent(
      /\b\d+\s*\/\s*\d+\b/,
    );
    expect(screen.getByTestId("iteration-verdict-band")).toHaveTextContent(
      /1.*not applicable/i,
    );
  });

  it("fails closed when a persisted code result cannot join its definition", () => {
    const mismatchedDefinition = {
      ...codeEvaluatorDefinition,
      implementationHash: "impl-check-totals-next",
    };
    renderInspector({
      iteration: iterationWithCodeEvaluator(
        buildEvaluationConfigSnapshot([mismatchedDefinition]),
      ),
    });

    const codeOption = screen
      .getAllByTestId("evaluator-result-option")
      .find((option) =>
        option.getAttribute("data-result-key")?.includes("code:check_totals"),
      );
    expect(codeOption).toBeDefined();
    expect(codeOption).toHaveAttribute("data-role", "required");
    expect(codeOption).toHaveAttribute("data-result-state", "failed");
    expect(screen.getByTestId("required-evaluator-count")).toHaveTextContent(
      /\b0\s*\/\s*1\b/,
    );
    fireEvent.click(codeOption!);

    const detail = screen.getByTestId("trial-scorecard-row");
    expect(detail).toHaveAttribute("data-role", "required");
    expect(detail).toHaveAttribute("data-state", "failed");
    expect(detail).toHaveTextContent(
      "Couldn't match this code evaluator result to its definition. Run the case again for a new result.",
    );
    expect(detail).not.toHaveTextContent("Pass threshold 1");
  });

  it("shows joined evaluator results by default and opens the selected detail", async () => {
    const user = userEvent.setup();
    renderInspector({
      authored: authoredWithEvaluators,
      steps: evaluatorSteps,
      chain: chain(),
    });

    const evaluatorTab = screen.getByRole("tab", { name: "Evaluator results" });
    expect(evaluatorTab).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(evaluatorTab).toHaveClass("border-b-2", "rounded-none");
    expect(evaluatorTab).toHaveClass("data-[state=active]:border-b-primary");
    expect(evaluatorTab).not.toHaveClass("data-[state=active]:border-primary");
    expect(evaluatorTab).toHaveClass(
      "dark:data-[state=active]:bg-transparent",
      "dark:data-[state=active]:border-x-transparent",
      "dark:data-[state=active]:border-t-transparent",
      "dark:data-[state=active]:border-b-primary",
    );
    const tabsHeader = screen.getByRole("tablist", { name: "Scorecard views" });
    expect(tabsHeader).toHaveClass("max-w-full", "overflow-x-auto");
    expect(tabsHeader.parentElement).toHaveClass("flex-col", "@min-[32rem]:flex-row");
    const options = screen.getAllByTestId("evaluator-result-option");
    const countLabel = screen.getByTestId("scorecard-view-count");
    expect(countLabel).toHaveClass("self-end", "shrink-0");
    expect(countLabel).toHaveTextContent(
      `${options.length} evaluator ${options.length === 1 ? "result" : "results"}`,
    );
    const requiredStates = options
      .filter((option) => option.getAttribute("data-role") === "required")
      .map((option) => option.getAttribute("data-result-state"));
    const countedRequired = requiredStates.filter((state) =>
      ["passed", "failed", "error"].includes(state ?? ""),
    );
    const passedRequired = countedRequired.filter((state) => state === "passed");
    const notMeasuredRequired = requiredStates.filter(
      (state) => state === "notMeasured",
    );
    const requiredCount = screen.getByTestId("required-evaluator-count");
    if (countedRequired.length > 0) {
      expect(requiredCount).toHaveTextContent(
        `${passedRequired.length} / ${countedRequired.length}`,
      );
    } else {
      expect(requiredCount).not.toHaveTextContent(/\b\d+\s*\/\s*\d+\b/);
    }
    expect(notMeasuredRequired.length).toBeGreaterThan(0);
    expect(screen.getByTestId("iteration-verdict-band")).toHaveTextContent(
      String(notMeasuredRequired.length),
    );
    const selectedOption = options[options.length - 1];
    fireEvent.click(selectedOption);
    expect(selectedOption).toHaveAttribute("aria-pressed", "true");
    const inspector = screen.getByTestId("evaluator-result-inspector");
    const detail = within(inspector).getByTestId("trial-scorecard-row");
    expect(
      detail,
    ).toHaveAttribute(
      "data-row-key",
      selectedOption
        .getAttribute("data-result-key")
        ?.replace(/^[^:]+:/, ""),
    );
    expect(detail).toHaveAttribute(
      "data-state",
      selectedOption.getAttribute("data-result-state"),
    );
    const metadata = within(inspector).getByTestId("selected-evaluator-metadata");
    expect(detail).toHaveAttribute(
      "data-role",
      selectedOption.getAttribute("data-role"),
    );
    expect(
      metadata.querySelector(
        `[data-provenance="${selectedOption.getAttribute("data-provenance")}"]`,
      ),
    ).not.toBeNull();
    expect(screen.getByTestId("evaluator-inspector-panel")).toHaveClass(
      "rounded-lg",
      "border",
      "@min-[42rem]:grid",
    );
    expect(
      screen
        .getByTestId("iteration-verdict-band")
        .compareDocumentPosition(screen.getByTestId("evaluator-inspector-panel")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "User-value chain" }));
    expect(screen.getByRole("group", { name: "Client stages" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Server stages" })).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: "Client return stages" }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button").filter((button) => button.hasAttribute("data-stage")),
    ).toHaveLength(6);
    expect(screen.getByTestId("scorecard-view-count")).toHaveTextContent("6 stages");
    expect(screen.getByTestId("user-value-stage-selection")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("user-value-stage-selection")).toHaveTextContent(
      "failed",
    );
    await user.click(screen.getByTestId("user-value-stage-call"));
    expect(screen.getByTestId("user-value-stage-call")).toHaveTextContent(
      "never ran (an earlier stage failed)",
    );
    expect(screen.getByTestId("user-value-stage-call")).toHaveTextContent(
      "Was the call made with usable arguments?",
    );
    expect(screen.getByTestId("user-value-stage-detail")).toHaveTextContent(
      "Tool call",
    );
    expect(screen.getByTestId("user-value-stage-detail")).toHaveTextContent(
      "Was the call made with usable arguments?",
    );
  });

  it("shows an unrestricted route only in the chain without changing the verdict", async () => {
    const user = userEvent.setup();
    const checksOnlySteps: TestStep[] = [steps[0], evaluatorSteps[2]];
    renderInspector({
      authored: { ...authored, steps: checksOnlySteps },
      steps: checksOnlySteps,
    });

    expect(
      screen
        .getAllByTestId("evaluator-result-option")
        .some((option) =>
          option.getAttribute("data-result-key")?.startsWith("selection:route"),
        ),
    ).toBe(false);
    expect(screen.getByTestId("iteration-verdict-band")).toHaveTextContent(
      "Passed",
    );
    await user.click(screen.getByRole("tab", { name: "User-value chain" }));
    await user.click(screen.getByTestId("user-value-stage-selection"));
    expect(screen.getByTestId("user-value-stage-detail")).toHaveTextContent(
      "No specific route required",
    );
  });

  it("resets evaluator selection when the iteration changes", () => {
    const view = renderInspector({
      authored: authoredWithEvaluators,
      steps: evaluatorSteps,
      iteration: iteration("it1"),
      chain: chain(),
    });
    const options = screen.getAllByTestId("evaluator-result-option");
    const selected = options[options.length - 1];
    fireEvent.click(selected);
    expect(selected).toHaveAttribute("aria-pressed", "true");

    view.rerender(
      <TrialScorecard
        authored={authoredWithEvaluators}
        iteration={iteration("it2")}
        steps={evaluatorSteps}
        chain={chain()}
      />,
    );
    expect(screen.getAllByTestId("evaluator-result-option")[0]).toHaveAttribute(
      "aria-pressed",
      "true",
    );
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

  it("uses the iteration verdict instead of inferring it from chain stages", () => {
    renderInspector({ chain: chain() });
    expect(screen.getByTestId("iteration-verdict-band")).toHaveAttribute(
      "data-verdict",
      "passed",
    );
    expect(screen.getByTestId("iteration-verdict-label")).toHaveTextContent(
      "Passed",
    );
  });

  it("uses the failure banner as the only tint for a timed-out verdict", () => {
    renderInspector({
      iteration: { ...iteration(), status: "timed_out", result: "failed" },
    });

    const banner = screen.getByTestId("iteration-verdict-band");
    expect(banner).toHaveClass("bg-destructive/5");
    const badge = within(banner).getByTestId("iteration-verdict-label");
    expect(badge).toHaveTextContent("Timed out");
    expect(badge).toHaveClass("bg-transparent", "text-result-fail");
    expect(badge).not.toHaveClass("bg-destructive/10");
  });

  it("uses the failed evaluator and reason in the iteration banner", () => {
    const reason = "The run never called get_me.";
    renderInspector({
      authored: authoredWithEvaluators,
      steps: evaluatorSteps,
      iteration: {
        ...iteration(),
        result: "failed",
        metadata: {
          stepResults: [
            { stepId: "a1", stepIndex: 1, kind: "assert", status: "fail", reason },
          ],
        },
      },
    });

    const banner = screen.getByTestId("iteration-verdict-band");
    expect(within(banner).getByText(reason)).toHaveClass("text-foreground");
    expect(banner.querySelector("svg")).toHaveClass("lucide-circle-x");
    const failedRow = screen.getAllByTestId("evaluator-result-option")
      .find((option) => option.getAttribute("data-result-state") === "failed");
    expect(failedRow).toHaveAccessibleName(/Failed/);
    expect(failedRow?.querySelector("svg")).toHaveClass("lucide-circle-x");
  });

  it("keeps not-applicable stage state explicit in the chain strip", async () => {
    const user = userEvent.setup();
    renderInspector({ chain: chain("notApplicable") });
    await user.click(screen.getByRole("tab", { name: "User-value chain" }));
    const userValue = screen.getByTestId("user-value-stage-userValue");
    expect(userValue).toHaveTextContent("not applicable to this case");
    expect(userValue.getAttribute("aria-label")).toMatch(/not applicable to this case/);
  });
});
