import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { TestStep } from "@/shared/steps";
import { StepReplayView } from "../step-replay-view";

const steps: TestStep[] = [
  { id: "prompt-1", kind: "prompt", prompt: "Inspect the stored run" },
  {
    id: "assert-1",
    kind: "assert",
    assertion: { type: "widgetRendered", toolName: "search" },
  },
];

describe("StepReplayView inline inspector", () => {
  it("keeps authored order and reports missing evidence as unavailable", () => {
    render(<StepReplayView steps={steps} inlineInspector />);
    const rows = screen.getAllByTestId("step-replay-row");
    expect(rows.map((row) => row.getAttribute("data-step-id"))).toEqual([
      "prompt-1",
      "assert-1",
    ]);
    fireEvent.click(within(rows[0]).getByText("Inspect step"));
    expect(within(rows[0]).getByText("Outcome: Unavailable")).toBeInTheDocument();
    expect(within(rows[0]).getByTestId("step-inline-missing")).toHaveTextContent(
      "No recorded evidence for this step.",
    );
  });
});
