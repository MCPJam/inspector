import type { ModelMessage } from "ai";
import { readMcpToolOriginServerId } from "@/shared/mcp-tool-origin-metadata";
import {
  mapMcpImageToolOutputs,
  type McpToolResultModelOutputOptions,
} from "../mcp-tool-result-model-output.js";

function withMcpToolOrigin(
  messages: ModelMessage[],
  options: McpToolResultModelOutputOptions,
): ModelMessage[] {
  const serverIdByToolCallId = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.content) {
      if (part.type !== "tool-call") continue;
      const serverId = readMcpToolOriginServerId(part.providerOptions);
      if (serverId) serverIdByToolCallId.set(part.toolCallId, serverId);
    }
  }

  return messages.map((message) =>
    message.role === "tool"
      ? {
          ...message,
          content: message.content.map((part) => {
            if (
              part.type !== "tool-result" ||
              typeof (part as { serverId?: unknown }).serverId === "string" ||
              readMcpToolOriginServerId(part.providerOptions) ||
              serverIdByToolCallId.has(part.toolCallId) ||
              options.resolveLinkedResourceServerId
            ) {
              return part;
            }
            const providerOptions =
              part.providerOptions && typeof part.providerOptions === "object"
                ? (part.providerOptions as Record<string, unknown>)
                : {};
            const mcpjam =
              providerOptions.mcpjam && typeof providerOptions.mcpjam === "object"
                ? (providerOptions.mcpjam as Record<string, unknown>)
                : {};
            return {
              ...part,
              providerOptions: {
                ...providerOptions,
                mcpjam: { ...mcpjam, serverId: "test-server" },
              },
            };
          }),
        }
      : message,
  );
}

export function mapMcpImageToolOutputsForTest(
  messages: ModelMessage[],
  options: McpToolResultModelOutputOptions = {},
): Promise<ModelMessage[]> {
  return mapMcpImageToolOutputs(withMcpToolOrigin(messages, options), options);
}
