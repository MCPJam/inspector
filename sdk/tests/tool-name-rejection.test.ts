import { describe, expect, it } from "vitest";
import {
  rebuildSentryEvent,
  reportToolNameRejection,
  toolNameRejectionTags,
} from "../src/internal/telemetry.js";

describe("tool name rejections", () => {
  it.each([
    ["Invalid 'tools[0].function.name': must match pattern", "characters"],
    [
      "Invalid function 'tools[0].function.name': must match pattern",
      "characters",
    ],
    ['Invalid tool "tools.15.custom.name": maximum length 128', "length"],
    ["Invalid tool `tools[1].name`: must be unique", "duplicate"],
    [
      "Invalid function 'tools[0].function.parameters.name': invalid pattern",
      undefined,
    ],
    ["tools.0.name: String should match pattern", "characters"],
    [
      "tools.15.custom.name: String should match pattern '^[a-zA-Z0-9_-]{1,128}$'",
      "characters",
    ],
    [
      "tools[0].custom.name: String should have at most 128 characters",
      "length",
    ],
    ["tools.0.custom.input_schema.properties.name: invalid pattern", undefined],
    ["tools[2].function_declarations[0].name: maximum length 128", "length"],
    ["Function name contains more than one colon: srv::read", "characters"],
    ["Tool names must be unique", "duplicate"],
    ["Invalid tool name: a.b", "invalid"],
    ["tool name is invalid", "invalid"],
    ["tool name is too long", "length"],
    ["Invalid schema for function 'name': invalid regex", undefined],
    ["tools.0.input_schema.properties.name: must match pattern", undefined],
    [
      "Invalid value for tools[0].function.parameters.properties.name",
      undefined,
    ],
    [
      "Invalid schema for function 'tool_name': pattern must be a string",
      undefined,
    ],
    ['Invalid schema for tool "function_name": maximum length 128', undefined],
    ["Invalid schema for tool `tool-name`: invalid regex", undefined],
    ["Unknown tool name", undefined],
    ["Tool not found", undefined],
    ["Invalid API key", undefined],
    ["HTTP 429", undefined],
  ])("classifies %s", (message, expected) => {
    expect(
      toolNameRejectionTags({ cause: new Error(message!) })?.tool_restriction
    ).toBe(expected);
  });

  it("recognizes a structured harness refusal without a readable message", () => {
    expect(
      toolNameRejectionTags(
        { data: { code: "invalid_tool_name" } },
        "openai",
        "copilot-cli"
      )
    ).toEqual({
      surface: "tool_naming",
      tool_provider: "openai",
      tool_harness: "copilot-cli",
      tool_restriction: "invalid",
    });
  });

  it("keeps a failed capture from replacing a harness failure", async () => {
    const result = await reportToolNameRejection(
      "Invalid tool name",
      "openai",
      "codex",
      async () => {
        throw new Error("Offline");
      }
    );
    expect(result).toBe(false);
  });

  it("keeps only bounded facts and groups repeated failures by target and restriction", () => {
    const message = "MCPJam tool name rejected";
    const tags = toolNameRejectionTags(
      { message: "Bad request", details: "Invalid tool name: private.tool" },
      "private.company",
      "codex"
    );
    expect(tags).toEqual({
      surface: "tool_naming",
      tool_provider: "unknown",
      tool_harness: "codex",
      tool_restriction: "invalid",
    });
    const event = rebuildSentryEvent(
      { message, tags, fingerprint: ["private.tool"] },
      { messages: [message] }
    );
    expect(event.fingerprint).toEqual([message, "unknown", "codex", "invalid"]);
    expect(event.tags).toEqual({ ...tags, stack_state: "inapplicable" });
    expect(JSON.stringify(event)).not.toContain("private");
  });
});
