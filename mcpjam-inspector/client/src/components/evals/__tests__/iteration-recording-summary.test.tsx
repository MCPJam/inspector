import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { TestStep } from "@/shared/steps";
import { IterationRecordingSummary } from "../iteration-recording-summary";
import {
  effortCounts,
  markHeadline,
  readIterationRecording,
} from "../recording-results";
import type { EvalIteration } from "../types";

const steps: TestStep[] = [
  { id: "p1", kind: "prompt", prompt: "Book LA2045" },
  {
    id: "a1",
    kind: "assert",
    assertion: { type: "responseContains", needle: "booked" },
  },
  {
    id: "i1",
    kind: "interact",
    toolName: "search_flights",
    action: { kind: "click", target: { text: "Select" } },
  },
];
const question = {
  kind: "question",
  server: "flights-mcp",
  tool: "book_flight",
  message: "Seat preference?",
  reason: "No saved reply fits this question, so the run declined it.",
};
const approval = {
  kind: "approval",
  server: "flights-mcp",
  tool: "book_flight",
  reason: "This call went past its approval rule's limit, so the run denied it.",
};
const effort = { questions: 2, approvals: 1, clicks: 1, decisionMs: 4_200 };

type Row = Pick<EvalIteration, "status" | "effort" | "metadata">;
const row = (over: Partial<Row> = {}): Row => ({
  status: "completed",
  effort,
  metadata: {
    stepResults: [
      { stepId: "p1", stepIndex: 0, kind: "prompt", status: "ok" },
      {
        stepId: "i1",
        stepIndex: 2,
        kind: "interact",
        status: "ok",
        offRecording: [question, approval],
      },
    ],
  },
  ...over,
});

describe("readIterationRecording", () => {
  it("numbers marks by the editor's steps and keeps the effort", () => {
    const recording = readIterationRecording(row(), steps)!;
    expect(recording.effort).toEqual(effort);
    expect(recording.marks).toEqual([
      { ...question, step: 2 },
      { ...approval, step: 2 },
    ]);
    expect(markHeadline(recording.marks[0]!)).toBe(
      "Left the recording at step 2 by declining “Seat preference?”",
    );
    expect(markHeadline(recording.marks[1]!)).toBe(
      "Left the recording at step 2 by denying book_flight",
    );
    expect(effortCounts(effort)).toBe("2 questions, 1 approval, 1 click");
  });

  it("reads what a frozen run skipped, with the reasons", () => {
    const recording = readIterationRecording(
      row({
        effort: undefined,
        metadata: {
          frozenRun: {
            skippedSteps: [
              { stepId: "a1", stepIndex: 1, kind: "assert", reason: "A frozen run has no model reply to check." },
            ],
            skippedChecks: [
              { type: "finalAssistantMessageNonEmpty", reason: "A frozen run has no model reply to check." },
            ],
          },
        },
      }),
      steps,
    )!;
    expect(recording.frozenSkips).toEqual([
      {
        label: 'Response contains "booked", after step 1',
        reason: "A frozen run has no model reply to check.",
      },
      {
        label: "Final message non-empty, after the run",
        reason: "A frozen run has no model reply to check.",
      },
    ]);
  });

  it("is null for a row from before recorded cases, and drops malformed marks", () => {
    expect(readIterationRecording({ status: "completed" }, steps)).toBeNull();
    expect(
      readIterationRecording(
        row({
          effort: { questions: -1 } as never,
          metadata: { stepResults: [{ stepId: "p1", offRecording: [{ kind: "other" }] }] },
        }),
        steps,
      ),
    ).toBeNull();
  });
});

describe("IterationRecordingSummary", () => {
  it("leads a left-recording iteration with where it left and what to do", () => {
    render(
      <IterationRecordingSummary
        iteration={row({ status: "left_recording" })}
        steps={steps}
      />,
    );
    const notice = screen.getByTestId("preflight-notice");
    expect(notice).toHaveTextContent(
      "Left the recording at step 2 by declining “Seat preference?”",
    );
    expect(notice).toHaveTextContent(
      "No saved reply fits this question, so the run declined it. Record the case again, or add the missing reply or approval rule.",
    );
    const more = screen.getByText("Also left the recording").parentElement!;
    expect(within(more).getByText("Denied book_flight on flights-mcp at step 2")).toBeTruthy();
    expect(screen.getByTestId("iteration-effort")).toHaveTextContent(
      "Effort 2 questions, 1 approval, 1 click, 4s in total",
    );
  });

  it("lists the marks of an iteration that passed anyway, without the notice", () => {
    render(<IterationRecordingSummary iteration={row()} steps={steps} />);
    expect(screen.queryByTestId("preflight-notice")).toBeNull();
    expect(screen.getByText("Left the recording")).toBeTruthy();
    expect(
      screen.getByText("Declined “Seat preference?” from flights-mcp at step 2"),
    ).toBeTruthy();
  });

  it("lists a frozen run's skipped checks", () => {
    render(
      <IterationRecordingSummary
        iteration={row({
          effort: undefined,
          metadata: {
            frozenRun: {
              skippedSteps: [],
              skippedChecks: [{ type: "responseContains", reason: "A frozen run has no model reply to check." }],
            },
          },
        })}
        steps={steps}
      />,
    );
    expect(screen.getByText("Skipped because this run replays recorded calls only")).toBeTruthy();
    expect(screen.getByText("Response contains, after the run")).toBeTruthy();
    expect(screen.getByText("A frozen run has no model reply to check.")).toBeTruthy();
  });

  it("hides the effort line when the run needed no one", () => {
    render(
      <IterationRecordingSummary
        iteration={row({
          effort: { questions: 0, approvals: 0, clicks: 0, decisionMs: 0 },
        })}
        steps={steps}
      />,
    );
    expect(screen.queryByTestId("iteration-effort")).toBeNull();
  });

  it("renders nothing when the run needed no one and left nothing to list", () => {
    const { container } = render(
      <IterationRecordingSummary
        iteration={{
          status: "completed",
          effort: { questions: 0, approvals: 0, clicks: 0, decisionMs: 0 },
        }}
        steps={steps}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing for a row with no recording facts", () => {
    const { container } = render(
      <IterationRecordingSummary iteration={{ status: "completed" }} steps={steps} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
