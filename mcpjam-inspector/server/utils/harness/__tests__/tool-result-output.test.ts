import { describe, expect, it } from "vitest";
import { claudeNativeMcpContentResult } from "../tool-result-output.js";

describe("Claude Code native MCP output", () => {
  it("restores the MCP result envelope around vendor content blocks", () => {
    const content = [
      { type: "text", text: "Observation room opened." },
      { type: "image", mimeType: "image/png", data: "YWJj" },
    ];
    expect(claudeNativeMcpContentResult(content)).toEqual({ content });
  });

  it("leaves full and unrecognized results to the existing result path", () => {
    expect(claudeNativeMcpContentResult({
      content: [],
      structuredContent: { status: "error" },
      _meta: { sample: true },
      isError: true,
    })).toBeUndefined();
    expect(claudeNativeMcpContentResult([{ type: "unknown" }])).toBeUndefined();
  });
});
