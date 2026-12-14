import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { evalTraceBlobV1Z } from "@/shared/eval-trace";
import { ToolRenameNotice } from "../tool-rename-notice";

const rename = { originalName: "cart.add", modelName: "cart_add_2" };
const span = {
  id: "model",
  name: "LLM",
  category: "llm",
  startMs: 0,
  endMs: 1,
  toolRenames: [rename],
};

describe("ToolRenameNotice", () => {
  it("shows one notice after reload even when no tools were called", () => {
    const saved = JSON.stringify({
      traceVersion: 1,
      messages: [],
      spans: [span, { ...span, id: "model2" }],
    });
    const trace = evalTraceBlobV1Z.parse(JSON.parse(saved));
    render(<ToolRenameNotice spans={trace.spans} />);
    expect(screen.getByRole("status").textContent).toBe(
      "MCPJam renamed cart.add to cart_add_2 for compatibility with this environment.",
    );
  });

  it("groups distinct pairs and lets the user expand them", () => {
    const other = { originalName: "files/read", modelName: "files_read" };
    render(
      <ToolRenameNotice
        spans={[span, { ...span, toolRenames: [rename, other] }]}
      />,
    );
    const summary = screen.getByText(/MCPJam renamed 2 tools/);
    fireEvent.click(summary);
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["cart.add to cart_add_2", "files/read to files_read"]);
  });

  it("stays hidden for old traces, invalid data and unchanged names", () => {
    const { rerender } = render(<ToolRenameNotice spans={undefined} />);
    expect(screen.queryByRole("status")).toBeNull();
    rerender(
      <ToolRenameNotice
        spans={[
          null,
          {
            ...span,
            toolRenames: [null, { originalName: "read", modelName: "read" }],
          },
        ]}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });
});
