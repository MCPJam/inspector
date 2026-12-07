import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";

const MODERN = "2026-07-28" as const;
const closers: Array<() => Promise<void>> = [];

function createCompletionErrorHandler(
  errorCode: number,
  config: { declareCompletions?: boolean; status?: number } = {}
): McpHttpHandler {
  const handler = createMcpHandler(() => {
    const server = new McpServer(
      { name: "s006-modern-http-fixture", version: "1.0.0" },
      {
        capabilities: {
          prompts: {},
          ...(config.declareCompletions ? { completions: {} } : {}),
        },
      }
    );
    server.registerPrompt(
      "hello-prompt",
      {
        description: "A prompt with a completion argument.",
        argsSchema: { value: z.string() },
      },
      async () => ({
        messages: [
          {
            role: "user" as const,
            content: { type: "text" as const, text: "hello" },
          },
        ],
      })
    );
    return server;
  });

  return {
    ...handler,
    fetch: async (request, fetchOptions) => {
      if (request.method === "POST") {
        const body: unknown = await request.clone().json();
        if (
          typeof body === "object" &&
          body !== null &&
          "method" in body &&
          body.method === "completion/complete"
        ) {
          return Response.json(
            {
              jsonrpc: "2.0",
              id: "id" in body ? body.id : null,
              error: { code: errorCode, message: "Completion request failed" },
            },
            { status: config.status ?? (errorCode === -32601 ? 404 : 200) }
          );
        }
      }
      return handler.fetch(request, fetchOptions);
    },
  };
}

async function serve(handler: McpHttpHandler): Promise<string> {
  const httpServer = http.createServer(toNodeHandler(handler));
  await new Promise<void>((resolve) =>
    httpServer.listen(0, "127.0.0.1", resolve)
  );
  const { port } = httpServer.address() as AddressInfo;
  closers.push(
    () => new Promise<void>((resolve) => httpServer.close(() => resolve()))
  );
  return `http://127.0.0.1:${port}/mcp`;
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

describe("S006 modern HTTP method-not-found", () => {
  it("maps a 2026 JSON-RPC -32601 response with no completions capability to not-applicable", async () => {
    const serverUrl = await serve(createCompletionErrorHandler(-32601));
    const exchanges: Array<{
      method: string;
      requestBody: unknown;
      status: number;
      responseBody: unknown;
    }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const body: unknown =
        request.method === "POST" ? await request.clone().json() : undefined;
      const method =
        typeof body === "object" &&
        body !== null &&
        "method" in body &&
        typeof body.method === "string"
          ? body.method
          : undefined;
      const response = await fetch(request);
      if (method !== undefined) {
        exchanges.push({
          method,
          requestBody: body,
          status: response.status,
          responseBody:
            method === "completion/complete"
              ? await response
                  .clone()
                  .json()
                  .catch(() => undefined)
              : undefined,
        });
      }
      return response;
    };

    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: ["completions-capability-declared"],
      fetchFn,
      checkTimeout: 10_000,
    }).run();

    const check = result.checks.find(
      ({ id }) => id === "completions-capability-declared"
    );
    const completion = exchanges.find(
      ({ method }) => method === "completion/complete"
    );
    expect(exchanges.map(({ method }) => method)).toContain("server/discover");
    expect(exchanges.map(({ method }) => method)).toContain("prompts/list");
    expect(completion).toBeDefined();
    expect(completion).toMatchObject({
      status: 404,
      responseBody: { jsonrpc: "2.0", error: { code: -32601 } },
      requestBody: {
        params: {
          ref: { type: "ref/prompt", name: "hello-prompt" },
          argument: { name: "value" },
        },
      },
    });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
      details: {
        completionsCapabilityDeclared: false,
        errorCode: -32601,
        serverAnswered: true,
      },
    });
  });

  it("keeps a different modern protocol error as could-not-run", async () => {
    const serverUrl = await serve(createCompletionErrorHandler(-32603));
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: ["completions-capability-declared"],
      checkTimeout: 10_000,
    }).run();

    const check = result.checks.find(
      ({ id }) => id === "completions-capability-declared"
    );
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: {
        completionsCapabilityDeclared: false,
        errorCode: -32603,
        serverAnswered: true,
      },
    });
  });

  it("preserves completion-complete grading for modern HTTP -32602", async () => {
    const serverUrl = await serve(
      createCompletionErrorHandler(-32602, {
        declareCompletions: true,
        status: 404,
      })
    );
    const completionResponses: Array<{
      status: number;
      body: unknown;
    }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const requestBody: unknown = await request.clone().json();
      const response = await fetch(request);
      if (
        typeof requestBody === "object" &&
        requestBody !== null &&
        "method" in requestBody &&
        requestBody.method === "completion/complete"
      ) {
        completionResponses.push({
          status: response.status,
          body: await response
            .clone()
            .json()
            .catch(() => undefined),
        });
      }
      return response;
    };
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: ["completion-complete"],
      fetchFn,
      checkTimeout: 10_000,
    }).run();

    const check = result.checks.find(({ id }) => id === "completion-complete");
    expect(completionResponses).toHaveLength(1);
    expect(completionResponses[0]).toMatchObject({
      status: 404,
      body: { error: { code: -32602 } },
    });
    expect(check).toMatchObject({ status: "failed" });
  });
});
