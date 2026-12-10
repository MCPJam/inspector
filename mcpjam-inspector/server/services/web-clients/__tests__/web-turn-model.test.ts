/**
 * The model a web turn's trace names. Evidence: unit.
 */
import { describe, expect, it } from "vitest";
import { traceModelId } from "../web-client-harness-turn";

describe("a web turn's model in its trace", () => {
  it("names the run's model when the chat was set to it", () => {
    expect(traceModelId("claude-opus-4.7", { model: "Opus 4.7", modelPinned: true })).toBe("claude-opus-4.7");
  });

  it("names the model claude-web/default was set to by its Claude web id", () => {
    expect(traceModelId("claude-web/default", { model: "Sonnet 5.5", modelPinned: true })).toBe("claude-web/sonnet-5.5");
    expect(traceModelId("claude-web/opus-5.5", { model: "Opus 5.5", modelPinned: true })).toBe("claude-web/opus-5.5");
  });

  it("names the model the chat showed when the turn couldn't set the run's", () => {
    expect(traceModelId("chatgpt-web/default", { model: "Haiku 5.5" })).toBe("claude-web/haiku-5.5");
    expect(traceModelId("openai/gpt-5", { model: "Opus 4.1" })).toBe("Opus 4.1");
  });

  it("keeps the run's model when the page read none, or the turn failed", () => {
    expect(traceModelId("chatgpt-web/default", {})).toBe("chatgpt-web/default");
    expect(traceModelId("claude-web/default", undefined)).toBe("claude-web/default");
  });
});
