import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EvalTraceWidgetRenderObservationView } from "@/shared/eval-trace";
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

const observation: EvalTraceWidgetRenderObservationView = {
  toolCallId: "call-1",
  toolName: "search",
  promptIndex: 0,
  status: "rendered",
  elapsedMs: 12,
  ts: 1,
  authoredStepId: "prompt-1",
};

describe("StepReplayView inline inspector", () => {
  it("expands one timeline row with recorded evidence and keeps neighbors visible", () => {
    render(
      <StepReplayView
        steps={steps}
        inlineInspector
        renderObservations={[observation]}
      />,
    );

    const rows = screen.getAllByTestId("step-replay-row");
    expect(rows.map((row) => row.getAttribute("data-step-id"))).toEqual([
      "prompt-1",
      "assert-1",
    ]);
    fireEvent.click(within(rows[0]).getByRole("button", { name: "Expand evidence for step 1" }));
    const panel = within(rows[0]).getByTestId("step-inline-inspector");
    expect(within(panel).getByText("Outcome: Unavailable")).toBeInTheDocument();
    expect(within(panel).queryByTestId("step-inline-missing")).toBeNull();
    expect(within(panel).getAllByText("search")).not.toHaveLength(0);
    expect(within(panel).queryByText("Inspect the stored run")).toBeNull();

    fireEvent.click(within(rows[1]).getByRole("button", { name: "Expand evidence for step 2" }));
    expect(within(rows[0]).queryByTestId("step-inline-inspector")).toBeNull();
    expect(within(rows[1]).getByTestId("step-inline-inspector")).toBeInTheDocument();
  });

  it("shows unavailable outcome and missing evidence without treating it as a pass", () => {
    render(<StepReplayView steps={steps} inlineInspector />);
    const row = screen.getAllByTestId("step-replay-row")[1];
    fireEvent.click(within(row).getByRole("button", { name: "Expand evidence for step 2" }));
    expect(within(row).getByText("Outcome: Unavailable")).toBeInTheDocument();
    expect(within(row).getByTestId("step-inline-missing")).toHaveTextContent(
      "No recorded evidence for this step.",
    );
  });
});
