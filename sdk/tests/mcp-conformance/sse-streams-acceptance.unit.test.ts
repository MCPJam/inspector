/**
 * Functional SSE Streams grades the streams the server sent back, not whether
 * it accepted all three concurrent POSTs.
 *
 * Nothing in the spec makes a server accept concurrent POSTs: "The client MAY
 * remain connected to multiple SSE streams simultaneously" (2025
 * `basic/transports.mdx`) is a client MAY, which is why Multiple POST Streams
 * was removed. On accepted streams the check validates complete messages
 * and their delivery. A clean close without a reply can pass.
 */

import { describe, expect, it } from "vitest";
import { decideConformanceOutcome } from "../../src/conformance-outcome.js";
import { runTransportChecks } from "../../src/mcp-conformance/checks/transport.js";
import type {
  MCPCheckId,
  RawHttpCheckContext,
} from "../../src/mcp-conformance/types.js";
import { normalizeMCPConformanceConfig } from "../../src/mcp-conformance/validation.js";

const SSE: MCPCheckId = "server-sse-streams-functional";

type Answer =
  | "sse"
  | "poll"
  | "json"
  | "broken-sse"
  | "429"
  | "throw"
  // A stream that carries only a notification, never the response.
  | "no-answer"
  | "open-after-answer"
  | "open-after-answer-with-partial-event"
  | "partial-at-close"
  | "silent"
  // A stream that carries the response to some other request's id.
  | "wrong-id"
  // A notification first, then the response to this request.
  | "notice-then-answer"
  // The response is a JSON-RPC error, which is still the response.
  | "error-answer"
  | "batched-answer"
  | { before: string };

function json(
  payload: unknown,
  status = 200,
  headers: Record<string, string> = {}
) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function sse(
  chunks: Array<string | Error>,
  holdOpen = false,
  signal?: AbortSignal | null
) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          if (chunk instanceof Error) {
            setTimeout(() => controller.error(chunk), 0);
            return;
          }
          controller.enqueue(encoder.encode(chunk));
        }
        if (!holdOpen) controller.close();
        else
          signal?.addEventListener(
            "abort",
            () => controller.error(signal.reason),
            { once: true }
          );
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } }
  );
}

/**
 * A 2025 server that declares tools and answers the three concurrent
 * `tools/list` POSTs in the order given by `answers`.
 */
type Resume = (signal?: AbortSignal | null) => Response;

function server(answers: Answer[], protocolVersion: string, resume?: Resume) {
  let next = 0;
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const method = String(init?.method ?? "GET").toUpperCase();
    if (
      method === "GET" &&
      resume &&
      new Headers(init?.headers).get("last-event-id") === "poll"
    ) {
      return resume(init?.signal);
    }
    if (method !== "POST") return new Response(null, { status: 405 });
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      id?: number;
      method?: string;
    };
    if (body.method === "initialize") {
      return json(
        {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "acceptance", version: "1.0.0" },
          },
        },
        200,
        { "mcp-session-id": "session-1" }
      );
    }
    if (body.method !== "tools/list") {
      return new Response(null, { status: 202 });
    }
    const answer = answers[next++] ?? "sse";
    const reply = { jsonrpc: "2.0", id: body.id, result: { tools: [] } };
    const frame = `data: ${JSON.stringify(reply)}\n\n`;
    const notice = `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "working" } })}\n\n`;
    if (typeof answer === "object") return sse([answer.before, frame]);
    switch (answer) {
      case "sse":
        return sse([frame]);
      case "poll":
        return sse(["id: poll\nretry: 0\ndata:\n\n"]);
      case "batched-answer":
        return sse([
          `id: batch-${body.id}\nretry: 1000\ndata: ${JSON.stringify([reply])}\n\n`,
        ]);
      case "no-answer":
        return sse([notice]);
      case "open-after-answer":
        return sse([frame.slice(0, -1), frame.slice(-1)], true);
      case "open-after-answer-with-partial-event":
      case "partial-at-close":
        return sse(
          [frame, 'data: {"jsonrpc":"2.0","method":'],
          answer === "open-after-answer-with-partial-event"
        );
      case "silent":
        return sse([], true);
      case "wrong-id":
        return sse([
          `data: ${JSON.stringify({ jsonrpc: "2.0", id: 999, result: { tools: [] } })}\n\n`,
        ]);
      case "notice-then-answer":
        return sse([notice, frame]);
      case "error-answer":
        return sse([
          `data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32603, message: "Internal error" } })}\n\n`,
        ]);
      case "broken-sse":
        return sse([new Error("stream boom")]);
      case "json":
        return json({ jsonrpc: "2.0", id: body.id, result: { tools: [] } });
      case "429":
        return json(
          {
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32000, message: "Too many requests" },
          },
          429
        );
      case "throw":
        throw new Error("connection reset");
    }
  }) as typeof fetch;
}

async function run(
  answers: Answer[],
  protocolVersion = "2025-11-25",
  resume?: Resume
) {
  const config = normalizeMCPConformanceConfig({
    serverUrl: "https://acceptance.example.test/mcp",
    protocolVersion,
    checkTimeout: 500,
    fetchFn: server(answers, protocolVersion, resume),
  });
  const ctx: RawHttpCheckContext = {
    config,
    serverUrl: config.serverUrl,
    fetchFn: config.fetchFn,
  };
  const results = await runTransportChecks(ctx, new Set([SSE]));
  const result = results.find((entry) => entry.id === SSE);
  if (!result) throw new Error(`${SSE} not in results`);
  return result;
}

describe("Functional SSE Streams grades only the streams that came back", () => {
  it("passes when two streams are readable and the third POST is refused", async () => {
    const result = await run(["sse", "sse", "429"]);

    expect(result.status).toBe("passed");
    expect(result.details).toMatchObject({
      eventCounts: [1, 1],
      sseStreamCount: 2,
      statuses: [200, 200, 429],
    });
  });

  it("passes when two streams are readable and the third request errors", async () => {
    const result = await run(["sse", "throw", "sse"]);

    expect(result.status).toBe("passed");
    expect(result.details).toMatchObject({ eventCounts: [1, 1] });
  });

  it("warns when an accepted stream breaks during the read", async () => {
    const result = await run(["sse", "broken-sse", "429"]);

    expect(result.status).toBe("skipped");
    expect(result.skipReason).toBe("could-not-run");
    expect(result.error?.message).toContain("An SSE stream was cut off");
    expect(result.details).toMatchObject({
      // The probe varies with the declared capabilities; a failure names it.
      probeMethod: "tools/list",
      eventCounts: [1, 0],
      unansweredStreams: [1],
      readErrors: [undefined, expect.stringContaining("stream boom")],
    });
  });

  it("is not applicable when the server turns every POST down, and the run can still pass", async () => {
    const result = await run(["429", "429", "429"]);

    // A refusal is an answer: the server chose not to take concurrent
    // requests, which it may, so there is no stream behavior to grade.
    expect(result.status).toBe("skipped");
    expect(result.skipReason).toBe("not-applicable");
    expect(result.error?.message).toContain(
      "The server turned down all three concurrent requests (HTTP 429, 429, 429)"
    );
    expect(result.details).toMatchObject({
      probeMethod: "tools/list",
      statuses: [429, 429, 429],
    });
    expect(decideConformanceOutcome([result]).outcome).not.toBe("incomplete");
  });

  it("could not run when every request errored before an answer", async () => {
    const result = await run(["throw", "throw", "throw"]);

    expect(result.status).toBe("skipped");
    expect(result.skipReason).toBe("could-not-run");
    expect(result.error?.message).toContain(
      "None of the three concurrent requests was accepted"
    );
    expect(result.details).toMatchObject({ probeMethod: "tools/list" });
  });

  it("could not run when a request errored and the rest were turned down", async () => {
    // Whether the errored request would have streamed is unknown.
    const result = await run(["429", "throw", "429"]);

    expect(result.status).toBe("skipped");
    expect(result.skipReason).toBe("could-not-run");
    expect(result.details).toMatchObject({
      probeMethod: "tools/list",
      statuses: [429, null, 429],
    });
  });

  it("judges the JSON answers it got when another POST was refused", async () => {
    const result = await run(["json", "429", "json"]);

    // The answers that came back were JSON: allowed, but no stream (16.S1).
    // One of the three was refused, so the message speaks of the answers.
    expect(result.skipReason).toBe("not-applicable");
    expect(result.error?.message).toBe(
      "No concurrent tools/list request came back as an SSE stream: every answer was JSON, which the spec allows, so there was no stream to check."
    );
    expect(result.details).toMatchObject({ probeMethod: "tools/list" });
  });
});

describe("Functional SSE Streams needs each stream to carry its own response", () => {
  it("passes when a readable stream ends without its response", async () => {
    // A complete event arrived, but it is a notification, not the answer.
    const result = await run(["sse", "no-answer", "sse"]);

    expect(result.status).toBe("passed");
    expect(result.details).toMatchObject({
      eventCounts: [1, 1, 1],
      unansweredStreams: [1],
    });
    expect(result.details).not.toHaveProperty("advice");
  });

  it("keeps a complete reply when the stream stays open past the deadline", async () => {
    const result = await run(["sse", "open-after-answer", "sse"]);

    expect(result.status).toBe("passed");
    expect(result.details).toMatchObject({
      eventCounts: [1, 1, 1],
      unansweredStreams: [],
    });
    expect(result.details).not.toHaveProperty("advice");
  });

  it.each(["2025-03-26", "2025-06-18", "2025-11-25"])(
    "distinguishes a partial event at the deadline from a server cutoff on %s",
    async (version) => {
      const [atDeadline, atClose] = await Promise.all([
        run(["sse", "open-after-answer-with-partial-event", "sse"], version),
        run(["sse", "partial-at-close", "sse"], version),
      ]);

      expect(atDeadline).toMatchObject({
        status: "passed",
        details: { eventCounts: [1, 1, 1], unansweredStreams: [] },
      });
      expect(atClose).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        error: { message: expect.stringContaining("was cut off") },
      });
    }
  );

  it("warns when a stream stays silent until the deadline", async () => {
    const result = await run(["sse", "silent", "sse"]);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: { message: expect.stringContaining("The probe deadline passed") },
      details: { eventCounts: [1, 0, 1], unansweredStreams: [1] },
    });
  });

  it("fails a stream that carries the response to another request", async () => {
    const result = await run(["sse", "sse", "wrong-id"]);

    expect(result.status).toBe("failed");
    expect(result.error?.message).toContain("response for a different request");
    expect(result.details).toMatchObject({ streamIndexes: [2] });
  });

  it("passes a stream that sends a notification before its response", async () => {
    const result = await run(["notice-then-answer", "sse", "sse"]);

    expect(result.status).toBe("passed");
    expect(result.details).toMatchObject({ eventCounts: [2, 1, 1] });
  });

  it("counts a JSON-RPC error on the stream as its response", async () => {
    const result = await run(["error-answer", "sse", "sse"]);

    expect(result.status).toBe("passed");
  });
});

describe("Functional SSE Streams validates all messages", () => {
  it.each(["2025-03-26", "2025-06-18", "2025-11-25"])(
    "grades the final polling attempt after a connection reset on %s",
    async (version) => {
      const reply = 'data: {"jsonrpc":"2.0","id":1000,"result":{}}\n\n';
      for (const recovery of [
        "reset",
        "HTTP 500",
        "HTTP 405",
        "reply",
        "clean close",
      ]) {
        let attempts = 0;
        const result = await run(["poll"], version, () => {
          if (++attempts === 1 || recovery === "reset")
            throw new Error("connection reset");
          if (recovery === "HTTP 500")
            return new Response(null, { status: 500 });
          if (recovery === "HTTP 405")
            return new Response(null, { status: 405 });
          return sse(recovery === "reply" ? [reply] : []);
        });
        expect(attempts).toBe(2);
        if (recovery === "reset" || recovery === "HTTP 500") {
          expect(result).toMatchObject({
            status: "skipped",
            skipReason: "could-not-run",
            error: {
              message: expect.stringContaining(
                recovery === "reset" ? "connection reset" : "HTTP 500"
              ),
            },
            details: { unreadStreams: [0] },
          });
        } else {
          expect(result.status).toBe("passed");
        }
      }
    }
  );

  it.each(["2025-03-26", "2025-06-18", "2025-11-25"])(
    "fails a resumed stream that replays another request's reply in either order on %s",
    async (version) => {
      const own = 'data: {"jsonrpc":"2.0","id":1000,"result":{}}\n\n';
      const other = 'data: {"jsonrpc":"2.0","id":1001,"result":{}}\n\n';
      for (const chunks of [
        [other, own],
        [own, other],
      ]) {
        const result = await run(["poll", "no-answer", "sse"], version, () =>
          sse(chunks)
        );
        expect(result).toMatchObject({
          status: "failed",
          error: {
            message: expect.stringContaining(
              "response for a different request"
            ),
          },
          details: {
            streamIndexes: [0],
            eventIndex: chunks.indexOf(other) + 1,
          },
        });
      }
    }
  );

  it.each(["2025-03-26", "2025-06-18", "2025-11-25"])(
    "distinguishes a resumed stream cutoff from the probe deadline on %s",
    async (version) => {
      const reply = 'data: {"jsonrpc":"2.0","id":1000,"result":{}}\n\n';
      const partial = 'data: {"jsonrpc":';
      const [silent, answered, closed, truncated, broken] = await Promise.all([
        run(["poll"], version, (signal) => sse([], true, signal)),
        run(["poll"], version, (signal) => sse([reply, partial], true, signal)),
        run(["poll"], version, () => sse([])),
        run(["poll"], version, () => sse([reply, partial])),
        run(["poll"], version, () =>
          sse([reply, new Error("connection reset")])
        ),
      ]);
      expect(silent).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        error: { message: expect.stringContaining("deadline") },
        details: { unansweredStreams: [0] },
      });
      expect(answered.status).toBe("passed");
      expect(closed.status).toBe("passed");
      for (const result of [truncated, broken]) {
        expect(result).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
          error: { message: expect.stringContaining("cut off") },
          details: { unansweredStreams: [], eventCounts: [2, 1, 1] },
        });
      }
      expect(broken.details?.readErrors).toEqual([
        "connection reset",
        undefined,
        undefined,
      ]);
    }
  );

  it.each(["{", '{"jsonrpc":"2.0","id":1000}'])(
    "fails for malformed data %s followed by a valid response",
    async (data) => {
      const result = await run([{ before: `data: ${data}\n\n` }]);
      expect(result.status).toBe("failed");
      expect(result.error?.message).toContain("malformed JSON-RPC");
      expect(result.details).toMatchObject({
        streamIndexes: [0],
        eventIndex: 0,
      });
    }
  );

  it("fails when two streams carry the same notification event", async () => {
    const result = await run([
      {
        before:
          'id: notice\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n',
      },
      {
        before:
          'id: notice\ndata: {"method":"notifications/tools/list_changed","jsonrpc":"2.0"}\n\n',
      },
    ]);
    expect(result.status).toBe("failed");
    expect(result.error?.message).toContain("same JSON-RPC message");
    expect(result.details).toMatchObject({ streamIndexes: [0, 1] });
  });

  it("fails when another stream also delivers a response to the same request", async () => {
    const result = await run([
      "sse",
      {
        before:
          'id: other\ndata: {"jsonrpc":"2.0","id":1000,"result":{"tools":[]}}\n\n',
      },
    ]);
    expect(result.status).toBe("failed");
    expect(result.error?.message).toContain("same JSON-RPC message");
    expect(result.details).toMatchObject({ streamIndexes: [0, 1] });
  });

  it.each([
    ["id: first\n", "id: second\n"],
    ["", ""],
  ])(
    "passes separate notifications with identical payloads and event ID fields %j and %j",
    async (first, second) => {
      const notice =
        'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n';
      const result = await run([
        { before: `${first}${notice}` },
        { before: `${second}${notice}` },
      ]);
      expect(result.status).toBe("passed");
    }
  );

  it("ignores empty and non-message events like the client SDK", async () => {
    const result = await run([
      { before: "id: prime\ndata:\n\nevent: custom\ndata: hello\n\n" },
    ]);
    expect(result.status).toBe("passed");
  });

  it("accepts an SSE batch only on 2025-03-26", async () => {
    expect((await run(["batched-answer"], "2025-03-26")).status).toBe("passed");
    expect(
      (await run(["batched-answer"], "2025-06-18")).error?.message
    ).toContain("malformed JSON-RPC");
  });
});
