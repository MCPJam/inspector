import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { evalTraceBlobV1Z } from "@/shared/eval-trace";
import { ToolRenameNotice } from "../tool-rename-notice";

const rename = {
  originalName: "cart.add",
  modelName: "cart_add_2",
  reasons: ["dots", "collision", "rule-anthropic"],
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
  it.each([
    ["1cart", "_cart", "google-first-character", "Gemini requires tool names to start with a letter or underscore"],
    ["a::b", "a__b", "google-multiple-colons", "Gemini allows at most one colon in a tool name"],
  ])("explains the Gemini restriction for %s", (originalName, modelName, reason, why) => {
    const toolRenames = [{ originalName, modelName, reasons: [reason, "rule-google"] }];
    render(<ToolRenameNotice spans={[{ ...span, toolRenames }]} />);
    expect(screen.getByRole("status").textContent).toBe(
      `MCPJam renamed ${originalName} to ${modelName} because ${why}.`,
    );
  });

  it("explains the full Claude Code name limit", () => {
    const toolRenames = [{
      originalName: "x".repeat(98),
      modelName: "x".repeat(97),
      reasons: ["claude-code-qualified-length", "rule-claude-code"],
    }];
    render(<ToolRenameNotice spans={[{ ...span, toolRenames }]} />);
    expect(screen.getByRole("status").textContent).toContain(
      "Claude Code limits tool names to 128 characters including prefixes",
    );
  });

  it("shows one notice after reload even when no tools were called", () => {
    const saved = JSON.stringify({
      traceVersion: 1,
      messages: [],
      spans: [span, { ...span, id: "model2" }],
    });
    const trace = evalTraceBlobV1Z.parse(JSON.parse(saved));
    render(<ToolRenameNotice spans={trace.spans} />);
    expect(screen.getByRole("status").textContent).toBe(
      "MCPJam renamed cart.add to cart_add_2 because Anthropic disallows dots in tool names and another tool already used the resulting name.",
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
      "cart.add to cart_add_2 because Anthropic disallows dots in tool names and another tool already used the resulting name.",
      "files/read to files_read because MCPJam disallows slashes in tool names.",
    ]);
  });

  it.each(["codex-prefix", "copilot-cli-prefix"])(
    "hides old %s notices",
    (reason) => {
      const pair = {
        originalName: "cart_add",
        registeredName: "mcp__shop__cart_add",
        modelName: "shop__cart_add",
        reasons: [reason],
      };
      render(<ToolRenameNotice spans={[{ ...span, toolRenames: [pair] }]} />);
      expect(screen.queryByRole("status")).toBeNull();
    },
  );

  it("attributes the 64-character limit to Mistral", () => {
    const pair = {
      originalName: "x".repeat(65),
      modelName: "x".repeat(64),
      reasons: ["length-64", "rule-mistral"],
    };
    render(<ToolRenameNotice spans={[{ ...span, toolRenames: [pair] }]} />);
    expect(screen.getByRole("status").textContent).toContain(
      "Mistral limits tool names to 64 characters",
    );
  });

  it("uses the recorded limit and ignores an internal prefix reason", () => {
    const pair = {
      originalName: "x".repeat(129),
      modelName: "x".repeat(128),
      reasons: ["length-128", "rule-google", "codex-prefix"],
    };
    render(<ToolRenameNotice spans={[{ ...span, toolRenames: [pair] }]} />);
    expect(screen.getByRole("status").textContent).toBe(
      `MCPJam renamed ${pair.originalName} to ${pair.modelName} because Gemini limits tool names to 128 characters.`,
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
