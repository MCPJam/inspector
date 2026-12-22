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

    const tree = screen.getByRole("img", { name: /christmas tree/i });
    fireEvent.click(tree);

    expect(onParentClick).not.toHaveBeenCalled();
    expect(tree.className).toContain("xmas-tree--shake");
  });
});
