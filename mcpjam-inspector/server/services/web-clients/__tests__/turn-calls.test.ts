/**
 * A turn's own calls: raw from this process, and read back from the shared
 * sink, redacted and maybe cut short, when another replica forwarded them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetHarnessRpcLogSinkForTest } from "../../../utils/harness/harness-rpc-log-sink.js";
import { rpcLogBus } from "../../rpc-log-bus.js";
import { createWebClientRecorder } from "../forwarding-recorder.js";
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
    expect(watch.calls().some((found) => found.inexactArguments)).toBe(false);
  });
});

const sinkFrame = (id: string, direction: "send" | "receive", message: unknown) => ({
  id, serverId: "srv_1", scopeId: "web-client:turn-a", direction, loggedAt: "t", createdAt: 1, message,
});

/** A sink that serves `entries` once, on the turn's first read. */
function serveSink(entries: unknown[]): unknown[] {
  vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example.com");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "svc-token");
  const bodies: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ entries: bodies.length === 1 ? entries : [], cursors: [] });
  }));
  return bodies;
}

describe("watchTurnCalls behind another replica", () => {
  it("drains the sink before the turn ends, and never grades the arguments of a call read there", async () => {
    const frame = sinkFrame;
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
    // Everything arrives on the drain, after the turn asked to stop.
    const bodies = serveSink(entries);
    const watch = watchTurnCalls({ turnId: "turn-a", serverIds: ["srv_1"], pollMs: 60_000, drainMs: 1 });
    await watch.close();

    expect(bodies[0]).toMatchObject({ servers: [{ serverId: "srv_1", scopeId: "web-client:turn-a" }] });
    // The sink redacts every frame, so a call read there is counted but its
    // arguments are never graded, cut or not.
    expect(
      watch.calls().map((found) => [found.ledgerEntryId, found.toolName, found.inexactArguments, found.outcome?.isError]),
    ).toEqual([
      ["e1", "draw", true, false],
      ["e2", "read_me", true, undefined],
    ]);
  });

  it("gives a call the answer the recorder cut to its envelope, as a result or an error", async () => {
    const logged: Array<{ direction: "send" | "receive"; message: unknown }> = [];
    const off = rpcLogBus.subscribe(
      ["srv_1"],
      (event) => {
        if ("message" in event) logged.push({ direction: event.direction, message: event.message });
      },
      { srv_1: "web-client:turn-a" },
    );
    const recorder = createWebClientRecorder();
    const connector = { connectorId: "conn_1", projectId: "proj_1", serverId: "srv_1", auth: "capability" as const };
    const huge = "x".repeat(2 * 1024 * 1024);
    const answers = [
      ["e1", 3, { result: { content: [{ type: "text", text: huge }] } }],
      ["e2", 4, { error: { code: -32000, message: huge } }],
    ] as const;
    for (const [ledgerEntryId, id, answer] of answers) {
      const send = { jsonrpc: "2.0", id, method: "tools/call", params: { name: "draw", arguments: { scene: huge } } };
      recorder.frame({ connector, scopeId: "web-client:turn-a", direction: "send", message: send, ledgerEntryId });
      const receive = { jsonrpc: "2.0", id, ...answer };
      recorder.frame({ connector, scopeId: "web-client:turn-a", direction: "receive", message: receive, ledgerEntryId });
    }
    off();
    serveSink(logged.map(({ direction, message }, index) => sinkFrame(`f${index}`, direction, message)));
    const watch = watchTurnCalls({ turnId: "turn-a", serverIds: ["srv_1"], pollMs: 60_000, drainMs: 1 });
    await watch.close();

    expect(watch.calls()).toEqual([
      expect.objectContaining({
        ledgerEntryId: "e1",
        toolName: "draw",
        arguments: { _truncated: true },
        inexactArguments: true,
        outcome: expect.objectContaining({ isError: false, truncated: true, result: { _truncated: true } }),
      }),
      expect.objectContaining({
        ledgerEntryId: "e2",
        toolName: "draw",
        inexactArguments: true,
        outcome: expect.objectContaining({ isError: true, truncated: true, error: { _truncated: true } }),
      }),
    ]);
  });

  it("keeps a raw call's arguments gradeable when only its answer is read back cut short", async () => {
    serveSink([
      sinkFrame("f1", "receive", {
        _mcpjamLedgerEntryId: "e1", jsonrpc: "2.0", id: 3, result: { _truncated: true }, _truncated: true, limitBytes: 16 * 1024,
      }),
    ]);
    const watch = watchTurnCalls({ turnId: "turn-a", serverIds: ["srv_1"], pollMs: 60_000, drainMs: 1 });
    publishTurnCall("turn-a", call("e1"));
    await watch.close();
    expect(watch.calls()).toEqual([
      expect.objectContaining({ arguments: { message: "hi" }, outcome: expect.objectContaining({ truncated: true }) }),
    ]);
    expect(watch.calls()[0]?.inexactArguments).toBeUndefined();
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
    expect(watch.calls()[0]?.inexactArguments).toBeUndefined();
  });
});
