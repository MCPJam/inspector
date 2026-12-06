import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Sentry from "@sentry/node";
import { context, propagation } from "@opentelemetry/api";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";
import { withToolCallMetadata } from "../src/mcp-client-manager/tool-call-metadata.js";
import { createTraceContextFixtureHandler } from "./support/trace-context-fixture.js";
import { createCapturingFetch, getWireField } from "./support/raw-capture.js";

/**
 * The Inspector server initialises Sentry without `skipOpenTelemetrySetup`,
 * which registers a process-wide OpenTelemetry propagator. An MCP client that
 * injects through that propagator (upstream's unreleased tracing does) would
 * replace the `traceparent` MCPJam sends with the id of a span MCPJam never
 * exports. Today's client does not: this file pins that the `tools/call`
 * `_meta` keys are the same with Sentry live. On the upgrade that brings
 * upstream tracing it fails until `openTelemetry: false` is passed (see the
 * checklist in `tasks-ext-era-gate.ts`).
 */

const SENT = "00-0314779cfdca14a9f7277cd4e3c053b5-f6a66155ff235b33-01";

describe("trace context with Sentry initialised as the Inspector server does", () => {
  let server: http.Server;
  let url: string;
  const realFetch = globalThis.fetch;
  const cap = createCapturingFetch(realFetch);

  beforeAll(async () => {
    // A DSN so the client is live, and a transport that sends nothing.
    Sentry.init({
      dsn: "https://public@sentry.example/1",
      tracesSampleRate: 0,
      transport: () => ({
        send: async () => ({}),
        flush: async () => true,
      }),
    });
    server = http.createServer(
      toNodeHandler(createTraceContextFixtureHandler())
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    globalThis.fetch = cap.fetch as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    await Sentry.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("has a live propagator: a plain inject writes sentry-trace", () => {
    const carrier: Record<string, string> = {};
    propagation.inject(context.active(), carrier);
    expect(carrier["sentry-trace"]).toEqual(expect.any(String));
  });

  it.each(["2025-11-25", "2026-07-28"])(
    "%s: a tools/call carries only today's keys and the value MCPJam attached",
    async (version) => {
      const manager = new MCPClientManager();
      try {
        await manager.connectToServer("srv", {
          url,
          mcpProtocolVersion: version,
          timeout: 10_000,
        });
        const tools = await manager.getToolsForAiSdk(["srv"]);
        const start = cap.exchanges.length;
        await (
          tools.echo_meta as unknown as {
            execute: (input: unknown, options: object) => Promise<unknown>;
          }
        ).execute(
          {},
          withToolCallMetadata(
            { toolCallId: "call_1", messages: [] },
            { traceparent: SENT }
          )
        );
        const meta = cap.exchanges
          .slice(start)
          .map((e) => e.request.json)
          .filter((json) => getWireField(json, "method") === "tools/call")
          .map((json) => getWireField(json, ["params", "_meta"]) as object)[0]!;
        expect(Object.keys(meta).sort()).toEqual(
          version === "2026-07-28"
            ? [
                "io.modelcontextprotocol/clientCapabilities",
                "io.modelcontextprotocol/clientInfo",
                "io.modelcontextprotocol/protocolVersion",
                "traceparent",
              ]
            : ["traceparent"]
        );
        expect((meta as { traceparent?: string }).traceparent).toBe(SENT);
      } finally {
        await manager.disconnectAllServers().catch(() => {});
      }
    }
  );
});
