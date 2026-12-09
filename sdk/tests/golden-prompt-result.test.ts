import { describe, expect, it } from "vitest";
import { PromptResult } from "../src/PromptResult.js";
import type { PromptResultData } from "../src/types.js";
import { checkGolden, readGolden } from "./golden/golden.js";

const probes = readGolden("prompt-result").probes ?? [];

/** Every documented accessor, as the Python port must answer it. */
function accessors(data: PromptResultData) {
  const result = PromptResult.from(data);
  return {
    toolsCalled: result.toolsCalled(),
    hasToolCall: probes.map((name) => result.hasToolCall(name)),
    toolArguments: probes.map((name) => result.getToolArguments(name) ?? null),
    hasError: result.hasError(),
    error: result.getError() ?? null,
    latency: [
      result.e2eLatencyMs(),
      result.llmLatencyMs(),
      result.mcpLatencyMs(),
    ],
    tokens: [result.totalTokens(), result.inputTokens(), result.outputTokens()],
    userMessages: result.getUserMessages().length,
    assistantMessages: result.getAssistantMessages().length,
    toolMessages: result.getToolMessages().length,
    widgetSnapshots: result.getWidgetSnapshots().length,
  };
}

// python/src/mcpjam/_api.py implements these accessors in Python; its test
// reads the same fixture.
describe("prompt-result golden fixture", () => {
  it.each(checkGolden<PromptResultData, unknown>("prompt-result", accessors))(
    "$name",
    ({ expected, actual }) => {
      expect(actual).toEqual(expected);
    }
  );
});
