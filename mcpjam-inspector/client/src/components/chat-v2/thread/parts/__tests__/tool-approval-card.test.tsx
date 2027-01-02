import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ToolApprovalCard } from "../tool-approval-card";

function renderCard() {
  render(
    <ToolApprovalCard
      displayLabel="search_mcp_jam_documentation"
      hasInput
      inputData={{ query: "swarms" }}
      visualState="pending"
      onDecision={() => {}}
    />,
  );
}

describe("ToolApprovalCard", () => {
  // A narrow Ask panel used to push Approve past the card edge.
  it("wraps the decision buttons onto their own row in narrow panels", () => {
    renderCard();
    const approve = screen.getByRole("button", { name: "Approve" });
    const actions = approve.parentElement!;
    const row = actions.parentElement!;
    expect(screen.getByRole("button", { name: "Deny" }).parentElement).toBe(
      actions,
    );
    expect(actions.className).toContain("shrink-0");
    expect(actions.className).toContain("ml-auto");
    expect(row.className).toContain("flex-wrap");
    const summary = screen.getByText("Search mcp jam documentation · swarms");
    expect(summary.className).toContain("truncate");
    expect(summary.title).toBe("search_mcp_jam_documentation");
    // The summary carries the call's arguments, so session replay skips it.
    expect(summary).toHaveAttribute("data-ph-no-capture");
  });

  it("keeps small labels at reading contrast", () => {
    renderCard();
    for (const text of ["Search mcp jam documentation · swarms", "Deny"])
      expect(screen.getByText(text).className).not.toMatch(/muted-foreground/);
  });

  it("fills Approve with the brand Jam orange", () => {
    renderCard();
    expect(screen.getByRole("button", { name: /approve/i }).className).toMatch(
      /\bbg-primary\b/,
    );
    expect(
      screen.getByRole("button", { name: /approve/i }).querySelector("svg"),
    ).toBeNull();
  });

  // The person approves the literal command, not the model's description.
  it("names a harness command by its target, not its description", () => {
    render(
      <ToolApprovalCard
        displayLabel="bash"
        harnessTarget="rm -rf build"
        hasInput
        inputData={{ command: "rm -rf build", description: "Clean up" }}
        visualState="pending"
        onDecision={() => {}}
      />,
    );
    expect(screen.getByTestId("tool-approval-target")).toHaveTextContent(
      "rm -rf build",
    );
    expect(screen.getByTitle("bash")).toHaveTextContent(/^Run$/);
  });

  it("opens the input from the call row", () => {
    renderCard();
    const toggle = screen.getByRole("button", { name: /swarms/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Input")).toBeInTheDocument();
    expect(screen.getByText(/"swarms"/)).toBeInTheDocument();
  });

  it("names both sources, each in full on hover", () => {
    render(
      <ToolApprovalCard
        displayLabel="create_ticket"
        appToolAttribution={{ appName: "Linear Issues Workspace" }}
        pageToolAttribution={{ origin: "https://app.example.com" }}
        hasInput={false}
        inputData={undefined}
        visualState="pending"
        onDecision={() => {}}
      />,
    );
    expect(screen.getByText("from Linear Issues Workspace")).toHaveAttribute(
      "title",
      "from Linear Issues Workspace",
    );
    expect(screen.getByText("from app.example.com")).toHaveAttribute(
      "title",
      "from app.example.com",
    );
  });
});
