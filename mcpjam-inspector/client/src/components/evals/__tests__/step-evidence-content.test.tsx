import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AssertStep } from "@/shared/steps";
import { StepAssertionEvidence } from "../step-evidence-content";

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

    render(
      <StepAssertionEvidence
        step={step}
        evidence={{
          expectedToolCalls: [],
          actualToolCalls: [{ toolName: "lookup", arguments: { count: 1 } }],
          toolMessages: [],
        }}
      />,
    );

    expect(screen.getByText('{"count":"1"}')).toBeInTheDocument();
    expect(screen.getByText('{"count":1}')).toBeInTheDocument();
  });
});
