/**
 * A turn's own calls: raw from this process, and read back from the shared
 * sink, cut short, when another replica forwarded them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetHarnessRpcLogSinkForTest } from "../../../utils/harness/harness-rpc-log-sink.js";
import { publishTurnCall, watchTurnCalls } from "../turn-calls.js";

afterEach(() => {
  __resetHarnessRpcLogSinkForTest();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const call = (ledgerEntryId: string, args: unknown = { message: "hi" }) => ({
  type: "call" as const,
  ledgerEntryId,
  serverId: "srv_1",
  toolName: "echo",
  arguments: args,
  at: 1,
});
const outcome = (ledgerEntryId: string) => ({
  type: "outcome" as const,
  ledgerEntryId,
  isError: false,
  result: { content: [{ type: "text", text: "echo: hi" }] },
  at: 2,
});

describe("watchTurnCalls in the turn's process", () => {
  it("keeps each call with its answer, whichever comes first, and only this turn's", async () => {
    const updates: string[] = [];
    const watch = watchTurnCalls({
      turnId: "turn-a",
      serverIds: ["srv_1"],
      onUpdate: (found) => updates.push(`${found.ledgerEntryId}:${found.outcome ? "answered" : "called"}`),
    });
    publishTurnCall("turn-a", call("e1"));
    publishTurnCall("turn-a", outcome("e1"));
    publishTurnCall("turn-a", outcome("e2"));
    publishTurnCall("turn-a", call("e2"));
    publishTurnCall("turn-b", call("e3"));
    await watch.close();
    publishTurnCall("turn-a", call("e4"));

    expect(updates).toEqual(["e1:called", "e1:answered", "e2:answered"]);
    expect(watch.calls().map((found) => [found.ledgerEntryId, found.arguments, found.outcome?.result])).toEqual([
      ["e1", { message: "hi" }, outcome("e1").result],
      ["e2", { message: "hi" }, outcome("e2").result],
    ]);
    expect(watch.calls().some((found) => found.truncated)).toBe(false);
  });
});

describe("watchTurnCalls behind another replica", () => {
  it("drains the sink before the turn ends and marks a call cut short there", async () => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example.com");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "svc-token");
    const frame = (id: string, direction: "send" | "receive", message: unknown) => ({
      id, serverId: "srv_1", scopeId: "web-client:turn-a", direction, loggedAt: "t", createdAt: 1, message,
    });
    const entries = [
      frame("f1", "send", {
        _mcpjamLedgerEntryId: "e1",
        jsonrpc: "2.0", id: 3, method: "tools/call",
        params: { name: "draw", arguments: { scene: { _truncated: true, bytes: 40_000 } } },
      }),
      frame("f2", "receive", { _mcpjamLedgerEntryId: "e1", jsonrpc: "2.0", id: 3, result: { content: [] } }),
      frame("f3", "send", {
        _mcpjamLedgerEntryId: "e2",
        jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "read_me", arguments: {} },
      }),
    ];
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      // Everything arrives on the drain, after the turn asked to stop.
      return Response.json({ entries: bodies.length === 1 ? entries : [], cursors: [] });
    }));
    const watch = watchTurnCalls({ turnId: "turn-a", serverIds: ["srv_1"], pollMs: 60_000, drainMs: 1 });
    await watch.close();

    expect(bodies[0]).toMatchObject({ servers: [{ serverId: "srv_1", scopeId: "web-client:turn-a" }] });
    expect(watch.calls().map((found) => [found.ledgerEntryId, found.toolName, found.truncated, found.outcome?.isError])).toEqual([
      ["e1", "draw", true, false],
      ["e2", "read_me", undefined, undefined],
    ]);
  });

  it("never replaces a raw call with the sink's copy", async () => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example.com");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "svc-token");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      entries: [{
        id: "f1", serverId: "srv_1", direction: "send", loggedAt: "t", createdAt: 1,
        message: { _mcpjamLedgerEntryId: "e1", jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { message: "[REDACTED]" } } },
      }],
      cursors: [],
    })));
    const watch = watchTurnCalls({ turnId: "turn-a", serverIds: ["srv_1"], pollMs: 60_000, drainMs: 1 });
    publishTurnCall("turn-a", call("e1", { message: "Bearer sk_live_raw" }));
    await watch.close();
    expect(watch.calls()[0]?.arguments).toEqual({ message: "Bearer sk_live_raw" });
  });
});
