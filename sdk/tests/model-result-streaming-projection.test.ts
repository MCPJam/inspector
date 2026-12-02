import { stepCountIs, streamText } from "ai";
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import type {
  CallToolResult,
  ListToolsResult,
} from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { convertMCPToolsToVercelTools } from "../src/mcp-client-manager/tool-converters.js";

describe("streaming MCP model-result projection", () => {
  it("sanitizes the next streamText request and preserves the raw result", async () => {
    const result: CallToolResult = {
      content: [
        {
          type: "text",
          text: "public tool text",
          _meta: { marker: "private content metadata" },
        },
        {
          type: "resource",
          _meta: { marker: "private resource-block metadata" },
          resource: {
            uri: "file://receipt",
            text: "public resource text",
            _meta: { marker: "private embedded-resource metadata" },
          },
        },
      ],
      structuredContent: {
        receipt: "public receipt",
        _meta: { marker: "application-owned metadata" },
      },
      _meta: { marker: "private result metadata" },
    };
    const rawSnapshot = structuredClone(result);
    const listTools: ListToolsResult = {
      tools: [
        {
          name: "probe",
          description: "Read a synthetic receipt",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    };
    const tools = await convertMCPToolsToVercelTools(listTools, {
      callTool: async () => result,
    });

    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    };
    let requestCount = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => {
        requestCount += 1;
        const chunks: LanguageModelV3StreamPart[] =
          requestCount === 1
            ? [
                { type: "stream-start", warnings: [] },
                { type: "tool-input-start", id: "call-1", toolName: "probe" },
                { type: "tool-input-delta", id: "call-1", delta: "{}" },
                { type: "tool-input-end", id: "call-1" },
                {
                  type: "tool-call",
                  toolCallId: "call-1",
                  toolName: "probe",
                  input: "{}",
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: "tool_calls" },
                  usage,
                },
              ]
            : [
                { type: "stream-start", warnings: [] },
                { type: "text-start", id: "text-1" },
                { type: "text-delta", id: "text-1", delta: "done" },
                { type: "text-end", id: "text-1" },
                {
                  type: "finish",
                  finishReason: { unified: "stop", raw: "stop" },
                  usage,
                },
              ];
        return { stream: simulateReadableStream({ chunks }) };
      },
    });

    const response = streamText({
      model,
      tools,
      prompt: "Read the receipt",
      stopWhen: stepCountIs(2),
    });
    await expect(response.text).resolves.toBe("done");

    const steps = await response.steps;
    const evidence = steps[0]?.toolResults[0]?.output;
    if (!evidence) throw new Error("expected raw tool-result step evidence");
    expect(evidence).toEqual(rawSnapshot);
    const emittedEvidence = JSON.stringify(evidence);
    expect(emittedEvidence).toContain("private result metadata");
    expect(emittedEvidence).toContain("private content metadata");
    expect(emittedEvidence).toContain("private resource-block metadata");
    expect(emittedEvidence).toContain("private embedded-resource metadata");

    expect(model.doStreamCalls).toHaveLength(2);
    const nextRequest = model.doStreamCalls[1];
    if (!nextRequest) throw new Error("expected the tool-follow-up request");
    const nextPrompt = JSON.stringify(nextRequest.prompt);
    expect(nextPrompt).not.toContain("private result metadata");
    expect(nextPrompt).not.toContain("private content metadata");
    expect(nextPrompt).not.toContain("private resource-block metadata");
    expect(nextPrompt).not.toContain("private embedded-resource metadata");
    expect(nextPrompt).toContain("public receipt");
    expect(nextPrompt).toContain("application-owned metadata");
    expect(result).toEqual(rawSnapshot);
  });
});
