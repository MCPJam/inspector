import { refreshForwardingBridge } from "../bridge-refresh.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { createHostedClaudeCodeHarness } from "../../claude-code-typed-errors.js";
import type { HarnessV1NetworkSandboxSession } from "@ai-sdk/harness";
import { sealHarnessProxyToken } from "../../harness-proxy-policy-seal.js";
import { logger } from "../../../logger.js";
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
  reason: unknown = reply === "refuse" ? "configuration-rejected" : "none",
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
          reason,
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

describe("Claude forwarding refresh", () => {
  it("waits for the matching acknowledgement and sends no start or resume", async () => {
    const event = vi.spyOn(logger, "systemEvent");
    const target = await bridge("ok", 30);
    await refreshForwardingBridge(target);
    expect(target.messages).toEqual([
      { type: "mcpjam-refresh-mcp", id: expect.any(String), servers },
    ]);
    expect(event).toHaveBeenCalledWith(
      "harness.auth.diagnostic",
      expect.any(Object),
      expect.objectContaining({
        diagnosticEvent: "refresh",
        requestStage: "forwarding-refresh",
        denialReason: "none",
        refreshOutcome: "acknowledged",
      }),
      undefined,
    );
    event.mockRestore();
  });
  it.each([
    {
      reply: "ok" as const,
      reason: "unsupported-runtime-reason",
      outcome: "acknowledged",
      denialReason: "none",
      rawMarker: "unsupported-runtime-reason",
    },
    {
      reply: "ok" as const,
      reason: 42,
      outcome: "acknowledged",
      denialReason: "none",
      rawMarker: "42",
    },
    {
      reply: "refuse" as const,
      reason: "unsupported-runtime-reason",
      outcome: "refused",
      denialReason: "refresh-refused",
      rawMarker: "unsupported-runtime-reason",
    },
    {
      reply: "refuse" as const,
      reason: { privateReason: "untrusted-runtime-reason" },
      outcome: "refused",
      denialReason: "refresh-refused",
      rawMarker: "untrusted-runtime-reason",
    },
  ])(
    "preserves $reply acknowledgement behavior with an unrecognized reason",
    async ({ reply, reason, outcome, denialReason, rawMarker }) => {
      const event = vi.spyOn(logger, "systemEvent");
      const target = await bridge(reply, 0, reason);
      if (reply === "ok") await refreshForwardingBridge(target);
      else
        await expect(refreshForwardingBridge(target)).rejects.toThrow(
          "refused",
        );
      expect(event).toHaveBeenCalledWith(
        "harness.auth.diagnostic",
        expect.any(Object),
        expect.objectContaining({
          diagnosticEvent: "refresh",
          denialReason,
          refreshOutcome: outcome,
        }),
        undefined,
      );
      const emittedPayloads = event.mock.calls
        .filter(([eventName]) => eventName === "harness.auth.diagnostic")
        .map(([, , payload]) => JSON.stringify(payload));
      expect(emittedPayloads).toHaveLength(1);
      expect(emittedPayloads[0]).not.toContain(rawMarker);
      expect(emittedPayloads[0]).not.toContain('"reason"');
      event.mockRestore();
    },
  );
  it.each(["refuse", "close", "wrong-id", "silent"] as const)(
    "refuses continuation on %s",
    async (reply) => {
      const event = vi.spyOn(logger, "systemEvent");
      const target = await bridge(reply);
      await expect(refreshForwardingBridge(target)).rejects.toThrow();
      expect(target.messages).toHaveLength(1);
      expect(event).toHaveBeenCalledWith(
        "harness.auth.diagnostic",
        expect.any(Object),
        expect.objectContaining({
          diagnosticEvent: "refresh",
          requestStage: "forwarding-refresh",
          refreshOutcome:
            reply === "refuse"
              ? "refused"
              : reply === "close"
                ? "closed"
                : "timeout",
          ...(reply === "refuse"
            ? { denialReason: "refresh-configuration-rejected" }
            : {}),
        }),
        undefined,
      );
      event.mockRestore();
    },
  );
  it("cancels without allowing a late acknowledgement", async () => {
    const event = vi.spyOn(logger, "systemEvent");
    const target = await bridge("silent");
    const abort = new AbortController();
    const promise = refreshForwardingBridge({
      ...target,
      signal: abort.signal,
    });
    abort.abort();
    await expect(promise).rejects.toThrow("cancelled");
    expect(event).toHaveBeenCalledWith(
      "harness.auth.diagnostic",
      expect.any(Object),
      expect.objectContaining({ diagnosticEvent: "refresh", refreshOutcome: "cancelled" }),
      undefined,
    );
    event.mockRestore();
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
      'sendControl(ws, { type: "mcpjam-mcp-refreshed", id: msg.id, ok, reason });',
    );
    expect(patched).toContain(
      'if (error?.name === "McpjamRefreshConfigurationError") reason = "configuration-rejected";',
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
  it("classifies a rejected continuation before opening the refresh bridge", async () => {
    const event = vi.spyOn(logger, "systemEvent");
    const harness = createHostedClaudeCodeHarness();
    const wrapped = withClaudeForwardingResume(harness, servers, "current-policy");
    await expect(
      wrapped.doStart({
        sessionId: "session",
        sessionWorkDir: "/work",
        sandboxSession: {} as never,
        continueFrom: {
          data: {
            bridge: { port: 1234, token: "bridge-token" },
            mcpjamForwardingPolicy: "stale-policy",
          },
        },
      } as never),
    ).rejects.toThrow("tool policy has changed");
    expect(event).toHaveBeenCalledWith(
      "harness.auth.diagnostic",
      expect.any(Object),
      expect.objectContaining({
        diagnosticEvent: "refresh",
        requestStage: "forwarding-refresh",
        denialReason: "refresh-policy-mismatch",
        refreshOutcome: "refused",
      }),
      undefined,
    );
    event.mockRestore();
  });
  it("refuses an unrecognized pinned bridge shape", () => {
    expect(() => patchClaudeForwardingResume("changed vendor code")).toThrow(
      "does not support",
    );
  });
});
