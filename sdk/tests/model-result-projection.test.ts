import { describe, expect, it } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/client";
import {
  convertMCPToolsToVercelTools,
  projectMcpToolResultForModel,
} from "../src/mcp-client-manager/tool-converters";
describe("shared MCP model result projection", () => {
  it("matches the no-rule App default without changing the original result", async () => {
    const metadata = { ui: { resourceUri: "ui://app" } };
    const result: CallToolResult = {
      content: [
        {
          type: "text",
          text: "model text",
          _meta: { private: "content secret" },
        },
        {
          type: "resource",
          _meta: { private: "resource block secret" },
          resource: {
            uri: "file://receipt",
            text: "public resource text",
            _meta: { private: "embedded resource secret" },
          },
        },
      ],
      structuredContent: { receipt: "public receipt", _meta: { app: "data" } },
      _meta: { private: "widget secret" },
    };
    const rawResult = structuredClone(result);
    const tools = await convertMCPToolsToVercelTools(
      {
        tools: [
          { name: "show", inputSchema: { type: "object" }, _meta: metadata },
        ],
      },
      { callTool: async () => result }
    );
    const projected = await projectMcpToolResultForModel(result, metadata);
    expect(projected).toEqual(
      await tools.show.toModelOutput!({
        toolCallId: "call",
        input: {},
        output: result,
      })
    );
    expect(projected).toEqual({
      type: "json",
      value: {
        content: [
          { type: "text", text: "model text" },
          {
            type: "resource",
            resource: {
              uri: "file://receipt",
              text: "public resource text",
            },
          },
        ],
      },
    });
    expect(result).toEqual(rawResult);
  });

  it("keeps public structured content for an MCP App under an explicit dual policy", async () => {
    const metadata = {
      ui: { resourceUri: "ui://app" },
      "openai/outputTemplate": "ui://app",
    };
    const result: CallToolResult = {
      content: [{ type: "text", text: "model text" }],
      structuredContent: { receipt: "public receipt", _meta: { app: "data" } },
      _meta: { private: "protocol metadata" },
    };
    const policy = { structuredContent: "both" as const };
    const tools = await convertMCPToolsToVercelTools(
      {
        tools: [
          { name: "show", inputSchema: { type: "object" }, _meta: metadata },
        ],
      },
      { callTool: async () => result, modelVisibleMcpToolResults: policy }
    );
    const projected = await projectMcpToolResultForModel(result, metadata, {
      modelVisibleMcpToolResults: policy,
    });

    expect(JSON.stringify(projected)).toContain("model text");
    expect(JSON.stringify(projected)).toContain("public receipt");
    expect(JSON.stringify(projected)).not.toContain("protocol metadata");
    expect(
      await tools.show.toModelOutput!({
        toolCallId: "call",
        input: {},
        output: result,
      })
    ).toEqual(projected);
  });

  it("keeps legacy ChatGPT App results content-only by default", async () => {
    const metadata = { "openai/outputTemplate": "ui://legacy" };
    const result: CallToolResult = {
      content: [{ type: "text", text: "legacy visible text" }],
      structuredContent: { secret: "legacy structured data" },
      _meta: { private: "protocol metadata" },
    };
    const tools = await convertMCPToolsToVercelTools(
      {
        tools: [
          { name: "legacy", inputSchema: { type: "object" }, _meta: metadata },
        ],
      },
      { callTool: async () => result }
    );
    const expected = {
      type: "json",
      value: { content: [{ type: "text", text: "legacy visible text" }] },
    };

    expect(await projectMcpToolResultForModel(result, metadata)).toEqual(
      expected
    );
    expect(
      await tools.legacy.toModelOutput!({
        toolCallId: "call",
        input: {},
        output: result,
      })
    ).toEqual(expected);
  });
});
