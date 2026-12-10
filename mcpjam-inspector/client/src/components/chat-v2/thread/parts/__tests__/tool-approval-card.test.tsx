import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ToolApprovalCard } from "../tool-approval-card";

function renderCard() {
  render(
    <ToolApprovalCard
      displayLabel="search_mcp_jam_documentation"
      harnessTarget="https://example.com/mcp"
      paramCount={1}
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
    expect(row.className).toContain("flex-wrap");
    const label = screen.getByText("search_mcp_jam_documentation");
    expect(label.className).toContain("truncate");
    expect(label.className).not.toMatch(/shrink-0|max-w-/);
    expect(label.title).toBe("search_mcp_jam_documentation");
  });

  it("keeps small labels at reading contrast", () => {
    renderCard();
    for (const text of [
      "Run",
      "1 parameter",
      "Deny",
      "https://example.com/mcp",
    ])
      expect(screen.getByText(text).className).not.toMatch(/muted-foreground/);
  });

  it("opens the arguments from the call row", () => {
    renderCard();
    const toggle = screen.getByRole("button", { name: /1 parameter/ });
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
        paramCount={0}
        hasInput={false}
        inputData={undefined}
        visualState="pending"
        onDecision={() => {}}
      />,
    );
    expect(screen.getByText("from Linear Issues Workspace")).toHaveAttribute(
      "title",
      "Linear Issues Workspace",
    );
    expect(screen.getByText("from app.example.com")).toHaveAttribute(
      "title",
      "app.example.com",
    );
  });
});
