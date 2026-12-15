import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { evalTraceBlobV1Z } from "@/shared/eval-trace";
import { ToolRenameNotice } from "../tool-rename-notice";

const rename = {
  originalName: "cart.add",
  modelName: "cart_add_2",
  reasons: ["dots", "collision"],
};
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
      "MCPJam renamed cart.add to cart_add_2 because its provider compatibility rules disallow dots and another tool already used the resulting name.",
    );
  });

  it("groups distinct pairs and lets the user expand them", () => {
    const other = {
      originalName: "files/read",
      modelName: "files_read",
      reasons: ["slashes"],
    };
    render(
      <ToolRenameNotice
        spans={[span, { ...span, toolRenames: [rename, other] }]}
      />,
    );
    const summary = screen.getByText(/MCPJam renamed 2 tools/);
    fireEvent.click(summary);
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual([
      "cart.add to cart_add_2 because its provider compatibility rules disallow dots and another tool already used the resulting name.",
      "files/read to files_read because its provider compatibility rules disallow slashes.",
    ]);
  });

  it("explains the Codex prefix rule without blaming the provider", () => {
    const pair = {
      originalName: "cart_add",
      registeredName: "mcp__shop__cart_add",
      modelName: "shop__cart_add",
      reasons: ["codex-prefix"],
    };
    render(<ToolRenameNotice spans={[{ ...span, toolRenames: [pair] }]} />);
    expect(screen.getByRole("status").textContent).toBe(
      "MCPJam renamed mcp__shop__cart_add to shop__cart_add because Codex adds its own MCP prefix.",
    );
  });

  it("shows recorded names on rejected requests with no model span", () => {
    render(<ToolRenameNotice spans={[{ ...span, category: "error" }]} />);
    expect(screen.getByText("cart.add")).toBeInTheDocument();
  });

  it("keeps a neutral fallback for saved mappings with no recorded reason", () => {
    const pair = { originalName: "cart.add", modelName: "cart_add" };
    render(<ToolRenameNotice spans={[{ ...span, toolRenames: [pair] }]} />);
    expect(screen.getByRole("status").textContent).toContain(
      "for compatibility with this environment.",
    );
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
