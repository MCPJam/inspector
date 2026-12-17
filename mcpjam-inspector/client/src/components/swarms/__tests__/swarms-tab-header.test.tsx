import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SwarmsTabHeader, type SwarmViewOption } from "../swarms-tab-header";

const VIEW_OPTIONS = [
  { value: "overview", label: "Overview" },
  { value: "journeys", label: "Personas" },
  { value: "sessions", label: "Sessions" },
] as const satisfies readonly SwarmViewOption[];

describe("SwarmsTabHeader", () => {
  it("keeps view tabs on the same row as the title and CTA", () => {
    const onViewModeChange = vi.fn();
    render(
      <SwarmsTabHeader
        projectId="proj-1"
        viewMode="overview"
        viewOptions={VIEW_OPTIONS}
        onViewModeChange={onViewModeChange}
        onNewSwarm={vi.fn()}
      />,
    );

    const title = screen.getByRole("heading", { name: "Swarm" });
    const overview = screen.getByRole("button", { name: "Overview" });
    const create = screen.getByRole("button", { name: /create new swarm/i });
    const row = screen.getByTestId("swarms-tab-header-chrome-title-row");

    expect(row).toContainElement(title);
    expect(row?.contains(overview)).toBe(true);
    expect(row?.contains(create)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Personas" }));
    expect(onViewModeChange).toHaveBeenCalledWith("journeys");
  });

  it.each(VIEW_OPTIONS)("keeps the divider and shows the tagline only on Overview ($label)", ({ value }) => {
    render(
      <SwarmsTabHeader
        projectId="proj-1"
        viewMode={value}
        viewOptions={VIEW_OPTIONS}
        onViewModeChange={vi.fn()}
        onNewSwarm={vi.fn()}
      />,
    );

    const header = screen.getByTestId("swarms-tab-header-chrome");
    const tagline = within(header).queryByText(
      "Design synthetic testing agents with unique personas and goals, then run automated user journeys to see how users actually interact with your MCP server.",
    );
    expect(Boolean(tagline)).toBe(value === "overview");
    expect(header).toHaveClass("border-b");
  });
});
