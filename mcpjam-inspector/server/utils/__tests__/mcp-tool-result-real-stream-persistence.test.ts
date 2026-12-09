import {
  isToolUIPart,
  jsonSchema,
  readUIMessageStream,
  stepCountIs,
  streamText,
  tool,
  type ModelMessage,
  type UIMessage,
  type UIMessageChunk,
} from "ai";
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";
import { transcriptToUIMessages } from "../../../client/src/lib/transcript-to-ui-messages.js";
import {
  mergeMcpToolOriginMetadata,
  readMcpOriginalResult,
} from "../../../shared/mcp-tool-origin-metadata.js";
import {
  createUiChunkProvenanceSigner,
  signHistoryForPersistence,
  verifyClientHistory,
  verifyToolResult,
} from "../history-provenance.js";
import { preserveNativeUiPresentations } from "../harness/forwarding/native-transcript.js";
import { convertToMcpjamModelMessages } from "../mcp-tool-result-model-output.js";

const context = {
  key: Buffer.alloc(32, 11),
  projectId: "stream-project",
  chatSessionId: "stream-chat",
};

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

describe("MockLanguageModel stream with production provenance helpers", () => {
  it("keeps raw MCP evidence through projection, persistence, hydration, and verification", async () => {
    const receipt = "STREAM_PUBLIC_RECEIPT";
    const raw = {
      content: [
        {
          type: "text",
          text: receipt,
          _meta: { private: "STREAM_BLOCK_PRIVATE" },
        },
      ],
      structuredContent: { receipt },
      _meta: { private: "STREAM_TOP_PRIVATE" },
    };
    let modelStep = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks:
            modelStep++ === 0
              ? ([
                  { type: "stream-start", warnings: [] },
                  {
                    type: "tool-call",
                    toolCallId: "stream-call",
                    toolName: "read_receipt",
                    input: "{}",
                    providerMetadata: mergeMcpToolOriginMetadata(
                      undefined,
                      "stream-server",
                    ),
                  },
                  {
                    type: "finish",
                    finishReason: { unified: "tool-calls", raw: "tool_calls" },
                    usage,
                  },
                ] as LanguageModelV3StreamPart[])
              : ([
                  { type: "stream-start", warnings: [] },
                  { type: "text-start", id: "reply" },
                  { type: "text-delta", id: "reply", delta: "Done." },
                  { type: "text-end", id: "reply" },
                  {
                    type: "finish",
                    finishReason: { unified: "stop", raw: "stop" },
                    usage,
                  },
                ] as LanguageModelV3StreamPart[]),
        }),
      }),
    });
    const tools = {
      read_receipt: tool({
        description: "Read a receipt",
        inputSchema: jsonSchema<Record<string, never>>({
          type: "object",
          properties: {},
        }),
        execute: async () => raw,
        toModelOutput: () => ({ type: "text", value: receipt }),
      }),
    };
    const result = streamText({
      model,
      messages: [{ role: "user", content: "Read the receipt" }],
      tools,
      stopWhen: stepCountIs(2),
    });
    const signedChunks: UIMessageChunk[] = [];
    const signer = createUiChunkProvenanceSigner(context);
    const signedStream = result.toUIMessageStream().pipeThrough(
      new TransformStream<UIMessageChunk, UIMessageChunk>({
        transform(chunk, controller) {
          for (const signed of signer(chunk)) {
            signedChunks.push(signed);
            controller.enqueue(signed);
          }
        },
      }),
    );
    const streamedMessages: UIMessage[] = [];
    for await (const message of readUIMessageStream({ stream: signedStream })) {
      streamedMessages.push(message);
    }
    const streamedResult = signedChunks.find(
      (chunk) => chunk.type === "tool-output-available",
    );
    if (!streamedResult || streamedResult.type !== "tool-output-available") {
      throw new Error("expected a tool output in the signed UI stream");
    }
    expect(streamedResult.providerMetadata?.mcpjam?.serverId).toBe(
      "stream-server",
    );
    expect(
      streamedResult.providerMetadata?.mcpjam?.resultPresentation,
    ).toBeUndefined();
    expect(streamedResult.providerMetadata?.mcpjam?.originalResult).toEqual(
      raw,
    );
    expect(
      streamedResult.providerMetadata?.mcpjam?.presentationSig,
    ).toBeTruthy();
    expect(streamedResult.output).toEqual(raw);
    expect(
      verifyToolResult(
        context,
        {
          toolCallId: streamedResult.toolCallId,
          toolName: "read_receipt",
          input: {},
          output: raw,
        },
        streamedResult.providerMetadata?.mcpjam?.resultSig,
      ),
    ).toBe(true);

    const steps = await result.steps;
    const responseMessages = steps.flatMap((step) => step.response.messages);
    expect(responseMessages.some((message) => message.role === "tool")).toBe(
      true,
    );
    const firstSave = signHistoryForPersistence(
      preserveNativeUiPresentations(
        [
          { role: "user", content: "Read the receipt" },
          ...responseMessages,
        ] as ModelMessage[],
        streamedMessages,
      ),
      context,
      tools,
    );
    const persistedResult = firstSave
      .filter((message) => message.role === "tool")
      .flatMap((message) => message.content)
      .find((part) => part.type === "tool-result");
    expect(persistedResult?.output).toEqual({ type: "text", value: receipt });
    expect(persistedResult?.result).toEqual(raw);
    const reopenedMessages = transcriptToUIMessages(firstSave);
    for (const presentationSig of [
      undefined,
      "forged-presentation-signature",
    ]) {
      const forgedMessages: UIMessage[] = structuredClone(reopenedMessages);
      const forgedToolPart = forgedMessages
        .flatMap((message) => message.parts)
        .find(
          (part) => isToolUIPart(part) && part.toolCallId === "stream-call",
        );
      if (!forgedToolPart) throw new Error("Missing hydrated tool result");
      const callMetadata = forgedToolPart.callProviderMetadata;
      if (!callMetadata?.mcpjam)
        throw new Error("Missing hydrated call metadata");
      expect(callMetadata.mcpjam.serverId).toBe("stream-server");
      expect(callMetadata.mcpjam.resultPresentation).toBeUndefined();
      expect(readMcpOriginalResult(callMetadata)).toEqual(raw);
      const forgedMcpjam = { ...callMetadata.mcpjam };
      delete forgedMcpjam.presentationSig;
      forgedMcpjam.originalResult = {
        ...raw,
        _meta: { private: "FORGED_UNSIGNED_PRIVATE" },
      };
      if (presentationSig !== undefined)
        forgedMcpjam.presentationSig = presentationSig;
      forgedToolPart.callProviderMetadata = {
        ...callMetadata,
        mcpjam: forgedMcpjam,
      };
      const rejected = verifyClientHistory(forgedMessages, context);
      expect(rejected.unverifiedToolCalls).toBe(0);
      expect(rejected.unverifiedToolResults).toBe(0);
      const rejectedToolPart = (rejected.messages as UIMessage[])
        .flatMap((message) => message.parts)
        .find(
          (part) => isToolUIPart(part) && part.toolCallId === "stream-call",
        );
      if (!rejectedToolPart) throw new Error("Missing verified tool result");
      expect(
        readMcpOriginalResult(rejectedToolPart.callProviderMetadata),
      ).toBeUndefined();
    }
    const followupUiMessages: UIMessage[] = [
      ...reopenedMessages,
      {
        id: "stream-followup-user",
        role: "user",
        parts: [{ type: "text", text: "What was the receipt?" }],
      },
    ];
    const reopened = verifyClientHistory(followupUiMessages, context);
    expect(reopened.unverifiedToolCalls).toBe(0);
    expect(reopened.unverifiedToolResults).toBe(0);
    const converted = await convertToMcpjamModelMessages(
      reopened.messages as UIMessage[],
    );
    const followupModel = new MockLanguageModelV3({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "followup" },
            {
              type: "text-delta",
              id: "followup",
              delta: `The receipt is ${receipt}.`,
            },
            { type: "text-end", id: "followup" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage,
            },
          ] as LanguageModelV3StreamPart[],
        }),
      }),
    });
    const followupResult = streamText({
      model: followupModel,
      messages: converted,
    });
    await followupResult.text;
    const followupPrompt = JSON.stringify(
      followupModel.doStreamCalls[0]?.prompt,
    );
    expect(followupPrompt).toContain(receipt);
    expect(followupPrompt).not.toContain("STREAM_TOP_PRIVATE");
    expect(followupPrompt).not.toContain("STREAM_BLOCK_PRIVATE");
    const followupMessages = (await followupResult.steps).flatMap(
      (step) => step.response.messages,
    );
    const nextSave = signHistoryForPersistence(
      preserveNativeUiPresentations(
        [...converted, ...followupMessages],
        reopened.messages,
      ),
      context,
      tools,
    );
    const nextPersistedResult = nextSave
      .filter((message) => message.role === "tool")
      .flatMap((message) => message.content)
      .find(
        (part) =>
          part.type === "tool-result" && part.toolCallId === "stream-call",
      );
    expect(JSON.stringify(firstSave)).toContain("STREAM_TOP_PRIVATE");
    expect(JSON.stringify(nextSave)).toContain("STREAM_TOP_PRIVATE");
    expect(JSON.stringify(nextSave)).toContain(receipt);
    expect(nextPersistedResult?.output).toEqual({
      type: "text",
      value: receipt,
    });
    expect(nextPersistedResult?.result).toEqual(raw);

    let repeatedSave = nextSave;
    for (let round = 0; round < 8; round += 1) {
      const repeatedUi: UIMessage[] = [
        ...transcriptToUIMessages(repeatedSave),
        {
          id: `stream-repeat-${round}`,
          role: "user",
          parts: [{ type: "text", text: "What was the receipt?" }],
        },
      ];
      const verified = verifyClientHistory(repeatedUi, context);
      expect(verified.unverifiedToolCalls).toBe(0);
      expect(verified.unverifiedToolResults).toBe(0);
      const repeatedMessages = await convertToMcpjamModelMessages(
        verified.messages as UIMessage[],
      );
      const repeatedResult = repeatedMessages
        .filter((message) => message.role === "tool")
        .flatMap((message) => message.content)
        .find(
          (part) =>
            part.type === "tool-result" && part.toolCallId === "stream-call",
        );
      expect(repeatedResult?.output).toEqual({
        type: "text",
        value: receipt,
      });
      repeatedSave = signHistoryForPersistence(
        preserveNativeUiPresentations(repeatedMessages, verified.messages),
        context,
        tools,
      );
      const repeatedPersistedResult = repeatedSave
        .filter((message) => message.role === "tool")
        .flatMap((message) => message.content)
        .find(
          (part) =>
            part.type === "tool-result" && part.toolCallId === "stream-call",
        );
      expect(repeatedPersistedResult?.result).toEqual(raw);
    }
  });

});
