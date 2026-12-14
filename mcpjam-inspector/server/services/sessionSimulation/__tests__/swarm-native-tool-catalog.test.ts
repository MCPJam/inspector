import { describe, expect, it } from "vitest";
import { jsonSchema, type ToolSet } from "ai";
import { buildSwarmNativeBuiltInTools } from "../swarm-native-tool-catalog.js";

describe("Swarm native mounted tool catalog", () => {
  it("returns host tools when mounted tools are explicitly excluded", () => {
    const emptyTool = {
      inputSchema: jsonSchema({ type: "object" }),
      execute: async () => ({ content: [] }),
    };
    const hostTools = { bash: emptyTool } satisfies ToolSet;
    const mountedTools = { widget_call_tool: emptyTool } satisfies ToolSet;

    expect(
      buildSwarmNativeBuiltInTools({
        hostTools,
        computerWidgetTools: mountedTools,
        viewTools: mountedTools,
        includeMountedTools: false,
      }),
    ).toBe(hostTools);
  });
});
