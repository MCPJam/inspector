import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { CellResults } from "../run-results-cell";
import type { EvalIteration } from "../../evals/types";

function iteration(
  id: string,
  overrides: Partial<EvalIteration> = {},
): EvalIteration {
  return {
    _id: id,
    suiteRunId: "run-a",
    testCaseId: "refund",
    status: "pending",
    result: "pending",
    resultSource: "reported",
    actualToolCalls: [],
    updatedAt: 1,
    testCaseSnapshot: {
      title: "Refund order",
      model: "sonnet",
      provider: "anthropic",
      query: "Refund the order",
      expectedToolCalls: [],
    },
    ...overrides,
  } as EvalIteration;
}

describe("CellResults", () => {
  it("treats a saved setup failure as terminal without a verdict", () => {
    const setup = iteration("setup", { status: "setup_failed", result: "pending" });
    const { rerender } = render(<CellResults items={[setup]} />);
    expect(screen.getByText("Setup failed")).toBeVisible();
    expect(screen.queryByText("Running")).toBeNull();
    expect(screen.getByLabelText("No verdict")).toBeVisible();
    rerender(<CellResults items={[setup, iteration("ok", { status: "completed", result: "passed" })]} />);
    expect(screen.getByText("1 of 1 passed")).toBeVisible();
    expect(screen.queryByText("Running")).toBeNull();
  });

  it("shows a case that has not started as Queued with an empty bar", () => {
    render(<CellResults items={[iteration("a"), iteration("b")]} />);
    expect(screen.getByText("Queued")).toBeVisible();
    expect(screen.getByLabelText("0 of 2 iterations passed")).toHaveTextContent(
      "0 of 2 passed",
    );
    const bar = screen.getByRole("img", {
      name: "0 passed, 0 failed, 2 queued, 0 cancelled",
    });
    expect(bar.children).toHaveLength(0);
    expect(screen.queryByText("Running")).toBeNull();
  });

  it("says when a case left the recording, and counts it in the breakdown", () => {
    render(
      <CellResults
        items={[
          iteration("a", { status: "completed", result: "passed", startedAt: 1 }),
          iteration("b", {
            status: "left_recording",
            result: "failed",
            startedAt: 1,
          }),
        ]}
      />,
    );
    expect(screen.getByText("Left the recording")).toBeVisible();
    const bar = screen.getByRole("img", {
      name: "1 passed, 0 failed, 0 in progress, 0 cancelled, 1 left the recording",
    });
    expect([...bar.children].map((segment) => segment.getAttribute("data-outcome")))
      .toEqual(["passed", "leftRecording"]);
  });

  it("shows completed passes and failures while a case runs", () => {
    render(
      <CellResults
        items={[
          iteration("a", { status: "completed", result: "passed" }),
          iteration("b", { status: "completed", result: "failed" }),
          iteration("c"),
          iteration("d"),
        ]}
      />,
    );
    expect(screen.getByText("Running")).toBeVisible();
    expect(screen.getByLabelText("1 of 4 iterations passed")).toHaveTextContent(
      "1 of 4 passed",
    );
    expect(screen.queryByText("1 failed")).toBeNull();
    const bar = screen.getByRole("img", {
      name: "1 passed, 1 failed, 2 in progress, 0 cancelled",
    });
    expect(
      [...bar.children].map((segment) => segment.getAttribute("style")),
    ).toEqual(["width: 25%;", "width: 25%;"]);
    expect([...bar.children].map((segment) => segment.getAttribute("data-outcome")))
      .toEqual(["passed", "failed"]);
  });

  it.each([
    [{ status: "completed", result: "passed" }, "Passed"],
    [{ status: "completed", result: "failed" }, "1 failed"],
    [{ status: "cancelled", result: "cancelled" }, "Cancelled"],
  ] as const)("keeps a finished result: %j", (overrides, word) => {
    render(<CellResults items={[iteration("a", overrides)]} />);
    expect(screen.getByText(word)).toBeVisible();
  });
});
