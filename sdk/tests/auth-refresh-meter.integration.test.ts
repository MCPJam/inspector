import { afterEach, describe, expect, it, vi } from "vitest";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";
import { describeMcpCall } from "../src/mcp-client-manager/mcp-call-fields.js";
import { toolCallSpanFields } from "../src/mcp-client-manager/tool-call-summary.js";
import type { UnauthorizedRefreshHandler } from "../src/mcp-client-manager/types.js";
import {
  ORDERS_READ_SCOPE,
  startLazyAuthServer,
  type LazyAuthServer,
} from "./mock-servers/lazy-auth-server.js";

/**
 * The token refreshes one tool call waited on, read the way a tool span reads
 * them: the installed manager against the lazy-auth fixture, which refuses an
 * expired token on protected tools only. Every call runs with an input
 * collector registered unless a test says otherwise: that is the path the
 * Playground, evals with saved replies and the CLI take.
 */

/** How long the test's sign-in takes to hand back a new token. */
const REFRESH_DELAY_MS = 60;

const servers: LazyAuthServer[] = [];
let manager: MCPClientManager | undefined;

afterEach(async () => {
  await manager?.disconnectAllServers().catch(() => {});
  manager = undefined;
  for (const server of servers.splice(0)) await server.close();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A handler that answers with a fresh token after {@link REFRESH_DELAY_MS}. */
function freshToken(server: LazyAuthServer) {
  return vi.fn<UnauthorizedRefreshHandler>(async () => {
    await sleep(REFRESH_DELAY_MS);
    return { accessToken: server.mintAccessToken([ORDERS_READ_SCOPE]) };
  });
}

/** Connected with a token that has already expired. */
async function connectExpired(
  options: {
    collector?: boolean;
    onUnauthorized?: (server: LazyAuthServer) => UnauthorizedRefreshHandler;
  } = {}
) {
  const server = await startLazyAuthServer({ mode: "http401" });
  servers.push(server);
  const onUnauthorized = (options.onUnauthorized ?? freshToken)(server);
  manager = new MCPClientManager();
  if (options.collector !== false)
    manager.setMrtrInputCollector("fx", async () => ({}));
  await manager.connectToServer("fx", {
    url: server.url,
    mcpProtocolVersion: "2025-11-25",
    accessToken: server.mintAccessToken([ORDERS_READ_SCOPE], {
      expiresInSeconds: 0,
    }),
    onUnauthorized,
  });
  return { server, onUnauthorized };
}

/** Runs one tool as the AI SDK would and reads its span fields. */
async function call(
  name: string,
  options: { toolCallId?: string; signal?: AbortSignal } = {}
) {
  const toolCallId = options.toolCallId ?? `call-${name}`;
  const tools = await manager!.getToolsForAiSdk("fx");
  const tool = tools[name]!;
  const startedAt = Date.now();
  const outcome = await Promise.resolve(
    tool.execute!(
      {},
      {
        toolCallId,
        messages: [],
        ...(options.signal ? { abortSignal: options.signal } : {}),
      }
    )
  ).then(
    (result) => ({ result, error: undefined }),
    (error: unknown) => ({ result: undefined, error })
  );
  return {
    ...outcome,
    durationMs: Date.now() - startedAt,
    summary: toolCallSpanFields(tool, toolCallId, startedAt),
    described: describeMcpCall({
      tool,
      toolCallId,
      startedAt,
      signal: options.signal,
      ...outcome,
    }),
  };
}

describe("a refresh the call waited on", () => {
  it("is counted and timed on the collector path, and the call is no error", async () => {
    const { onUnauthorized } = await connectExpired();
    const out = await call("get_my_orders");
    expect(out.error).toBeUndefined();
    expect(out.result).not.toHaveProperty("isError", true);
    expect(JSON.stringify(out.result)).toContain("ord_1001");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(out.summary).toEqual({
      mcpRequestCount: 2,
      authRefresh: { count: 1, ms: expect.any(Number) },
    });
    expect(out.summary.authRefresh!.ms).toBeGreaterThanOrEqual(
      REFRESH_DELAY_MS - 5
    );
    expect(out.summary.authRefresh!.ms).toBeLessThanOrEqual(out.durationMs);
    expect(out.described).not.toHaveProperty("errorType");
    expect(out.described).not.toHaveProperty("authChallenge");
  });
});
