import type { CallToolResult } from "@modelcontextprotocol/client";
import { MockLanguageModelV3 } from "ai/test";
import { describe, expect, it } from "vitest";
import { HostRunner } from "../src/HostRunner.js";
import type { Tool } from "../src/mcp-client-manager/types.js";

describe("HostRunner MCP model-result projection", () => {
  it("sanitizes the follow-up request without mutating the raw tool result", async () => {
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
    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    };
    let requestCount = 0;
    const model = new MockLanguageModelV3({
      doGenerate: async () => {
        requestCount += 1;
        return requestCount === 1
          ? {
              content: [
                {
                  type: "tool-call" as const,
                  toolCallId: "call-1",
                  toolName: "probe",
                  input: "{}",
                },
              ],
              finishReason: { unified: "tool-calls" as const, raw: "tool_use" },
              usage,
              warnings: [],
            }
          : {
              content: [{ type: "text" as const, text: "done" }],
              finishReason: { unified: "stop" as const, raw: "end_turn" },
              usage,
              warnings: [],
            };
      },
    });
    const tool: Tool = {
      name: "probe",
      description: "Read a synthetic receipt",
      inputSchema: { type: "object", properties: {} },
      execute: async () => result,
    };
    const runner = new HostRunner({
      model: "anthropic/claude-haiku-4.5",
      apiKey: "synthetic-test-key",
      tools: [tool],
      createLanguageModel: () => model,
    });

    await runner.run("Read the receipt");

    expect(model.doGenerateCalls).toHaveLength(2);
    const nextRequest = model.doGenerateCalls[1];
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

  it("uses the legacy ChatGPT content-only default through Tool[] conversion", async () => {
    const result: CallToolResult = {
      content: [{ type: "text", text: "public legacy text" }],
      structuredContent: { marker: "private legacy structured data" },
    };
    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    };
    let requestCount = 0;
    const model = new MockLanguageModelV3({
      doGenerate: async () =>
        requestCount++ === 0
          ? {
              content: [
                {
                  type: "tool-call" as const,
                  toolCallId: "legacy-call",
                  toolName: "legacy",
                  input: "{}",
                },
              ],
              finishReason: { unified: "tool-calls" as const, raw: "tool_use" },
              usage,
              warnings: [],
            }
          : {
              content: [{ type: "text" as const, text: "done" }],
              finishReason: { unified: "stop" as const, raw: "end_turn" },
              usage,
              warnings: [],
            },
    });
    const tool: Tool = {
      name: "legacy",
      description: "Legacy ChatGPT App tool",
      inputSchema: { type: "object", properties: {} },
      _meta: { "openai/outputTemplate": "ui://legacy" },
      execute: async () => result,
    };
    const runner = new HostRunner({
      model: "anthropic/claude-haiku-4.5",
      apiKey: "synthetic-test-key",
      tools: [tool],
      createLanguageModel: () => model,
    });

    await runner.run("Read the legacy result");

    const nextPrompt = JSON.stringify(model.doGenerateCalls[1]?.prompt);
    expect(nextPrompt).toContain("public legacy text");
    expect(nextPrompt).not.toContain("private legacy structured data");
  });

  it("keeps the no-rule content-only default for a dual-metadata MCP App", async () => {
    const result: CallToolResult = {
      content: [{ type: "text", text: "public modern text" }],
      structuredContent: { receipt: "public modern receipt" },
      _meta: { marker: "private protocol metadata" },
    };
    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    };
    let requestCount = 0;
    const model = new MockLanguageModelV3({
      doGenerate: async () =>
        requestCount++ === 0
          ? {
              content: [
                {
                  type: "tool-call" as const,
                  toolCallId: "modern-call",
                  toolName: "modern",
                  input: "{}",
                },
              ],
              finishReason: { unified: "tool-calls" as const, raw: "tool_use" },
              usage,
              warnings: [],
            }
          : {
              content: [{ type: "text" as const, text: "done" }],
              finishReason: { unified: "stop" as const, raw: "end_turn" },
              usage,
              warnings: [],
            },
    });
    const tool: Tool = {
      name: "modern",
      description: "MCP App with a ChatGPT template",
      inputSchema: { type: "object", properties: {} },
      _meta: {
        ui: { resourceUri: "ui://modern" },
        "openai/outputTemplate": "ui://modern",
      },
      execute: async () => result,
    };
    const runner = new HostRunner({
      model: "anthropic/claude-haiku-4.5",
      apiKey: "synthetic-test-key",
      tools: [tool],
      createLanguageModel: () => model,
    });

    await runner.run("Read the MCP App result");

    const nextPrompt = JSON.stringify(model.doGenerateCalls[1]?.prompt);
    expect(nextPrompt).toContain("public modern text");
    expect(nextPrompt).not.toContain("public modern receipt");
    expect(nextPrompt).not.toContain("private protocol metadata");
  });
});
