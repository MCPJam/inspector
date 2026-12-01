import { MCPClientManager } from "@mcpjam/sdk";
import { refreshForwardingBridge } from "../bridge-refresh.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { createHostedClaudeCodeHarness } from "../../claude-code-typed-errors.js";
import type { HarnessV1NetworkSandboxSession } from "@ai-sdk/harness";
import { sealHarnessProxyToken } from "../../harness-proxy-policy-seal.js";
import { buildHarnessProxyMcpJson } from "../../mcp-config.js";
import { sessionProxyInputs } from "../../session-mcp-config.js";
import {
  patchClaudeForwardingResume,
  withClaudeForwardingResume,
} from "../claude-resume.js";

const servers = {
  server: {
    type: "http" as const,
    url: "https://forward.example/mcp",
    headers: {
      Connection: "close",
      "X-MCPJam-Forwarding-Context": "new-context",
    },
  },
};
const sockets = new Set<WebSocketServer>();
afterEach(async () => {
  for (const server of sockets) {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  sockets.clear();
});

async function bridge(
  reply: "ok" | "refuse" | "wrong-id" | "close" | "silent",
  helloDelay = 0,
) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  sockets.add(server);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  const messages: Record<string, unknown>[] = [];
  server.on("connection", (socket, request) => {
    expect(
      new URL(request.url!, "http://localhost").searchParams.get(
        "agent_bridge_token",
      ),
    ).toBe("capability");
    let ready = false;
    setTimeout(() => {
      ready = true;
      if (socket.readyState === socket.OPEN)
        socket.send(JSON.stringify({ type: "bridge-hello" }));
    }, helloDelay);
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      expect(ready).toBe(true);
      messages.push(message);
      if (reply === "close") {
        socket.close();
        return;
      }
      if (reply === "silent") return;
      socket.send(
        JSON.stringify({
          type: "mcpjam-mcp-refreshed",
          id: reply === "wrong-id" ? "other" : message.id,
          ok: reply !== "refuse",
        }),
      );
    });
  });
  return {
    endpoint: { url: `ws://127.0.0.1:${address.port}` },
    token: "capability",
    servers,
    timeoutMs: 200,
    messages,
  };
}

async function configuredSessionServers(
  tools: Awaited<ReturnType<MCPClientManager["listTools"]>>["tools"],
) {
  const originalFetch = globalThis.fetch;
  vi.stubEnv(
    "COMPUTERS_TERMINAL_TOKEN_SECRET",
    "test-session-envelope-secret-with-32-chars",
  );
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.example");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        ok: true,
        bound: true,
        handles: { server: "stable-session-handle" },
      }),
    ),
  );
  try {
    const manager = new MCPClientManager();
    vi.spyOn(manager, "getServerConfig").mockReturnValue({
      url: "https://server.test/mcp",
    });
    vi.spyOn(manager, "listTools").mockResolvedValue({ tools });
    const inputs = await sessionProxyInputs({
      manager,
      serverIds: ["server"],
      strategy: {
        plane: "web-authorized",
        mode: "direct",
        publicBaseUrl: "https://inspector.example",
      },
      authHeader: "Bearer test-session-bearer",
      session: {
        owner: {
          projectId: "project",
          harnessId: "claude-code",
          ownerType: "direct-chat",
          chatSessionId: "chat",
        },
        leaseId: "lease",
        turnId: "turn",
      },
    });
    return buildHarnessProxyMcpJson(inputs).mcpServers;
  } finally {
    vi.stubGlobal("fetch", originalFetch);
    vi.unstubAllEnvs();
  }
}

describe("Claude forwarding refresh", () => {
  it("waits for the matching acknowledgement and sends no start or resume", async () => {
    const target = await bridge("ok", 30);
    await refreshForwardingBridge(target);
    expect(target.messages).toEqual([
      { type: "mcpjam-refresh-mcp", id: expect.any(String), servers },
    ]);
  });
  it.each(["refuse", "close", "wrong-id", "silent"] as const)(
    "refuses continuation on %s",
    async (reply) => {
      const target = await bridge(reply);
      await expect(refreshForwardingBridge(target)).rejects.toThrow();
      expect(target.messages).toHaveLength(1);
    },
  );
  it("cancels without allowing a late acknowledgement", async () => {
    const target = await bridge("silent");
    const abort = new AbortController();
    const promise = refreshForwardingBridge({
      ...target,
      signal: abort.signal,
    });
    abort.abort();
    await expect(promise).rejects.toThrow("cancelled");
  });
  it("refreshes configured-v4 writer output without changing its authority", async () => {
    const first = await configuredSessionServers([
      { name: "read", inputSchema: { type: "object" } },
    ]);
    const second = await configuredSessionServers([
      { name: "read", inputSchema: { type: "object", required: ["repo"] } },
    ]);
    expect(first.server.headers?.["X-MCPJam-Proxy-Token"]).toMatch(
      /^mcpjps4\./,
    );
    expect(second.server.headers).toEqual(first.server.headers);
    expect(second.server.url).not.toBe(first.server.url);

    const bootstrap = await createHostedClaudeCodeHarness().getBootstrap?.();
    const source = bootstrap?.files.find((file) =>
      file.path.endsWith("/bridge.mjs"),
    )?.content;
    if (!source) throw new Error("Missing installed bridge");
    const patched = patchClaudeForwardingResume(source);
    const begin = patched.indexOf(
      "  const refreshNativeMcp = async (servers) => {",
    );
    const end = patched.indexOf("  gracefulAbort = () => {", begin);
    const setMcpServers = vi.fn(async () => ({ errors: {} }));
    const mcpServerStatus = vi.fn(async () => [
      { name: "server", status: "connected" },
    ]);
    const createRefresh = new Function(
      "q",
      "start",
      "mcpServers",
      `let mcpjamRefreshNativeMcp; ${patched.slice(begin, end)} return mcpjamRefreshNativeMcp;`,
    );
    const refresh = createRefresh(
      { setMcpServers, mcpServerStatus },
      { mcpServers: first },
      first,
    );

    await refresh(second);
    expect(setMcpServers).toHaveBeenCalledWith({
      ...first,
      server: { ...first.server, url: second.server.url },
    });
    await expect(refresh({ ...second, other: second.server })).rejects.toThrow(
      "Server set changed",
    );
    const changedDestination = new URL(second.server.url);
    changedDestination.pathname = `${changedDestination.pathname}/other`;
    await expect(
      refresh({
        ...second,
        server: { ...second.server, url: changedDestination.toString() },
      }),
    ).rejects.toThrow("Invalid session configuration");
    const changedOrigin = new URL(second.server.url);
    changedOrigin.hostname = "attacker.example";
    await expect(
      refresh({
        ...second,
        server: { ...second.server, url: changedOrigin.toString() },
      }),
    ).rejects.toThrow("Invalid session configuration");
    const changedQuery = new URL(second.server.url);
    changedQuery.searchParams.set("unexpected", "not-catalog");
    await expect(
      refresh({
        ...second,
        server: { ...second.server, url: changedQuery.toString() },
      }),
    ).rejects.toThrow("Invalid session configuration");
    await expect(
      refresh({
        ...second,
        server: {
          ...second.server,
          headers: { ...second.server.headers, Connection: "keep-alive" },
        },
      }),
    ).rejects.toThrow("Invalid session configuration");
    await expect(
      refresh({
        ...second,
        server: {
          ...second.server,
          headers: {
            ...second.server.headers,
            "X-MCPJam-Unexpected": "not-allowed",
          },
        },
      }),
    ).rejects.toThrow("Invalid session configuration");
    await expect(
      refresh({
        ...second,
        server: {
          ...second.server,
          headers: {
            ...second.server.headers,
            "X-MCPJam-Proxy-Token": `${second.server.headers!["X-MCPJam-Proxy-Token"]}x`,
          },
        },
      }),
    ).rejects.toThrow("Invalid session configuration");
    expect(setMcpServers).toHaveBeenCalledOnce();
  });
  it("patches the installed hosted bridge, preserves host tools, and refuses changed destinations", async () => {
    const bootstrap = await createHostedClaudeCodeHarness().getBootstrap?.();
    const source = bootstrap?.files.find((file) =>
      file.path.endsWith("/bridge.mjs"),
    )?.content;
    if (!source) throw new Error("Missing installed bridge");
    const patched = patchClaudeForwardingResume(source);
    expect(patchClaudeForwardingResume(patched)).toBe(patched);
    expect(patched).toContain(
      'sendControl(ws, { type: "mcpjam-mcp-refreshed", id: msg.id, ok });',
    );
    expect(patched).toContain(
      "if (mcpjamRefreshNativeMcp === refreshNativeMcp) mcpjamRefreshNativeMcp = void 0;",
    );
    const begin = patched.indexOf(
      "  const refreshNativeMcp = async (servers) => {",
    );
    const end = patched.indexOf("  gracefulAbort = () => {", begin);
    const setMcpServers = vi.fn(async () => ({ errors: {} }));
    const prior = {
      ...servers,
      "harness-tools": { type: "sdk", instance: { marker: "keep" } },
    };
    const create = new Function(
      "q",
      "start",
      "mcpServers",
      `let mcpjamRefreshNativeMcp; ${patched.slice(begin, end)} return mcpjamRefreshNativeMcp;`,
    );
    const mcpServerStatus = vi.fn(async (): Promise<Array<{ name: string; status: string }>> =>
      [{ name: "server", status: "connected" }]);
    const refresh = create({ setMcpServers, mcpServerStatus }, { mcpServers: servers }, prior);
    await refresh(servers);
    expect(setMcpServers).toHaveBeenCalledWith(prior);
    await expect(
      refresh({ server: { ...servers.server, url: "https://other.example" } }),
    ).rejects.toThrow();
    await expect(
      refresh({
        server: {
          ...servers.server,
          headers: { ...servers.server.headers, Connection: "keep-alive" },
        },
      }),
    ).rejects.toThrow("Invalid forwarding configuration");
    expect(setMcpServers).toHaveBeenCalledOnce();
    // A newer tool catalog is the one URL change a refresh takes, and the
    // agent reconnects to the URL that names it.
    const recataloged = `${servers.server.url}?mcpjam_tools=v2`;
    await refresh({ server: { ...servers.server, url: recataloged } });
    expect(setMcpServers).toHaveBeenLastCalledWith({
      ...prior,
      server: { ...servers.server, url: recataloged },
    });
    await expect(
      refresh({
        server: {
          ...servers.server,
          url: "https://forward.example/other?mcpjam_tools=v2",
        },
      }),
    ).rejects.toThrow("Invalid forwarding configuration");
    expect(setMcpServers).toHaveBeenCalledTimes(2);
    const relayBase = "https://relay.example/api/web/harness-mcp/server";
    const relayServer = (url: string) => ({
      type: "http",
      url,
      headers: { "X-MCPJam-Proxy-Token": "mcpjps3.test" },
    });
    const initialRelay = { server: relayServer(relayBase + "?k=" + "a".repeat(43)) };
    const rotated = relayBase + "?k=" + "b".repeat(43);
    const refreshRelay = create({ setMcpServers, mcpServerStatus }, { mcpServers: initialRelay }, initialRelay);
    await refreshRelay({ server: relayServer(rotated) });
    expect(setMcpServers).toHaveBeenLastCalledWith({ server: relayServer(rotated) });
    for (const changed of [
      rotated.replace("relay.example", "other.example"),
      rotated.replace("/server?", "/other?"),
      rotated.replace("https:", "http:"),
      rotated + "&k=duplicate",
      rotated + "&extra=true",
      relayBase,
      relayBase + "?k=short",
      relayBase + "?k=relay-grant",
    ]) {
      await expect(refreshRelay({ server: relayServer(changed) })).rejects.toThrow("Invalid proxy configuration");
    }
    vi.stubEnv(
      "COMPUTERS_TERMINAL_TOKEN_SECRET",
      "test-forwarding-seal-key-with-32-characters",
    );
    try {
      const seal = sealHarnessProxyToken({
        token: "x".repeat(6500),
        serverId: "server",
        expiresAtMs: Date.now() + 60_000,
        policy: {
          mode: "default",
          denied: {},
          known: [],
          unknownTool: "allow",
        },
      });
      expect(seal.length).toBeGreaterThan(8192);
      await refresh({
        server: {
          ...servers.server,
          headers: {
            Connection: "close",
            "X-MCPJam-Forwarding-Context": seal,
          },
        },
      });
    } finally {
      vi.unstubAllEnvs();
    }
    for (const status of ["needs-auth", "failed", "disabled"]) {
      mcpServerStatus.mockResolvedValueOnce([{ name: "server", status }]);
      await expect(refresh(servers)).rejects.toThrow("MCP refresh failed");
    }
    vi.useFakeTimers();
    try {
      mcpServerStatus.mockResolvedValueOnce([]).mockResolvedValueOnce([{ name: "server", status: "pending" }]);
      const delayed = refresh(servers);
      await vi.advanceTimersByTimeAsync(250);
      await delayed;
      mcpServerStatus.mockResolvedValue([]);
      const missing = expect(refresh(servers)).rejects.toThrow("MCP refresh timed out");
      await vi.advanceTimersByTimeAsync(30_001);
      await missing;
    } finally {
      vi.useRealTimers();
    }
    setMcpServers.mockResolvedValueOnce({
      errors: { server: "connection failed" },
    });
    await expect(refresh(servers)).rejects.toThrow("MCP refresh failed");
  });
  it.each([false, true])(
    "never respawns a paused query after refresh, restricted=%s",
    async (restricted) => {
      const target = await bridge("ok");
      const unavailable = vi.fn(async () => {
        throw new Error("Unexpected sandbox call");
      });
      const fileSystem = {
        description: "test",
        readFile: unavailable,
        readBinaryFile: unavailable,
        readTextFile: unavailable,
        writeFile: unavailable,
        writeBinaryFile: unavailable,
        writeTextFile: unavailable,
        run: unavailable,
        spawn: unavailable,
      };
      const sandboxSession: HarnessV1NetworkSandboxSession = {
        ...fileSystem,
        id: "box",
        defaultWorkingDirectory: "/work",
        ports: [],
        getPortEndpoint: async () => target.endpoint,
        getPortUrl: async () => target.endpoint.url,
        stop: unavailable,
        destroy: unavailable,
        restricted: () => fileSystem,
      };
      const harness = createHostedClaudeCodeHarness();
      const doStart = vi.fn<typeof harness.doStart>(async (options) => {
        const session =
          restricted && "restricted" in options.sandboxSession
            ? options.sandboxSession.restricted()
            : options.sandboxSession;
        await session.spawn({ command: "node replacement-bridge" });
        throw new Error("A replacement bridge must never run");
      });
      const wrapped = withClaudeForwardingResume(
        { ...harness, doStart },
        servers,
        "current-policy",
      );
      await expect(
        wrapped.doStart({
          sessionId: "session",
          sessionWorkDir: "/work",
          sandboxSession,
          continueFrom: {
            type: "continue-turn",
            harnessId: "claude-code",
            specificationVersion: "harness-v1",
            data: {
              bridge: { port: 4100, token: "capability" },
              mcpjamForwardingPolicy: "old-policy",
            },
          },
        }),
      ).rejects.toThrow("tool policy has changed");
      expect(target.messages).toHaveLength(0);
      expect(doStart).not.toHaveBeenCalled();
      await expect(
        wrapped.doStart({
          sessionId: "session",
          sessionWorkDir: "/work",
          sandboxSession,
          continueFrom: {
            type: "continue-turn",
            harnessId: "claude-code",
            specificationVersion: "harness-v1",
            data: {
              bridge: { port: 4100, token: "capability" },
              mcpjamForwardingPolicy: "current-policy",
            },
          },
        }),
      ).rejects.toThrow("paused harness process is unavailable");
      expect(doStart).toHaveBeenCalledOnce();
      expect(unavailable).not.toHaveBeenCalled();
    },
  );
  it("refuses an unrecognized pinned bridge shape", () => {
    expect(() => patchClaudeForwardingResume("changed vendor code")).toThrow(
      "does not support",
    );
  });
});
