import { describe, expect, it } from "vitest";
import {
  canCompactThisTurn,
  contextCompactionTrigger,
  DEFAULT_CONTEXT_COMPACTION_THRESHOLD,
  MAX_CONTEXT_COMPACTIONS_PER_TURN,
  readContextCompactionSettings,
  shouldCompactForUsage,
} from "../trigger.js";

describe("context compaction triggers", () => {
  it("defaults to disabled and the approved usage threshold", () => {
    expect(readContextCompactionSettings()).toEqual({
      enabled: false,
      threshold: DEFAULT_CONTEXT_COMPACTION_THRESHOLD,
    });
    expect(
      readContextCompactionSettings({
        MCPJAM_CONTEXT_COMPACTION_ENABLED: "1",
        MCPJAM_CONTEXT_COMPACTION_THRESHOLD: "0.4",
      })
    ).toEqual({ enabled: true, threshold: 0.4 });
  });

  it("rejects invalid switch values and thresholds", () => {
    expect(() =>
      readContextCompactionSettings({
        MCPJAM_CONTEXT_COMPACTION_ENABLED: "sometimes",
      })
    ).toThrow("must be 0, 1");
    expect(() =>
      readContextCompactionSettings({
        MCPJAM_CONTEXT_COMPACTION_THRESHOLD: "1.1",
      })
    ).toThrow("at most 1");
  });

  it("treats blank switch and threshold values as unset", () => {
    expect(
      readContextCompactionSettings({
        MCPJAM_CONTEXT_COMPACTION_ENABLED: " ",
        MCPJAM_CONTEXT_COMPACTION_THRESHOLD: "",
      }),
    ).toEqual({ enabled: false, threshold: DEFAULT_CONTEXT_COMPACTION_THRESHOLD });
    expect(
      readContextCompactionSettings({
        MCPJAM_CONTEXT_COMPACTION_ENABLED: "on",
        MCPJAM_CONTEXT_COMPACTION_THRESHOLD: "  ",
      }),
    ).toEqual({ enabled: true, threshold: DEFAULT_CONTEXT_COMPACTION_THRESHOLD });
  });

  it("uses provider token usage without estimating tokens", () => {
    expect(
      shouldCompactForUsage(
        { inputTokens: 80, outputTokens: 5 },
        100,
        0.85
      )
    ).toBe(true);
    expect(
      shouldCompactForUsage(
        { inputTokens: 80, outputTokens: 4 },
        100,
        0.85
      )
    ).toBe(false);
    expect(
      shouldCompactForUsage({ inputTokens: 100, outputTokens: 1 }, undefined)
    ).toBe(false);
  });

  it("caps usage and refusal compactions together", () => {
    const settings = { enabled: true, threshold: 0.85 };
    expect(canCompactThisTurn(settings, MAX_CONTEXT_COMPACTIONS_PER_TURN - 1)).toBe(
      true
    );
    expect(
      contextCompactionTrigger({
        settings,
        compactionsThisTurn: MAX_CONTEXT_COMPACTIONS_PER_TURN,
        refusal: {
          error: { code: "context_length_exceeded" },
          message: "too long",
          status: 400,
        },
      })
    ).toBeUndefined();
  });

  it("recognizes provider context-length refusals", () => {
    expect(
      contextCompactionTrigger({
        settings: { enabled: true, threshold: 0.85 },
        compactionsThisTurn: 0,
        refusal: {
          error: { responseBody: "context_length_exceeded" },
          message: "Request failed.",
          status: 400,
        },
      })
    ).toBe("refusal");
  });
});
