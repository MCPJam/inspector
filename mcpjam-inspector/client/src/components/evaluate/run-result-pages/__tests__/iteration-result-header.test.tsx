import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IterationResultHeader } from "@/components/evals/iteration-result-header";

describe("IterationResultHeader", () => {
  it("separates client and model identity from timestamp and disclosed run details", () => {
    render(
      <IterationResultHeader
        title="Iteration #4"
        result="passed"
        resultLabel="Passed"
        clientName="Cursor"
        clientLogo="/cursor.svg"
        model="gpt-4o"
        timestamp={Date.now()}
        iterationId="iteration-123456789"
        density="compact"
        details={<span>12 tools</span>}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "Iteration #4" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Passed")).toBeInTheDocument();
    expect(screen.getByText("Cursor")).toBeInTheDocument();
    expect(screen.getByText("Model")).toBeInTheDocument();
    expect(screen.getByText("gpt-4o")).toBeInTheDocument();
    expect(screen.getByText("Just now").parentElement).toHaveClass(
      "text-muted-foreground",
    );
    expect(screen.getByText("12 tools")).toBeInTheDocument();

    const disclosure = screen.getByTestId("iteration-result-details");
    expect(disclosure).not.toHaveAttribute("open");
    const copyButton = within(disclosure).getByRole("button", {
      name: "Copy iteration ID",
    });
    expect(copyButton).toBeInTheDocument();

    const summary = within(disclosure).getByText("Details").closest("summary");
    expect(summary).not.toBeNull();
    expect(summary).toHaveAttribute("aria-label", "Iteration details");
    fireEvent.click(summary!);

    expect(disclosure).toHaveAttribute("open");
    expect(within(disclosure).getByText("iteratio")).toBeInTheDocument();
    expect(copyButton).toHaveAttribute("aria-label", "Copy iteration ID");
  });
});
