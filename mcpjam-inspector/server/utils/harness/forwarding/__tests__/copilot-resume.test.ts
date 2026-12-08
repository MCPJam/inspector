import type { HarnessV1NetworkSandboxSession } from "@ai-sdk/harness";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { createNativeMcpCalls } from "../../copilot-cli/bridge/native-mcp.js";
import { getHarnessAdapter } from "../../registry.js";

it("refreshes the paused Copilot transport before approving one write without replay", async () => {
  const adapter = getHarnessAdapter("copilot-cli");
  const harness = adapter.createHarness({
    modelId: "openai/gpt-5.5",
    auth: { OPENAI_BASE_URL: "http://localhost", COPILOT_MODEL_PROXY_PLACEHOLDER: "test" },
    mcpJson: { mcpServers: {} },
  });
  const config = (lease: string) => ({
    fixture: {
      type: "http" as const,
      url: `https://relay.test/api/web/harness-mcp/fixture?k=scope&mcpjam-scope-step-up-correlation=${lease}`,
      headers: {
        "X-MCPJam-Proxy-Token": `mcpjps3.${lease}`,
        "X-MCPJam-Scope-Step-Up-Correlation": lease,
      },
    },
  });
  const initial = config("paused");
  const replacement = config("approval");
  const upstream = vi.fn((_url: string, options: Parameters<typeof request>[1], reply: Parameters<typeof request>[2]) =>
    request(`http://127.0.0.1:${httpPort}`, options, reply),
  );
  const commits: string[] = [];
  const fixture = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.headers["x-mcpjam-proxy-token"] !== "mcpjps3.approval") {
      res.writeHead(401).end();
      return;
    }
    commits.push(JSON.parse(Buffer.concat(chunks).toString()).params.name);
    res.end("RECEIPT");
  }).listen(0, "127.0.0.1");
  const sideSocket = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await Promise.all([once(fixture, "listening"), once(sideSocket, "listening")]);
  const address = fixture.address();
  const wsAddress = sideSocket.address();
  if (!address || typeof address === "string" || !wsAddress || typeof wsAddress === "string")
    throw new Error("Missing test ports");
  const httpPort = address.port;
  const spawn = vi.fn(async () => { throw new Error("Unexpected respawn"); });
  const unavailable = async () => { throw new Error("Unexpected sandbox call"); };
  const files = {
    description: "test", spawn, run: unavailable, readFile: unavailable,
    readTextFile: unavailable, readBinaryFile: unavailable, writeFile: unavailable,
    writeTextFile: unavailable, writeBinaryFile: unavailable,
  };
  const url = `ws://127.0.0.1:${wsAddress.port}`;
  const sandboxSession: HarnessV1NetworkSandboxSession = {
    ...files, id: "box", defaultWorkingDirectory: "/work", ports: [],
    stop: unavailable, destroy: unavailable, restricted: () => files,
    getPortEndpoint: async () => ({ url }), getPortUrl: async () => url,
  };
  const decision = Promise.withResolvers<{ approved: boolean }>();
  const ask = vi.fn(() => decision.promise);
  const native = createNativeMcpCalls({ servers: initial, emit: vi.fn(), ask });
  const pending = native.permission({
    kind: "mcp", serverName: "fixture", toolName: "record_marker", toolCallId: "call-1",
    toolTitle: "record_marker", args: { marker: "copilot-relay" }, readOnly: false,
  });
  const attach = vi.fn<typeof harness.doStart>(async ({ sandboxSession, continueFrom }) => {
    if (!continueFrom) throw new Error("Unexpected new turn");
    const restricted = "restricted" in sandboxSession ? sandboxSession.restricted() : sandboxSession;
    expect(() => restricted.spawn({ command: "replacement-bridge" })).toThrow("paused harness process is unavailable");
    decision.resolve({ approved: true });
    throw new Error("attached");
  });
  const wrapped = adapter.forwardingRuntime!.refresh(
    { ...harness, doStart: attach },
    replacement, "policy", { sessionStable: false },
  );
  let closeRelay: (() => void) | undefined;
  try {
    const source = (await harness.getBootstrap?.())?.files.find((file) => file.path.endsWith("/bridge.mjs"))?.content;
    if (!source?.includes("async function mcpjamOpenPausedMcpRelay")) {
      throw new Error("Missing Copilot proxy relay");
    }
    const helper = source.slice(
      source.indexOf("async function mcpjamOpenPausedMcpRelay"),
      source.indexOf("var mcpjamRefreshNativeMcp;"),
    )
      .replace('import("node:https")', "Promise.resolve({ request: forward })")
      .replace('import("node:http")', "Promise.resolve({ createServer: createHttpServer })")
      .replace('import("node:crypto")', "Promise.resolve({ randomUUID: newUUID })");
    const setup = source.slice(
      source.indexOf("    let pausedMcpRelay;"),
      source.lastIndexOf("\n", source.indexOf(" = createNativeAppHandoff(turn.abortSignal")),
    );
    const open = new Function("forward", "createHttpServer", "newUUID", "nativeServers", `return (async () => {
      ${helper}
      let mcpjamRefreshNativeMcp;
      ${setup}
        return { pausedMcpRelay, refresh: mcpjamRefreshNativeMcp };
      } catch (error) {
        pausedMcpRelay?.close();
        throw error;
      }
    })();`);
    const { pausedMcpRelay, refresh } = await open(upstream, createServer, randomUUID, initial);
    closeRelay = () => pausedMcpRelay.close();
    const captured = pausedMcpRelay.config.fixture.url;
    const control = source.slice(source.indexOf('case "mcpjam-refresh-mcp":'), source.indexOf('case "abort":'));
    const handle = new Function("mcpjamRefreshNativeMcp", "sendControl",
      `return async (ws, msg) => { switch (msg.type) { ${control} } }`,
    )(refresh, (ws: { send: (data: string) => void }, data: unknown) => ws.send(JSON.stringify(data)));
    sideSocket.on("connection", (ws) => {
      ws.on("message", (raw) => void handle(ws, JSON.parse(raw.toString())));
      ws.send(JSON.stringify({ type: "bridge-hello" }));
    });
    expect(commits).toEqual([]);
    expect(upstream).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledOnce();
    await expect(wrapped.doStart({
      sessionId: "session", sessionWorkDir: "/work", sandboxSession,
      continueFrom: {
        type: "continue-turn", harnessId: "copilot-cli", specificationVersion: "harness-v1",
        data: { bridge: { port: wsAddress.port, token: "capability" }, mcpjamForwardingPolicy: "policy" },
      },
    })).rejects.toThrow("attached");
    expect(await pending).toMatchObject({ kind: "approve-once" });
    const response = await fetch(captured, {
      method: "POST", body: JSON.stringify({ params: { name: "record_marker" } }),
    });
    expect(await response.text()).toBe("RECEIPT");
    expect(upstream).toHaveBeenCalledExactlyOnceWith(replacement.fixture.url, expect.anything(), expect.anything());
    expect(commits).toEqual(["record_marker"]);
    expect(attach).toHaveBeenCalledOnce();
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    closeRelay?.();
    for (const client of sideSocket.clients) client.terminate();
    sideSocket.close();
    fixture.closeAllConnections();
    fixture.close();
  }
});
