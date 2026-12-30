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
      { toolsMetadata: {} },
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
      { toolsMetadata: {} },
    );
    expect(segments.map((segment) => segment.kind)).toEqual([
      "tools",
      "part",
      "part",
      "part",
      "tools",
    ]);
  });

  it("groups an approved call once it settles, so its output opens", () => {
    const segments = segmentStepParts(
      [
        tool("a", "output-available", {
          approval: { id: "ap-1", approved: true },
        }),
        tool("b", "output-denied", {
          approval: { id: "ap-2", approved: false },
        }),
      ],
      { toolsMetadata: {} },
    );
    expect(segments.map((segment) => segment.kind)).toEqual(["tools", "part"]);
  });

  it("leaves App widgets to the full tool card", () => {
    const segments = segmentStepParts([tool("a", "output-available")], {
      toolsMetadata: {
        search_mcp_docs: { ui: { resourceUri: "ui://docs/view" } },
      },
    });
    expect(segments[0].kind).toBe("part");
  });

  it("leaves Apps known only from the original result or an override", () => {
    const fromOriginal = tool("a", "output-available", {
      callProviderMetadata: {
        mcpjam: {
          serverId: "docs",
          originalResult: {
            content: [],
            _meta: { ui: { resourceUri: "ui://docs/view" } },
          },
        },
      },
    });
    const overridden = tool("b", "output-available");
    const segments = segmentStepParts([fromOriginal, text("x"), overridden], {
      toolsMetadata: {},
      toolRenderOverrides: { b: {} as never },
    });
    expect(segments.map((segment) => segment.kind)).toEqual([
      "part",
      "part",
      "part",
    ]);
  });

  it("leaves image results to the tool card's preview", () => {
    const segments = segmentStepParts(
      [
        tool("a", "output-available", {
          output: {
            content: [{ type: "image", mimeType: "image/png", data: "AA==" }],
          },
        }),
      ],
      { toolsMetadata: {} },
    );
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

  it("leaves out everything the call sent or got back when details are hidden", () => {
    const failed = tool("a", "output-error", { errorText: "Boom" });
    expect(toToolCallGroupItem(failed as never, true)).toEqual({
      id: "a",
      toolName: "search_mcp_docs",
      summary: "Search mcp docs",
      status: "error",
      icon: Search,
    });
  });

  it.each([
    ["search_mcp_docs", { isError: true, content: [] }, "error"],
    ["read_mcp_resource", { error: "Resource not found" }, "error"],
    ["search_mcp_docs", { content: [], error: "a field of its own" }, "done"],
  ])(
    "with details hidden, marks %s returning %j as %s",
    (name, output, status) => {
      const part = {
        ...tool("a", "output-available", { output }),
        type: `tool-${name}`,
      };
      expect(toToolCallGroupItem(part as never, true).status).toBe(status);
      expect(toToolCallGroupItem(part as never).status).toBe("done");
    },
  );
});

describe("lastPartShowsProgress", () => {
  const visible = { reasoningVisible: true };
  const streamingReasoning = {
    type: "reasoning",
    text: "",
    state: "streaming",
  } as Part;

  it("is true while text, reasoning or a tool is live", () => {
    expect(lastPartShowsProgress([text("Hi", "streaming")], visible)).toBe(
      true,
    );
    expect(lastPartShowsProgress([streamingReasoning], visible)).toBe(true);
    expect(lastPartShowsProgress([tool("a", "input-available")], visible)).toBe(
      true,
    );
  });

  it("is false while reasoning streams but isn't shown", () => {
    expect(
      lastPartShowsProgress([streamingReasoning], { reasoningVisible: false }),
    ).toBe(false);
  });

  it("is false between steps, so the thinking line shows", () => {
    expect(lastPartShowsProgress([], visible)).toBe(false);
    expect(
      lastPartShowsProgress([tool("a", "output-available")], visible),
    ).toBe(false);
    expect(lastPartShowsProgress([text("Hi", "done")], visible)).toBe(false);
  });
});
