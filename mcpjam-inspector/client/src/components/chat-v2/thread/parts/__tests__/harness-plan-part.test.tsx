import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { HarnessPlanPart } from "../harness-plan-part";

describe("HarnessPlanPart", () => {
  it("shows the plan as a checklist with its progress", () => {
    render(
      <HarnessPlanPart
        plan={{
          explanation: "Fix the login bug",
          steps: [
            { step: "Read the code", status: "completed" },
            { step: "Write the fix", status: "inProgress" },
            { step: "Run the tests", status: "pending" },
          ],
        }}
      />,
    );
    expect(screen.getByText("1 of 3 done")).toBeInTheDocument();
    expect(screen.getByText("Fix the login bug")).toBeInTheDocument();
    expect(screen.getByLabelText("Done")).toBeInTheDocument();
    expect(screen.getByLabelText("In progress")).toBeInTheDocument();
    expect(screen.getByLabelText("To do")).toBeInTheDocument();
    expect(
      screen
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("data-status")),
    ).toEqual(["completed", "inProgress", "pending"]);
  });

  it("moves the current step only while the turn runs", () => {
    const plan = {
      steps: [{ step: "Write the fix", status: "inProgress" as const }],
    };
    const { rerender } = render(<HarnessPlanPart plan={plan} live />);
    expect(screen.getByText("Write the fix")).toHaveClass(
      "reasoning-shimmer-text",
    );
    expect(screen.getByLabelText("In progress")).toHaveClass("animate-spin");
    rerender(<HarnessPlanPart plan={plan} />);
    expect(screen.getByText("Write the fix")).not.toHaveClass(
      "reasoning-shimmer-text",
    );
    expect(screen.getByLabelText("In progress")).not.toHaveClass(
      "animate-spin",
    );
  });

  it("folds a finished plan, and opens it again", () => {
    render(
      <HarnessPlanPart
        plan={{ steps: [{ step: "Write the fix", status: "completed" }] }}
      />,
    );
    const header = screen.getByRole("button", { name: /1 of 1 done/ });
    expect(header).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "true");
  });

  it("an empty plan renders nothing", () => {
    const { container } = render(<HarnessPlanPart plan={{ steps: [] }} />);
    expect(container).toBeEmptyDOMElement();
  });
});
