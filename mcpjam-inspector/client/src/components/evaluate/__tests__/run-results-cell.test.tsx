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
    expect(screen.getByText("1/1")).toBeVisible();
    expect(screen.queryByText("Running")).toBeNull();
  });

  it("shows a case that has not started as Queued, muted, with an empty bar", () => {
    render(<CellResults items={[iteration("a"), iteration("b")]} />);
    const status = screen.getByText("Queued");
    expect(status).toHaveClass("text-muted-foreground");
    expect(status).not.toHaveClass("text-pending");
    const dot = status.querySelector("[aria-hidden='true']");
    expect(dot).toHaveClass("border", "border-current");
    expect(dot).not.toHaveClass("bg-current");
    expect(screen.getByLabelText("0 of 2 iterations passed")).toHaveClass(
      "text-muted-foreground",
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
    expect(
      screen.getByRole("img", {
        name: "1 passed, 0 failed, 0 in progress, 0 cancelled, 1 left the recording",
      }),
    ).toBeVisible();
  });

  it("keeps a started case amber and Running", () => {
    render(
      <CellResults
        items={[
          iteration("a", { status: "completed", result: "passed" }),
          iteration("b"),
        ]}
      />,
    );
    const status = screen.getByText("Running");
    expect(status).toHaveClass("text-pending");
    expect(status.querySelector("[aria-hidden='true']")).toHaveClass(
      "bg-current",
    );
    expect(screen.getByLabelText("1 of 2 iterations passed")).toHaveClass(
      "text-card-foreground",
    );
    const bar = screen.getByRole("img", {
      name: "1 passed, 0 failed, 1 in progress, 0 cancelled",
    });
    expect(
      [...bar.children].map((segment) => segment.className),
    ).toEqual(["bg-success", "bg-pending"]);
  });

  it("labels a cell that left the recording apart from a failure", () => {
    render(
      <CellResults
        items={[
          iteration("a", { status: "left_recording", result: "failed" }),
          iteration("b", { status: "completed", result: "passed" }),
        ]}
      />,
    );
    expect(screen.getByText("Left the recording")).toHaveClass("text-warning");
    const bar = screen.getByRole("img", {
      name: "1 passed, 0 failed, 0 in progress, 0 cancelled, 1 left the recording",
    });
    expect([...bar.children].map((segment) => segment.className)).toEqual([
      "bg-success",
      "bg-warning",
    ]);
  });

  it.each([
    [{ status: "completed", result: "passed" }, "Pass", "text-success"],
    [{ status: "completed", result: "failed" }, "Fail", "text-destructive"],
    [
      { status: "cancelled", result: "cancelled" },
      "Cancelled",
      "text-muted-foreground",
    ],
  ] as const)("keeps a finished result: %j", (overrides, word, tone) => {
    render(<CellResults items={[iteration("a", overrides)]} />);
    expect(screen.getByText(word)).toHaveClass(tone);
  });
});
