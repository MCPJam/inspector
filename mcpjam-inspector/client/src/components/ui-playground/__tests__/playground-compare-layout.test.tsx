import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { PlaygroundCompareLayout } from "../playground-compare-layout";

const lanes = [
  { id: "model:My Model", label: "My Model", status: "running" },
  { id: "model:Another Model", label: "Another Model", status: "error" },
] as const;

function Compare() {
  const [selected, select] = useState<string | null>(null);
  return (
    <PlaygroundCompareLayout
      lanes={lanes}
      selectedLaneId={selected}
      onSelectLane={select}
      gridTestId="compare-grid"
    >
      {(renderPanel) =>
        lanes.map((lane) => renderPanel(lane.id, () => lane.label))
      }
    </PlaygroundCompareLayout>
  );
}

it("links tabs, statuses and panels for model aliases containing spaces", async () => {
  const width = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockReturnValue(354);
  try {
    render(<Compare />);
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("My Model");
    expect(screen.getByRole("tab", { name: "My Model" }))
      .toHaveAccessibleDescription("Running");
    const other = screen.getByRole("tab", { name: "Another Model" });
    expect(other).toHaveAccessibleDescription("Failed");
    await userEvent.click(other);
    expect(other).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Another Model");
  } finally {
    width.mockRestore();
  }
});

it.each([354, 600])(
  "keeps status words screen-reader-only at %i px of available width",
  (availableWidth) => {
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(availableWidth);
    try {
      render(<Compare />);
      const tab = screen.getByRole("tab", { name: "My Model" });
      expect(tab).toHaveAccessibleDescription("Running");
      expect(screen.getByText("Running")).toHaveClass("sr-only", { exact: true });
      expect(tab).toHaveAttribute("title", "My Model");
    } finally {
      width.mockRestore();
    }
  },
);
