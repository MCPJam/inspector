import { describe, expect, it, vi } from "vitest";
import type { MCPClientManager } from "@mcpjam/sdk";

// The hosted transport blanks error bodies a server shouldn't show.
vi.mock("../../../config.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  HOSTED_MODE: true,
}));

import { withHostedMcpAnswerBodies } from "../../../utils/hosted-mcp-base-fetch";
import { throwIfEvalToolSnapshotFailed } from "../../evals-runner";
import { attachLocalTunnel, LocalTunnelError } from "../tunnel-fetch";

const URL_BASE = "https://slug.tunnels.example.com/api/mcp/adapter-http/srv_local";

describe("a run that starts while the member's machine is gone", () => {
  it("says the machine's connection dropped, not 'reconnect the server'", async () => {
    // The relay's answer for a tunnel whose machine isn't connected.
    const relay = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "tunnel_offline" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
    );
    const config = attachLocalTunnel(
      { url: URL_BASE } as { url: string; baseFetch?: typeof fetch },
      { key: "derived-key", targetKind: "url", name: "echo" },
      (wrapRaw) => wrapRaw(relay),
    );
    // The MCP transport rethrows the refusal in its own words.
    await config.baseFetch!(URL_BASE).catch(() => undefined);

    const stub: Pick<MCPClientManager, "getConnectionStatus" | "getServerConfig"> = {
      getConnectionStatus: () => "disconnected",
      getServerConfig: () => ({ ...config }),
    };
    const manager = stub as MCPClientManager;

    let thrown: unknown;
    try {
      throwIfEvalToolSnapshotFailed({
        toolSnapshot: {
          version: 1,
          capturedAt: 0,
          servers: [
            { serverId: "srv_local", tools: [], captureError: "Server is not connected" },
          ],
        },
        mcpClientManager: manager,
        environment: {
          servers: ["echo"],
          serverBindings: [{ serverName: "echo", projectServerId: "srv_local" }],
        },
      });
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).message).toContain(
      'Could not start eval because "echo" is not connected: "echo" runs on your machine, and its connection to MCPJam dropped',
    );
  });

  it("reads the relay's refusal before the hosted transport blanks its body", async () => {
    const relay = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "tunnel_offline" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
    );
    const config = attachLocalTunnel(
      { url: URL_BASE } as { url: string; baseFetch?: typeof fetch },
      { key: "derived-key", targetKind: "url", name: "echo" },
      (wrapRaw) => withHostedMcpAnswerBodies(wrapRaw(relay)),
    );
    const refusal = await config.baseFetch!(URL_BASE).catch((error) => error);
    expect(refusal).toBeInstanceOf(LocalTunnelError);
    expect((refusal as LocalTunnelError).failure).toBe("machine_disconnected");
  });
});
