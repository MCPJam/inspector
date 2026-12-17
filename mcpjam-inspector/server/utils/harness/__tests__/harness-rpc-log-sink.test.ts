import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../logger";
import {
  enqueueHarnessRpcLog,
  flushHarnessRpcLogs,
  getInspectorInstanceId,
  isRpcLogSinkConfigured,
  readCrossInstanceRpcLogs,
  __resetHarnessRpcLogSinkForTest,
} from "../harness-rpc-log-sink";

const CONVEX = "https://convex.example.com";

function configure() {
  vi.stubEnv("CONVEX_HTTP_URL", CONVEX);
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "svc-token");
}

function lastFetchBody(fetchMock: ReturnType<typeof vi.fn>): any {
  const call = fetchMock.mock.calls.at(-1)!;
  return JSON.parse((call[1] as RequestInit).body as string);
}

beforeEach(() => {
  __resetHarnessRpcLogSinkForTest();
});

afterEach(() => {
  __resetHarnessRpcLogSinkForTest();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("config gate", () => {
  it("no-ops (no fetch) when Convex/service-token are absent — single-instance path", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(isRpcLogSinkConfigured()).toBe(false);
    enqueueHarnessRpcLog({
      serverId: "srv-a",
      direction: "send",
      loggedAt: "t",
      message: { m: 1 },
    });
    await flushHarnessRpcLogs();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("enqueue + batched flush", () => {
  it("reports a rejected batch without retrying or exposing its payload", async () => {
    configure();
    const warn = vi.spyOn(logger,"warn").mockImplementation(()=>{});
    const fetchMock = vi.fn().mockResolvedValue(new Response(null,{status:500}));
    vi.stubGlobal("fetch",fetchMock);
    enqueueHarnessRpcLog({serverId:"srv-a",direction:"send",loggedAt:"t",message:{private:"do-not-log"}});
    await expect(flushHarnessRpcLogs()).resolves.toBeUndefined();
    await flushHarnessRpcLogs();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledExactlyOnceWith("[harness-rpc-log-sink] write rejected",{status:500,entries:1});
  });
  it("keeps scoped writes on the versioned endpoint even when an old backend refuses it", async () => {
    configure();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    for (const scopeId of ["current-turn", undefined]) {
      enqueueHarnessRpcLog({ serverId: "srv-a", direction: "send", loggedAt: "t", message: { id: 1 }, ...(scopeId ? { scopeId } : {}) });
    }
    await flushHarnessRpcLogs();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      `${CONVEX}/harness/rpc-logs/write`, `${CONVEX}/harness/rpc-logs/scoped-write`,
    ]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).entries[0]).not.toHaveProperty("scopeId");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).entries[0]).toHaveProperty("scopeId", "current-turn");
  });

  it("keeps scoped reads on the versioned endpoint without retrying an unscoped read", async () => {
    configure();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    const servers = [{ serverId: "srv-a", sinceMs: 0, scopeId: "current-turn" }];
    expect(await readCrossInstanceRpcLogs({ servers })).toEqual({ entries: [], cursors: servers });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${CONVEX}/harness/rpc-logs/scoped-read`);
  });

  it("flushes buffered frames to /write tagged with this instance id", async () => {
    configure();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    enqueueHarnessRpcLog({
      serverId: "srv-a",
      projectId: "p1",
      organizationId: "o1",
      direction: "send",
      loggedAt: "t1",
      message: { a: 1 },
    });
    enqueueHarnessRpcLog({
      serverId: "srv-a",
      direction: "receive",
      loggedAt: "t2",
      message: { b: 2 },
    });
    await flushHarnessRpcLogs();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${CONVEX}/harness/rpc-logs/write`);
    expect((init as RequestInit).headers).toMatchObject({
      "x-inspector-service-token": "svc-token",
    });
    const body = lastFetchBody(fetchMock);
    expect(body.entries).toHaveLength(2);
    expect(
      body.entries.every((e: any) => e.instanceId === getInspectorInstanceId())
    ).toBe(true);
    expect(body.entries[0]).toMatchObject({
      serverId: "srv-a",
      projectId: "p1",
    });
  });

  it("replaces an oversized message with a truncation marker (bounded on write)", async () => {
    configure();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    enqueueHarnessRpcLog({
      serverId: "srv-a",
      direction: "send",
      loggedAt: "t",
      message: { big: "x".repeat(20_000) },
    });
    await flushHarnessRpcLogs();

    const body = lastFetchBody(fetchMock);
    expect(body.entries[0].message).toMatchObject({
      _truncated: true,
      // The ceiling, not the exact size: sizing is done by a bounded probe that
      // stops at the cap rather than serializing the frame to measure it.
      limitBytes: 16 * 1024,
    });
    // The KEY survives, and so does the head of its value and the size it
    // really was. A frame that dropped its field names cannot be identified
    // afterwards; one that dropped the size cannot be compared against what the
    // server actually sent.
    expect(body.entries[0].message.big).toEqual({
      _truncated: true,
      bytes: 20_000,
      head: "x".repeat(8 * 1024),
    });
  });

  it("keeps a truncated frame's id, method and ledger entry id, even when they come after a huge params", async () => {
    configure();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    // The MCP TypeScript SDK writes `id` last, after the arguments.
    enqueueHarnessRpcLog({
      serverId: "srv-a",
      direction: "send",
      loggedAt: "t",
      message: {
        _mcpjamLedgerEntryId: "entry-1",
        method: "tools/call",
        params: { name: "draw", arguments: { scene: "x".repeat(40_000) } },
        jsonrpc: "2.0",
        id: 7,
      },
    });
    await flushHarnessRpcLogs();

    expect(lastFetchBody(fetchMock).entries[0].message).toMatchObject({
      _truncated: true,
      _mcpjamLedgerEntryId: "entry-1",
      method: "tools/call",
      jsonrpc: "2.0",
      id: 7,
    });
  });

  // A cycle used to be caught by the `JSON.stringify` that sized the frame. The
  // probe never serializes, so it has to reach the same verdict on its own —
  // otherwise a cyclic frame would reach the flush and throw there.
  it("caps a cyclic message instead of letting it reach the flush", async () => {
    configure();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    const cyclic: Record<string, unknown> = { serverId: "srv-a" };
    cyclic.self = cyclic;

    enqueueHarnessRpcLog({
      serverId: "srv-a",
      direction: "send",
      loggedAt: "t",
      message: cyclic,
    });
    await expect(flushHarnessRpcLogs()).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = lastFetchBody(fetchMock);
    expect(body.entries[0].message).toMatchObject({
      _truncated: true,
      limitBytes: 16 * 1024,
      // The envelope survives the cycle: the identifying scalar is copied and
      // only the self-reference becomes a marker.
      serverId: "srv-a",
      self: { _truncated: true },
    });
  });

  // The probe walks own properties, so a throwing getter reaches the sink's
  // last line of defence. It has to name why the body is missing rather than
  // fail the proxy request that produced it.
  it("marks a message it cannot even walk as unserializable", async () => {
    configure();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    const hostile = {};
    Object.defineProperty(hostile, "boom", {
      enumerable: true,
      get() {
        throw new Error("nope");
      },
    });

    enqueueHarnessRpcLog({
      serverId: "srv-a",
      direction: "send",
      loggedAt: "t",
      message: hostile,
    });
    await expect(flushHarnessRpcLogs()).resolves.toBeUndefined();

    const body = lastFetchBody(fetchMock);
    expect(body.entries[0].message).toEqual({
      _truncated: true,
      reason: "unserializable",
    });
  });

  it("swallows a failing flush — never throws to the caller (observation-only)", async () => {
    configure();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("convex down")));
    enqueueHarnessRpcLog({
      serverId: "srv-a",
      direction: "send",
      loggedAt: "t",
      message: { a: 1 },
    });
    // Must resolve, not reject.
    await expect(flushHarnessRpcLogs()).resolves.toBeUndefined();
  });
});

describe("readCrossInstanceRpcLogs", () => {
  it("excludes this instance and returns the sink's entries", async () => {
    configure();
    const entries = [
      {
        id: "1",
        serverId: "srv-a",
        direction: "send",
        loggedAt: "t",
        message: {},
        createdAt: 5,
      },
    ];
    const cursors = [{ serverId: "srv-a", sinceMs: 5 }];
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ entries, cursors }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const got = await readCrossInstanceRpcLogs({
      servers: [{ serverId: "srv-a", sinceMs: 0 }],
    });
    expect(got).toEqual({ entries, cursors });
    const body = lastFetchBody(fetchMock);
    expect(body.excludeInstanceId).toBe(getInspectorInstanceId());
    expect(body).toMatchObject({
      servers: [{ serverId: "srv-a", sinceMs: 0 }],
    });
  });

  it("keeps the caller's cursors when the sink omits them (never rewinds or skips)", async () => {
    configure();
    const servers = [{ serverId: "srv-a", sinceMs: 42 }];
    // Malformed/absent cursors must not silently reset progress to 0.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })
    );
    expect(await readCrossInstanceRpcLogs({ servers })).toEqual({
      entries: [],
      cursors: servers,
    });
  });

  it("returns unchanged cursors on a non-ok response", async () => {
    configure();
    const servers = [{ serverId: "srv-a", sinceMs: 42 }];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    expect(await readCrossInstanceRpcLogs({ servers })).toEqual({
      entries: [],
      cursors: servers,
    });
  });

  it("returns no entries on a sink error (never blocks the turn)", async () => {
    configure();
    const servers = [{ serverId: "srv-a", sinceMs: 0 }];
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    expect(await readCrossInstanceRpcLogs({ servers })).toEqual({
      entries: [],
      cursors: servers,
    });
  });

  it("no-ops with no servers or when unconfigured", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await readCrossInstanceRpcLogs({ servers: [] })).toEqual({
      entries: [],
      cursors: [],
    });
    configure();
    expect(await readCrossInstanceRpcLogs({ servers: [] })).toEqual({
      entries: [],
      cursors: [],
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
