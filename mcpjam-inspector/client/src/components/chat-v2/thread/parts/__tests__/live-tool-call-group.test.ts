import { describe, expect, it } from "vitest";
import type { UIMessage } from "@ai-sdk/react";
import { Search } from "lucide-react";
import {
  lastPartShowsProgress,
  segmentStepParts,
  toToolCallGroupItem,
} from "../live-tool-call-group";

type Part = UIMessage["parts"][number];

const tool = (
  id: string,
  state: string,
  extra: Record<string, unknown> = {},
): Part =>
  ({
    type: "tool-search_mcp_docs",
    toolCallId: id,
    state,
    input: { query: "auth" },
    ...(state === "output-available" ? { output: { hits: 2 } } : {}),
    ...extra,
  }) as unknown as Part;

const text = (value: string, state?: "streaming" | "done"): Part =>
  ({ type: "text", text: value, state }) as Part;

describe("segmentStepParts", () => {
  it("folds consecutive plain tool calls into one group", () => {
    const segments = segmentStepParts(
      [
        tool("a", "output-available"),
        tool("b", "input-available"),
        text("Found it"),
      ],
      {},
    );
    expect(segments.map((segment) => segment.kind)).toEqual(["tools", "part"]);
    const group = segments[0];
    expect(group.kind === "tools" && group.calls.map((c) => c.status)).toEqual([
      "done",
      "running",
    ]);
  });

  it("keeps text between calls and cards that need their own UI apart", () => {
    const segments = segmentStepParts(
      [
        tool("a", "output-available"),
        text("Next"),
        tool("b", "approval-requested", {
          approval: { id: "ap-1" },
        }),
        tool("c", "output-available", {
          type: "tool-ui_ask_user",
        }),
        tool("d", "output-available"),
      ],
      {},
    );
    expect(segments.map((segment) => segment.kind)).toEqual([
      "tools",
      "part",
      "part",
      "part",
      "tools",
    ]);
  });

  it("leaves App widgets to the full tool card", () => {
    const segments = segmentStepParts([tool("a", "output-available")], {
      search_mcp_docs: { ui: { resourceUri: "ui://docs/view" } },
    });
    expect(segments[0].kind).toBe("part");
  });
});

describe("toToolCallGroupItem", () => {
  it("names the call in plain words with a matching mark", () => {
    const item = toToolCallGroupItem(
      tool("a", "output-error", { errorText: "Boom" }) as never,
    );
    expect(item).toMatchObject({
      id: "a",
      toolName: "search_mcp_docs",
      summary: "Search mcp docs · auth",
      status: "error",
      errorText: "Boom",
      icon: Search,
    });
  });

  it("adds a short query from the input", () => {
    const item = toToolCallGroupItem(
      tool("a", "output-available", { input: { query: "swarms" } }) as never,
    );
    expect(item.summary).toBe("Search mcp docs · swarms");
  });
});

describe("lastPartShowsProgress", () => {
  it("is true while text, reasoning or a tool is live", () => {
    expect(lastPartShowsProgress([text("Hi", "streaming")])).toBe(true);
    expect(
      lastPartShowsProgress([
        { type: "reasoning", text: "", state: "streaming" } as Part,
      ]),
    ).toBe(true);
    expect(lastPartShowsProgress([tool("a", "input-available")])).toBe(true);
  });

  it("is false between steps, so the thinking line shows", () => {
    expect(lastPartShowsProgress([])).toBe(false);
    expect(lastPartShowsProgress([tool("a", "output-available")])).toBe(false);
    expect(lastPartShowsProgress([text("Hi", "done")])).toBe(false);
  });
});
