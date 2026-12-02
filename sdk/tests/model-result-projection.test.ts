import { describe, expect, it } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/client";
import {
  convertMCPToolsToVercelTools,
  projectMcpToolResultForModel,
} from "../src/mcp-client-manager/tool-converters";
describe("shared MCP model result projection", () => {
  it("matches the existing tool converter without changing the original App result", async () => {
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
        structuredContent: result.structuredContent,
      },
    });
    expect(result).toEqual(rawResult);
  });
});
