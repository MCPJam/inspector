import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  BAGGAGE_META_KEY,
  TRACEPARENT_META_KEY,
  TRACESTATE_META_KEY,
} from "@modelcontextprotocol/client";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";
import { withToolCallMetadata } from "../src/mcp-client-manager/tool-call-metadata.js";
import { createLoggingFixtureHandler } from "./support/logging-fixture.js";
import {
  createTraceContextFixtureHandler,
  type TraceContextFixtureCall,
} from "./support/trace-context-fixture.js";
import {
  createCapturingFetch,
  getWireField,
  hasWireField,
  type RawExchange,
} from "./support/raw-capture.js";

/**
 * Wire-level proof for OpenTelemetry trace-context propagation over `_meta`.
 *
 * The three reserved keys are a 2026-07-28 convention, so the guarantee this
 * file exists to hold is two-sided:
 *
 *   - MODERN (2026-07-28): a provider-supplied context rides `_meta` on every
 *     routed request, under the bare `traceparent` / `tracestate` / `baggage`
 *     names (NOT under the `io.modelcontextprotocol/` prefix).
 *   - LEGACY (every 2025 version): the keys NEVER appear, even with the same
 *     provider wired — the legacy wire is byte-identical to no provider at
 *     all.
 *
 * As in `logging-dual-era.integration.test.ts`, the manager's transport dials
 * the global `fetch`, so we tee it to read raw frames BEFORE the client
 * normalizes away the `_meta` envelope.
 */

const TRACEPARENT = "00-0af7651916cd43dd8448eb211c80319c-00f067aa0ba902b7-01";
const TRACESTATE = "rojo=00f067aa0ba902b7";
const BAGGAGE = "userId=alice";

/** Every 2025-era version the debugger can pin. */
const LEGACY_VERSIONS = ["2025-03-26", "2025-06-18", "2025-11-25"] as const;

interface ServedFixture {
  url: string;
  close: () => Promise<void>;
}

async function serveFixture(): Promise<ServedFixture> {
  const httpServer = http.createServer(
    toNodeHandler(createLoggingFixtureHandler())
  );
  await new Promise<void>((resolve) =>
    httpServer.listen(0, "127.0.0.1", resolve)
  );
  const address = httpServer.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: () =>
      new Promise<void>((resolve) => httpServer.close(() => resolve())),
  };
}

/** Client→server JSON-RPC REQUESTS (have both `method` and `id`) in a window. */
function requestExchanges(exchanges: RawExchange[], from = 0): RawExchange[] {
  return exchanges.slice(from).filter((e) => {
    const json = e.request.json as
      { method?: unknown; id?: unknown } | undefined;
    return (
      json != null && typeof json.method === "string" && json.id !== undefined
    );
  });
}

describe("trace context — wire propagation", () => {
  let served: ServedFixture;
  let manager: MCPClientManager;
  let cap: ReturnType<typeof createCapturingFetch>;
  let realFetch: typeof fetch;

  beforeEach(async () => {
    served = await serveFixture();
    realFetch = globalThis.fetch;
    cap = createCapturingFetch(realFetch);
    globalThis.fetch = cap.fetch as typeof fetch;
  });

  afterEach(async () => {
    globalThis.fetch = realFetch;
    await manager?.disconnectAllServers().catch(() => {});
    await served.close();
  });

  it("MODERN + provider puts all three reserved keys on every request", async () => {
    manager = new MCPClientManager(
      {},
      {
        traceContextProvider: () => ({
          traceparent: TRACEPARENT,
          tracestate: TRACESTATE,
          baggage: BAGGAGE,
        }),
      }
    );
    await manager.connectToServer("srv", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
    });

    const start = cap.exchanges.length;
    await manager.listTools("srv");
    await manager.listPrompts("srv");

    const routed = requestExchanges(cap.exchanges, start);
    expect(routed.length).toBeGreaterThan(0);
    for (const ex of routed) {
      const method = getWireField(ex.request.json, "method");
      expect(
        getWireField(ex.request.json, [
          "params",
          "_meta",
          TRACEPARENT_META_KEY,
        ]),
        `${method} carries traceparent`
      ).toBe(TRACEPARENT);
      expect(
        getWireField(ex.request.json, ["params", "_meta", TRACESTATE_META_KEY])
      ).toBe(TRACESTATE);
      expect(
        getWireField(ex.request.json, ["params", "_meta", BAGGAGE_META_KEY])
      ).toBe(BAGGAGE);
      // The keys are deliberately NOT under the MCP prefix.
      expect(
        hasWireField(ex.request.json, [
          "params",
          "_meta",
          "io.modelcontextprotocol/traceparent",
        ])
      ).toBe(false);
    }
  });

  it("MODERN with no provider emits no trace keys at all", async () => {
    manager = new MCPClientManager();
    await manager.connectToServer("srv", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
    });

    await manager.listTools("srv");

    for (const ex of requestExchanges(cap.exchanges)) {
      for (const key of [
        TRACEPARENT_META_KEY,
        TRACESTATE_META_KEY,
        BAGGAGE_META_KEY,
      ]) {
        expect(
          hasWireField(ex.request.json, ["params", "_meta", key]),
          `${getWireField(ex.request.json, "method")} omits ${key}`
        ).toBe(false);
      }
    }
  });

  it.each(LEGACY_VERSIONS)(
    "LEGACY %s never carries the keys even with a provider wired",
    async (version) => {
      manager = new MCPClientManager(
        {},
        {
          traceContextProvider: () => ({
            traceparent: TRACEPARENT,
            tracestate: TRACESTATE,
            baggage: BAGGAGE,
          }),
        }
      );
      await manager.connectToServer("srv", {
        url: served.url,
        mcpProtocolVersion: version,
        timeout: 10_000,
      });

      await manager.listTools("srv");
      await manager.listPrompts("srv");

      const routed = requestExchanges(cap.exchanges);
      expect(routed.length).toBeGreaterThan(0);
      for (const ex of routed) {
        for (const key of [
          TRACEPARENT_META_KEY,
          TRACESTATE_META_KEY,
          BAGGAGE_META_KEY,
        ]) {
          expect(
            hasWireField(ex.request.json, ["params", "_meta", key]),
            `${version} ${getWireField(ex.request.json, "method")} omits ${key}`
          ).toBe(false);
        }
      }
    }
  );
});

// ───────── per tool call: what MCPJam's own engines send (KES-1071) ─────────

/** Every revision a connection can pin. */
const ALL_VERSIONS = [...LEGACY_VERSIONS, "2026-07-28"] as const;
const SENT = "00-0314779cfdca14a9f7277cd4e3c053b5-f6a66155ff235b33-01";
const OTHER = "00-e666118a144fa616d070a302701bd352-3bc229f77f7b2902-01";

describe("trace context — per tool call", () => {
  let served: ServedFixture;
  let manager: MCPClientManager;
  let cap: ReturnType<typeof createCapturingFetch>;
  let realFetch: typeof fetch;
  let calls: TraceContextFixtureCall[];

  beforeEach(async () => {
    calls = [];
    const httpServer = http.createServer(
      toNodeHandler(
        createTraceContextFixtureHandler({ onCall: (c) => calls.push(c) })
      )
    );
    await new Promise<void>((resolve) =>
      httpServer.listen(0, "127.0.0.1", resolve)
    );
    const { port } = httpServer.address() as AddressInfo;
    served = {
      url: `http://127.0.0.1:${port}/mcp`,
      close: () =>
        new Promise<void>((resolve) => httpServer.close(() => resolve())),
    };
    realFetch = globalThis.fetch;
    cap = createCapturingFetch(realFetch);
    globalThis.fetch = cap.fetch as typeof fetch;
  });

  afterEach(async () => {
    globalThis.fetch = realFetch;
    await manager?.disconnectAllServers().catch(() => {});
    await served.close();
  });

  async function connect(
    version: string,
    options: ConstructorParameters<typeof MCPClientManager>[1] = {}
  ) {
    manager = new MCPClientManager({}, options);
    await manager.connectToServer("srv", {
      url: served.url,
      mcpProtocolVersion: version,
      timeout: 10_000,
    });
  }

  /** Runs one model tool call through the AI SDK tool, as the engines do. */
  async function call(
    tool: string,
    args: Record<string, unknown>,
    traceparent?: string
  ): Promise<unknown> {
    const tools = await manager.getToolsForAiSdk(["srv"]);
    const options = { toolCallId: `call_${tool}`, messages: [] };
    return (
      tools[tool] as unknown as {
        execute: (input: unknown, options: object) => Promise<unknown>;
      }
    ).execute(
      args,
      traceparent ? withToolCallMetadata(options, { traceparent }) : options
    );
  }

  /** The sorted raw `_meta` keys of every `tools/call` since `from`. */
  function toolCallMetas(from = 0): Array<Record<string, unknown>> {
    return requestExchanges(cap.exchanges, from)
      .filter((e) => getWireField(e.request.json, "method") === "tools/call")
      .map(
        (e) =>
          (getWireField(e.request.json, ["params", "_meta"]) ?? {}) as Record<
            string,
            unknown
          >
      );
  }

  const keys = (meta: Record<string, unknown>) => Object.keys(meta).sort();

  // The 2026-07-28 envelope every request carries; 2025 requests carry none.
  const ENVELOPE = [
    "io.modelcontextprotocol/clientCapabilities",
    "io.modelcontextprotocol/clientInfo",
    "io.modelcontextprotocol/protocolVersion",
  ];
  const LOG_LEVEL = "io.modelcontextprotocol/logLevel";

  describe.each(ALL_VERSIONS)("%s", (version) => {
    const modern = version === "2026-07-28";

    it("with a progress handler: today's keys, plus traceparent when attached", async () => {
      await connect(version, { progressHandler: () => {} });
      await call("echo_meta", {});
      await call("echo_meta", {}, SENT);
      const [without, withValue] = toolCallMetas();
      const today = [...(modern ? ENVELOPE : []), "progressToken"].sort();
      expect(keys(without!)).toEqual(today);
      expect(keys(withValue!)).toEqual([...today, "traceparent"].sort());
      expect(withValue!.traceparent).toBe(SENT);
      expect(calls.map((c) => c.meta.traceparent)).toEqual([undefined, SENT]);
    });

    it("with a per-request log level: today's keys, plus traceparent when attached", async () => {
      await connect(version);
      manager.setPerRequestLogLevel("srv", "warning");
      await call("echo_meta", {});
      await call("echo_meta", {}, SENT);
      const [without, withValue] = toolCallMetas();
      const today = modern ? [...ENVELOPE, LOG_LEVEL].sort() : [];
      expect(keys(without!)).toEqual(today);
      expect(keys(withValue!)).toEqual([...today, "traceparent"].sort());
      // No other method carries it, and no companion key is sent.
      for (const exchange of requestExchanges(cap.exchanges)) {
        const meta = getWireField(exchange.request.json, ["params", "_meta"]);
        const method = getWireField(exchange.request.json, "method");
        if (method !== "tools/call") {
          expect(hasWireField(meta, [TRACEPARENT_META_KEY]), method).toBe(
            false
          );
        }
        expect(hasWireField(meta, [TRACESTATE_META_KEY])).toBe(false);
        expect(hasWireField(meta, [BAGGAGE_META_KEY])).toBe(false);
      }
    });

    it("two parallel calls to one server each carry their own value", async () => {
      await connect(version);
      await Promise.all([
        call("echo_meta", { note: "a" }, SENT),
        call("echo_meta", { note: "b" }, OTHER),
      ]);
      const byNote = Object.fromEntries(
        calls.map((c) => [c.args.note, c.meta.traceparent])
      );
      expect(byNote).toEqual({ a: SENT, b: OTHER });
    });
  });

  it("every multi-round-trip leg carries the value, with an input collector registered", async () => {
    manager = new MCPClientManager();
    manager.setMrtrInputCollector("srv", async ({ inputRequests }) =>
      Object.fromEntries(
        Object.keys(inputRequests).map((key) => [
          key,
          { action: "accept", content: { answer: "yes" } },
        ])
      )
    );
    await manager.connectToServer("srv", {
      url: served.url,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
    });
    const result = (await call("confirm_meta", { topic: "t1" }, SENT)) as {
      content: Array<{ text: string }>;
    };
    const legs = toolCallMetas();
    expect(legs.length).toBe(2);
    for (const meta of legs) expect(meta.traceparent).toBe(SENT);
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      answer: "yes",
      legs: [SENT, SENT],
    });
  });

  it("the plain path, with no collector, carries it too", async () => {
    await connect("2026-07-28");
    await call("echo_meta", {}, SENT);
    expect(toolCallMetas().map((meta) => meta.traceparent)).toEqual([SENT]);
  });
});
