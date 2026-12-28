import { describe, expect, it } from "vitest";
import { extractToolCallsFromEnvelopeMessages } from "../chat-session-envelope";

describe("extractToolCallsFromEnvelopeMessages", () => {
  it("extracts tool calls from inline toolCalls arrays as well as tool-call content parts", () => {
    const messages = [
      {
        role: "assistant",
        content: "text-only message",
        toolCalls: [{ toolName: "fetch", args: { url: "/x" } }],
      },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolName: "search", input: { q: "y" } }],
      },
    ];

    expect(extractToolCallsFromEnvelopeMessages(messages)).toEqual([
      { toolName: "fetch", arguments: { url: "/x" } },
      { toolName: "search", arguments: { q: "y" } },
    ]);
  });

  it("deduplicates identical tool calls across messages", () => {
    const call = {
      role: "assistant",
      content: [{ type: "tool-call", toolName: "search", input: { q: "x" } }],
    };

    expect(extractToolCallsFromEnvelopeMessages([call, call])).toHaveLength(1);
  });

  it("keeps the mark on a web client call whose arguments were not read whole", () => {
    const messages = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "e1",
            toolName: "draw",
            input: { _truncated: true },
            providerOptions: { mcpjam: { webClientMatch: "wire-only", inexactArguments: true } },
          },
        ],
      },
    ];

    expect(extractToolCallsFromEnvelopeMessages(messages)).toEqual([
      { toolName: "draw", toolCallId: "e1", arguments: { _truncated: true }, inexactArguments: true },
    ]);
  });
});
