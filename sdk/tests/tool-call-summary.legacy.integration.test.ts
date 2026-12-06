import http from "node:http";
import type { AddressInfo } from "node:net";
import type { ElicitResult } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";
import { toolCallSpanFields } from "../src/mcp-client-manager/tool-call-summary.js";
import { readJsonRpcBody } from "./support/json-rpc-fixture.js";

/**
 * The 2025 attribution rule against a real connection. A 2025-11-25 server's
 * `ask` sends `elicitation/create` on its `tools/call` stream and answers with
 * the user's action; `hold` stays open until the test releases it; `echo`
 * answers at once. Every call runs with an input collector registered, as in
 * the Playground, so the 2025 call takes the collector path's first leg.
 */

const TOOLS = ["ask", "hold", "echo"].map((name) => ({
  name,
  inputSchema: { type: "object" },
}));

function sse(res: http.ServerResponse, message: unknown) {
  res.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
}

async function serveAskingServer() {
  const questions = new Map<string, () => void>();
  const held: Array<() => void> = [];
  let holdArrived!: () => void;
  const holdReceived = new Promise<void>((resolve) => (holdArrived = resolve));
  let asked = 0;
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(req.method === "DELETE" ? 200 : 405).end();
      return;
    }
    const body = await readJsonRpcBody(req, res);
    if (!body) return;
    const json = (value: unknown) =>
      res
        .writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": "summary-2025",
        })
        .end(
          JSON.stringify({ jsonrpc: "2.0", id: body.id, ...(value as object) })
        );
    if (body.method === "initialize") {
      return json({
        result: {
          protocolVersion: "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "asking-2025", version: "1" },
        },
      });
    }
    // The client's answer to a question: finish the call that asked it.
    if (body.method === undefined && typeof body.id === "string") {
      res.writeHead(202).end();
      const resume = questions.get(body.id);
      if (typeof resume === "function") resume();
      questions.delete(body.id);
      return;
    }
    if (body.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    if (body.method === "tools/list") return json({ result: { tools: TOOLS } });
    const name = (body.params as { name?: string } | undefined)?.name;
    if (name === "echo") {
      return json({ result: { content: [{ type: "text", text: "echo" }] } });
    }
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "mcp-session-id": "summary-2025",
    });
    res.flushHeaders();
    const finish = (text: string) => {
      if (res.writableEnded || res.destroyed) return;
      sse(res, {
        jsonrpc: "2.0",
        id: body.id,
        result: { content: [{ type: "text", text }] },
      });
      res.end();
    };
    if (name === "hold") {
      held.push(() => finish("released"));
      holdArrived();
      return;
    }
    const questionId = `q-${++asked}`;
    questions.set(questionId, () => finish("answered"));
    sse(res, {
      jsonrpc: "2.0",
      id: questionId,
      method: "elicitation/create",
      params: {
        message: "Proceed?",
        requestedSchema: { type: "object", properties: {} },
      },
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    /** Resolves once a `hold` call has reached the server. */
    holdReceived,
    release: () => held.splice(0).forEach((finish) => finish()),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

type Served = Awaited<ReturnType<typeof serveAskingServer>>;

/** A person who answers when the test says so. */
function person() {
  const waiting: Array<() => void> = [];
  let asked!: () => void;
  let next = new Promise<void>((resolve) => (asked = resolve));
  return {
    callback: (_request: unknown, signal?: AbortSignal) =>
      new Promise<ElicitResult>((resolve) => {
        const answer = () => resolve({ action: "accept", content: {} });
        waiting.push(answer);
        signal?.addEventListener("abort", answer, { once: true });
        asked();
      }),
    /** Resolves once the next question reaches the person. */
    asked: async () => {
      await next;
      next = new Promise<void>((resolve) => (asked = resolve));
    },
    answer: () => waiting.splice(0).forEach((answer) => answer()),
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let served: Served | undefined;
let manager: MCPClientManager | undefined;

afterEach(async () => {
  served?.release();
  await manager?.disconnectAllServers().catch(() => {});
  await served?.close();
  served = manager = undefined;
});

async function connect(
  user: ReturnType<typeof person>,
  toolCallCancellation?: { legacy?: boolean }
) {
  served = await serveAskingServer();
  manager = new MCPClientManager();
  manager.setElicitationCallback(user.callback as never);
  manager.setMrtrInputCollector("srv", async () => ({}));
  await manager.connectToServer("srv", {
    url: served.url,
    mcpProtocolVersion: "2025-11-25",
    timeout: 10_000,
    ...(toolCallCancellation ? { toolCallCancellation } : {}),
  });
  return manager.getToolsForAiSdk(["srv"]);
}

/** Starts one call through the AI SDK closure; `done` resolves to its fields. */
function start(
  tools: Awaited<ReturnType<typeof connect>>,
  name: string,
  toolCallId: string,
  abortSignal?: AbortSignal
) {
  const startedAt = Date.now();
  const done = Promise.resolve(
    tools[name]!.execute!(
      {},
      {
        toolCallId,
        messages: [],
        ...(abortSignal ? { abortSignal } : {}),
      }
    )
  )
    .catch((error: unknown) => ({ error }))
    .then((outcome) => ({
      outcome,
      fields: toolCallSpanFields(tools[name], toolCallId, startedAt),
      elapsed: Date.now() - startedAt,
    }));
  return done;
}

describe("tool call summary on a 2025-11-25 connection", () => {
  it("charges the asking call the time its question was open, with a count of 1", async () => {
    const user = person();
    const tools = await connect(user);
    const call = start(tools, "ask", "c-ask");
    await user.asked();
    await sleep(120);
    user.answer();
    const { fields, elapsed } = await call;
    expect(fields.mcpRequestCount).toBe(1);
    expect(fields.userWaitMs).toBeGreaterThanOrEqual(110);
    expect(fields.userWaitMs).toBeLessThanOrEqual(elapsed);
  });

  it("does not charge a parallel call that ends during the question", async () => {
    const user = person();
    const tools = await connect(user);
    const parallel = start(tools, "hold", "c-hold");
    const asking = start(tools, "ask", "c-ask");
    await user.asked();
    served!.release();
    expect((await parallel).fields).toEqual({ mcpRequestCount: 1 });
    await sleep(60);
    user.answer();
    expect((await asking).fields.userWaitMs).toBeGreaterThanOrEqual(50);
  });

  it("charges neither of two calls open throughout the question", async () => {
    const user = person();
    const tools = await connect(user);
    const parallel = start(tools, "hold", "c-hold");
    const asking = start(tools, "ask", "c-ask");
    await user.asked();
    await sleep(40);
    user.answer();
    expect((await asking).fields).toEqual({ mcpRequestCount: 1 });
    served!.release();
    expect((await parallel).fields).toEqual({ mcpRequestCount: 1 });
  });

  it("charges a call stopped with its question open up to the stop", async () => {
    const user = person();
    const tools = await connect(user);
    const stop = new AbortController();
    const asking = start(tools, "ask", "c-ask", stop.signal);
    await user.asked();
    await sleep(100);
    stop.abort();
    const { outcome, fields, elapsed } = await asking;
    expect(outcome).toHaveProperty("error");
    expect(fields.mcpRequestCount).toBe(1);
    expect(fields.userWaitMs).toBeGreaterThanOrEqual(90);
    expect(fields.userWaitMs).toBeLessThanOrEqual(elapsed);
  });

  it("charges the wait so far when the host abandons the call without cancelling it", async () => {
    const user = person();
    const tools = await connect(user, { legacy: false });
    const stop = new AbortController();
    const asking = start(tools, "ask", "c-ask", stop.signal);
    await user.asked();
    await sleep(100);
    stop.abort();
    const { outcome, fields, elapsed } = await asking;
    // Nothing reached the server: its question is still open in the handler.
    expect(outcome).toHaveProperty("error");
    expect(fields.mcpRequestCount).toBe(1);
    expect(fields.userWaitMs).toBeGreaterThanOrEqual(90);
    expect(fields.userWaitMs).toBeLessThanOrEqual(elapsed);
    user.answer();
  });

  it("lets a Tools-tab call make a question ambiguous, and never charges it", async () => {
    const user = person();
    const tools = await connect(user);
    const toolsTab = manager!.executeTool("srv", "hold", {});
    await served!.holdReceived;
    const asking = start(tools, "ask", "c-ask");
    await user.asked();
    await sleep(40);
    user.answer();
    expect((await asking).fields).toEqual({ mcpRequestCount: 1 });
    served!.release();
    await toolsTab;
  });

  it("writes no wait for a call that asked nothing", async () => {
    const user = person();
    const tools = await connect(user);
    expect((await start(tools, "echo", "c-echo")).fields).toEqual({
      mcpRequestCount: 1,
    });
  });
});
