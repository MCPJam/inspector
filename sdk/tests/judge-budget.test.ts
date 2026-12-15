import { expect, it } from "vitest";
import {
  prepareJudgeRequest,
  estimateGoalJudgeTextTokens,
} from "../src/contract/goal-completion.js";

function budget(outputs: string[], bytes: number, tokens = 0) {
  const source = {
    caseKey: "case",
    gradingKey: "key",
    query: "task",
    title: "Task",
    evidence: {
      version: 1 as const,
      trace: {
        messages: [
          {
            role: "tool",
            content: outputs.map((output, i) => ({
              type: "tool-result",
              toolCallId: String(i),
              toolName: "lookup",
              output,
            })),
          },
        ],
      },
    },
  };
  const limits = {
    contextWindowTokens: 100000,
    outputTokens: 1000,
    supportedModalities: [],
  };
  const { request } = prepareJudgeRequest(source, limits, 0.7);
  return prepareJudgeRequest(
    source,
    {
      ...limits,
      contextWindowTokens: tokens
        ? estimateGoalJudgeTextTokens(request.system + request.prompt) +
          limits.outputTokens -
          tokens
        : limits.contextWindowTokens,
      maxRequestBytes: bytes ? request.manifest.inputBytes - bytes : undefined,
    },
    0.7
  ).request.manifest.changes;
}

it("shares the initial disclosure cost across several small cuts", () => {
  expect(budget(Array(6).fill("a".repeat(177)), 20)?.length).toBeGreaterThan(1);
});
it("can save tokens even if the encoded request grows", () => {
  expect(budget(["a".repeat(168)], 0, 1)).toHaveLength(1);
});
it("does not skip an already fitting prefix when longer excerpts cost more", () => {
  expect(
    budget(
      ["a".repeat(1000), "b".repeat(190), "<".repeat(140), "<".repeat(140)],
      772
    )
  ).toHaveLength(1);
});
it("keeps a fitting cut when subsequent cuts trade prompt space for wire space", () => {
  expect(
    budget(["a".repeat(1000), "b".repeat(160), '"'.repeat(52)], 818, 917)
  ).toHaveLength(1);
});
it("does not bisect past a fitting cut when escaped results add tokens", () => {
  expect(
    budget(
      ["a".repeat(1000), '"'.repeat(52), "<".repeat(50), "<".repeat(50)],
      818,
      917
    )
  ).toHaveLength(1);
});
it("uses the longest byte-saving prefix when token space is available", () => {
  const changes = budget(
    ["a".repeat(1000), '"'.repeat(52), "<".repeat(30)],
    850
  );
  expect(changes).toHaveLength(2);
  expect(changes?.[1].originalBytes).toBe(52);
});
