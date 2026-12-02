import { describe, expect, it } from "vitest";
import type { TestStep } from "@/shared/steps";
import { buildStepRunEvidence } from "../step-run-evidence";

describe("buildStepRunEvidence", () => {
  it("joins stored prompt and tool request/result data to the matching authored turn", () => {
    const steps: TestStep[] = [
      { id: "prompt-1", kind: "prompt", prompt: "Ask for a count" },
      { id: "assert-1", kind: "assert", assertion: { type: "noToolErrors" } },
      { id: "prompt-2", kind: "prompt", prompt: "Ask for another count" },
    ];
    const trace = {
      prompts: [
        {
          promptIndex: 0,
          prompt: "Recorded count prompt",
          expectedToolCalls: [{ toolName: "count", arguments: { key: "a" } }],
          actualToolCalls: [{ toolName: "count", arguments: { key: "a" } }],
        },
      ],
      spans: [{ category: "tool", promptIndex: 0, toolCallId: "call-1" }],
      messages: [
        { role: "assistant", content: [{ type: "tool-call", toolCallId: "call-1", input: { key: "a" } }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "call-1", output: { count: 1 } }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "other", output: "not this turn" }] },
      ],
    };

    const evidence = buildStepRunEvidence(steps, trace);
    expect(evidence.get("prompt-1")).toMatchObject({
      prompt: "Recorded count prompt",
      expectedToolCalls: [{ toolName: "count", arguments: { key: "a" } }],
      actualToolCalls: [{ toolName: "count", arguments: { key: "a" } }],
      toolMessages: [
        { label: "Tool request", value: expect.objectContaining({ toolCallId: "call-1" }) },
        { label: "Tool result", value: expect.objectContaining({ toolCallId: "call-1" }) },
      ],
    });
    expect(evidence.get("assert-1")).toMatchObject({
      prompt: "Recorded count prompt",
      actualToolCalls: [{ toolName: "count", arguments: { key: "a" } }],
      toolMessages: [
        { label: "Tool request", value: expect.objectContaining({ toolCallId: "call-1" }) },
        { label: "Tool result", value: expect.objectContaining({ toolCallId: "call-1" }) },
      ],
    });
    expect(evidence.has("prompt-2")).toBe(false);
  });

  it("matches stored tool messages to an authored step ID when prompt-index data differs", () => {
    const steps: TestStep[] = [
      { id: "tool-1", kind: "toolCall", toolName: "count", arguments: { key: "x" } },
    ];
    const evidence = buildStepRunEvidence(steps, {
      spans: [
        { category: "tool", promptIndex: 9, authoredStepId: "tool-1", toolCallId: "call-1" },
      ],
      messages: [
        { role: "tool", content: [{ type: "tool-result", toolCallId: "call-1", output: { count: 1 } }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "other", output: "unrelated" }] },
      ],
    });

    expect(evidence.get("tool-1")?.toolMessages).toEqual([
      { label: "Tool result", value: expect.objectContaining({ toolCallId: "call-1" }) },
    ]);
  });
});
