import { describe, expect, it, vi } from "vitest";
import { ToolOutcomeServer } from "../src/tool-outcomes.js";

type Transport = Parameters<ToolOutcomeServer["connect"]>[0];

async function connect(
  callback: Parameters<ToolOutcomeServer["registerTool"]>[2],
  onCompletion = vi.fn()
) {
  const server = new ToolOutcomeServer({ name: "test", version: "1" }, {}, onCompletion);
  server.registerTool("test_tool", {}, callback);
  server.registeredTools.add("test_tool");
  const send = vi.fn(async () => {});
  const transport: Transport = {
    start: async () => {},
    close: async () => transport.onclose?.(),
    send,
  };
  await server.connect(transport);
  return { transport, onCompletion, send };
}

function call(transport: Transport, id: number) {
  transport.onmessage?.({
    jsonrpc: "2.0",
    method: "tools/call",
    id,
    params: { name: "test_tool" },
  });
}

describe("tool outcome transport", () => {
  it("counts a same-transport cancellation before the handler finishes or the transport closes", async () => {
    const resume = Promise.withResolvers<void>();
    const start = Promise.withResolvers<void>();
    const { transport, onCompletion } = await connect(async () => {
      start.resolve();
      await resume.promise;
      return { content: [] };
    });
    call(transport, 1);
    await start.promise;
    transport.onmessage?.({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 1 },
    });
    expect(onCompletion).toHaveBeenCalledTimes(1);
    resume.resolve();
    await transport.close();
    expect(onCompletion).toHaveBeenCalledExactlyOnceWith({
      outcome: "abandoned",
      tool_name: "test_tool",
      duration_ms: expect.any(Number),
    });
  });

  it("sends the error response even when recording a thrown tool fails", async () => {
    const onCompletion = vi.fn(() => { throw new Error("analytics unavailable"); });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { transport, send } = await connect(async () => {
        throw new Error("tool handler failed");
      }, onCompletion);
      call(transport, 2);
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await transport.close();
      expect(onCompletion).toHaveBeenCalledExactlyOnceWith({
        outcome: "error",
        error_category: "dispatch",
        tool_name: "test_tool",
        duration_ms: expect.any(Number),
      });
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ result: expect.objectContaining({ isError: true }) }),
        undefined
      );
      expect(warn).toHaveBeenCalledExactlyOnceWith("[mcp] could not record tool outcome");
    } finally {
      warn.mockRestore();
    }
  });
});
