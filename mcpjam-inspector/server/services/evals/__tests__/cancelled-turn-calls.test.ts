import { describe, expect, it } from "vitest";
import {
  noteStreamedCall,
  trackIterationCalls,
  trackTurnCalls,
} from "../cancelled-turn-calls";
import { CLIENT_DENIAL_MARKER } from "@/shared/tool-approval";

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
        {
          toolName: "update_item",
          arguments: { name: "c2" },
          toolCallId: "c2",
        },
        {
          toolName: "create_item",
          arguments: { name: "c3" },
          toolCallId: "c3",
        },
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

  it("keeps a write uncertain when it succeeded after the run was last seen live", () => {
    let clock = 100;
    const turn = trackTurnCalls(manager, () => clock);
    turn.call(call("c1", "create_item", "items"));
    turn.call(call("c2", "update_item", "items"));
    turn.result({ toolCallId: "c1", isError: false });
    clock = 300;
    // Cancel may have landed between the last live read (200) and this one.
    turn.result({ toolCallId: "c2", isError: false });

    expect(turn.stopped(200).uncertainWrites).toEqual([
      { toolName: "update_item", serverId: "items", toolCallId: "c2" },
    ]);
    expect(turn.stopped().uncertainWrites).toEqual([]);
  });

  it("settles a denied write whenever its result arrives, since it never ran", () => {
    let clock = 100;
    const turn = trackTurnCalls(manager, () => clock);
    turn.call(call("c1", "create_item", "items"));
    turn.call(call("c2", "update_item", "items"));
    clock = 300;
    turn.result({
      toolCallId: "c1",
      isError: false,
      rawResult: { content: [], [CLIENT_DENIAL_MARKER]: "denied" },
    });
    turn.result({ toolCallId: "c2", isError: true, notDispatched: true });

    expect(turn.stopped(200).uncertainWrites).toEqual([]);
    // Cancel before the worker ever saw the run live.
    expect(turn.stopped(Number.NEGATIVE_INFINITY).uncertainWrites).toEqual([]);
  });
});

describe("noteStreamedCall", () => {
  const input = { name: "one" };
  const part = { toolCallId: "c1", toolName: "create_item", input };
  const sent = { ...part, type: "tool-call" };
  const result = { ...part, type: "tool-result" };

  it.each([
    ["no result yet", [sent], ["create_item"]],
    ["an answer", [sent, { ...result, output: { content: [] } }], []],
    [
      "progress only",
      [sent, { ...result, output: {}, preliminary: true }],
      ["create_item"],
    ],
    [
      "an error answer",
      [sent, { ...result, output: { isError: true } }],
      ["create_item"],
    ],
    [
      "a failed call",
      [sent, { ...part, type: "tool-error", error: "lost" }],
      ["create_item"],
    ],
    [
      "a saved No",
      [
        sent,
        {
          ...result,
          output: { isError: true, [CLIENT_DENIAL_MARKER]: "refused" },
        },
      ],
      [],
    ],
    ["input the SDK turned away", [{ ...sent, invalid: true }], []],
  ])("%s", (_name, parts, uncertain) => {
    const turn = trackTurnCalls({ getAllToolAnnotations: () => ({}) });
    for (const one of parts)
      noteStreamedCall(
        turn,
        one as unknown as Parameters<typeof noteStreamedCall>[1],
        () => "items",
      );
    const names = turn.stopped().uncertainWrites.map((write) => write.toolName);
    expect(names).toEqual(uncertain);
  });
});

describe("trackIterationCalls", () => {
  const manager = { getAllToolAnnotations: () => ({}) };

  it("names the uncertain writes of every turn, including finished ones", () => {
    let clock = 0;
    const iteration = trackIterationCalls(manager);
    const first = iteration.turn();
    first.call(call("c1", "create_item", "items"));
    clock = 50;
    first.result({ toolCallId: "c1", isError: false });
    const second = iteration.turn();
    second.call(call("c2", "update_item", "items"));

    expect(iteration.dispatchedWrite()).toBe(true);
    expect(iteration.uncertainWrites()).toEqual([
      { toolName: "update_item", serverId: "items", toolCallId: "c2" },
    ]);
    expect(iteration.uncertainWrites(clock - 10)).toEqual([
      { toolName: "create_item", serverId: "items", toolCallId: "c1" },
      { toolName: "update_item", serverId: "items", toolCallId: "c2" },
    ]);
  });

  it("has no write to confirm when no turn called an MCP tool", () => {
    const iteration = trackIterationCalls(manager);
    iteration.turn().call(call("c1", "Bash"));
    expect(iteration.dispatchedWrite()).toBe(false);
  });
});
