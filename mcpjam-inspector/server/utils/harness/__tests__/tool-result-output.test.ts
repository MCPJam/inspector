import { describe, expect, it } from "vitest";
import { refusedCallResult } from "@/shared/tool-approval";
import {
  claudeNativeMcpContentResult,
  toToolResultOutput,
} from "../tool-result-output.js";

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

describe("a call MCPJam refused because no one could approve it", () => {
  it("records the refusal's words, not the result envelope", () => {
    expect(toToolResultOutput(refusedCallResult(), true)).toEqual({
      type: "error-text",
      value: expect.stringContaining("no one was present to approve it"),
    });
  });
});
