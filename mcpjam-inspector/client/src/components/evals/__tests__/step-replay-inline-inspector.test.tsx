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
    expect(screen.getByTestId("step-replay-timeline")).toHaveClass("ml-[6px]", "gap-[6px]", "border-l", "pl-[13px]");
    const rowButton = within(rows[0]).getByRole("button", { name: "Collapse evidence for step 1" });
    expect(rowButton).toHaveClass("min-h-[37px]", "gap-[7px]", "px-2", "py-[7px]");
    expect(within(rows[0]).getByText("1")).toHaveClass("min-w-[11px]", "text-[10px]");
    expect(within(rows[0]).getByTestId("step-inline-inspector")).toHaveClass("px-[10px]", "py-[9px]", "[overflow-wrap:anywhere]");
    expect(within(panel).queryByTestId("step-inline-missing")).toBeNull();
    expect(within(panel).getAllByText("search")).not.toHaveLength(0);
    expect(within(panel).getByText("No stored prompt evidence is available.")).toBeInTheDocument();
    expect(within(panel).queryByText("Inspect the stored run")).toBeNull();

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
    const promptReason = "Stored prompt diagnostic with details that should wrap inside the expanded inspector without clipping.";
    const stepResults = [
      { stepId: "prompt-1", stepIndex: 0, kind: "prompt" as const, status: "ok" as const, reason: promptReason },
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
    expect(within(rows[0]).getByText("Completed")).toBeInTheDocument();
    expect(within(rows[0]).getByText(promptReason)).toHaveClass("text-foreground");
    expect(within(rows[0]).getByText(promptReason)).not.toHaveClass("line-clamp-1");
    expect(within(rows[0]).getAllByText("Recorded prompt")).not.toHaveLength(0);
    expect(within(rows[0]).getByText("Tool request")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Tool result")).toBeInTheDocument();

    fireEvent.click(within(rows[1]).getByRole("button", { name: "Expand evidence for step 2" }));
    expect(within(rows[1]).getByText("Expected")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Observed")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Expected a widget render; none was recorded.")).toBeInTheDocument();
  });

  it("shows stored expected and observed tool arguments on an expanded assertion row", () => {
    const assertionSteps: TestStep[] = [
      { id: "prompt-1", kind: "prompt", prompt: "Ask for a message" },
      {
        id: "assert-1",
        kind: "assert",
        assertion: {
          type: "toolCalledWith",
          toolName: "echo",
          args: { args: { message: "orbit-delayed" } },
        },
      },
    ];
    const runEvidence = {
      prompt: "Recorded message prompt",
      expectedToolCalls: [{ toolName: "echo", arguments: { message: "orbit-delayed" } }],
      actualToolCalls: [{ toolName: "echo", arguments: { message: "orbit-ready" } }],
      toolMessages: [
        { label: "Tool request", value: { type: "tool-call", input: { message: "orbit-ready" } } },
        { label: "Tool result", value: { type: "tool-result", output: { echoed: "orbit-ready" } } },
      ],
    };
    render(
      <StepReplayView
        steps={assertionSteps}
        inlineInspector
        stepEvidenceById={new Map([["prompt-1", runEvidence], ["assert-1", runEvidence]])}
        stepResults={[
          { stepId: "prompt-1", stepIndex: 0, kind: "prompt" as const, status: "ok" as const },
          { stepId: "assert-1", stepIndex: 1, kind: "assert" as const, status: "fail" as const, reason: "Recorded assertion diagnostic." },
        ]}
        stepResultsAuthoritative
      />,
    );

    const rows = screen.getAllByTestId("step-replay-row");
    expect(within(rows[1]).getByText("Failed")).toBeInTheDocument();
    expect(within(rows[1]).getByRole("button", { name: "Collapse evidence for step 2" })).toHaveAttribute("aria-expanded", "true");
    const panel = within(rows[1]).getByTestId("step-inline-inspector");
    expect(within(rows[1]).getByText("Exact argument match")).toBeInTheDocument();
    expect(within(panel).getByText("Expected")).toBeInTheDocument();
    expect(within(panel).getByText("Observed")).toBeInTheDocument();
    const displayedJson = (label: string) => {
      const row = within(panel).getByText(label).parentElement;
      const pre = row?.querySelector("pre");
      expect(pre).toBeInTheDocument();
      return JSON.parse(pre?.textContent ?? "null");
    };
    expect(displayedJson("Expected")).toEqual({ message: "orbit-delayed" });
    expect(displayedJson("Observed")).toEqual([
      { toolName: "echo", arguments: { message: "orbit-ready" } },
    ]);
    expect(within(panel).getByText("Expected").parentElement).toHaveClass(
      "grid-cols-[minmax(68px,.25fr)_minmax(0,1fr)]",
      "gap-1.5",
      "items-baseline",
    );
    expect(within(panel).getByText("Recorded assertion diagnostic.")).toBeInTheDocument();
  });

  it("shows unavailable outcome and missing evidence without treating it as a pass", () => {
    render(<StepReplayView steps={steps} inlineInspector />);
    const row = screen.getAllByTestId("step-replay-row")[1];
    expect(within(row).getByRole("button", { name: "Collapse evidence for step 2" })).toHaveAttribute("aria-expanded", "true");
    expect(within(row).getByRole("button", { name: "Collapse evidence for step 2" })).toHaveTextContent("Unavailable");
    expect(within(row).getByTestId("step-inline-missing")).toHaveTextContent(
      "No recorded evidence for this step.",
    );
  });

  it("uses semantic response labels and only displays the persisted explanation", () => {
    const responseStep: TestStep = {
      id: "response-assert",
      kind: "assert",
      assertion: { type: "responseContains", needle: "recorded expectation" },
    };
    const { rerender } = render(
      <StepReplayView
        steps={[responseStep]}
        inlineInspector
        stepResults={[{ stepId: responseStep.id, stepIndex: 0, kind: "assert", status: "fail", reason: "Persisted response diagnostic." }]}
        stepResultsAuthoritative
      />,
    );

    const row = screen.getByTestId("step-replay-row");
    expect(within(row).getByText("Response contains expected text")).toBeInTheDocument();
    expect(within(row).getByText("Persisted response diagnostic.")).toBeInTheDocument();
    expect(within(row).getByText("Unavailable")).toBeInTheDocument();
    expect(within(row).queryByText("The response did not contain the expected text.")).toBeNull();

    rerender(<StepReplayView steps={[responseStep]} presentation="scorecard" />);
    expect(screen.getByText('Response contains "recorded expectation"')).toBeInTheDocument();
  });

  it("shows the observed assistant response text for a passed response assertion", () => {
    const responseStep: TestStep = {
      id: "response-assert",
      kind: "assert",
      assertion: { type: "responseContains", needle: "owl-orbit-ready" },
    };
    render(
      <StepReplayView
        steps={[responseStep]}
        inlineInspector
        stepEvidenceById={
          new Map([
            [
              responseStep.id,
              {
                observedResponse: "echo: owl-orbit-ready",
                expectedToolCalls: [],
                actualToolCalls: [],
                toolMessages: [],
              },
            ],
          ])
        }
        stepResults={[
          { stepId: responseStep.id, stepIndex: 0, kind: "assert", status: "ok" },
        ]}
        stepResultsAuthoritative
      />,
    );

    const panel = screen.getByTestId("step-inline-inspector");
    expect(within(panel).getByText("Observed")).toBeInTheDocument();
    expect(within(panel).getByText("echo: owl-orbit-ready")).toBeInTheDocument();
    expect(within(panel).queryByText("Unavailable")).toBeNull();
    const copyExpected = within(panel).getByRole("button", { name: "Copy expected value" });
    expect(copyExpected).toHaveClass("shrink-0");
    expect(copyExpected).not.toHaveClass("absolute");
    expect(copyExpected.previousElementSibling).toHaveClass("whitespace-pre-wrap", "break-words", "flex-1");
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
    expect(within(row).getByRole("button", { name: "Collapse evidence for step 1" })).toHaveAttribute("aria-expanded", "true");
    expect(within(row).getByRole("button", { name: "Collapse evidence for step 1" })).toHaveTextContent("Unavailable");
    expect(within(row).getByText("Observed")).toBeInTheDocument();
  });

  it("opens the first passed assertion by default and keeps legacy rows unchanged", () => {
    const { rerender } = render(
      <StepReplayView
        steps={[steps[1]]}
        inlineInspector
        stepResults={[{ stepId: "assert-1", stepIndex: 0, kind: "assert", status: "ok" }]}
        stepResultsAuthoritative
      />,
    );
    const row = screen.getByTestId("step-replay-row");
    const toggle = within(row).getByRole("button", { name: "Collapse evidence for step 1" });
    expect(toggle).toHaveTextContent("Passed");
    expect(within(row).getByTestId("step-inline-inspector")).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(within(row).getByRole("button", { name: "Expand evidence for step 1" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(within(row).getByRole("button", { name: "Expand evidence for step 1" }));
    expect(within(row).getByTestId("step-inline-inspector")).toBeInTheDocument();

    rerender(<StepReplayView steps={[steps[1]]} />);
    expect(screen.getByTestId("step-replay-row")).toBeInTheDocument();
    expect(screen.queryByTestId("step-inline-inspector")).toBeNull();
  });
});
