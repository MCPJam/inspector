import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { HostRunner } from "../src/HostRunner.js";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";
import { describeMcpCall } from "../src/mcp-client-manager/mcp-call-fields.js";
import { mcpSessionHash } from "../src/mcp-client-manager/mcp-call-target.js";
import { mergeConnectionToolsets } from "../src/mcp-client-manager/multi-connection-tools.js";
import {
  createFixtureHandler,
  FIXTURE_SERVER_INFO,
} from "./support/dual-era-fixture.js";
import {
  MCP_CALL_FIXTURE_INFO,
  MCP_CALL_FIXTURE_SESSION,
  serveMcpCallFixture,
  STDIO_MCP_CALL_FIXTURE,
  type McpCallFixture,
} from "./support/mcp-call-fixture.js";
import {
  ORDERS_READ_SCOPE,
  startLazyAuthServer,
  type LazyAuthMode,
} from "./mock-servers/lazy-auth-server.js";
import { scriptedModel } from "./support/scripted-model.js";

/**
 * The installed client against in-process servers. Every call runs with an
 * input collector registered unless a test says otherwise: that is the path
 * the Playground, evals with saved replies and the CLI take.
 */

const fixtures: Array<{ close: () => Promise<void> }> = [];
let manager: MCPClientManager | undefined;

afterEach(async () => {
  await manager?.disconnectAllServers().catch(() => {});
  manager = undefined;
  for (const fixture of fixtures.splice(0)) await fixture.close();
});

async function connected(
  options: {
    collector?: boolean;
    timeout?: number;
    version?: string;
  } = {}
): Promise<{ fixture: McpCallFixture; manager: MCPClientManager }> {
  const fixture = await serveMcpCallFixture();
  fixtures.push(fixture);
  manager = new MCPClientManager();
  if (options.collector !== false)
    manager.setMrtrInputCollector("fx", async () => ({}));
  await manager.connectToServer("fx", {
    url: fixture.url,
    mcpProtocolVersion: options.version ?? "2025-06-18",
    timeout: options.timeout ?? 10_000,
  });
  return { fixture, manager };
}

/** Runs one tool as the AI SDK would and describes the call. */
async function described(
  name: string,
  options: { signal?: AbortSignal; args?: Record<string, unknown> } = {}
) {
  const tools = await manager!.getToolsForAiSdk("fx");
  const tool = tools[name]!;
  const startedAt = Date.now();
  const outcome = await Promise.resolve(
    tool.execute!(options.args ?? {}, {
      toolCallId: `call-${name}`,
      messages: [],
      ...(options.signal ? { abortSignal: options.signal } : {}),
    })
  ).then(
    (result) => ({ result }),
    (error: unknown) => ({ error })
  );
  return describeMcpCall({
    tool,
    toolCallId: `call-${name}`,
    startedAt,
    signal: options.signal,
    ...outcome,
  });
}

describe("identity", () => {
  it.each(["2025-03-26", "2025-06-18", "2025-11-25"])(
    "a session-bearing HTTP connection on %s",
    async (version) => {
      const { fixture } = await connected({ version });
      const { port } = new URL(fixture.url);
      expect(await described("echo")).toEqual({
        mcpProtocolVersion: version,
        mcpTransport: "http",
        serverAddress: "127.0.0.1",
        serverPort: Number(port),
        mcpSessionHash: mcpSessionHash(MCP_CALL_FIXTURE_SESSION),
        mcpServerName: MCP_CALL_FIXTURE_INFO.name,
        mcpServerVersion: MCP_CALL_FIXTURE_INFO.version,
      });
      expect(mcpSessionHash(MCP_CALL_FIXTURE_SESSION)).toMatch(
        /^[0-9a-f]{16}$/
      );
    }
  );

  it("a 2026-07-28 connection has no session hash", async () => {
    const server = http.createServer(toNodeHandler(createFixtureHandler()));
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    fixtures.push({
      close: () => new Promise((resolve) => server.close(() => resolve())),
    });
    const { port } = server.address() as AddressInfo;
    manager = new MCPClientManager();
    manager.setMrtrInputCollector("fx", async () => ({}));
    await manager.connectToServer("fx", {
      url: `http://127.0.0.1:${port}/mcp`,
      mcpProtocolVersion: "2026-07-28",
    });
    expect(await described("echo", { args: { message: "hi" } })).toEqual({
      mcpProtocolVersion: "2026-07-28",
      mcpTransport: "http",
      serverAddress: "127.0.0.1",
      serverPort: port,
      mcpServerName: FIXTURE_SERVER_INFO.name,
      mcpServerVersion: FIXTURE_SERVER_INFO.version,
    });
  });

  it("stdio has no address or hash, and a killed server is a closed connection", async () => {
    manager = new MCPClientManager();
    manager.setMrtrInputCollector("fx", async () => ({}));
    await manager.connectToServer("fx", {
      command: process.execPath,
      args: ["-e", STDIO_MCP_CALL_FIXTURE],
    });
    expect(await described("die")).toEqual({
      mcpProtocolVersion: expect.any(String),
      mcpTransport: "stdio",
      mcpServerName: "stdio-fixture",
      mcpServerVersion: "0.1.0",
      errorType: "connection_closed",
      errorSource: "transport",
    });
  });

  it("keeps the snapshot after the connection drops, and uses the config before any", async () => {
    const { fixture } = await connected();
    await manager!.disconnectServer("fx");
    expect(manager!.describeMcpCallTarget("fx")).toMatchObject({
      mcpProtocolVersion: "2025-06-18",
      mcpSessionHash: mcpSessionHash(MCP_CALL_FIXTURE_SESSION),
    });
    const fresh = new MCPClientManager();
    await fresh
      .connectToServer("closed", {
        url: "http://127.0.0.1:1/mcp",
        timeout: 2_000,
      })
      .catch(() => undefined);
    expect(fresh.describeMcpCallTarget("closed")).toEqual({
      mcpTransport: "http",
      serverAddress: "127.0.0.1",
      serverPort: 1,
    });
    expect(new URL(fixture.url).hostname).toBe("127.0.0.1");
  });

  it("drops the snapshot only when the server is registered at another address", async () => {
    const { fixture } = await connected();
    await manager!.disconnectServer("fx");
    await fixture.close();
    await manager!
      .connectToServer("fx", { url: fixture.url, timeout: 2_000 })
      .catch(() => undefined);
    expect(manager!.describeMcpCallTarget("fx")).toMatchObject({
      mcpSessionHash: mcpSessionHash(MCP_CALL_FIXTURE_SESSION),
    });
    await manager!
      .connectToServer("fx", { url: "http://127.0.0.1:1/mcp", timeout: 2_000 })
      .catch(() => undefined);
    expect(manager!.describeMcpCallTarget("fx")).toEqual({
      mcpTransport: "http",
      serverAddress: "127.0.0.1",
      serverPort: 1,
    });
  });

  it("drops the snapshot when the caller edits the registered config in place", async () => {
    const fixture = await serveMcpCallFixture();
    fixtures.push(fixture);
    manager = new MCPClientManager();
    const config = { url: fixture.url, timeout: 2_000 };
    await manager.connectToServer("fx", config);
    await manager.disconnectServer("fx");
    config.url = "http://127.0.0.1:1/mcp";
    await manager.connectToServer("fx", config).catch(() => undefined);
    expect(manager.describeMcpCallTarget("fx")).toEqual({
      mcpTransport: "http",
      serverAddress: "127.0.0.1",
      serverPort: 1,
    });
  });
});

describe("causes, through the installed client", () => {
  it.each([
    ["is_error", "tool_error", "tool"],
    ["bad_params", "-32602", "server"],
    ["code_404", "404", "server"],
    ["bad_output", "output_schema_error", "client"],
    ["http_400", "-32602", "server"],
    ["stream_end", "connection_closed", "transport"],
  ])("%s", async (tool, errorType, errorSource) => {
    await connected();
    expect(await described(tool)).toMatchObject({ errorType, errorSource });
  });

  it("a result rejected on the plain path, without a collector", async () => {
    await connected({ collector: false });
    expect(await described("bad_output")).toMatchObject({
      errorType: "output_schema_error",
      errorSource: "client",
    });
  });

  it("the client's own timeout, and the caller's abort", async () => {
    await connected({ timeout: 300 });
    expect(await described("slow")).toMatchObject({
      errorType: "timeout",
      errorSource: "client",
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    expect(
      await described("slow", { signal: controller.signal })
    ).toMatchObject({
      errorType: "cancelled",
      errorSource: "client",
    });
  });
});

describe("merged multi-account tools", () => {
  it("routes identity to the chosen connection, and marks MCPJam's refusal", async () => {
    const { fixture } = await connected();
    const second = await serveMcpCallFixture();
    fixtures.push(second);
    manager!.setMrtrInputCollector("fy", async () => ({}));
    await manager!.connectToServer("fy", {
      url: second.url,
      mcpProtocolVersion: "2025-06-18",
      timeout: 10_000,
    });
    const secondPort = Number(new URL(second.url).port);
    expect(secondPort).not.toBe(Number(new URL(fixture.url).port));
    const perKey = {
      fx: await manager!.getToolsForAiSdk("fx"),
      fy: await manager!.getToolsForAiSdk("fy"),
    };
    const connections = [
      { serverId: "srv", connectionId: "a", key: "fx", label: "A" },
      { serverId: "srv", connectionId: "b", key: "fy", label: "B" },
    ];
    const merged = mergeConnectionToolsets(
      perKey,
      { srv: connections },
      {
        snapshot: new Map([
          ["a", "fx"],
          ["b", "fy"],
        ]),
      }
    );
    const echo = merged.echo!;
    const startedAt = Date.now();
    const options = { toolCallId: "m1", messages: [] };
    // "b" is not the base account, so only real routing reports its port.
    const result = await echo.execute!({ link_id: "b" }, options);
    expect(
      describeMcpCall({ tool: echo, toolCallId: "m1", startedAt, result })
    ).toMatchObject({ serverPort: secondPort, mcpTransport: "http" });
    const refused = await echo.execute!(
      { link_id: "gone" },
      { ...options, toolCallId: "m2" }
    );
    expect(
      describeMcpCall({
        tool: echo,
        toolCallId: "m2",
        startedAt,
        result: refused,
      })
    ).toEqual({ errorType: "_OTHER", errorSource: "client" });
  });
});

describe("sign-in challenges, on the lazy-auth server", () => {
  async function lazy(mode: LazyAuthMode, scopes?: string[]) {
    const server = await startLazyAuthServer({ mode });
    fixtures.push(server);
    manager = new MCPClientManager();
    manager.setMrtrInputCollector("fx", async () => ({}));
    await manager.connectToServer("fx", {
      url: server.url,
      mcpProtocolVersion: "2025-11-25",
      ...(scopes ? { accessToken: server.mintAccessToken(scopes) } : {}),
    });
  }

  it("a 401 with no token", async () => {
    await lazy("http401");
    expect(await described("get_my_orders")).toMatchObject({
      errorType: "401",
      errorSource: "transport",
      authChallenge: { kind: "http_401", status: 401 },
    });
  });

  it("a 403 insufficient_scope for a write with a read-only token", async () => {
    await lazy("http401", [ORDERS_READ_SCOPE]);
    expect(
      await described("cancel_order", { args: { order_id: "ord_1001" } })
    ).toMatchObject({
      errorType: "403",
      errorSource: "transport",
      authChallenge: { kind: "http_403_insufficient_scope", status: 403 },
    });
  });

  it("a _meta challenge on an isError result", async () => {
    await lazy("meta");
    expect(await described("get_my_orders")).toMatchObject({
      errorType: "tool_error",
      errorSource: "tool",
      authChallenge: { kind: "tool_result_meta" },
    });
  });
});

describe("HostRunner tool spans", () => {
  it.each(["getTools", "getToolsForAiSdk"] as const)(
    "carry identity and cause from %s",
    async (source) => {
      const { fixture } = await connected();
      const tools =
        source === "getTools"
          ? await manager!.getTools(["fx"])
          : await manager!.getToolsForAiSdk("fx");
      const model = scriptedModel("scripted", (context) =>
        context.afterToolResult
          ? { text: "done" }
          : { toolCalls: [{ toolName: "echo" }, { toolName: "bad_params" }] }
      );
      const runner = new HostRunner({
        tools,
        model: "openai/gpt-4o",
        apiKey: "test-key",
        createLanguageModel: () => model,
      });
      const spans = (await runner.run("go")).getSpans();
      const span = (name: string) =>
        spans.find((s) => s.category === "tool" && s.name === name);
      const identity = {
        mcpTransport: "http",
        serverPort: Number(new URL(fixture.url).port),
        mcpSessionHash: mcpSessionHash(MCP_CALL_FIXTURE_SESSION),
      };
      expect(span("echo")).toMatchObject({ status: "ok", ...identity });
      expect(span("echo")?.errorType).toBeUndefined();
      // Only the AI SDK closure meters a call: `getTools` tools get no id.
      expect(span("echo")?.mcpRequestCount).toBe(
        source === "getToolsForAiSdk" ? 1 : undefined
      );
      expect(span("bad_params")).toMatchObject({
        status: "error",
        errorType: "-32602",
        errorSource: "server",
        ...identity,
      });
    }
  );
});
