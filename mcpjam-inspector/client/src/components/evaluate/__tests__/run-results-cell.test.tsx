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
  it("shows a case that has not started as Queued, muted, with an empty bar", () => {
    render(<CellResults items={[iteration("a"), iteration("b")]} />);
    const status = screen.getByText("Queued");
    expect(status).toHaveAttribute("data-slot", "badge");
    expect(status.querySelector("svg")).toHaveClass("lucide-clock-3");
    expect(screen.getByLabelText("0 of 2 iterations passed")).toHaveClass(
      "col-start-3",
      "justify-self-end",
      "text-foreground/80",
    );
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
    expect(
      screen.getByRole("img", {
        name: "1 passed, 0 failed, 0 in progress, 0 cancelled, 1 left the recording",
      }),
    ).toBeVisible();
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
    const status = screen.getByText("Running");
    expect(status.querySelector("svg")).toHaveClass("lucide-loader-circle");
    expect(status).toHaveClass("bg-info/10");
    expect(screen.getByLabelText("1 of 4 iterations passed")).toHaveTextContent(
      "1 of 4 passed",
    );
    expect(screen.getByLabelText("1 of 4 iterations passed")).toHaveClass(
      "col-start-3",
      "justify-self-end",
    );
    expect(screen.getByText("1 failed")).toHaveClass(
      "col-start-2",
      "justify-self-center",
    );
    const bar = screen.getByRole("img", {
      name: "1 passed, 1 failed, 2 in progress, 0 cancelled",
    });
    expect(
      [...bar.children].map((segment) => segment.getAttribute("style")),
    ).toEqual(["width: 25%;", "width: 25%;"]);
    expect([...bar.children].map((segment) => segment.className)).toEqual([
      expect.stringContaining("var(--success)"),
      expect.stringContaining("var(--destructive)"),
    ]);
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
    expect(screen.getByText("Left the recording").querySelector("svg")).toHaveClass(
      "lucide-log-out",
    );
    const bar = screen.getByRole("img", {
      name: "1 passed, 0 failed, 0 in progress, 0 cancelled, 1 left the recording",
    });
    expect([...bar.children].map((segment) => segment.className)).toEqual([
      expect.stringContaining("var(--success)"),
      "bg-warning/45",
    ]);
  });

  it.each([
    [{ status: "completed", result: "passed" }, "Passed", "lucide-check"],
    [{ status: "completed", result: "failed" }, "Failed", "lucide-circle-alert"],
    [
      { status: "cancelled", result: "cancelled" },
      "Cancelled",
      "lucide-circle-minus",
    ],
  ] as const)("keeps a finished result: %j", (overrides, word, icon) => {
    render(<CellResults items={[iteration("a", overrides)]} />);
    expect(screen.getByText(word).querySelector("svg")).toHaveClass(icon);
  });
});
