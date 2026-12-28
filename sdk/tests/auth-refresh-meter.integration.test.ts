import http from "node:http";
import type { AddressInfo } from "node:net";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";
import { describeMcpCall } from "../src/mcp-client-manager/mcp-call-fields.js";
import { toolCallSpanFields } from "../src/mcp-client-manager/tool-call-summary.js";
import { toolTaskSeamOptionsFor } from "../src/mcp-client-manager/tool-task-seam.js";
import type {
  HttpServerConfig,
  UnauthorizedRefreshHandler,
} from "../src/mcp-client-manager/types.js";
import {
  ORDERS_READ_SCOPE,
  startLazyAuthServer,
} from "./mock-servers/lazy-auth-server.js";
import {
  EXTENSION_PROTOCOL_VERSION,
  TASK_TOOL_NAME,
  serveExtensionTasksFixture,
  taskTool,
} from "./support/extension-tasks-fixture.js";
import { createMrtrFixtureHandler } from "./support/mrtr-fixture.js";

/**
 * The token refreshes one tool call waited on, read as a tool span reads them,
 * from the installed manager. A collector is registered unless a test says
 * otherwise: the path the Playground, evals with saved replies and the CLI take.
 */

/** How long the test's sign-in takes to hand back a new token. */
const REFRESH_DELAY_MS = 60;

const closers: Array<() => Promise<void>> = [];
let manager: MCPClientManager | undefined;

afterEach(async () => {
  await manager?.disconnectAllServers().catch(() => {});
  manager = undefined;
  for (const close of closers.splice(0)) await close();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A handler that answers with `mint()` after `delayMs`. */
function freshToken(mint: () => string, delayMs = REFRESH_DELAY_MS) {
  return vi.fn<UnauthorizedRefreshHandler>(async () => {
    await sleep(delayMs);
    return { accessToken: mint() };
  });
}

async function lazyAuthServer() {
  const server = await startLazyAuthServer({ mode: "http401" });
  closers.push(() => server.close());
  return server;
}

async function connect(
  config: HttpServerConfig,
  options: { collector?: boolean } = {}
) {
  manager = new MCPClientManager();
  if (options.collector !== false)
    manager.setMrtrInputCollector("fx", async () => ({
      q: { action: "accept", content: { answer: "yes" } },
    }));
  await manager.connectToServer("fx", config);
}

/** Connected to the lazy-auth fixture with a token that has already expired. */
async function connectExpired(
  options: {
    collector?: boolean;
    /** Builds the handler from the fixture's token minter. */
    onUnauthorized?: (mint: () => string) => UnauthorizedRefreshHandler;
  } = {}
) {
  const server = await lazyAuthServer();
  const mint = () => server.mintAccessToken([ORDERS_READ_SCOPE]);
  const onUnauthorized = (options.onUnauthorized ?? freshToken)(mint);
  await connect(
    {
      url: server.url,
      mcpProtocolVersion: "2025-11-25",
      accessToken: server.mintAccessToken([ORDERS_READ_SCOPE], {
        expiresInSeconds: 0,
      }),
      onUnauthorized,
    },
    options
  );
  return { server, onUnauthorized };
}

/** Refuses the first request whose body has `marker` with a 401; notes the next token. */
function refuseOnce(marker: string) {
  const gate: { refused: boolean; retriedWith?: string } = { refused: false };
  const gated: typeof fetch = async (input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.includes(marker)) {
      if (!gate.refused) {
        gate.refused = true;
        return new Response('{"error":"invalid_token"}', { status: 401 });
      }
      gate.retriedWith ??=
        new Headers(init?.headers).get("authorization") ?? undefined;
    }
    return fetch(input, init);
  };
  return { gate, gated };
}

/** Connected through a gate that refuses the first request with `marker`. */
async function connectGated(url: string, version: string, marker: string) {
  const { gate, gated } = refuseOnce(marker);
  const onUnauthorized = freshToken(() => "fresh-token");
  await connect({
    url,
    mcpProtocolVersion: version,
    accessToken: "first-token",
    onUnauthorized,
    baseFetch: gated,
  });
  return { gate, onUnauthorized };
}

async function serveMrtrFixture() {
  const server = http.createServer(toNodeHandler(createMrtrFixtureHandler()));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => new Promise<void>((done) => server.close(() => done())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
}

/** Runs one tool as the AI SDK would and reads its span fields. */
async function call(
  name: string,
  options: {
    toolCallId?: string;
    signal?: AbortSignal;
    args?: Record<string, unknown>;
    tools?: Awaited<ReturnType<MCPClientManager["getToolsForAiSdk"]>>;
  } = {}
) {
  const toolCallId = options.toolCallId ?? `call-${name}`;
  const tools = options.tools ?? (await manager!.getToolsForAiSdk("fx"));
  const tool = tools[name]!;
  const startedAt = Date.now();
  const outcome = await Promise.resolve(
    tool.execute!(options.args ?? {}, {
      toolCallId,
      messages: [],
      ...(options.signal ? { abortSignal: options.signal } : {}),
    })
  ).then(
    (result) => ({ result, error: undefined }),
    (error: unknown) => ({ result: undefined, error })
  );
  const reread = () => toolCallSpanFields(tool, toolCallId, startedAt);
  return {
    ...outcome,
    durationMs: Date.now() - startedAt,
    summary: reread(),
    reread,
    described: describeMcpCall({
      tool,
      toolCallId,
      startedAt,
      signal: options.signal,
      ...outcome,
    }),
  };
}

type Called = Awaited<ReturnType<typeof call>>;

/** Two calls of `get_my_orders` at once, sharing whatever refresh they meet. */
async function inParallel() {
  const tools = await manager!.getToolsForAiSdk("fx");
  return Promise.all(
    ["a", "b"].map((toolCallId) => call("get_my_orders", { toolCallId, tools }))
  );
}

/** One refresh of about the handler's delay, inside the call. */
function expectOneRefresh(
  out: Called,
  failed = false,
  floorMs = REFRESH_DELAY_MS - 5
) {
  expect(out.summary.authRefresh).toEqual({
    count: 1,
    ms: expect.any(Number),
    ...(failed ? { failed: true } : {}),
  });
  expect(out.summary.authRefresh!.ms).toBeGreaterThanOrEqual(floorMs);
  expect(out.summary.authRefresh!.ms).toBeLessThanOrEqual(out.durationMs);
}

function expectOrders(out: Called) {
  expect(out.error).toBeUndefined();
  expect(out.result).not.toHaveProperty("isError", true);
  expect(JSON.stringify(out.result)).toContain("ord_1001");
  expect(out.described).not.toHaveProperty("errorType");
  expect(out.described).not.toHaveProperty("authChallenge");
}

/** KES-1070's fields for a call refused with a 401, unchanged by a refresh. */
const CHALLENGE_401 = { kind: "http_401", status: 401 };

describe("a refresh the call waited on", () => {
  it.each([
    ["the collector path", true],
    ["the plain path, with no collector", false],
  ])(
    "is counted and timed on %s, and the call is no error",
    async (_, collector) => {
      const { onUnauthorized } = await connectExpired({ collector });
      const out = await call("get_my_orders");
      expectOrders(out);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(out.summary.mcpRequestCount).toBe(2);
      expectOneRefresh(out);
    }
  );

  it("counts a 401 on a later leg of a multi-round call", async () => {
    const { gate, onUnauthorized } = await connectGated(
      await serveMrtrFixture(),
      "2026-07-28",
      '"inputResponses"'
    );
    const out = await call("confirm", { args: { topic: "fruit" } });
    expect(out.result).toMatchObject({ content: [{ text: "answer:yes" }] });
    expect(gate).toEqual({ refused: true, retriedWith: "Bearer fresh-token" });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expectOneRefresh(out);
  });

  it("counts a 401 on a status check of the task the call started", async () => {
    const fixture = await serveExtensionTasksFixture({
      tools: {
        [TASK_TOOL_NAME]: taskTool([
          { status: "working", pollIntervalMs: 10 },
          {
            status: "completed",
            result: { content: [{ type: "text", text: "task output" }] },
          },
        ]),
      },
    });
    closers.push(() => fixture.close());
    const { gate, onUnauthorized } = await connectGated(
      fixture.url,
      EXTENSION_PROTOCOL_VERSION,
      '"tasks/get"'
    );
    const tools = await manager!.getToolsForAiSdk("fx", {
      tasks: toolTaskSeamOptionsFor("await", {
        surface: "chat",
        onTaskCreated: () => {},
      })!,
    });
    const out = await call(TASK_TOOL_NAME, { tools });
    expect(out.error).toBeUndefined();
    expect(out.summary.taskStatus).toBe("completed");
    expect(out.summary.mcpRequestCount).toBe(1);
    expect(gate).toEqual({ refused: true, retriedWith: "Bearer fresh-token" });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expectOneRefresh(out);
  });

  it("is recorded on each of two parallel calls that shared one refresh", async () => {
    const { onUnauthorized } = await connectExpired();
    const both = await inParallel();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    for (const out of both) {
      expectOrders(out);
      expectOneRefresh(out, false, 0);
    }
    // Each call times its own wait. The call that joins the refresh after it
    // started waits less than the refresh took, so only the longer wait has
    // to cover the handler's delay.
    const waits = both.map((out) => out.summary.authRefresh!.ms);
    expect(Math.max(...waits)).toBeGreaterThanOrEqual(REFRESH_DELAY_MS - 5);
  });
});

describe("a refresh that gave no token", () => {
  it("is `failed` when the handler rejects, and KES-1070's fields stay", async () => {
    const refused = new Error("The sign-in service refused the refresh.");
    await connectExpired({
      onUnauthorized: () =>
        vi.fn<UnauthorizedRefreshHandler>(async () => {
          await sleep(REFRESH_DELAY_MS);
          throw refused;
        }),
    });
    const out = await call("get_my_orders");
    expect(out.error).toBe(refused);
    expect(out.summary.mcpRequestCount).toBe(1);
    expectOneRefresh(out, true);
    expect(out.described).toMatchObject({ authChallenge: CHALLENGE_401 });
  });

  it("is not recorded when the handler declines, on either parallel call", async () => {
    // A handler declines by rethrowing the error it was given.
    const declining = vi.fn<UnauthorizedRefreshHandler>(async ({ error }) => {
      await sleep(REFRESH_DELAY_MS);
      throw error;
    });
    await connectExpired({ onUnauthorized: () => declining });
    const both = await inParallel();
    expect(declining).toHaveBeenCalledTimes(1);
    for (const out of both) {
      expect(out.error).toBeDefined();
      expect(out.summary).toEqual({ mcpRequestCount: 1 });
      expect(out.described).toMatchObject({
        errorType: "401",
        errorSource: "transport",
        authChallenge: CHALLENGE_401,
      });
    }
  });
});

describe("a refresh still running when the call stopped", () => {
  it.each([
    ["the call is cancelled", false],
    ["the host lets the call run on", true],
  ])(
    "records its count and time so far, without `failed`, when %s",
    async (_, runsOn) => {
      const stop = new AbortController();
      let finishRefresh!: () => void;
      const pendingRefresh = new Promise<void>((resolve) => {
        finishRefresh = resolve;
      });
      const { server, onUnauthorized } = await connectExpired({
        onUnauthorized: (mint) =>
          vi.fn<UnauthorizedRefreshHandler>(async () => {
            // Measure time spent refreshing, independent of how long the 401 took.
            setTimeout(() => stop.abort(), 100);
            await pendingRefresh;
            return { accessToken: mint() };
          }),
      });
      const tools = await manager!.getToolsForAiSdk(
        "fx",
        runsOn ? { toolCallCancellation: { legacy: false, modern: false } } : {}
      );
      const out = await call("get_my_orders", {
        signal: stop.signal,
        tools,
      }).finally(finishRefresh);
      expect(out.error).toBeDefined();
      expect(out.summary.authRefresh).toEqual({
        count: 1,
        ms: expect.any(Number),
      });
      expect(out.summary.authRefresh!.ms).toBeGreaterThanOrEqual(80);
      expect(out.summary.authRefresh!.ms).toBeLessThanOrEqual(out.durationMs);
      // The refresh, and a call left to run on, finish later; the span is unchanged.
      await onUnauthorized.mock.results[0]!.value;
      const answered = () =>
        server.requests.filter(
          (r) => r.toolName === "get_my_orders" && r.status === 200
        );
      if (runsOn) await vi.waitFor(() => expect(answered()).toHaveLength(1));
      expect(out.reread()).toEqual(out.summary);
    }
  );
});

describe("refreshes that are not the call's", () => {
  it("a 401 at connect is not recorded on the call after it", async () => {
    // As in initial-connect-auth-recovery.test.ts: the version probe is refused.
    const server = await lazyAuthServer();
    const onUnauthorized = freshToken(() =>
      server.mintAccessToken([ORDERS_READ_SCOPE])
    );
    await connect({
      url: server.url,
      accessToken: "expired",
      onUnauthorized,
      baseFetch: refuseOnce('"server/discover"').gated,
      disableSseFallback: true,
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    const out = await call("get_my_orders");
    expectOrders(out);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(out.summary).toEqual({ mcpRequestCount: 1 });
  });

  it("a refresh-token server refreshes in its transport, out of view", async () => {
    const server = await lazyAuthServer();
    const onUnauthorized = freshToken(() => "unused");
    await connect({
      url: server.url,
      mcpProtocolVersion: "2025-11-25",
      refreshToken: "not-a-refresh-token-this-server-issued",
      clientId: "test-client",
      onUnauthorized,
    });
    const out = await call("get_my_orders");
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(out.summary).not.toHaveProperty("authRefresh");
  });

  it("a call with no meter (the Tools tab) still refreshes", async () => {
    const { onUnauthorized } = await connectExpired();
    const result = await manager!.executeTool("fx", "get_my_orders", {});
    expect(JSON.stringify(result)).toContain("ord_1001");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
