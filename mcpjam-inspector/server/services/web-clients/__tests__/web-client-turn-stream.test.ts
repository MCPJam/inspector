/**
 * The cards a web turn streams for calls that never came through MCPJam,
 * and for one whose answer never came back.
 */
import type { UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";
import { createWebTurnStream } from "../web-client-turn-stream";

function stream() {
  const chunks: UIMessageChunk[] = [];
  const turn = createWebTurnStream({
    writer: { write: (chunk) => chunks.push(chunk) },
    turnId: "turn-1",
    promptIndex: 0,
    modelId: "claude-web/default",
    harness: "claude-web",
    startedAt: 0,
  });
  return { turn, chunks };
}

const shapes = (chunks: UIMessageChunk[]) =>
  chunks
    .filter((chunk) => chunk.type.startsWith("tool-"))
    .map((chunk) => `${chunk.type}:${"toolCallId" in chunk ? chunk.toolCallId : ""}`);

describe("a web turn's cards", () => {
  it("shows the client's own tool with no result, and closes an unanswered forwarded call as failed", () => {
    const { turn, chunks } = stream();
    turn.start();
    turn.call({ ledgerEntryId: "entry-1", toolName: "create_view", serverId: "excalidraw", arguments: { a: 1 }, at: 1 });
    const calls = [
      { toolName: "ToolSearch", match: "client-tool" as const, toolUseId: "toolu_01" },
      { toolName: "create_view", match: "wire-only" as const, ledgerEntryId: "entry-1", serverId: "excalidraw", input: { a: 1 } },
    ];
    turn.calls(calls);
    turn.finish({ messages: [], spans: [], calls, failed: false });

    expect(shapes(chunks)).toEqual([
      "tool-input-available:entry-1",
      "tool-input-available:toolu_01",
      "tool-output-error:entry-1",
    ]);
  });

  it("closes a refused call's card with the reason it was refused, not as a lost answer", () => {
    const { turn, chunks } = stream();
    const calls = [
      {
        toolName: "create_view",
        match: "wire-only" as const,
        ledgerEntryId: "entry-9",
        serverId: "excalidraw",
        refusalReason: "This connector is held for another run.",
      },
    ];
    turn.calls(calls);
    turn.finish({ messages: [], spans: [], calls, failed: false });

    const failed = chunks.filter((chunk) => chunk.type === "tool-output-error");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      toolCallId: "entry-9",
      errorText: "This connector is held for another run.",
    });
  });

  it("writes a call's card once, however often it is reported", () => {
    const { turn, chunks } = stream();
    const call = { ledgerEntryId: "entry-1", toolUseId: "toolu_02", toolName: "read_me", arguments: {}, at: 1 };
    turn.call(call);
    turn.call({ ...call, outcome: { isError: false, result: { content: [] }, at: 2 } });
    turn.calls([{ toolName: "read_me", match: "tool-use-id", toolUseId: "toolu_02", ledgerEntryId: "entry-1", outcome: { isError: false, result: { content: [] }, at: 2 } }]);
    expect(shapes(chunks)).toEqual(["tool-input-available:toolu_02", "tool-output-available:toolu_02"]);
  });
});
