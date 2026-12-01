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

  it("keeps screenshot calls visible when tool-call IDs are reused", () => {
    const trace = {
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "reused-shot",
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
              toolCallId: "reused-shot",
              toolName: "computer",
              input: { action: "screenshot" },
              output: { screenshotBase64: "first-shot" },
            },
          ],
        },
        { role: "user", content: "Take another screenshot." },
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "reused-shot",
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
              toolCallId: "reused-shot",
              toolName: "computer",
              input: { action: "screenshot" },
              output: { screenshotBase64: "second-shot" },
            },
          ],
        },
      ],
    };
    const originalTrace = structuredClone(trace);

    const result = adaptTraceToUiMessages({
      trace,
      toolResultDisplay: "tool-card",
      internalScreenshotToolCallIds: new Set(["reused-shot"]),
    });
    const visibleToolCallIds = result.messages
      .flatMap((message) => message.parts)
      .flatMap((part) =>
        part.type === "dynamic-tool" ? [part.toolCallId] : [],
      );

    expect(visibleToolCallIds).toEqual(["reused-shot", "reused-shot"]);
    expect(trace).toEqual(originalTrace);
  });

  it("keeps an external orphan screenshot result visible", () => {
    const trace = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "external-orphan-shot",
            toolName: "computer",
            input: { action: "screenshot" },
            result: {
              screenshotBase64: "external-orphan-shot",
              _serverId: "screenshot-server",
            },
          },
        ],
      },
    ];

    const result = adaptTraceToUiMessages({
      trace,
      toolResultDisplay: "tool-card",
      internalScreenshotToolCallIds: new Set(["external-orphan-shot"]),
    });
    const visibleToolParts = result.messages
      .flatMap((message) => message.parts)
      .filter((part) => part.type === "dynamic-tool");

    expect(visibleToolParts).toHaveLength(1);
    expect(visibleToolParts[0]).toMatchObject({
      toolCallId: "external-orphan-shot",
      output: { _serverId: "screenshot-server" },
    });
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
