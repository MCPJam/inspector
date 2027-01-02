/**
 * Every `/api/*` request leaves exactly one ending in the log: a request row
 * for an ordinary response, or an opened + closed pair for a stream.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Hono } from "hono";
import { stream } from "hono/streaming";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { serve, type ServerType } from "@hono/node-server";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { checkProperty } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";

vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  HOSTED_MODE: true,
}));
vi.mock("../../utils/logger.js", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    flush: vi.fn(),
    event: vi.fn(),
    systemEvent: vi.fn(),
  },
}));

import { requestLogContextMiddleware } from "../request-log-context.js";
import { logger } from "../../utils/logger.js";
import { readRequestTrace } from "../../utils/request-trace.js";

function rows(requestId: string) {
  return vi
    .mocked(logger.event)
    .mock.calls.filter(([, context]) => context.requestId === requestId)
    .map(([event, context, payload]) => ({
      event,
      context,
      payload: payload as { statusCode: number; outcome?: string },
    }));
}
const names = (requestId: string) => rows(requestId).map((row) => row.event);

let cancelled: string[] = [];
/** A producer that never ends by itself, so only a cancel stops it. */
function endless(id: string) {
  return new ReadableStream<Uint8Array>({
    cancel() {
      cancelled.push(id);
    },
  });
}
function finite(fail: boolean) {
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (fail) return controller.error(new Error("synthetic"));
      controller.enqueue(new Uint8Array([10]));
      controller.close();
    },
  });
}
const sse = { "content-type": "text/event-stream" };
const ndjson = { "content-type": "application/x-ndjson" };

beforeEach(() => {
  vi.mocked(logger.event).mockClear();
  cancelled = [];
});

describe("request completion ledger", () => {
  it("gives every request one root and one matching ending", async () => {
    const app = new Hono();
    app.onError((error, c) =>
      error instanceof HTTPException
        ? error.getResponse()
        : c.json({ error: "x" }, 500),
    );
    app.use("/api/*", requestLogContextMiddleware);
    // As both server entries do (CORS_OPTIONS has `credentials`), so a raw
    // `Response` keeps x-request-id.
    app.use("*", cors({ origin: "http://localhost", credentials: true }));
    app.get("/api/status/:code", (c) =>
      c.body("x", Number(c.req.param("code")) as 200),
    );
    app.get("/api/throw", () => {
      throw new Error("synthetic");
    });
    app.get("/api/sse", () => new Response(finite(false), { headers: sse }));
    app.get(
      "/api/sse-fail",
      () => new Response(finite(true), { headers: sse }),
    );
    app.get(
      "/api/ndjson",
      () => new Response(finite(false), { headers: ndjson }),
    );
    app.get("/api/endless/:id", (c) => {
      return new Response(endless(c.req.param("id")), { headers: sse });
    });

    const spanIds = new Set<string>();
    const traceIds = new Set<string>();
    const requestIds = new Set<string>();
    let expected = 0;

    const report = await checkProperty(
      async (draw) => {
        const kind = draw.pick([
          "200",
          "424",
          "499",
          "500",
          "throw",
          "sse",
          "sse-fail",
          "ndjson",
          "read-then-leave",
          "leave-first",
          "head",
        ] as const);
        draw.saw(kind);
        expected++;
        const leaving = new AbortController();
        const path = /^\d+$/.test(kind)
          ? `/api/status/${kind}`
          : ["read-then-leave", "leave-first", "head"].includes(kind)
            ? `/api/endless/${expected}`
            : `/api/${kind}`;
        if (kind === "leave-first") leaving.abort();
        const response = await app.request(path, {
          method: kind === "head" ? "HEAD" : "GET",
          signal: leaving.signal,
          headers: {
            traceparent: `00-${"a".repeat(32)}-${"b".repeat(16)}-01`,
            "x-request-id": "caller-chosen",
          },
        });
        if (kind === "read-then-leave") await response.body!.cancel();
        else if (kind === "sse-fail")
          await expect(response.text()).rejects.toThrow("synthetic");
        else if (kind !== "leave-first") await response.text();

        const id = response.headers.get("x-request-id")!;
        const found = rows(id);
        const outcome =
          kind === "sse" || kind === "ndjson"
            ? "completed"
            : kind === "sse-fail"
              ? "errored"
              : kind === "read-then-leave" || kind === "leave-first"
                ? "aborted"
                : undefined;
        expect(found.map((row) => row.event)).toEqual(
          outcome
            ? ["http.stream.opened", "http.stream.closed"]
            : [
                kind === "424" || kind === "500" || kind === "throw"
                  ? "http.request.failed"
                  : "http.request.completed",
              ],
        );
        expect(found.at(-1)!.payload.outcome).toBe(outcome);
        if (path.startsWith("/api/endless/"))
          expect(cancelled).toContain(String(expected));

        // One root per request: both stream rows share it, no other request
        // does, and it never adopts the caller's trace.
        const roots = found.map((row) => readRequestTrace(row.context)!);
        expect(new Set(roots.map((root) => root.span_id)).size).toBe(1);
        expect(roots[0]).not.toHaveProperty("parent_span_id");
        expect(roots[0].trace_id).not.toBe("a".repeat(32));
        spanIds.add(roots[0].span_id);
        traceIds.add(roots[0].trace_id);
        requestIds.add(id);
        expect([spanIds.size, traceIds.size, requestIds.size]).toEqual([
          expected,
          expected,
          expected,
        ]);
      },
      { runs: 250, seed: 9756 },
    );
    expect(Object.keys(report.saw)).toHaveLength(11);
  });

  it("leaves a stream alone while its caller is still there", async () => {
    const app = new Hono();
    app.use("/api/*", requestLogContextMiddleware);
    // As both server entries do (CORS_OPTIONS has `credentials`), so a raw
    // `Response` keeps x-request-id.
    app.use("*", cors({ origin: "http://localhost", credentials: true }));
    app.get(
      "/api/open",
      () => new Response(endless("open"), { headers: ndjson }),
    );
    const leaving = new AbortController();
    const response = await app.request("/api/open", { signal: leaving.signal });
    const id = response.headers.get("x-request-id")!;
    expect(names(id)).toEqual(["http.stream.opened"]);
    expect(cancelled).toEqual([]);
    leaving.abort();
    expect(names(id)).toEqual(["http.stream.opened", "http.stream.closed"]);
    expect(cancelled).toEqual(["open"]);
  });
});

describe("request completion on a real socket", () => {
  let server: ServerType;
  let port: number;
  let arrived = deferred<void>();
  let release = deferred<void>();
  let answered: string | undefined;

  beforeAll(async () => {
    const app = new Hono();
    app.use("/api/*", requestLogContextMiddleware);
    // As both server entries do (CORS_OPTIONS has `credentials`), so a raw
    // `Response` keeps x-request-id.
    app.use("*", cors({ origin: "http://localhost", credentials: true }));
    app.get("/api/late", (c) => {
      answered = c.res.headers.get("x-request-id") ?? undefined;
      return new Response(endless("late"), { headers: sse });
    });
    app.get("/api/slow", async (c) => {
      arrived.resolve();
      await release.promise;
      answered = c.var.requestLogContext!.requestId!;
      return stream(c, async (output) => {
        output.onAbort(() => void cancelled.push("slow"));
        c.header("content-type", "text/event-stream");
        await new Promise(() => {});
      });
    });
    app.get("/api/ndjson-slow", async (c) => {
      arrived.resolve();
      await release.promise;
      answered = c.var.requestLogContext!.requestId!;
      return new Response(endless("ndjson-slow"), { headers: ndjson });
    });
    await new Promise<void>((resolve) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () =>
        resolve(),
      );
    });
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
  });

  it.each(["slow", "ndjson-slow"])(
    "closes and cancels when the caller left before the stream began (%s)",
    async (name) => {
      arrived = deferred<void>();
      release = deferred<void>();
      const client = httpRequest({ port, path: `/api/${name}` });
      client.on("error", () => {});
      client.end();
      await arrived.promise;
      client.destroy();
      await new Promise((resolve) => setTimeout(resolve, 100));
      release.resolve();
      await vi.waitFor(() => {
        expect(cancelled).toContain(name);
        expect(names(answered!)).toEqual([
          "http.stream.opened",
          "http.stream.closed",
        ]);
        expect(rows(answered!)[1].payload.outcome).toBe("aborted");
      });
    },
  );

  it("does not open a stream for HEAD, and cancels the producer", async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/late`, {
      method: "HEAD",
    });
    const id = response.headers.get("x-request-id")!;
    expect(response.status).toBe(200);
    await vi.waitFor(() => {
      expect(names(id)).toEqual(["http.request.completed"]);
      expect(cancelled).toContain("late");
    });
  });
});
