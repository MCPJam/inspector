import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type {
  EvalTraceBrowserInteractionStepView,
  EvalTraceWidgetRenderObservationView,
} from "@/shared/eval-trace";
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
    expect(within(panel).getByText("Inspect the stored run")).toBeInTheDocument();

    fireEvent.click(within(rows[1]).getByRole("button", { name: "Expand evidence for step 2" }));
    expect(within(rows[0]).queryByTestId("step-inline-inspector")).toBeNull();
    expect(within(rows[1]).getByTestId("step-inline-inspector")).toBeInTheDocument();
  });

  it("renders stored prompt, tool request/result, and assertion outcome evidence", () => {
    const runEvidence = {
      prompt: "Recorded prompt",
      expectedToolCalls: [{ toolName: "search", arguments: { query: "x" } }],
      actualToolCalls: [{ toolName: "search", arguments: { query: "x" } }],
      toolMessages: [
        { label: "Tool request", value: { type: "tool-call", input: { query: "x" } } },
        { label: "Tool result", value: { type: "tool-result", output: { count: 1 } } },
      ],
    };
    const stepResults = [
      { stepId: "prompt-1", stepIndex: 0, kind: "prompt" as const, status: "ok" as const },
      { stepId: "assert-1", stepIndex: 1, kind: "assert" as const, status: "fail" as const, reason: "Expected a widget render; none was recorded." },
    ];
    render(
      <StepReplayView
        steps={steps}
        inlineInspector
        stepEvidenceById={new Map([["prompt-1", runEvidence]])}
        stepResults={stepResults}
        stepResultsAuthoritative
      />,
    );

    const rows = screen.getAllByTestId("step-replay-row");
    const promptHeader = within(rows[0]).getByRole("button", { name: "Expand evidence for step 1" });
    fireEvent.click(promptHeader);
    expect(within(rows[0]).getByText("Outcome: Executed")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Recorded prompt")).toBeInTheDocument();
    expect(within(rows[0]).getByText(/recorded tool calls/i)).toBeInTheDocument();
    expect(within(rows[0]).getByText("Tool result")).toBeInTheDocument();

    fireEvent.click(within(rows[1]).getByRole("button", { name: "Expand evidence for step 2" }));
    expect(within(rows[1]).getByText("Expected assertion")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Observed outcome")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Expected a widget render; none was recorded.")).toBeInTheDocument();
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

  it("keeps a persisted pending assertion unavailable instead of falling back to an artifact pass", () => {
    const recordedAssertion: EvalTraceBrowserInteractionStepView = {
      toolCallId: "assertion-call",
      stepIndex: 0,
      promptIndex: 0,
      action: "left_click",
      elapsedMs: 1,
      ts: 1,
      authoredStepId: "assert-1",
      assertion: { type: "widgetRendered", passed: true },
    };
    render(
      <StepReplayView
        steps={[steps[1]]}
        inlineInspector
        interactionSteps={[recordedAssertion]}
        stepResults={[
          { stepId: "assert-1", stepIndex: 0, kind: "assert", status: "pending" },
        ]}
        stepResultsAuthoritative
      />,
    );

    const row = screen.getByTestId("step-replay-row");
    fireEvent.click(within(row).getByRole("button", { name: "Expand evidence for step 1" }));
    expect(within(row).getByText("Outcome: Unavailable")).toBeInTheDocument();
    expect(within(row).getByText("Observed outcome")).toBeInTheDocument();
  });
});
