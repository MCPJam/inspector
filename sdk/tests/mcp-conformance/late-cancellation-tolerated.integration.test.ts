import { describe, expect, it } from "vitest";
import { AUTHORIZATION_REQUIRED_MESSAGE } from "../../src/conformance-authorization.js";
import {
  isMissingInputCheck,
  missingInputMessage,
} from "../../src/conformance-input.js";
import { LOGIN_NEEDED_MESSAGE } from "../../src/conformance-login.js";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

const ID = "late-cancellation-tolerated";
const VERSIONS = ["2025-03-26", "2025-06-18", "2025-11-25"] as const;

function batchedPingReply(id: number, event?: string) {
  return new Response(
    `${event ? `event: ${event}\n` : ""}data: ${JSON.stringify([
      { jsonrpc: "2.0", id: id + 100, result: {} },
      { jsonrpc: "2.0", id, result: {} },
    ])}\n\n`,
    { headers: { "Content-Type": "text/event-stream" } }
  );
}

async function run(
  version: string,
  mode:
    | "normal"
    | "broken"
    | "login"
    | "gateway"
    | "baseline-error"
    | "cancel-rejected"
    | "cancel-error-200"
    | "cancel-batch-error-200"
    | "cancel-undelimited-error"
    | "unrelated"
    | "sse"
    | "sse-batch"
    | "sse-batch-resumed"
    | "sse-batch-custom"
    | "sse-batch-custom-resumed"
    | "sse-open"
    | "sse-truncated-baseline"
    | "sse-truncated-follow-up"
    | "timeout" = "normal"
) {
  const sent: Array<{
    method: string;
    session: string | null;
    version: string | null;
    accept: string | null;
    body?: { method: string; id?: number; params?: { requestId?: number } };
  }> = [];
  let completed: number | undefined;
  let cancelled = false;
  const streams: Array<{ signal: AbortSignal; released: boolean }> = [];
  const discover = createFixtureHandler();
  const { checks } = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: version,
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: mode === "timeout" ? 250 : mode === "sse-open" ? 500 : 5_000,
    fetchFn: async (input, init) => {
      const req = new Request(input, init);
      const body = req.method === "POST" ? await req.clone().json() : undefined;
      sent.push({
        method: req.method,
        session: req.headers.get("mcp-session-id"),
        version: req.headers.get("mcp-protocol-version"),
        accept: req.headers.get("accept"),
        body,
      });
      if (mode === "login") return new Response(null, { status: 401 });
      if (req.method === "DELETE") return new Response(null, { status: 204 });
      if (
        req.method === "GET" &&
        (mode === "sse-batch-resumed" || mode === "sse-batch-custom-resumed")
      ) {
        expect(req.headers.get("last-event-id")).toBe(`ping-${completed}`);
        return batchedPingReply(
          completed!,
          mode === "sse-batch-custom-resumed" ? "custom" : "message"
        );
      }
      const reply = (result: object) => ({
        jsonrpc: "2.0",
        id: body.id,
        result,
      });
      const error = (id: number) =>
        Response.json(
          {
            jsonrpc: "2.0",
            id,
            error: { code: -32603, message: "Ping failed" },
          },
          { status: 500 }
        );
      switch (body.method) {
        case "server/discover":
          return discover(req);
        case "initialize":
          return Response.json(
            reply({
              protocolVersion: version,
              capabilities: {},
              serverInfo: { name: "fixture", version: "1.0.0" },
            }),
            { headers: { "Mcp-Session-Id": "audit-21-session" } }
          );
        case "notifications/initialized":
          return new Response(null, { status: 202 });
        case "notifications/cancelled":
          if (mode === "cancel-undelimited-error") {
            return new Response(
              `data: ${JSON.stringify({
                jsonrpc: "2.0",
                id: null,
                error: { code: -32602, message: "Cancellation rejected" },
              })}\n`,
              { headers: { "Content-Type": "text/event-stream" } }
            );
          }
          if (mode === "cancel-batch-error-200") {
            return new Response(
              `data: ${JSON.stringify([
                { jsonrpc: "2.0", method: "notifications/message" },
                {
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32602, message: "Cancellation rejected" },
                },
              ])}\n\n`,
              { headers: { "Content-Type": "text/event-stream" } }
            );
          }
          if (mode === "cancel-rejected" || mode === "cancel-error-200")
            return Response.json(
              {
                jsonrpc: "2.0",
                id: null,
                error: { code: -32602, message: "Cancellation rejected" },
              },
              { status: mode === "cancel-error-200" ? 200 : 400 }
            );
          cancelled =
            body.params?.requestId === completed && completed !== undefined;
          return new Response(null, { status: 202 });
        case "ping":
          if (mode === "baseline-error" || (cancelled && mode === "broken"))
            return error(body.id);
          if (cancelled && mode === "unrelated") return error(body.id + 1);
          if (cancelled && mode === "gateway")
            return new Response("Bad gateway", { status: 500 });
          if (cancelled && mode === "timeout") {
            return new Promise<Response>((_, reject) => {
              req.signal.addEventListener(
                "abort",
                () => reject(req.signal.reason),
                { once: true }
              );
            });
          }
          completed = body.id;
          if (mode === "sse-batch") return batchedPingReply(body.id);
          if (mode === "sse-batch-custom")
            return batchedPingReply(body.id, "custom");
          if (
            mode === "sse-batch-resumed" ||
            mode === "sse-batch-custom-resumed"
          ) {
            return new Response(`id: ping-${body.id}\nretry: 0\n\n`, {
              headers: { "Content-Type": "text/event-stream" },
            });
          }
          if (mode === "sse-open") {
            const stream = { signal: req.signal, released: false };
            streams.push(stream);
            const frame = (value: unknown) =>
              new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(
                    frame({ ...reply({}), id: body.id + 100 })
                  );
                  controller.enqueue(frame(reply({})));
                },
                cancel() {
                  stream.released = true;
                },
              }),
              { headers: { "Content-Type": "text/event-stream" } }
            );
          }
          if (
            mode === "sse" ||
            mode === "sse-truncated-baseline" ||
            mode === "sse-truncated-follow-up"
          ) {
            const truncated =
              mode ===
              (cancelled
                ? "sse-truncated-follow-up"
                : "sse-truncated-baseline");
            return new Response(
              `data: ${JSON.stringify(reply({}))}${truncated ? "\n" : "\n\n"}`,
              { headers: { "Content-Type": "text/event-stream" } }
            );
          }
          return Response.json(reply({}));
        default:
          throw new Error(`Unexpected fixture request: ${body.method}`);
      }
    },
  }).run();
  expect(checks.map((check) => check.id)).toEqual([ID]);
  return { check: checks[0]!, sent, streams };
}

describe(ID, () => {
  it.each(VERSIONS)(
    "P1: passes a session that answers after a late cancel on %s",
    async (version) => {
      const { check, sent } = await run(version);
      expect(check.status).toBe("passed");
      expect(sent.map(({ method, body }) => body?.method ?? method)).toEqual([
        "initialize",
        "notifications/initialized",
        "ping",
        "notifications/cancelled",
        "ping",
        "DELETE",
      ]);
      expect(sent[0]).toMatchObject({ session: null, version: null });
      for (const request of sent.slice(1)) {
        expect(request).toMatchObject({ session: "audit-21-session", version });
      }
      for (const request of sent.slice(0, -1)) {
        expect(request.accept).toBe("application/json, text/event-stream");
      }
      expect(sent[3]!.body).not.toHaveProperty("id");
      expect(sent[3]!.body?.params?.requestId).toBe(sent[2]!.body?.id);
      expect(sent[4]!.body?.id).not.toBe(sent[2]!.body?.id);
    }
  );

  it("F1: fails when the follow-up ping returns its own JSON-RPC error", async () => {
    const { check, sent } = await run("2025-11-25", "broken");
    expect(check).toMatchObject({
      status: "failed",
      error: {
        message: expect.stringContaining(
          "The first ping succeeded, but the next ping returned a JSON-RPC error after the cancellation."
        ),
      },
      details: { status: 500, errorCode: -32603 },
    });
    expect(sent.filter(({ body }) => body?.method === "ping")).toHaveLength(2);
  });

  it("W1: treats a login wall as a setup skip", async () => {
    const { check, sent } = await run("2025-11-25", "login");
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: { message: AUTHORIZATION_REQUIRED_MESSAGE },
    });
    expect(isMissingInputCheck(check)).toBe(true);
    expect(missingInputMessage(check)).toBe(LOGIN_NEEDED_MESSAGE);
    expect(sent.map(({ body }) => body?.method)).toEqual(["initialize"]);
  });

  it.each(["normal", "broken", "login"] as const)(
    "skips without probing 2026-07-28 (%s)",
    async (mode) => {
      const { check, sent } = await run("2026-07-28", mode);
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
      expect(sent.map(({ body }) => body?.method)).toEqual(["server/discover"]);
    }
  );

  it("reads successful pings carried as SSE", async () => {
    const { check } = await run("2025-11-25", "sse");
    expect(check.status).toBe("passed");
  });

  it.each(["sse-batch", "sse-batch-resumed"] as const)(
    "matches batched March 2025 ping replies (%s)",
    async (mode) => {
      const { check } = await run("2025-03-26", mode);
      expect(check.status).toBe("passed");
    }
  );

  it("does not accept SSE batches in later revisions", async () => {
    const { check, sent } = await run("2025-06-18", "sse-batch");
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(sent.map(({ body }) => body?.method)).not.toContain(
      "notifications/cancelled"
    );
  });

  it.each(["sse-batch-custom", "sse-batch-custom-resumed"] as const)(
    "ignores batched ping replies in custom SSE events (%s)",
    async (mode) => {
      const { check, sent } = await run("2025-03-26", mode);
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
      expect(sent.map(({ body }) => body?.method)).not.toContain(
        "notifications/cancelled"
      );
    }
  );

  it("releases each open SSE stream after its matching reply without waiting for timeout", async () => {
    const { check, streams } = await run("2025-11-25", "sse-open");
    expect(check.status).toBe("passed");
    expect(
      streams.map(({ signal, released }) => [signal.aborted, released])
    ).toEqual([
      [false, true],
      [false, true],
    ]);
  });

  it.each([
    ["sse-truncated-baseline", 0],
    ["sse-truncated-follow-up", 1],
  ] as const)(
    "does not accept an undelimited %s reply",
    async (mode, cancellations) => {
      const { check, sent } = await run("2025-11-25", mode);
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
      expect(
        sent.filter(({ body }) => body?.method === "notifications/cancelled")
      ).toHaveLength(cancellations);
    }
  );

  it.each([
    ["cancel-rejected", 400],
    ["cancel-error-200", 200],
  ] as const)("does not grade a follow-up after %s", async (mode, status) => {
    const { check, sent } = await run("2025-11-25", mode);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: { message: expect.stringContaining(`HTTP ${status}`) },
    });
    expect(sent.filter(({ body }) => body?.method === "ping")).toHaveLength(1);
  });

  it("does not grade a follow-up after a March SSE batch rejects cancellation", async () => {
    const { check, sent } = await run("2025-03-26", "cancel-batch-error-200");
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message:
          "The server rejected the cancellation notification (HTTP 200).",
      },
    });
    expect(sent.filter(({ body }) => body?.method === "ping")).toHaveLength(1);
  });

  it("does not grade a follow-up after an undelimited cancellation error", async () => {
    const { check, sent } = await run("2025-11-25", "cancel-undelimited-error");
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: { message: expect.stringContaining("empty acknowledgment") },
    });
    expect(sent.filter(({ body }) => body?.method === "ping")).toHaveLength(1);
  });

  it("does not send a late cancel if the baseline ping did not succeed", async () => {
    const { check, sent } = await run("2025-11-25", "baseline-error");
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message: expect.stringContaining(
          "The first ping did not return a matching JSON-RPC result"
        ),
      },
    });
    expect(sent.map(({ body }) => body?.method)).not.toContain(
      "notifications/cancelled"
    );
  });

  it.each([
    ["gateway", "HTTP 500 with no JSON-RPC error body"],
    [
      "unrelated",
      "The follow-up ping did not return a matching JSON-RPC response",
    ],
    ["timeout", "did not answer within"],
  ] as const)(
    "does not fail on an inconclusive %s follow-up",
    async (mode, message) => {
      const { check } = await run("2025-11-25", mode);
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        error: { message: expect.stringContaining(message) },
      });
      expect(isMissingInputCheck(check)).toBe(false);
    }
  );
});
