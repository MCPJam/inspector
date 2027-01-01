import { describe, expect, it } from "vitest";
import { readAppMessageAtTurn } from "../app-message-at-turn";

const APP = {
  toolCallId: "toolu_open",
  toolName: "create_view",
  serverId: "srv_1",
};

describe("readAppMessageAtTurn", () => {
  it("keeps the three fields and leaves any other behind", () => {
    expect(readAppMessageAtTurn({ ...APP, text: "secret" })).toEqual(APP);
    expect(readAppMessageAtTurn({ toolCallId: "t" })).toEqual({
      toolCallId: "t",
    });
  });

  it.each([
    ["no tool call id", { toolName: "create_view" }],
    ["an empty value", { ...APP, serverId: "" }],
    ["a value over 256 units", { ...APP, toolName: "x".repeat(257) }],
    ["a lone surrogate", { ...APP, toolCallId: "a\ud800" }],
    ["a non-string", { ...APP, serverId: 7 }],
    ["an array", [APP]],
    ["null", null],
  ])("refuses %s", (_case, value) => {
    expect(readAppMessageAtTurn(value)).toBeUndefined();
  });

  it("takes a value of exactly 256 units", () => {
    expect(
      readAppMessageAtTurn({ toolCallId: "x".repeat(256) })?.toolCallId,
    ).toHaveLength(256);
  });
});
