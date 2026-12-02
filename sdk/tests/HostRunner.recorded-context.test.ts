import { describe, expect, it } from "vitest";
import { MockLanguageModelV3 } from "ai/test";
import { HostRunner } from "../src/HostRunner.js";
import type { Tool } from "../src/mcp-client-manager/types.js";

/**
 * A manager's tools carry `_mcpCallFacts`, a function that reads a call's span
 * fields. The recorded context lists each tool's own properties, so it must
 * leave the function out: reporting clones the context, and a function can't
 * be cloned.
 */
describe("HostRunner recorded context", () => {
  it("lists a manager's tools without their call-facts reader", async () => {
    const tool: Tool = {
      name: "lookup",
      description: "Looks a record up",
      inputSchema: { type: "object", properties: { id: { type: "string" } } },
      execute: async () => ({ content: [{ type: "text", text: "found" }] }),
      _mcpCallFacts: () => ({ outputSchemaDeclared: false }),
    } as Tool;
    const model = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [{ type: "text" as const, text: "done" }],
        finishReason: { unified: "stop" as const, raw: "end_turn" },
        usage: {
          inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 2, text: 2, reasoning: 0 },
        },
        warnings: [],
      }),
    });

    const result = await new HostRunner({
      model: "anthropic/claude-haiku-4.5",
      tools: [tool],
      apiKey: "test-key",
      createLanguageModel: () => model,
    }).run("look it up");

    const [definition] = result.recordedContext?.toolDefinitions ?? [];
    expect(definition).toMatchObject({ name: "lookup" });
    expect(definition).not.toHaveProperty("_mcpCallFacts");
    expect(() => structuredClone(result.recordedContext)).not.toThrow();
  });
});
