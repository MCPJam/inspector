/**
 * An answer written by something in front of the MCP server (a gateway, a
 * login wall, a rate limiter) is not the server's answer to grade. A non-2xx
 * with no JSON-RPC error, at a status the rule does not name, means the MCP
 * layer was never observed: the check could not run. When the status is the
 * one the rule names, the server itself refused, and a missing error object is
 * still the server's to answer for.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import type { MCPCheckId } from "../../src/mcp-conformance/types.js";

const MODERN = "2026-07-28" as const;

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

type Frame = { id?: unknown; method?: string };
type Answer = {
  status: number;
  body?: string;
  headers?: Record<string, string>;
};

const GATEWAY_DOWN: Answer = {
  status: 502,
  headers: { "content-type": "text/html", via: "1.1 gateway" },
  body: "<!doctype html><html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1></body></html>",
};

/** A raw responder: `answer` decides each POST from its frame and headers. */
async function serve(
  answer: (frame: Frame, headers: http.IncomingHttpHeaders) => Answer
): Promise<string> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      let frame: Frame = {};
      try {
        frame = JSON.parse(body) as Frame;
      } catch {
        // A GET or an empty body: answered from the headers alone.
      }
      const reply = answer(frame, req.headers);
      res.writeHead(reply.status, reply.headers ?? {});
      res.end(reply.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  closers.push(
    () => new Promise<void>((resolve) => server.close(() => resolve()))
  );
  return `http://127.0.0.1:${port}/mcp`;
}

const json = (status: number, payload: unknown): Answer => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(payload),
});

const rpcError = (id: unknown, code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

async function runChecks(
  serverUrl: string,
  checkIds: MCPCheckId[]
): Promise<MCPCheckResult[]> {
  const result = await new MCPConformanceTest({
    serverUrl,
    protocolVersion: MODERN,
    checkIds,
    readinessIds: [],
    checkTimeout: 5_000,
  }).run();
  return checkIds.map((id) => {
    const check = result.checks.find((entry) => entry.id === id);
    if (!check) throw new Error(`${id} missing from results`);
    return check;
  });
}

const GRADED_ON_THE_REJECTION: MCPCheckId[] = [
  "protocol-invalid-method-error",
  "modern-unsupported-version-error",
  "modern-protocol-version-header-mismatch",
  "modern-method-header-mismatch",
  "modern-missing-method-header-rejected",
  "modern-missing-version-header-rejected",
  "modern-removed-methods-not-found",
];

describe("an answer from in front of the server", () => {
  it.each([
    ["HTML", GATEWAY_DOWN],
    ["JSON", json(502, { error: { code: 502, message: "Bad Gateway" } })],
  ] as const)(
    "skips a gateway's HTTP 502 %s reply",
    async (_format, answer) => {
      const serverUrl = await serve(() => answer);
      const checks = await runChecks(serverUrl, GRADED_ON_THE_REJECTION);
      for (const check of checks) {
        expect([check.id, check.status, check.skipReason]).toEqual([
          check.id,
          "skipped",
          "could-not-run",
        ]);
        expect(check.error?.message).toMatch(/HTTP 502/);
      }
    }
  );

  it.each([
    { result: {} },
    { error: { code: "-32601", message: "Method not found" } },
  ])(
    "fails an HTTP 400 JSON-RPC reply to an unknown method: %j",
    async (payload) => {
      const serverUrl = await serve((frame) =>
        json(400, { jsonrpc: "2.0", id: frame.id, ...payload })
      );
      const [check] = await runChecks(serverUrl, [
        "protocol-invalid-method-error",
      ]);
      expect(check!.status).toBe("failed");
    }
  );

  it("is not graded as the server's when a login wall answers 401", async () => {
    const serverUrl = await serve(() => ({
      status: 401,
      headers: { "www-authenticate": 'Bearer realm="fixture"' },
    }));
    const [removed] = await runChecks(serverUrl, [
      "modern-removed-methods-not-found",
    ]);
    expect([removed!.status, removed!.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
  });

  it("still fails a bare 400 to a missing Mcp-Method header", async () => {
    // HTTP 400 is the status the rule names, so the server refused the
    // request itself; leaving out the -32020 error object is its own fault.
    const serverUrl = await serve((frame, headers) =>
      headers["mcp-method"] === undefined
        ? { status: 400 }
        : json(200, rpcError(frame.id, -32601, "Method not found"))
    );
    const [missing] = await runChecks(serverUrl, [
      "modern-missing-method-header-rejected",
    ]);
    expect(missing!.status).toBe("failed");
    expect(missing!.error?.message).toMatch(/in-band JSON-RPC error/);
  });

  it("still fails a removed method the server answers, beside one a gateway refused", async () => {
    const serverUrl = await serve((frame) =>
      frame.method === "ping"
        ? json(200, { jsonrpc: "2.0", id: frame.id, result: {} })
        : frame.method === "initialize"
          ? GATEWAY_DOWN
          : json(404, rpcError(frame.id, -32601, "Method not found"))
    );
    const [removed] = await runChecks(serverUrl, [
      "modern-removed-methods-not-found",
    ]);
    expect(removed!.status).toBe("failed");
    expect(removed!.error?.message).toMatch(
      /ping: expected HTTP 404, got HTTP 200/
    );
    expect(removed!.error?.message).not.toMatch(/initialize/);
  });

  it("could not run when the only removed method left unanswered was refused in front", async () => {
    const serverUrl = await serve((frame) =>
      frame.method === "initialize"
        ? GATEWAY_DOWN
        : json(404, rpcError(frame.id, -32601, "Method not found"))
    );
    const [removed] = await runChecks(serverUrl, [
      "modern-removed-methods-not-found",
    ]);
    expect([removed!.status, removed!.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(removed!.error?.message).toMatch(/initialize/);
  });
});
