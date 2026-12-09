import { describe, expect, it, vi } from "vitest";
import { MCPClientManager } from "../src/mcp-client-manager/MCPClientManager.js";
import {
  toolCallMetadataOf,
  withToolCallMetadata,
} from "../src/mcp-client-manager/tool-call-metadata.js";
import { ToolCallMeter } from "../src/mcp-client-manager/tool-call-summary.js";
import { toolTaskSeamOptionsFor } from "../src/mcp-client-manager/tool-task-seam.js";

const TRACEPARENT = "00-0314779cfdca14a9f7277cd4e3c053b5-f6a66155ff235b33-01";

describe("withToolCallMetadata", () => {
  it("returns new options carrying the entries, leaving the input alone", () => {
    const signal = new AbortController().signal;
    const options = { toolCallId: "call_1", abortSignal: signal };
    const out = withToolCallMetadata(options, { traceparent: TRACEPARENT });

    expect(out).not.toBe(options);
    expect(out).toMatchObject({ toolCallId: "call_1", abortSignal: signal });
    expect(toolCallMetadataOf(out)).toEqual({ traceparent: TRACEPARENT });
    expect(toolCallMetadataOf(options)).toBeUndefined();
  });

  it("keeps entries already present: the outer layer's value is sent", () => {
    const outer = withToolCallMetadata({}, { traceparent: TRACEPARENT });
    const inner = withToolCallMetadata(outer, {
      traceparent: "00-11111111111111111111111111111111-2222222222222222-01",
      "example/other": 1,
    });
    expect(toolCallMetadataOf(inner)).toEqual({
      traceparent: TRACEPARENT,
      "example/other": 1,
    });
  });

  it("survives a spread, as every layer between the model and the manager does", () => {
    const out = withToolCallMetadata({ a: 1 }, { traceparent: TRACEPARENT });
    expect(toolCallMetadataOf({ ...out, b: 2 })).toEqual({
      traceparent: TRACEPARENT,
    });
  });

  it("reads nothing from options without entries", () => {
    for (const value of [undefined, null, 7, "x", {}, { metadata: {} }]) {
      expect(toolCallMetadataOf(value)).toBeUndefined();
    }
    expect(toolCallMetadataOf(withToolCallMetadata({}, {}))).toBeUndefined();
  });
});

describe("the AI SDK tool closure", () => {
  async function toolsWith(wire: "none" | "extension" | undefined): Promise<{
    execute: (options?: object) => Promise<unknown>;
    executeTool: ReturnType<typeof vi.fn>;
  }> {
    const manager = new MCPClientManager();
    vi.spyOn(manager, "listTools").mockResolvedValue({
      tools: [{ name: "echo_meta", inputSchema: { type: "object" } }],
    } as never);
    vi.spyOn(manager, "getTasksSupport").mockReturnValue({
      wire: wire ?? "none",
    } as never);
    const executeTool = vi.fn(async () => ({
      content: [{ type: "text", text: "ok" }],
    }));
    vi.spyOn(manager, "executeTool").mockImplementation(executeTool as never);
    const tasks =
      wire === undefined
        ? undefined
        : toolTaskSeamOptionsFor("expose", {
            surface: "chat",
            onTaskCreated: () => {},
          });
    const { srv } = await manager.getToolsForAiSdkByServer(["srv"], {
      ...(tasks ? { tasks } : {}),
    });
    const tool = srv!.echo_meta as unknown as {
      execute: (input: unknown, options?: object) => Promise<unknown>;
    };
    return {
      execute: (options) => tool.execute({ n: 1 }, options),
      executeTool,
    };
  }

  // Every call from the closure carries the meter that counts its requests.
  const meter = expect.any(ToolCallMeter);

  const withMeta = () =>
    withToolCallMetadata(
      { toolCallId: "call_1", messages: [] },
      { traceparent: TRACEPARENT }
    );

  it("passes the entries on the plain call", async () => {
    const { execute, executeTool } = await toolsWith(undefined);
    await execute(withMeta());
    expect(executeTool).toHaveBeenCalledWith(
      "srv",
      "echo_meta",
      { n: 1 },
      { request: undefined, meter, metadata: { traceparent: TRACEPARENT } }
    );
  });

  it("passes the entries through the task seam's plain call", async () => {
    const { execute, executeTool } = await toolsWith("none");
    await execute(withMeta());
    expect(executeTool.mock.calls[0]![3]).toEqual({
      request: undefined,
      meter,
      metadata: { traceparent: TRACEPARENT },
    });
  });

  it("passes the entries on the task-eligible call", async () => {
    const { execute, executeTool } = await toolsWith("extension");
    await execute(withMeta());
    expect(executeTool.mock.calls[0]![3]).toEqual({
      metadata: { traceparent: TRACEPARENT },
      meter,
      allowTaskResult: true,
    });
  });

  it.each([undefined, "none", "extension"] as const)(
    "with no entries, executeTool gets no metadata (tasks wire %s)",
    async (wire) => {
      const { execute, executeTool } = await toolsWith(wire);
      await execute({ toolCallId: "call_1", messages: [] });
      expect(executeTool.mock.calls[0]).toEqual(
        wire === "extension"
          ? ["srv", "echo_meta", { n: 1 }, { meter, allowTaskResult: true }]
          : ["srv", "echo_meta", { n: 1 }, { request: undefined, meter }]
      );
    }
  );
});
