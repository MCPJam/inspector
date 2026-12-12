/**
 * The judge's answer, in every state a real trial can be in.
 *
 * The states carry as much weight as the answer. "Not run" on a quick-run
 * trial would let a reader conclude the judge is broken, when in fact a quick
 * run is not gradable at all — it has no `suiteRunId`, and every judge surface
 * is keyed by one. Each state below names its reason instead.
 */

import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { JudgeAnswerRow } from "../case-scorecard/judge-answer-row";

// Which state a result maps to is pinned in goal-judge-display's tests; these
// pin what each state says.
const scored = {
  kind: "scored" as const,
  score: 0.82,
  passed: true,
  threshold: 0.7,
  gating: false,
};

describe("JudgeAnswerRow", () => {
  it("answers in a word, leaving the score to the judge row", () => {
    render(<JudgeAnswerRow state={scored} />);
    expect(screen.getByText("Did it accomplish the goal?")).toBeTruthy();
    expect(screen.getByTestId("judge-answer-word").textContent).toBe("Yes");
    expect(screen.queryByText("0.82 ≥ 0.70")).toBeNull();
  });

  it("sits inline in the Judge cell with its score and model, and no card", () => {
    render(
      <JudgeAnswerRow inline model="GPT 5.4 Mini" state={scored}>
        <div data-testid="verdict-card" />
      </JudgeAnswerRow>,
    );
    expect(screen.queryByText("Did it accomplish the goal?")).toBeNull();
    expect(screen.getByTestId("judge-answer-word").textContent).toBe("Yes");
    expect(screen.getByText("82% · GPT 5.4 Mini")).toBeTruthy();
    expect(screen.getByText("Report only")).toBeTruthy();
    expect(screen.queryByTestId("verdict-card")).toBeNull();
  });

  it("marks an advisory verdict with a chip that explains it", () => {
    render(<JudgeAnswerRow state={scored} />);
    expect(screen.getByText("Report only")).toBeTruthy();
    expect(
      screen.getByLabelText(
        "Report only: The result is shown and the iteration verdict stays the same.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText("Advisory — does not change the result"),
    ).toBeNull();
  });

  it("says Must pass when the judge gates the verdict", () => {
    render(<JudgeAnswerRow state={{ ...scored, gating: true }} />);
    expect(screen.getByText("Must pass")).toBeTruthy();
  });

  it("distinguishes a near miss from a flat no", () => {
    const partly = { ...scored, score: 0.55, passed: false };
    const { unmount } = render(<JudgeAnswerRow state={partly} />);
    expect(screen.getByTestId("judge-answer-word").textContent).toBe("Partly");
    unmount();
    render(<JudgeAnswerRow state={{ ...partly, score: 0.1 }} />);
    expect(screen.getByTestId("judge-answer-word").textContent).toBe("No");
  });

  it("offers a retry when the judge could not grade the trial", async () => {
    const onRetry = vi.fn();
    render(<JudgeAnswerRow state={{ kind: "failed" }} onRetry={onRetry} />);
    await userEvent.setup().click(screen.getByText("Retry"));
    expect(onRetry).toHaveBeenCalled();
  });

  it("points a quick-run trial at the control that works", () => {
    render(<JudgeAnswerRow state={{ kind: "quickRun" }} />);
    expect(
      screen.getByText(
        "Quick runs are not graded. Use Run test to grade this case.",
      ),
    ).toBeTruthy();
  });

  it("links to suite settings when the judge is off", async () => {
    const onOpenSuiteSettings = vi.fn();
    render(
      <JudgeAnswerRow
        state={{ kind: "suiteOff" }}
        onOpenSuiteSettings={onOpenSuiteSettings}
      />,
    );
    await userEvent.setup().click(screen.getByText("Edit in suite settings"));
    expect(onOpenSuiteSettings).toHaveBeenCalled();
  });
});

describe("blind review", () => {
  it("prints no score when withheld", () => {
    render(<JudgeAnswerRow state={{ kind: "withheld" }} />);
    expect(screen.queryByTestId("judge-answer-word")).toBeNull();
    expect(screen.getByText("Hidden until you label this iteration")).toBeTruthy();
  });

  it("still hosts the review control, which is the point", () => {
    render(
      <JudgeAnswerRow state={{ kind: "withheld" }}>
        <button>Label this iteration</button>
      </JudgeAnswerRow>,
    );
    expect(screen.getByText("Label this iteration")).toBeTruthy();
  });
});
