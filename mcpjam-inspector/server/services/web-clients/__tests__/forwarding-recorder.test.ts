/**
 * What the recorder hands Logs: each frame tagged with its call's ledger
 * entry id, and an oversized one cut to its envelope rather than to nothing.
 */
import { afterEach, describe, expect, it } from "vitest";
import { rpcLogBus, type DeliveredRpcLogEvent } from "../../rpc-log-bus.js";
import {
  createWebClientRecorder,
  ledgerEntryIdOfFrame,
} from "../forwarding-recorder.js";
import type { WebConnector } from "../connectors.js";

const connector: WebConnector = {
  connectorId: "conn_recorder",
  projectId: "proj_1",
  serverId: "srv_recorder",
  auth: "capability",
};

const unsubscribers: Array<() => void> = [];
afterEach(() => {
  for (const off of unsubscribers.splice(0)) off();
});

function published(): DeliveredRpcLogEvent[] {
  const events: DeliveredRpcLogEvent[] = [];
  unsubscribers.push(
    rpcLogBus.subscribe([connector.serverId], (event) => events.push(event), {
      [connector.serverId]: "web-client:turn-1",
    }),
  );
  return events;
}

const messageOf = (event: DeliveredRpcLogEvent | undefined) =>
  event && "message" in event ? event.message : undefined;

describe("the web client recorder", () => {
  it("tags a call's frames with its ledger entry id, and leaves other frames untagged", () => {
    const events = published();
    const recorder = createWebClientRecorder();
    recorder.frame({
      connector,
      scopeId: "web-client:turn-1",
      direction: "send",
      message: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo" } },
      ledgerEntryId: "entry-1",
    });
    recorder.frame({
      connector,
      scopeId: "web-client:turn-1",
      direction: "send",
      message: { jsonrpc: "2.0", id: 4, method: "tools/list" },
    });
    expect(events.map((event) => ledgerEntryIdOfFrame(messageOf(event)))).toEqual([
      "entry-1",
      undefined,
    ]);
  });

  it("keeps an oversized frame's id, method, tool name and ledger entry id", () => {
    const events = published();
    createWebClientRecorder().frame({
      connector,
      scopeId: "web-client:turn-1",
      direction: "send",
      message: {
        method: "tools/call",
        params: { name: "draw", arguments: { scene: "x".repeat(2 * 1024 * 1024) } },
        jsonrpc: "2.0",
        id: 9,
      },
      ledgerEntryId: "entry-2",
    });
    expect(messageOf(events[0])).toEqual({
      _mcpjamLedgerEntryId: "entry-2",
      _truncated: true,
      limitBytes: 1024 * 1024,
      method: "tools/call",
      params: { _truncated: true, name: "draw" },
      jsonrpc: "2.0",
      id: 9,
    });
  });

  it("writes its own ledger entry id over one a frame carries", () => {
    const events = published();
    createWebClientRecorder().frame({
      connector,
      scopeId: "web-client:turn-1",
      direction: "receive",
      message: { _mcpjamLedgerEntryId: "entry-forged", jsonrpc: "2.0", id: 3, result: {} },
      ledgerEntryId: "entry-1",
    });
    expect(ledgerEntryIdOfFrame(messageOf(events[0]))).toBe("entry-1");
  });

  it("drops a ledger entry id from a frame MCPJam gave none, whole or cut", () => {
    const events = published();
    const recorder = createWebClientRecorder();
    recorder.frame({
      connector,
      scopeId: "web-client:turn-1",
      direction: "receive",
      message: { _mcpjamLedgerEntryId: "entry-forged", jsonrpc: "2.0", id: 4, result: {} },
    });
    recorder.frame({
      connector,
      scopeId: "web-client:turn-1",
      direction: "receive",
      message: {
        _mcpjamLedgerEntryId: "entry-forged",
        jsonrpc: "2.0",
        id: 5,
        result: { text: "x".repeat(2 * 1024 * 1024) },
      },
    });
    expect(messageOf(events[0])).toEqual({ jsonrpc: "2.0", id: 4, result: {} });
    expect(messageOf(events[1])).toEqual({
      _truncated: true,
      limitBytes: 1024 * 1024,
      jsonrpc: "2.0",
      id: 5,
      result: { _truncated: true },
    });
  });
});
