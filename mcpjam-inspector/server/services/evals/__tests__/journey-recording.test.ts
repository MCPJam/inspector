import type { ModelMessage } from "ai";
import { expect, it } from "vitest";
import { resolveCasePromptTurns, promptTurnsToSteps } from "@/shared/steps";
import { evaluateMultiTurnResults } from "../types.js";
import { journeyPrompts, journeyVerdictTurns } from "../journey-recording.js";

it.each([0, 1, 2])("records generated turns after %i fixed prompts", (count) => {
  const prefix = Array.from({ length: count }, (_, i) => `fixed ${i}`);
  const authored = resolveCasePromptTurns({
    steps: prefix.map((prompt) => ({ kind: "prompt", id: prompt, prompt })),
  });
  const prompts = journeyPrompts(promptTurnsToSteps(authored));
  expect(prompts).toEqual(prefix);
  const trace = new Map<ModelMessage, number>();
  const actual = [...prefix, "When is renewal?", "Can I reschedule?"];
  actual.forEach((content, index) => {
    trace.set({ role: "user", content }, index);
    trace.set({ role: "assistant", content: "reply" }, index);
  });
  const turns = journeyVerdictTurns(authored, prompts.length, trace);
  const call = { toolName: "echo", arguments: {} };
  const verdict = evaluateMultiTurnResults(
    turns,
    actual.map((_, i) => (i === count ? [call] : [])),
  );
  expect(verdict.promptSummaries.map((s) => s.prompt)).toEqual(actual);
  expect(verdict.toolsCalled).toEqual([call]);
  expect(authored).toHaveLength(count || 1);
});

it("keeps scripted expectations and ignores non-prompt messages", () => {
  const authored = resolveCasePromptTurns({ query: "Look up the renewal" });
  const trace = new Map<ModelMessage, number>([
    [{ role: "user", content: "Look up the renewal" }, 0],
    [{ role: "user", content: "Other context" }, 0],
    [{ role: "assistant", content: "reply" }, 1],
  ]);
  expect(journeyVerdictTurns(authored, 1, trace)).toEqual(authored);
});
