import { streamText } from "ai";
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";
import { convertToMcpjamModelMessages } from "../mcp-tool-result-model-output.js";
import { transcriptToUIMessages } from "../../../client/src/lib/transcript-to-ui-messages.js";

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
    const applicationResult = {
      payload: "application payload",
      content: [
        {
          type: "text",
          text: "ordinary MCP-looking content",
          _meta: { token: "ordinary-block-meta" },
        },
      ],
      _meta: { token: "application-owned metadata" },
    };
    const originalApplicationResult = structuredClone(applicationResult);
    const projectedApplicationResult = {
      receipt: "projected application receipt",
      _meta: { token: "projected application metadata" },
    };
    const originalProjectedApplicationResult = structuredClone(
      projectedApplicationResult,
    );
    const savedTranscript = [
      {
        role: "user",
        content: "Read the receipt",
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "probe",
            args: {},
            providerOptions: { mcpjam: { serverId: "server-1" } },
          },
          {
            type: "tool-call",
            toolCallId: "call-2",
            toolName: "application-tool",
            args: {},
          },
          {
            type: "tool-call",
            toolCallId: "call-3",
            toolName: "projected-tool",
            args: {},
            providerOptions: { mcpjam: { serverId: "server-2" } },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "probe",
            result,
            output: { type: "json", value: result },
            providerOptions: { mcpjam: { serverId: "server-1" } },
          },
          {
            type: "tool-result",
            toolCallId: "call-2",
            toolName: "application-tool",
            result: applicationResult,
            output: { type: "json", value: applicationResult },
          },
          {
            type: "tool-result",
            toolCallId: "call-3",
            toolName: "projected-tool",
            result: projectedApplicationResult,
            output: { type: "json", value: projectedApplicationResult },
            providerOptions: { mcpjam: { serverId: "server-2" } },
          },
        ],
      },
    ];
    const originalTranscript = structuredClone(savedTranscript);
    const uiHistory = transcriptToUIMessages(savedTranscript);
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
    expect(prompt).toContain("application payload");
    expect(prompt).toContain("application-owned metadata");
    expect(prompt).toContain("ordinary MCP-looking content");
    expect(prompt).toContain("ordinary-block-meta");
    expect(prompt).toContain("projected application receipt");
    expect(prompt).toContain("projected application metadata");
    expect(result).toEqual(original);
    expect(applicationResult).toEqual(originalApplicationResult);
    expect(projectedApplicationResult).toEqual(originalProjectedApplicationResult);
    expect(savedTranscript).toEqual(originalTranscript);
  });
});
