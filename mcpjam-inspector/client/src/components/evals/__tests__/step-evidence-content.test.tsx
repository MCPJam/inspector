import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AssertStep } from "@/shared/steps";
import {
  StepAssertionEvidence,
  StepPromptEvidence,
  StepToolEvidence,
} from "../step-evidence-content";

describe("StepAssertionEvidence", () => {
  it("preserves single-property keys and string versus number values", () => {
    const step = {
      id: "assert-1",
      kind: "assert",
      assertion: {
        type: "toolCalledWith",
        toolName: "lookup",
        args: { args: { count: "1" } },
      },
    } satisfies AssertStep;

    const { container } = render(
      <StepAssertionEvidence
        step={step}
        evidence={{
          expectedToolCalls: [],
          actualToolCalls: [{ toolName: "lookup", arguments: { count: 1 } }],
          toolMessages: [],
        }}
      />,
    );

    expect(screen.getAllByText('"count"').length).toBeGreaterThan(0);
    expect(screen.getAllByText('"1"').length).toBeGreaterThan(0);
    expect(screen.getAllByText("1").length).toBeGreaterThan(0);
    expect(container.querySelector("button .lucide-copy")).toBeInTheDocument();
  });

  it("shows stored widget calls alongside transcript requests", () => {
    const step = {
      id: "assert-1",
      kind: "assert",
      assertion: {
        type: "toolCalledWith",
        toolName: "widget-submit",
        args: { args: {} },
      },
    } satisfies AssertStep;

    render(
      <StepAssertionEvidence
        step={step}
        evidence={{
          expectedToolCalls: [],
          actualToolCalls: [
            { toolName: "lookup", arguments: { id: 1 } },
            { toolName: "widget-submit", arguments: { id: 1 } },
          ],
          toolMessages: [
            {
              label: "Tool request",
              value: { toolCallId: "lookup-1", input: { id: 1 } },
            },
          ],
        }}
      />,
    );

    expect(screen.getByText('"widget-submit"')).toBeInTheDocument();
    expect(screen.getByText('"lookup"')).toBeInTheDocument();
  });

  it("keeps unavailable observed evidence as plain text", () => {
    const step = {
      id: "assert-1",
      kind: "assert",
      assertion: {
        type: "toolCalledWith",
        toolName: "lookup",
        args: { args: {} },
      },
    } satisfies AssertStep;

    render(
      <StepAssertionEvidence
        step={step}
        evidence={{
          expectedToolCalls: [],
          actualToolCalls: [],
          toolMessages: [],
        }}
      />,
    );

    const unavailable = screen.getByText("Unavailable");
    expect(unavailable).toBeInTheDocument();
    expect(unavailable.closest("button")).toBeNull();
  });

  it("renders full expected responses as copyable raw text", () => {
    const expectedOutput = `const answer = ${"x".repeat(500)};`;
    render(
      <StepPromptEvidence
        evidence={{
          expectedOutput,
          expectedToolCalls: [],
          actualToolCalls: [],
          toolMessages: [],
        }}
      />,
    );

    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "CODE" && element.textContent === expectedOutput,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy expected response" }),
    ).toBeInTheDocument();
  });

  it("renders full observed tool output as typed JSON", () => {
    const output = `result ${"y".repeat(500)}`;
    const { container } = render(
      <StepToolEvidence
        evidence={{
          expectedToolCalls: [],
          actualToolCalls: [],
          toolMessages: [{ label: "Tool result", value: output }],
        }}
      />,
    );

    expect(screen.getByText(JSON.stringify(output))).toBeInTheDocument();
    expect(container.querySelector("button .lucide-copy")).toBeInTheDocument();
  });

  it("keeps stored string and number evidence distinct", () => {
    render(
      <StepToolEvidence
        evidence={{
          expectedToolCalls: [],
          actualToolCalls: [],
          toolMessages: [
            { label: "Tool request", value: "1" },
            { label: "Tool result", value: 1 },
          ],
        }}
      />,
    );

    expect(screen.getByText('"1"')).toBeInTheDocument();
    expect(screen.getByText("1")).toBeInTheDocument();
  });
});
