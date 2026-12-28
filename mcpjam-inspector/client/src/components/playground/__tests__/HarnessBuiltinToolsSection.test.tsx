import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { HarnessBuiltinToolsSection } from "../HarnessBuiltinToolsSection";
import type { HarnessBuiltinToolInfo } from "@/hooks/useHarnessBuiltinTools";

const tools: HarnessBuiltinToolInfo[] = [
  { key: "read", name: "Read", description: "Read files" },
  { key: "grep", name: "Grep", description: "Search file contents" },
];

describe("HarnessBuiltinToolsSection", () => {
  it("shows entries only on request and labels them as unverified examples", () => {
    const onSelect = vi.fn();
    render(
      <HarnessBuiltinToolsSection
        tools={tools}
        searchQuery=""
        selectedKey={null}
        onSelect={onSelect}
      />,
    );

    const reference = screen.getByRole("button", { name: "Agent tool reference" });
    expect(reference).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /Grep/i })).not.toBeInTheDocument();

    fireEvent.click(reference);
    expect(
      screen.getByText(/can't verify which tools the agent can use/i),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Grep/i }));
    expect(onSelect).toHaveBeenCalledWith("grep");
  });

  it("filters reference entries when the disclosure is open", () => {
    render(
      <HarnessBuiltinToolsSection
        tools={tools}
        searchQuery="grep"
        selectedKey="grep"
        onSelect={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Agent tool reference" }));
    expect(screen.getByRole("button", { name: /Grep/i })).toHaveClass(
      "bg-primary/10",
    );
    expect(screen.queryByRole("button", { name: /Read/i })).not.toBeInTheDocument();
  });

  it("renders nothing when there are no reference entries", () => {
    const { container } = render(
      <HarnessBuiltinToolsSection
        tools={[]}
        searchQuery=""
        selectedKey={null}
        onSelect={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
