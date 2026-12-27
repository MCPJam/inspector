import { jsonSchema, tool, type ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import { readMcpOriginalResult } from "../../../shared/mcp-tool-origin-metadata.js";
import { appendCurrentMcpToolResults } from "../harness/forwarding/native-transcript.js";
import { stampMcpToolOriginProviderOptions } from "../direct-chat-turn.js";

describe("current-step MCP result persistence", () => {
  it("joins emitted call metadata by call ID without replacing reused historical IDs", () => {
    const rawResult = {
      content: [{ type: "text", text: "CURRENT_PUBLIC_RECEIPT" }],
      structuredContent: { private: "CURRENT_PRIVATE_VALUE" },
      _meta: { private: "CURRENT_PRIVATE_META" },
    };
    const earlierHistory: ModelMessage[] = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "reused-call-id",
            toolName: "read_receipt",
            output: { type: "text", value: "EARLIER_RECEIPT" },
            providerOptions: { mcpjam: { serverId: "earlier-server" } },
          },
        ],
      },
    ];
    const tools = {
      read_receipt: Object.assign(
        tool({
          inputSchema: jsonSchema<Record<string, never>>({
            type: "object",
            properties: {},
          }),
          execute: async () => rawResult,
        }),
        { _serverId: "current-server" },
      ),
    };
    const currentResponse: ModelMessage[] = [
      ...stampMcpToolOriginProviderOptions(
        [
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "reused-call-id",
                toolName: "read_receipt",
                input: {},
              },
            ],
          },
        ],
        tools,
      ),
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "reused-call-id",
            toolName: "read_receipt",
            output: { type: "text", value: "CURRENT_PUBLIC_RECEIPT" },
          },
        ],
      },
    ];
    const currentResponseSnapshot = structuredClone(currentResponse);

    const persistedHistory = appendCurrentMcpToolResults(
      earlierHistory,
      currentResponse,
      [{ toolCallId: "reused-call-id", output: rawResult }],
    );
    const currentResult = persistedHistory[2];
    const currentPart =
      currentResult?.role === "tool" && Array.isArray(currentResult.content)
        ? currentResult.content[0]
        : undefined;

    expect(persistedHistory[0]).toEqual(earlierHistory[0]);
    expect(currentResponse).toEqual(currentResponseSnapshot);
    expect(currentPart).toMatchObject({
      result: rawResult,
      output: { type: "text", value: "CURRENT_PUBLIC_RECEIPT" },
      providerOptions: {
        mcpjam: {
          serverId: "current-server",
          originalResult: rawResult,
        },
      },
    });
    expect(
      currentPart && "providerOptions" in currentPart
        ? readMcpOriginalResult(currentPart.providerOptions)
        : undefined,
    ).toEqual(rawResult);
  });
});
