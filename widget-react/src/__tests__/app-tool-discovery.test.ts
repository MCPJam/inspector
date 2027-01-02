import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { createAppToolsRegistry } from "../app-tools-registry";
import {
  createAppToolDiscovery,
  type AppToolsPolicy,
} from "../app-tool-discovery";

const move = {
  name: "move",
  description: "Move",
  inputSchema: { type: "object" as const },
};
beforeEach(() => vi.stubGlobal("crypto", webcrypto));
afterEach(() => vi.unstubAllGlobals());
function fixture(
  legacy = false,
  getModelChatSessionId?: () => string,
  policy?: AppToolsPolicy,
) {
  const bridge = new AppBridge(null, { name: "test", version: "1" }, {});
  vi.spyOn(bridge, "getAppCapabilities").mockReturnValue(
    legacy ? { tools: {} } : {},
  );
  const list = vi
    .spyOn(bridge, "listTools")
    .mockResolvedValue({ tools: [move] });
  const request = vi
    .spyOn(bridge, "request")
    .mockResolvedValue({ tools: [move] });
  const registry = createAppToolsRegistry();
  const onError = vi.fn();
  const refresh = createAppToolDiscovery({
    registry,
    onError,
    context: () => ({
      chatSessionId: "chat",
      getModelChatSessionId,
      parentToolCallId: "render",
      serverId: "server",
    }),
    ...(policy ? { policy: () => policy } : {}),
  });
  return { bridge, list, request, registry, onError, refresh };
}

it("labels a modal from its own iframe rather than the hidden parent", async () => {
  const f = fixture(true);
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const refresh = createAppToolDiscovery({
    registry: f.registry,
    onError: f.onError,
    context: () => ({
      chatSessionId: "chat", parentToolCallId: "parent", serverId: "server",
      presentation: { label: "File viewer: part.stl", visibility: "hidden" },
    }),
  });
  try {
    await refresh(f.bridge, "modal", { surface: "modal", getIframeElement: () => frame, isLive: () => true });
    const first = f.registry.getState().snapshotForChatBody("chat")[0];
    expect(first.description).toContain("File viewer: part.stl; visible");
    frame.hidden = true;
    await refresh(f.bridge, "modal", { surface: "modal", force: true, getIframeElement: () => frame, isLive: () => true });
    const next = f.registry.getState().snapshotForChatBody("chat")[0];
    expect(next.description).toContain("File viewer: part.stl; hidden");
    expect(next.alias).toBe(first.alias);
  } finally { frame.remove(); }
});

describe.each(["inline", "modal"] as const)("%s discovery", (surface) => {
  it("registers WebMCP tools with source and keeps legacy requests separate", async () => {
    const f = fixture();
    await f.refresh(f.bridge, "bridge", { surface, isLive: () => true });
    expect(f.list).not.toHaveBeenCalled();
    expect(
      f.registry.getState().instancesByBridgeId.get("bridge"),
    ).toMatchObject({ toolSource: "webmcp", surface });
    const legacy = fixture(true);
    await legacy.refresh(legacy.bridge, "legacy", {
      surface,
      isLive: () => true,
    });
    expect(legacy.request).not.toHaveBeenCalled();
    expect(
      legacy.registry.getState().instancesByBridgeId.get("legacy")?.toolSource,
    ).toBe("mcp-apps");
  });

  it("keeps aliases stable while refreshing the same live bridge", async () => {
    const f = fixture();
    await f.refresh(f.bridge, "bridge", { surface, isLive: () => true });
    const before = f.registry.getState().snapshotForChatBody("chat");
    await f.refresh(f.bridge, "bridge", { surface, force: true, isLive: () => true });
    expect(f.registry.getState().snapshotForChatBody("chat")).toEqual(before);
  });

  it("falls back on initial method-not-found and keeps that source", async () => {
    const f = fixture(true);
    f.list.mockRejectedValueOnce(
      Object.assign(new Error("not implemented"), { code: -32601 }),
    );
    await f.refresh(f.bridge, "bridge", { surface, isLive: () => true });
    await f.refresh(f.bridge, "bridge", {
      surface,
      force: true,
      isLive: () => true,
    });
    expect(f.list).toHaveBeenCalledTimes(1);
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(
      f.registry.getState().instancesByBridgeId.get("bridge")?.toolSource,
    ).toBe("webmcp");
  });

  it("keeps no registry slot while empty and discovers late registration", async () => {
    const f = fixture();
    f.request.mockResolvedValueOnce({ tools: [] });
    await f.refresh(f.bridge, "bridge", { surface, isLive: () => true });
    expect(f.registry.getState().instancesByBridgeId.size).toBe(0);
    await f.refresh(f.bridge, "bridge", {
      surface,
      force: true,
      isLive: () => true,
    });
    expect(f.registry.getState().snapshotForChatBody("chat")).toHaveLength(1);
  });
});

it("never falls back on timeout, malformed results or later legacy errors", async () => {
  const f = fixture(true);
  f.list.mockRejectedValueOnce(new Error("timeout"));
  await f.refresh(f.bridge, "bridge", { isLive: () => true });
  f.list.mockRejectedValueOnce(
    Object.assign(new Error("later"), { code: -32601 }),
  );
  await f.refresh(f.bridge, "bridge", { force: true, isLive: () => true });
  expect(f.request).not.toHaveBeenCalled();
  expect(f.onError).toHaveBeenCalledTimes(2);
});

it("preserves empty-string legacy paging cursors", async () => {
  const f = fixture(true);
  f.list
    .mockResolvedValueOnce({ tools: [move], nextCursor: "" })
    .mockResolvedValueOnce({ tools: [] });
  await f.refresh(f.bridge, "bridge", { isLive: () => true });
  expect(f.list.mock.calls.map((call) => call[0])).toEqual([
    {},
    { cursor: "" },
  ]);
});

it("withdraws WebMCP tools when a refresh cannot validate the live registry", async () => {
  const f = fixture();
  await f.refresh(f.bridge, "bridge", { isLive: () => true });
  f.request.mockResolvedValueOnce({ tools: "invalid" });
  await f.refresh(f.bridge, "bridge", { force: true, isLive: () => true });
  expect(f.registry.getState().instancesByBridgeId.size).toBe(0);
  expect(f.onError).toHaveBeenCalledOnce();
});

it("coalesces change events during discovery and ignores unmounted results", async () => {
  const f = fixture();
  let finish: (value: { tools: (typeof move)[] }) => void = () => {
    throw new Error("not started");
  };
  f.request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  let live = true;
  const first = f.refresh(f.bridge, "bridge", { isLive: () => live });
  const second = f.refresh(f.bridge, "bridge", {
    force: true,
    isLive: () => live,
  });
  finish({ tools: [] });
  await Promise.all([first, second]);
  expect(f.request).toHaveBeenCalledTimes(2);
  expect(f.registry.getState().snapshotForChatBody("chat")).toHaveLength(1);
  f.request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const stale = f.refresh(f.bridge, "other", {
    force: true,
    isLive: () => live,
  });
  live = false;
  finish({ tools: [move] });
  await stale;
  expect(f.registry.getState().instancesByBridgeId.has("other")).toBe(false);
});

it("keeps identical tool names on separate renders and retires only the closed render", async () => {
  const registry = createAppToolsRegistry();
  let render = "A";
  const refresh = createAppToolDiscovery({
    registry, onError: error => { throw error; },
    context: () => ({ chatSessionId: "chat", parentToolCallId: render, serverId: "server" }),
  });
  const first = fixture();
  const second = fixture();
  await refresh(first.bridge, "A", { isLive: () => true });
  render = "B";
  await refresh(second.bridge, "B", { isLive: () => true });
  const entries = registry.getState().snapshotForChatBody("chat");
  expect(entries).toHaveLength(2);
  expect(new Set(entries.map(entry => entry.alias)).size).toBe(2);
  const old = entries.find(entry => entry.parentToolCallId === "A")!;
  registry.getState().unregisterInstance("A");
  expect(registry.getState().resolve(old.alias, "chat")).toBeNull();
  expect(registry.getState().snapshotForChatBody("chat")).toHaveLength(1);
  expect(registry.getState().snapshotForChatBody("other-chat")).toHaveLength(0);
});

it("keeps a discovered retained App bound to the current conversation without rediscovery", async () => {
  let currentChat = "first";
  const f = fixture(false, () => currentChat);
  await f.refresh(f.bridge, "bridge", { isLive: () => true });
  const first = f.registry.getState().snapshotForChatBody("first");
  expect(first).toHaveLength(1);
  currentChat = "second";
  expect(f.registry.getState().snapshotForChatBody("first")).toEqual([]);
  expect(f.registry.getState().snapshotForChatBody("second")).toEqual(first);
  expect(f.request).toHaveBeenCalledTimes(1);
  expect(f.registry.getState().instancesByBridgeId.get("bridge")?.chatSessionId).toBe("chat");
});

describe("per-client app tools policy", () => {
  const live = { isLive: () => true };

  it("lists nothing from a WebMCP view when WebMCP app tools are off", async () => {
    const f = fixture(false, undefined, { mcpApps: true, webmcp: false });
    await f.refresh(f.bridge, "bridge", live);
    await f.refresh(f.bridge, "bridge", { ...live, force: true });
    expect(f.request).not.toHaveBeenCalled();
    expect(f.registry.getState().instancesByBridgeId.size).toBe(0);
  });

  it("does not fall back to WebMCP when WebMCP app tools are off", async () => {
    const f = fixture(true, undefined, { mcpApps: true, webmcp: false });
    f.list.mockRejectedValueOnce(
      Object.assign(new Error("not implemented"), { code: -32601 }),
    );
    await f.refresh(f.bridge, "bridge", live);
    expect(f.request).not.toHaveBeenCalled();
    expect(f.registry.getState().instancesByBridgeId.size).toBe(0);
    expect(f.onError).toHaveBeenCalledTimes(1);
  });

  it("skips tools/list but keeps WebMCP tools when MCP Apps app tools are off", async () => {
    const f = fixture(true, undefined, { mcpApps: false, webmcp: true });
    await f.refresh(f.bridge, "bridge", live);
    expect(f.list).not.toHaveBeenCalled();
    expect(
      f.registry.getState().instancesByBridgeId.get("bridge")?.toolSource,
    ).toBe("webmcp");
  });

  it("lists nothing when both ways are off", async () => {
    const f = fixture(true, undefined, { mcpApps: false, webmcp: false });
    await f.refresh(f.bridge, "bridge", live);
    expect(f.list).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.registry.getState().instancesByBridgeId.size).toBe(0);
  });
});
