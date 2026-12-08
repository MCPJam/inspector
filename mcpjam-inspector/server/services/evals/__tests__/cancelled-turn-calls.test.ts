import { describe, expect, it } from "vitest";
import { trackTurnCalls } from "../cancelled-turn-calls";

const call = (toolCallId: string, toolName: string, serverId?: string) => ({
  toolCallId,
  toolName,
  input: { name: toolCallId },
  stepIndex: 0,
  promptIndex: 0,
  serverId,
});

describe("trackTurnCalls", () => {
  const manager = {
    getAllToolAnnotations: (serverId: string) =>
      serverId === "items" ? { list_items: { readOnlyHint: true } } : {},
  };

  it("names an open MCP write as uncertain and keeps every dispatched call", () => {
    const turn = trackTurnCalls(manager);
    turn.call(call("c1", "list_items", "items"));
    turn.call(call("c2", "update_item", "items"));
    turn.call(call("c3", "create_item", "items"));
    turn.call(call("c4", "Bash"));
    turn.result({ toolCallId: "c2", isError: false });

    expect(turn.stopped()).toEqual({
      calls: [
        { toolName: "list_items", arguments: { name: "c1" }, toolCallId: "c1" },
        { toolName: "update_item", arguments: { name: "c2" }, toolCallId: "c2" },
        { toolName: "create_item", arguments: { name: "c3" }, toolCallId: "c3" },
        { toolName: "Bash", arguments: { name: "c4" }, toolCallId: "c4" },
      ],
      // Read-only, settled and native calls cannot have left a write behind.
      uncertainWrites: [
        { toolName: "create_item", serverId: "items", toolCallId: "c3" },
      ],
    });
  });

  it("treats a tool on a server without annotations as a write", () => {
    const turn = trackTurnCalls(manager);
    turn.call(call("c1", "list_items", "other"));
    expect(turn.stopped().uncertainWrites).toEqual([
      { toolName: "list_items", serverId: "other", toolCallId: "c1" },
    ]);
  });

  it("keeps a write uncertain when its call failed without a server answer", () => {
    const turn = trackTurnCalls(manager);
    turn.call(call("c1", "create_item", "items"));
    turn.call(call("c2", "update_item", "items"));
    // The client gave up on c1 while the server could still commit it.
    turn.result({ toolCallId: "c1", isError: true });
    turn.result({ toolCallId: "c2", isError: true, notDispatched: true });
    expect(turn.stopped().uncertainWrites).toEqual([
      { toolName: "create_item", serverId: "items", toolCallId: "c1" },
    ]);
  });
});
