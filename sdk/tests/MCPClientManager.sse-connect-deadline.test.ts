import http from "http";
import type { AddressInfo } from "net";
import { expect, it } from "vitest";
import { checkProperty } from "../../testing/src/property";
import { MCPClientManager } from "../src/mcp-client-manager";

/** A server that stops answering at one stage of the SSE handshake. */
async function startSilentServer(stage: "headers" | "endpoint" | "initialize") {
  const server = http.createServer((req, res) => {
    if (req.method === "POST") {
      if (req.url === "/message") res.writeHead(202).end();
      return;
    }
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
              (error: Error) => error.message,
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
    { runs: 16, seed: 1, shrinkBudget: 3 },
  );
  expect(Object.keys(saw).sort()).toEqual(["endpoint", "headers", "initialize"]);
}, 90_000);
