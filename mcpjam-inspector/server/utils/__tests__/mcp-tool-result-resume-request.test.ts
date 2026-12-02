import { streamText } from "ai";
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";
import { convertToMcpjamModelMessages } from "../mcp-tool-result-model-output.js";

describe("saved MCP tool-result resume request", () => {
  it("removes protocol metadata while preserving structured application data", async () => {
    const result = {
      content: [
        {
          type: "text",
          text: "VIS-CONTENT",
          _meta: { token: "VIS-BLOCK-META" },
        },
        {
          type: "resource",
          _meta: { token: "VIS-RESOURCE-BLOCK-META" },
          resource: {
            uri: "file://receipt",
            text: "VIS-RESOURCE-TEXT",
            _meta: { token: "VIS-RESOURCE-META" },
          },
        },
      ],
      structuredContent: {
        receipt: "VIS-STRUCTURED",
        _meta: { token: "VIS-USER-STRUCTURED-META" },
      },
      _meta: { token: "VIS-META" },
    };
    const original = structuredClone(result);
    const uiHistory = [
      {
        id: "user-1",
        role: "user",
        parts: [{ type: "text", text: "Read the receipt" }],
      },
      {
        id: "assistant-1",
        role: "assistant",
        parts: [
          {
            type: "dynamic-tool",
            toolCallId: "call-1",
            toolName: "probe",
            state: "output-available",
            input: {},
            output: result,
          },
        ],
      },
    ] satisfies Parameters<typeof convertToMcpjamModelMessages>[0];
    const resumedMessages = await convertToMcpjamModelMessages(uiHistory, {});
    const model = new MockLanguageModelV3({
      doStream: async () => {
        const chunks: LanguageModelV3StreamPart[] = [
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "resume-1" },
          { type: "text-delta", id: "resume-1", delta: "done" },
          { type: "text-end", id: "resume-1" },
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
    const resumed = streamText({
      model,
      messages: [
        ...resumedMessages,
        { role: "user", content: "Continue from saved history" },
      ],
    });

    await expect(resumed.text).resolves.toBe("done");

    const request = model.doStreamCalls[0];
    if (!request) throw new Error("expected the resumed model request");
    const prompt = JSON.stringify(request.prompt);
    expect(prompt).not.toContain("VIS-META");
    expect(prompt).not.toContain("VIS-BLOCK-META");
    expect(prompt).not.toContain("VIS-RESOURCE-BLOCK-META");
    expect(prompt).not.toContain("VIS-RESOURCE-META");
    expect(prompt).toContain("VIS-STRUCTURED");
    expect(prompt).toContain("VIS-USER-STRUCTURED-META");
    expect(result).toEqual(original);
  });
});
