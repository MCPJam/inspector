/**
 * The 2025 list checks through the real client manager, against a raw
 * 2025-11-25 server that declares tools, prompts and resources. The manager
 * turns a "method not found" answer into an empty list; for a declared
 * capability the check still sees the refusal and grades it like any other
 * JSON-RPC error answer: the list could not be inspected.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import type { MCPCheckId } from "../../src/mcp-conformance/types.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

type Answer =
  | { error: { code: number; message: string } }
  | { httpStatus: number; body?: string };

async function serve(answers: Record<string, Answer>): Promise<string> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const frame = JSON.parse(body) as { id?: unknown; method?: string };
      if (frame.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const method = String(frame.method);
      const answer = answers[method];
      if (answer && "httpStatus" in answer) {
        res.writeHead(answer.httpStatus, { "content-type": "text/plain" });
        res.end(answer.body ?? "upstream unavailable");
        return;
      }
      const result: Record<string, unknown> | undefined =
        method === "initialize"
          ? {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {}, prompts: {}, resources: {} },
              serverInfo: { name: "legacy-list-fixture", version: "1.0.0" },
            }
          : method === "tools/list"
            ? { tools: [] }
            : method === "prompts/list"
              ? { prompts: [] }
              : method === "resources/list"
                ? { resources: [] }
                : method === "resources/templates/list"
                  ? { resourceTemplates: [] }
                  : undefined;
      const error =
        answer && "error" in answer
          ? answer.error
          : result === undefined
            ? { code: -32601, message: "Method not found" }
            : undefined;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          error
            ? { jsonrpc: "2.0", id: frame.id, error }
            : { jsonrpc: "2.0", id: frame.id, result }
        )
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      })
  );
  return `http://127.0.0.1:${port}/mcp`;
}

async function run(serverUrl: string, id: MCPCheckId) {
  const result = await new MCPConformanceTest({
    serverUrl,
    protocolVersion: "2025-11-25",
    checkTimeout: 5_000,
    checkIds: [id],
    readinessIds: [],
  }).run();
  return result.checks.find((check) => check.id === id)!;
}

describe("2025 list checks through the real client manager", () => {
  it.each([
    ["tools-list", "tools/list"],
    ["prompts-list", "prompts/list"],
    ["resources-list", "resources/list"],
  ] as const)(
    "%s could not run when the declared list answers method not found",
    async (id, method) => {
      const url = await serve({
        [method]: { error: { code: -32601, message: "Method not found" } },
      });
      const check = await run(url, id);
      expect([check.status, check.skipReason]).toEqual([
        "skipped",
        "could-not-run",
      ]);
      expect(check.error?.message).toContain("-32601");
    }
  );

  // The manager turns the -32601 into an empty list. Tool Input Schemas Valid
  // must not read that as "the server lists no tools" (not applicable): the
  // list was refused, so the schemas went unchecked.
  it("Tool Input Schemas Valid could not run when the declared tools/list is refused", async () => {
    const url = await serve({
      "tools/list": { error: { code: -32601, message: "Method not found" } },
    });
    const check = await run(url, "tools-input-schemas-valid");
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(check.error?.message).toContain("refused tools/list");
    expect(check.error?.message).not.toMatch(/lists no tools/);
  });

  it("could not run when the declared list answers an internal error", async () => {
    const url = await serve({
      "tools/list": { error: { code: -32603, message: "Internal error" } },
    });
    const check = await run(url, "tools-list");
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
  });

  it.each([
    ["tools-list", "tools/list"],
    ["prompts-list", "prompts/list"],
    ["resources-list", "resources/list"],
  ] as const)(
    "%s still fails a declared list answered HTTP 501 Not implemented",
    async (id, method) => {
      // The manager reads "Not implemented" as an absent method and returns
      // an empty list. For a declared list that HTTP refusal is still graded.
      const url = await serve({
        [method]: { httpStatus: 501, body: "Not implemented" },
      });
      expect((await run(url, id)).status).toBe("failed");
    }
  );

  it("still fails a list refused at the HTTP layer", async () => {
    const url = await serve({ "tools/list": { httpStatus: 502 } });
    expect((await run(url, "tools-list")).status).toBe("failed");
  });
});
