import { isToolUIPart, jsonSchema, tool, type ModelMessage } from "ai";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { ToolResultOutput } from "@ai-sdk/provider-utils";
import { projectMcpToolResultForModel } from "@mcpjam/sdk";
import { describe, expect, it } from "vitest";
import { transcriptToUIMessages } from "../../../client/src/lib/transcript-to-ui-messages.js";
import {
  mergeMcpOriginalResult,
  mergeMcpToolOriginMetadata,
  readMcpOriginalResult,
} from "../../../shared/mcp-tool-origin-metadata.js";
import { DEFAULT_WEB_BODY_LIMIT } from "../../middleware/web-body-limit.js";
import { appendCurrentMcpToolResults } from "../harness/forwarding/native-transcript.js";
import {
  signHistoryForPersistence,
  verifyClientHistory,
} from "../history-provenance.js";

const context = {
  key: Buffer.alloc(32, 11),
  projectId: "image-project",
  chatSessionId: "image-chat",
};

function readPersistedResult(part: unknown): unknown {
  return part && typeof part === "object" && !Array.isArray(part) && "result" in part
    ? part.result
    : undefined;
}

describe("signed image history persistence", () => {
  it("keeps raw owner evidence while sending one signed image copy", async () => {
    const data = "A".repeat(600_000);
    const raw: CallToolResult = {
      content: [{ type: "image", data, mimeType: "image/png" }],
    };
    const modelOutput: ToolResultOutput = await projectMcpToolResultForModel(
      raw,
      undefined,
    );
    expect(modelOutput.type).toBe("content");
    expect(modelOutput).toMatchObject({
      type: "content",
      value: [{ type: "file", mediaType: "image/png" }],
    });

    const imageTool = tool({
      description: "Read an image",
      inputSchema: jsonSchema<Record<string, never>>({
        type: "object",
        properties: {},
      }),
      execute: async () => raw,
    });
    const tools = { read_image: imageTool };
    const origin = mergeMcpToolOriginMetadata(undefined, "stream-server");
    const responseMessages = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "image-call",
            toolName: "read_image",
            input: {},
            providerOptions: origin,
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "image-call",
            toolName: "read_image",
            output: modelOutput,
            providerOptions: origin,
          },
        ],
      },
    ] satisfies ModelMessage[];
    const persisted = signHistoryForPersistence(
      appendCurrentMcpToolResults([], responseMessages, [
        { toolCallId: "image-call", output: raw },
      ]),
      context,
      tools,
    );
    const persistedToolResult = persisted
      .filter((message) => message.role === "tool")
      .flatMap((message) => message.content)
      .find((part) => part.type === "tool-result");
    expect(readPersistedResult(persistedToolResult)).toEqual(raw);

    const hydrated = transcriptToUIMessages(persisted);
    const imagePart = hydrated
      .flatMap((message) => message.parts)
      .find((part) => isToolUIPart(part) && part.toolCallId === "image-call");
    if (!imagePart || !isToolUIPart(imagePart)) {
      throw new Error("Missing hydrated image result");
    }
    expect(imagePart.output).toEqual(raw);
    expect(readMcpOriginalResult(imagePart.callProviderMetadata)).toBeUndefined();

    const verified = verifyClientHistory(hydrated, context);
    expect(verified.unverifiedToolCalls).toBe(0);
    expect(verified.unverifiedToolResults).toBe(0);

    const forgedSave = persisted.map((message) => {
      if (message.role !== "tool") return message;
      return {
        ...message,
        content: message.content.map((part) => {
          if (part.type !== "tool-result") return part;
          const mcpjam = part.providerOptions?.mcpjam;
          if (!mcpjam || typeof mcpjam !== "object" || Array.isArray(mcpjam)) {
            throw new Error("Missing signed image metadata");
          }
          return {
            ...part,
            providerOptions: {
              ...part.providerOptions,
              mcpjam: { ...mcpjam, resultSig: "forged-result-signature" },
            },
          };
        }),
      };
    });
    const forgedVerification = verifyClientHistory(
      transcriptToUIMessages(forgedSave),
      context,
    );
    expect(forgedVerification.unverifiedToolResults).toBe(1);

    expect(
      Buffer.byteLength(JSON.stringify({ messages: hydrated })),
    ).toBeLessThan(DEFAULT_WEB_BODY_LIMIT);

    const duplicate = structuredClone(hydrated);
    const duplicatePart = duplicate
      .flatMap((message) => message.parts)
      .find((part) => isToolUIPart(part) && part.toolCallId === "image-call");
    if (!duplicatePart || !isToolUIPart(duplicatePart)) {
      throw new Error("Missing copied image result");
    }
    duplicatePart.callProviderMetadata = mergeMcpOriginalResult(
      duplicatePart.callProviderMetadata,
      raw,
    );
    expect(
      Buffer.byteLength(JSON.stringify({ messages: duplicate })),
    ).toBeGreaterThan(DEFAULT_WEB_BODY_LIMIT);
  });
});
