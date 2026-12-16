import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MCPJamMarkIndicator } from "../mcpjam-mark";

describe("MCPJamMarkIndicator", () => {
  it("renders the reasoning waiting state instead of three dots", () => {
    const { container } = render(<MCPJamMarkIndicator />);

    const root = screen.getByTestId("loading-indicator-mcpjam");
    expect(root).toHaveAttribute("role", "status");
    expect(root).toHaveTextContent("Thinking");
    expect(container.querySelector(".chat-breathe")).toHaveClass("bg-primary");
    expect(
      container.querySelectorAll(".mcpjam-mark-indicator__dot"),
    ).toHaveLength(0);
  });
});
