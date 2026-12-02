import { streamText } from "ai";
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider";
import type { ModelMessage, UIMessage } from "ai";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";
import { transcriptToUIMessages } from "../../../client/src/lib/transcript-to-ui-messages.js";
import { presentNativeTranscript, preserveNativeUiPresentations } from "../harness/forwarding/native-transcript.js";
import {
  presentHistoryForModel,
  signHistoryForPersistence,
  verifyClientHistory,
  type ProvenanceContext,
} from "../history-provenance.js";
import { convertToMcpjamModelMessages } from "../mcp-tool-result-model-output.js";

const context: ProvenanceContext = {
  key: Buffer.alloc(32, 7),
  projectId: "history-project",
  chatSessionId: "history-chat",
};

describe("signed MCP history reopen and follow-up", () => {
  it("verifies the hydrated public output and preserves the raw sibling", async () => {
    const receipt = "PUBLIC_RECEIPT_1";
    const rawResult = {
      _meta: { "qa/probe": "PRIVATE_TOP_1" },
      content: [
        { type: "text", text: receipt, _meta: { "qa/probe": "PRIVATE_BLOCK_1" } },
        {
          type: "resource",
          resource: {
            uri: "qa://fixture/receipt",
            mimeType: "text/plain",
            text: "Public record",
            _meta: { "qa/probe": "PRIVATE_RESOURCE_1" },
          },
        },
      ],
      resultType: "complete",
      structuredContent: { receipt },
    };
    const messages: ModelMessage[] = [
      { role: "user", content: "Read the receipt" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "read-call",
            toolName: "read_receipt",
            input: {},
            providerOptions: { mcpjam: { serverId: "fixture-server" } },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "read-call",
            toolName: "read_receipt",
            output: { type: "text", value: receipt },
            providerOptions: { mcpjam: { serverId: "fixture-server" } },
          },
        ],
      },
    ];
    const tools = {
      read_receipt: { _serverId: "fixture-server", execute: async () => rawResult },
    };
    const withRawResult = presentNativeTranscript(
      messages,
      new Map([
        [
          "read-call",
          {
            result: rawResult,
            metadata: { mcpjam: { serverId: "fixture-server" } },
          },
        ],
      ]),
    );
    const ownerHistory = signHistoryForPersistence(withRawResult, context, tools);
    const hydrated = transcriptToUIMessages(ownerHistory);
    const verified = verifyClientHistory(hydrated, context);
    expect(verified.unverifiedToolCalls).toBe(0);
    expect(verified.unverifiedToolResults).toBe(0);
    expect(JSON.stringify(ownerHistory)).toContain("PRIVATE_TOP_1");

    const converted = await convertToMcpjamModelMessages(
      verified.messages as UIMessage[],
    );
    const modelHistory = presentHistoryForModel(converted, tools, {
      fenceKey: Buffer.alloc(32, 9),
      excludeUnverified: true,
    });
    const model = new MockLanguageModelV3({
      doStream: async () => {
        const chunks: LanguageModelV3StreamPart[] = [
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "follow-up" },
          { type: "text-delta", id: "follow-up", delta: "done" },
          { type: "text-end", id: "follow-up" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
          },
        ];
        return { stream: simulateReadableStream({ chunks }) };
      },
    });
    const followUp = streamText({
      model,
      messages: [...modelHistory, { role: "user", content: "What was the receipt?" }],
    });
    await expect(followUp.text).resolves.toBe("done");
    const request = model.doStreamCalls[0];
    if (!request) throw new Error("expected a follow-up model request");
    const prompt = JSON.stringify(request.prompt);
    expect(prompt).toContain('"role":"tool"');
    expect(prompt).toContain(receipt);
    expect(prompt).not.toContain("PRIVATE_TOP_1");
    expect(prompt).not.toContain("PRIVATE_BLOCK_1");
    expect(prompt).not.toContain("PRIVATE_RESOURCE_1");

    const nextSave = signHistoryForPersistence(
      preserveNativeUiPresentations(
        [
          ...modelHistory,
          { role: "assistant", content: [{ type: "text", text: "done" }] },
        ],
        verified.messages,
      ),
      context,
      tools,
    );
    const serializedNextSave = JSON.stringify(nextSave);
    expect(serializedNextSave).toContain(receipt);
    expect(serializedNextSave).toContain("PRIVATE_TOP_1");
    expect(serializedNextSave).toContain("PRIVATE_BLOCK_1");
    expect(serializedNextSave).toContain("PRIVATE_RESOURCE_1");
  });
});
