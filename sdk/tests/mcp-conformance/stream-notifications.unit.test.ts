import { describe, expect, it } from "vitest";
import { runModernChecks } from "../../src/mcp-conformance/checks/modern.js";
import {
  STREAM_NOTIFICATIONS_PROGRESS_TOKEN,
  UNRELATED_NOTIFICATION_METHODS,
} from "../../src/mcp-conformance/checks/stream-notifications.js";
import { modernRequestBody } from "../../src/mcp-conformance/raw-http.js";
import { normalizeMCPConformanceConfig } from "../../src/mcp-conformance/validation.js";
import type { MCPConformanceConfig } from "../../src/mcp-conformance/types.js";

const CHECK = "modern-stream-notifications-relate-to-request";
const LOG_LEVEL_KEY = "io.modelcontextprotocol/logLevel";

type Body = {
  id?: number;
  method: string;
  params?: { name?: string; _meta?: Record<string, unknown> };
};

const log = (level = "debug") => ({
  jsonrpc: "2.0",
  method: "notifications/message",
  params: { level, logger: "emit-log", data: `a ${level} log` },
});
const progress = (progressToken: unknown) => ({
  jsonrpc: "2.0",
  method: "notifications/progress",
  params: { progressToken, progress: 1 },
});
const result = (id: unknown) => ({
  jsonrpc: "2.0",
  id,
  result: { resultType: "complete", content: [] },
});

/** One SSE response carrying `messages` in order. */
function sse(...messages: unknown[]): Response {
  return new Response(
    messages
      .map((message) => `event: message\ndata: ${JSON.stringify(message)}\n\n`)
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } }
  );
}

function json(message: unknown, status = 200): Response {
  return new Response(JSON.stringify(message), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * A server whose `tools/list` names one tool and whose `tools/call` answers
 * with `answer`. Every request body is recorded.
 */
function server(answer: (body: Body) => Response | Promise<Response>) {
  const bodies: Body[] = [];
  const fetchFn: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Body;
    bodies.push(body);
    if (body.method === "tools/list") {
      return json({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          resultType: "complete",
          tools: [
            {
              name: "emit-log",
              inputSchema: { type: "object", properties: {} },
            },
          ],
        },
      });
    }
    return await answer(body);
  };
  return { fetchFn, bodies };
}

async function runCheck(
  fetchFn: typeof fetch,
  options: Partial<MCPConformanceConfig> = {}
) {
  const config = normalizeMCPConformanceConfig({
    serverUrl: "https://stream.example.test/mcp",
    protocolVersion: "2026-07-28",
    logProbe: { toolName: "emit-log" },
    fetchFn,
    ...options,
  });
  const results = await runModernChecks(
    { config, serverUrl: config.serverUrl, fetchFn: config.fetchFn },
    new Set([CHECK])
  );
  return results[0];
}

function toolCalls(bodies: Body[]) {
  return bodies.filter((body) => body.method === "tools/call");
}

describe("S494 stream notifications belong to the request", () => {
  it("passes when the stream holds only logs for the request", async () => {
    const { fetchFn, bodies } = server((body) =>
      sse(log("debug"), log("error"), result(body.id))
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("passed");
    expect(check.details).toMatchObject({
      notificationCount: 2,
      notificationMethods: ["notifications/message"],
    });
    const [call] = toolCalls(bodies);
    expect(call.params?.name).toBe("emit-log");
    expect(call.params?._meta?.[LOG_LEVEL_KEY]).toBe("debug");
    expect(call.params?._meta?.progressToken).toBe(
      STREAM_NOTIFICATIONS_PROGRESS_TOKEN
    );
  });

  it("passes on progress that names the request's own token", async () => {
    const { fetchFn } = server((body) =>
      sse(progress(STREAM_NOTIFICATIONS_PROGRESS_TOKEN), result(body.id))
    );
    expect((await runCheck(fetchFn)).status).toBe("passed");
  });

  it("passes on a method the spec does not place elsewhere", async () => {
    const { fetchFn } = server((body) =>
      sse(
        { jsonrpc: "2.0", method: "notifications/vendor/thing" },
        result(body.id)
      )
    );
    expect((await runCheck(fetchFn)).status).toBe("passed");
  });

  it.each(UNRELATED_NOTIFICATION_METHODS)(
    "fails on %s before the response",
    async (method) => {
      const { fetchFn } = server((body) =>
        sse(log(), { jsonrpc: "2.0", method }, result(body.id))
      );
      const check = await runCheck(fetchFn);
      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain(method);
      expect(check.details?.unrelatedNotifications).toEqual([method]);
    }
  );

  it("fails on progress for a token the request did not carry", async () => {
    const { fetchFn } = server((body) =>
      sse(progress("someone-else"), result(body.id))
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain('"someone-else"');
  });

  it("keeps a long token and many tokens short in the report", async () => {
    const long = "x".repeat(10_000);
    const tokens = [long, ...Array.from({ length: 14 }, (_, i) => `t${i}`)];
    const { fetchFn } = server((body) =>
      sse(...tokens.map((token) => progress(token)), result(body.id))
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("carried 15 notification(s)");
    expect(check.error?.message.length).toBeLessThan(1_000);
    expect(check.details?.unrelatedNotifications).toHaveLength(11);
    expect(check.details?.unrelatedNotifications).toContain("and 5 more");
  });

  it("leaves a progress notification with no token to the schema check", async () => {
    const { fetchFn } = server((body) =>
      sse(
        {
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: { progress: 1 },
        },
        result(body.id)
      )
    );
    expect((await runCheck(fetchFn)).status).toBe("passed");
  });

  it("fails even when the call then breaks", async () => {
    const { fetchFn } = server(() =>
      sse({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("failed");
  });

  it("ignores a notification sent after the response", async () => {
    const { fetchFn } = server((body) =>
      sse(log(), result(body.id), {
        jsonrpc: "2.0",
        method: "notifications/tools/list_changed",
      })
    );
    expect((await runCheck(fetchFn)).status).toBe("passed");
  });

  it("is not applicable when no notification comes before the response", async () => {
    for (const answer of [
      (body: Body) => json(result(body.id)),
      (body: Body) => sse(result(body.id)),
    ]) {
      const { fetchFn } = server(answer);
      const check = await runCheck(fetchFn);
      expect(check.status).toBe("skipped");
      expect(check.skipReason).toBe("not-applicable");
    }
  });

  it("could not run when the server answers 401", async () => {
    const fetchFn: typeof fetch = async () =>
      new Response("Unauthorized", { status: 401 });
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
  });

  it.each([
    [
      "a JSON-RPC error",
      (body: Body) =>
        json({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32602, message: "Unknown tool" },
        }),
    ],
    [
      "a tool error",
      (body: Body) =>
        json({
          jsonrpc: "2.0",
          id: body.id,
          result: { resultType: "complete", content: [], isError: true },
        }),
    ],
  ])("could not run on %s", async (_label, answer) => {
    const { fetchFn } = server(answer);
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
  });

  it("could not run when the call throws", async () => {
    const { fetchFn } = server(() => {
      throw new TypeError("connection reset");
    });
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
  });

  it("fails on an unrelated notification even when the stream then breaks", async () => {
    const event = `event: message\ndata: ${JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/tools/list_changed",
    })}\n\n`;
    let sent = false;
    const { fetchFn } = server(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              if (sent) {
                controller.error(new Error("connection reset"));
                return;
              }
              sent = true;
              controller.enqueue(new TextEncoder().encode(event));
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } }
        )
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("failed");
    expect(check.details).toMatchObject({
      unrelatedNotifications: ["notifications/tools/list_changed"],
    });
  });

  it("ignores a notification cut off before its blank line", async () => {
    const cut = `event: message\ndata: ${JSON.stringify(log())}\n\nevent: message\ndata: ${JSON.stringify(
      {
        jsonrpc: "2.0",
        method: "notifications/tools/list_changed",
      }
    )}`;
    const { fetchFn } = server(
      () =>
        new Response(cut, {
          headers: { "Content-Type": "text/event-stream" },
        })
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
  });

  it("reads past a response to another request", async () => {
    const { fetchFn } = server((body) =>
      sse(
        log(),
        {
          jsonrpc: "2.0",
          id: "someone-else",
          result: { resultType: "complete" },
        },
        { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
        result(body.id)
      )
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("failed");
    expect(check.details?.unrelatedNotifications).toEqual([
      "notifications/tools/list_changed",
    ]);
  });

  it("does not take a string id for the request's numeric id", async () => {
    const { fetchFn } = server((body) =>
      sse(
        log(),
        result(String(body.id)),
        { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
        result(body.id)
      )
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("failed");
  });

  it("does not judge an event with a custom event type", async () => {
    const { fetchFn } = server(
      (body) =>
        new Response(
          `event: diagnostic\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })}\n\ndata: ${JSON.stringify(log())}\n\nevent: message\ndata: ${JSON.stringify(result(body.id))}\n\n`,
          { headers: { "Content-Type": "text/event-stream" } }
        )
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("passed");
    expect(check.details?.notificationCount).toBe(1);
  });

  it("does not end the stream at a response frame with no jsonrpc marker", async () => {
    const { fetchFn } = server((body) =>
      sse(
        log(),
        { id: body.id, result: { resultType: "complete" } },
        { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
        result(body.id)
      )
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("failed");
  });

  it("keeps the verdict when the stream breaks after the response", async () => {
    let sent = false;
    const { fetchFn } = server(
      (body) =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              if (sent) {
                controller.error(new Error("connection reset"));
                return;
              }
              sent = true;
              controller.enqueue(
                new TextEncoder().encode(
                  [log(), result(body.id)]
                    .map(
                      (message) =>
                        `event: message\ndata: ${JSON.stringify(message)}\n\n`
                    )
                    .join("")
                )
              );
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } }
        )
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("passed");
  });

  it("could not run when only another request's response came", async () => {
    const { fetchFn } = server(() => sse(log(), result("someone-else")));
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
  });

  it("could not run when the final result is cut off before its blank line", async () => {
    const { fetchFn } = server(
      (body) =>
        new Response(
          `event: message\ndata: ${JSON.stringify(log())}\n\nevent: message\ndata: ${JSON.stringify(result(body.id))}`,
          { headers: { "Content-Type": "text/event-stream" } }
        )
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
  });

  it("stops without a verdict when the run is cancelled during the call", async () => {
    const controller = new AbortController();
    const { fetchFn } = server(() => {
      controller.abort();
      throw new DOMException("This operation was aborted", "AbortError");
    });
    await expect(
      runCheck(fetchFn, { signal: controller.signal } as never)
    ).rejects.toThrow();
  });

  it("could not run without a logging tool, and sends nothing", async () => {
    const { fetchFn, bodies } = server((body) => sse(result(body.id)));
    const check = await runCheck(fetchFn, { logProbe: undefined });
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
    expect(check.details?.missingInput).toBe("logProbe");
    expect(bodies).toEqual([]);
  });

  it("calls its own tool instead of the shared one when given", async () => {
    const { fetchFn, bodies } = server((body) => sse(log(), result(body.id)));
    const check = await runCheck(fetchFn, {
      logProbe: { toolName: "other-tool" },
      streamNotificationsProbe: { toolName: "emit-log" },
    });
    expect(check.status).toBe("passed");
    expect(toolCalls(bodies).map((body) => body.params?.name)).toEqual([
      "emit-log",
    ]);
  });

  it.each(["2025-03-26", "2025-06-18", "2025-11-25"] as const)(
    "is not applicable on %s and sends nothing",
    async (protocolVersion) => {
      const { fetchFn, bodies } = server((body) => sse(result(body.id)));
      const check = await runCheck(fetchFn, { protocolVersion });
      expect(check.status).toBe("skipped");
      expect(check.skipReason).toBe("not-applicable");
      expect(bodies).toEqual([]);
    }
  );
});

describe("modernRequestBody progress token", () => {
  const base = {
    id: 1,
    method: "tools/call",
    params: { name: "t" },
    protocolVersion: "2026-07-28",
    logLevel: "debug",
  };

  it("is left out when not given, so other checks send the same bytes", () => {
    const meta = (modernRequestBody(base).params as Record<string, unknown>)
      ._meta as Record<string, unknown>;
    expect(meta).not.toHaveProperty("progressToken");
  });

  it("is merged next to the log level when given", () => {
    const meta = (
      modernRequestBody({ ...base, progressToken: "tok" }).params as Record<
        string,
        unknown
      >
    )._meta as Record<string, unknown>;
    expect(meta.progressToken).toBe("tok");
    expect(meta[LOG_LEVEL_KEY]).toBe("debug");
  });
});
