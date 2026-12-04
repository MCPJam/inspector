/**
 * The model a web turn's trace names. Evidence: unit.
 */
import { describe, expect, it } from "vitest";
import { traceModelId } from "../web-client-harness-turn";

describe("a web turn's model in its trace", () => {
  it("names the run's model when the chat was set to it", () => {
    expect(traceModelId("claude-opus-4.7", { model: "Opus 4.7", modelPinned: true })).toBe("claude-opus-4.7");
  });

  it("names the model the chat showed when the turn couldn't set the run's", () => {
    expect(traceModelId("claude-web/default", { model: "Haiku 5.5" })).toBe("Haiku 5.5");
  });

  it("keeps the run's model when the page read none, or the turn failed", () => {
    expect(traceModelId("chatgpt-web/default", {})).toBe("chatgpt-web/default");
    expect(traceModelId("claude-web/default", undefined)).toBe("claude-web/default");
  });
});
