import { describe, expect, it } from "vitest";
import { adaptTraceToUiMessages } from "../internal/trace-adapter";

describe("adaptTraceToUiMessages internal screenshot filtering", () => {
  it("filters only the source-identified computer screenshot call", () => {
    const trace = {
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "builtin-shot",
              toolName: "computer",
              input: { action: "screenshot" },
            },
            {
              type: "tool-call",
              toolCallId: "mcp-computer-shot",
              toolName: "computer",
              input: { action: "screenshot" },
            },
            {
              type: "tool-call",
              toolCallId: "prefix-shot",
              toolName: "computer_screenshot",
              input: { action: "screenshot" },
            },
            {
              type: "tool-call",
              toolCallId: "computer-click",
              toolName: "computer",
              input: { action: "left_click", coordinate: [10, 20] },
            },
          ],
        },
        {
          role: "tool",
          content: [
            ...["builtin-shot", "mcp-computer-shot", "prefix-shot", "computer-click"].map(
              (toolCallId) => ({
                type: "tool-result",
                toolCallId,
                toolName: toolCallId === "prefix-shot" ? "computer_screenshot" : "computer",
                output: { ok: true },
              }),
            ),
          ],
        },
      ],
    };

    const result = adaptTraceToUiMessages({
      trace,
      toolResultDisplay: "tool-card",
      internalScreenshotToolCallIds: new Set(["builtin-shot"]),
    });
    const visibleToolCallIds = result.messages
      .flatMap((message) => message.parts)
      .flatMap((part) =>
        part.type === "dynamic-tool" ? [part.toolCallId] : [],
      );

    expect(visibleToolCallIds).toEqual([
      "mcp-computer-shot",
      "prefix-shot",
      "computer-click",
    ]);
    expect(trace.messages[0].content).toHaveLength(4);
  });

  it("keeps screenshots and empty assistant messages by default", () => {
    const result = adaptTraceToUiMessages({
      trace: {
        messages: [
          { role: "assistant", content: [] },
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "shot",
                toolName: "computer",
                input: { action: "screenshot" },
              },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "shot",
                toolName: "computer",
                output: { screenshot: true },
              },
            ],
          },
        ],
      },
      toolResultDisplay: "tool-card",
    });

    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]).toMatchObject({ role: "assistant", parts: [] });
    expect(result.messages[1]?.parts).toContainEqual(
      expect.objectContaining({
        type: "dynamic-tool",
        toolCallId: "shot",
      }),
    );
  });
});
