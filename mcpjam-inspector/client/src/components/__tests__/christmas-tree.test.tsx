import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChristmasTree } from "@/components/christmas-tree";

describe("ChristmasTree", () => {
  it("shakes on click without triggering the logo's navigation", () => {
    const onParentClick = vi.fn();
    render(
      <button type="button" onClick={onParentClick}>
        <ChristmasTree />
      </button>,
    );

    const tree = screen.getByTitle("Happy holidays from MCPJam.");
    fireEvent.click(tree);

    expect(onParentClick).not.toHaveBeenCalled();
    expect(tree.className).toContain("xmas-tree--shake");
  });

  it("leaves the logo button's accessible name unchanged", () => {
    render(
      <button type="button">
        <img alt="MCP Jam" src="/mcp_jam_light.png" />
        <ChristmasTree />
      </button>,
    );

    expect(screen.getByRole("button", { name: "MCP Jam" })).toBeTruthy();
  });
});
