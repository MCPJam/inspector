/**
 * A reopened Claude web or ChatGPT web turn shows the server's own result on
 * its card, as the live card did, not the model's `{ type: "json" }` copy:
 * the shape `webTurnMessages` persists.
 */
import { describe, expect, it } from "vitest";
import { readMcpOriginalResult } from "@/shared/mcp-tool-origin-metadata";
import { transcriptToUIMessages } from "../transcript-to-ui-messages";

const result = { content: [{ type: "text", text: "drawn" }], structuredContent: { checkpointId: "c1" } };

describe("a reopened web client turn", () => {
  it("presents the server's result and keeps where the call came from", () => {
    const [assistant] = transcriptToUIMessages([
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "toolu_1",
            toolName: "create_view",
            input: { elements: "[]" },
            providerExecuted: true,
            providerOptions: { mcpjam: { serverId: "excalidraw", webClientMatch: "tool-use-id" } },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "toolu_1",
            toolName: "create_view",
            output: { type: "json", value: result },
            result,
            providerOptions: {
              mcpjam: { serverId: "excalidraw", webClientMatch: "tool-use-id", resultPresentation: true },
            },
          },
        ],
      },
    ]);
    const card = assistant!.parts.find((part) => part.type === "dynamic-tool") as
      | { callProviderMetadata?: unknown }
      | undefined;
    expect(readMcpOriginalResult(card?.callProviderMetadata)).toEqual(result);
    expect(card?.callProviderMetadata).toMatchObject({ mcpjam: { webClientMatch: "tool-use-id" } });
  });
});
