import http from "http";
import type { AddressInfo } from "net";
import { expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import { MCPClientManager } from "../src/mcp-client-manager";

/** A server that stops answering at one stage of the SSE handshake. */
async function startSilentServer(stage: "headers" | "endpoint" | "initialize") {
  const stalled = deferred();
  const server = http.createServer((req, res) => {
    if (req.method === "POST") {
      if (req.url === "/message") {
        res.writeHead(202).end();
        stalled.resolve();
      }
      return;
    }
    if (stage !== "initialize") stalled.resolve();
    if (stage === "headers") return;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.flushHeaders();
    if (stage === "initialize") {
      res.write("event: endpoint\ndata: /message\n\n");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    stalled: stalled.promise,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

it("gives up on a server that stops answering at any stage of SSE", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const stage = draw.pick(["headers", "endpoint", "initialize"] as const);
      const preferSSE = draw.pick([true, false]);
      const timeout = draw.pick([100, 300]);
      draw.saw(stage);
      const server = await startSilentServer(stage);
      const manager = new MCPClientManager();
      let watchdog: NodeJS.Timeout | undefined;
      try {
        const outcome = await Promise.race([
          manager
            .connectToServer("silent", { url: server.url, preferSSE, timeout })
            .then(
              () => "connected",
              (error: Error) => error.message
            ),
          new Promise<string>((resolve) => {
            watchdog = setTimeout(() => resolve("still waiting"), 5_000);
          }),
        ]);
        expect(outcome).toMatch(/timed out/i);
      } finally {
        clearTimeout(watchdog);
        // The server goes first, so a connect that is still pending ends.
        server.stop();
        await manager.disconnectAllServers();
      }
    },
    { everyCase: true, maxCases: 12 }
  );
  expect(saw).toEqual({ endpoint: 4, headers: 4, initialize: 4 });
}, 90_000);

it("clears the SSE deadline when a caller cancels a stalled connection", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const stage = draw.pick(["headers", "endpoint", "initialize"] as const);
      const timeout = draw.pick([20_037, 30_043]);
      draw.saw(stage);
      const server = await startSilentServer(stage);
      const manager = new MCPClientManager();
      const controller = new AbortController();
      const start = vi.spyOn(globalThis, "setTimeout");
      const clear = vi.spyOn(globalThis, "clearTimeout");
      try {
        const connecting = manager.connectToServer(
          "silent",
          { url: server.url, preferSSE: true, timeout },
          { signal: controller.signal }
        );
        const rejected =
          expect(connecting).rejects.toThrow(/cancelled by caller/);
        await server.stalled;
        controller.abort(new Error("cancelled by caller"));
        await rejected;
        await manager.disconnectAllServers();
        // Track only this connection's timers. The test runner has its own.
        const timers = start.mock.results.filter(
          (_, index) => start.mock.calls[index]?.[1] === timeout
        );
        expect(timers.length).toBeGreaterThan(0);
        for (const timer of timers) {
          expect(
            clear.mock.calls.some(([handle]) => handle === timer.value)
          ).toBe(true);
        }
      } finally {
        controller.abort();
        start.mockRestore();
        clear.mockRestore();
        server.stop();
        await manager.disconnectAllServers();
      }
    },
    { everyCase: true, maxCases: 6 }
  );
  expect(saw).toEqual({ endpoint: 2, headers: 2, initialize: 2 });
}, 30_000);
