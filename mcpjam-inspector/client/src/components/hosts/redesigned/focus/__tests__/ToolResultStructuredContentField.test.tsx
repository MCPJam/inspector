import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ToolResultStructuredContentField } from "../ToolResultStructuredContentField";

it("resets the override while preserving the measured rule and image policy", () => {
  const onChange = vi.fn();
  render(
    <ToolResultStructuredContentField
      policy={{
        directCall: "opencode",
        structuredContent: "both",
        directContent: { image: false },
      }}
      disabled={false}
      onChange={onChange}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Use default formatting" }));
  expect(onChange).toHaveBeenCalledWith({
    directCall: "opencode",
    directContent: { image: false },
  });
});
