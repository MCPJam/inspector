import { describe, it, expect, afterEach, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { tunnelManager } from "../tunnel-manager.js";
import { isActiveTunnelDomain } from "../tunnel-registry.js";

const SLUG = "tmslug000001";
const HOST = `${SLUG}.tunnels.mcpjam.com`;

// Fake relay edge: every agent gets a hello (which resolves connect()). When
// `closeCodeAfterHello` is set, the edge immediately closes with that code,
// exercising the "permanent close racing registration" path.
function startFakeEdge(opts: { closeCodeAfterHello?: number } = {}) {
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: "/agent" });
  const sockets: import("ws").WebSocket[] = [];
  wss.on("connection", (ws) => {
    sockets.push(ws);
    ws.send(
      JSON.stringify({
        t: "hello",
        proto: 1,
        slug: SLUG,
        limits: { maxReqBody: 10485760, chunk: 65536, maxInflight: 32 },
      })
    );
    if (opts.closeCodeAfterHello) {
      ws.close(opts.closeCodeAfterHello, "test close");
    }
  });
  return new Promise<{
    port: number;
    sockets: import("ws").WebSocket[];
    close: () => Promise<void>;
  }>(
    (resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve({
          port: (server.address() as AddressInfo).port,
          sockets,
          close: () =>
            new Promise<void>((r) => {
              wss.close();
              server.closeAllConnections?.();
              server.close(() => r());
            }),
        });
      });
    }
  );
}

let localServer: http.Server;
let localPort: number;

beforeAll(async () => {
  localServer = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end("ok");
  });
  await new Promise<void>((r) => localServer.listen(0, "127.0.0.1", () => r()));
  localPort = (localServer.address() as AddressInfo).port;
});

afterAll(async () => {
  localServer.closeAllConnections?.();
  await new Promise<void>((r) => localServer.close(() => r()));
});

// Close any live tunnel first: a healthy RelayConnection reconnects on an
// abnormal socket close, so tearing down the edge before the tunnel would
// leave the edge's server.close() waiting on a reconnecting client.
afterEach(async () => {
  await tunnelManager.closeAll();
});

function grantOptions(port: number) {
  return {
    localAddr: `http://localhost:${localPort}`,
    slug: SLUG,
    relayWsUrl: `ws://127.0.0.1:${port}/agent`,
    connectToken: "tm-test-token",
    publicUrl: `https://${HOST}/api/mcp/adapter-http/srv?k=secret123`,
    secretVersion: 1,
  };
}

describe("tunnelManager relay lifecycle", () => {
  it("checks exact server/scope secrets and revokes on rotation and close", async () => {
    const edge = await startFakeEdge();
    try {
      const options = grantOptions(edge.port);
      await tunnelManager.createTunnel("srv", options);
      expect(tunnelManager.verifyTunnelSecret("adapter-http", "srv", "secret123")).toBe(true);
      expect(tunnelManager.verifyTunnelSecret("adapter-http", "SRV", "secret123")).toBe(false);
      expect(tunnelManager.verifyTunnelSecret("harness-web", "srv", "secret123")).toBe(false);
      expect(tunnelManager.verifyTunnelSecret("adapter-http", "srv", "wrong")).toBe(false);
      await tunnelManager.rotateTunnel("srv", { ...options, publicUrl: options.publicUrl.replace("secret123", "rotated") });
      expect(tunnelManager.verifyTunnelSecret("adapter-http", "srv", "secret123")).toBe(false);
      expect(tunnelManager.verifyTunnelSecret("adapter-http", "srv", "rotated")).toBe(true);
      await tunnelManager.closeTunnel("srv");
      expect(tunnelManager.verifyTunnelSecret("adapter-http", "srv", "rotated")).toBe(false);
    } finally { await tunnelManager.closeAll(); await edge.close(); }
  });

  it("tells the creator when the relay later ends a web-clients tunnel for good", async () => {
    const edge = await startFakeEdge();
    try {
      const ended: number[] = [];
      await tunnelManager.createTunnel(
        "install-1",
        {
          ...grantOptions(edge.port),
          publicUrl: `https://${HOST}?k=secret123`,
          onEnded: (code) => ended.push(code),
        },
        "web-clients",
      );
      expect(tunnelManager.isTunnelConnected("install-1", "web-clients")).toBe(true);
      expect(tunnelManager.isTunnelConnected("install-1", "adapter-http")).toBe(false);
      edge.sockets[0]!.close(4000, "token expired");
      await new Promise((r) => setTimeout(r, 50));
      expect(ended).toEqual([4000]);
      expect(tunnelManager.getServerTunnelUrl("install-1", "web-clients")).toBeNull();
      expect(tunnelManager.isTunnelConnected("install-1", "web-clients")).toBe(false);
    } finally { await tunnelManager.closeAll(); await edge.close(); }
  });

  it("fails closed on a grant without a secret", async () => {
    await expect(tunnelManager.createTunnel("srv", { ...grantOptions(1), publicUrl: `https://${HOST}/api/mcp/adapter-http/srv` })).rejects.toThrow("bearer secret");
  });

  it("registers a live tunnel and exposes its bearer URL", async () => {
    const edge = await startFakeEdge();
    try {
      const opts = grantOptions(edge.port);
      await tunnelManager.createTunnel("srv", opts);
      expect(tunnelManager.getServerTunnelUrl("srv")).toBe(opts.publicUrl);
      expect(isActiveTunnelDomain(HOST)).toBe(true);
      // Stop the tunnel before edge teardown so it doesn't reconnect into a
      // closing server (which would hang server.close()).
      await tunnelManager.closeTunnel("srv");
    } finally {
      await edge.close();
    }
  });

  it("never persists a tunnel whose relay permanently closes during/after the handshake", async () => {
    // 4001 = replaced (permanent). Closing right after hello races the
    // post-connect registration; the invariant is that no live entry and no
    // registered domain survive, whichever branch handles the close.
    const edge = await startFakeEdge({ closeCodeAfterHello: 4001 });
    try {
      const opts = grantOptions(edge.port);
      let threw = false;
      try {
        await tunnelManager.createTunnel("srv", opts);
      } catch {
        threw = true;
      }

      // Allow a close that landed just after registration to propagate.
      await new Promise((r) => setTimeout(r, 50));

      // Either createTunnel threw (guard caught it pre-registration) or it
      // registered and dropEntry removed it — both leave no dead tunnel.
      expect(tunnelManager.getServerTunnelUrl("srv")).toBeNull();
      expect(isActiveTunnelDomain(HOST)).toBe(false);
      // A permanent close must never silently yield a live tunnel.
      expect(threw || tunnelManager.getServerTunnelUrl("srv") === null).toBe(
        true
      );
    } finally {
      await edge.close();
    }
  });
});
