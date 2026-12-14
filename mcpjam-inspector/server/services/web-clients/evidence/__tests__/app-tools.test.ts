/**
 * A web turn expects an App when it called a tool that declares one, by the
 * call's own server or, without one, any of the turn's servers.
 */
import { describe, expect, it } from "vitest";
import type { TurnCall } from "../../turn-calls";
import { calledAppTool } from "../app-tools";

const APP_META = { ui: { resourceUri: "ui://excalidraw/view.html" } };
const tools: Record<string, Record<string, Record<string, unknown>>> = {
  excalidraw: { create_view: APP_META, read_me: {} },
};
const manager = { getToolMetadata: (serverId: string, toolName: string) => tools[serverId]?.[toolName] };
const call = (toolName: string, serverId?: string): TurnCall => ({
  ledgerEntryId: `l-${toolName}`,
  toolName,
  arguments: {},
  at: 1,
  ...(serverId ? { serverId } : {}),
});

describe("calledAppTool", () => {
  it("is true when a call's tool declares an MCP App", () => {
    expect(calledAppTool([call("read_me", "excalidraw"), call("create_view", "excalidraw")], manager, [])).toBe(true);
  });

  it("looks the tool up on the turn's servers when the call names none", () => {
    expect(calledAppTool([call("create_view")], manager, ["other", "excalidraw"])).toBe(true);
  });

  it("is false for tools without an App, unknown tools, or no client manager", () => {
    expect(calledAppTool([call("read_me", "excalidraw"), call("missing", "excalidraw")], manager, [])).toBe(false);
    expect(calledAppTool([call("create_view", "excalidraw")], undefined, [])).toBe(false);
    expect(calledAppTool([], manager, ["excalidraw"])).toBe(false);
  });
});
