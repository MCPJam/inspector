import { describe, expect, it } from "vitest";
import {
  describeMcpCall,
  markClientRefusal,
  outputSchemaError,
  type DescribeMcpCallInput,
} from "../src/mcp-client-manager/mcp-call-fields.js";
import {
  sameMcpDestination,
  type McpCallFacts,
  type McpCallTarget,
} from "../src/mcp-client-manager/mcp-call-target.js";
import { ToolResponseStreamEndedError } from "../src/mcp-client-manager/tool-response-stream.js";

const target: McpCallTarget = {
  mcpProtocolVersion: "2025-06-18",
  mcpTransport: "http",
  serverAddress: "mcp.example.com",
  serverPort: 443,
};

function toolWith(facts: Partial<McpCallFacts> & { codes?: number[] } = {}) {
  const { codes = [], ...rest } = facts;
  return {
    _mcpCallFacts: (): McpCallFacts => ({
      target,
      outputSchemaDeclared: false,
      wire: {
        errorCodes: new Set(codes),
        toolRequestSent: true,
        toolResultArrived: false,
      },
      ...rest,
    }),
  };
}

const call = (input: DescribeMcpCallInput) =>
  describeMcpCall({ tool: toolWith(), startedAt: 0, ...input });

const cause = (input: DescribeMcpCallInput) => {
  const { errorType, errorSource, authChallenge } = call(input);
  return {
    errorType,
    errorSource,
    ...(authChallenge ? { authChallenge } : {}),
  };
};

const coded = (code: unknown, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error("failed"), { code, ...extra });

describe("describeMcpCall identity", () => {
  it("returns the tool's target and no cause for a call that worked", () => {
    expect(call({ result: { content: [] } })).toEqual(target);
  });

  it("uses a passed target when no tool carries one", () => {
    expect(describeMcpCall({ target: { mcpTransport: "stdio" } })).toEqual({
      mcpTransport: "stdio",
    });
  });

  it("returns nothing, and does not throw, when reading the facts fails", () => {
    const tool = {
      _mcpCallFacts: () => {
        throw new Error("boom");
      },
    };
    expect(
      describeMcpCall({ tool, startedAt: 0, error: new Error("x") })
    ).toEqual({});
  });
});

describe("describeMcpCall rules", () => {
  it("rule 2: MCPJam's own refusal is _OTHER/client", () => {
    const result = markClientRefusal({ isError: true, content: [] });
    expect(cause({ result })).toEqual({
      errorType: "_OTHER",
      errorSource: "client",
    });
  });

  it.each([
    ["timeout", "timeout", "client"],
    ["aborted", "cancelled", "client"],
    ["input-required", "_OTHER", "client"],
    ["unreachable", "_OTHER", "transport"],
    ["failed", "tool_error", "tool"],
    ["expired", "tool_error", "tool"],
  ])("rule 3: a task that ended %s", (outcome, errorType, errorSource) => {
    const result = {
      isError: true,
      content: [],
      _meta: { "com.mcpjam/task": { outcome } },
    };
    expect(cause({ result })).toEqual({ errorType, errorSource });
  });

  it.each([
    ["http_401", "401", "transport", { kind: "http_401", status: 401 }],
    [
      "http_403_insufficient_scope",
      "403",
      "transport",
      { kind: "http_403_insufficient_scope", status: 403 },
    ],
    ["tool_result_meta", "tool_error", "tool", { kind: "tool_result_meta" }],
  ] as const)(
    "rule 4: a challenge the caller passes (%s)",
    (source, errorType, errorSource, authChallenge) => {
      const replaced = { isError: true, content: [] };
      for (const outcome of [
        {},
        { result: replaced },
        { error: new Error("x") },
      ]) {
        expect(cause({ ...outcome, challenge: { source } })).toEqual({
          errorType,
          errorSource,
          authChallenge,
        });
      }
    }
  );

  it("rule 5: any other isError result, with its _meta challenge", () => {
    expect(cause({ result: { isError: true, content: [] } })).toEqual({
      errorType: "tool_error",
      errorSource: "tool",
    });
    const result = {
      isError: true,
      content: [],
      _meta: { "mcp/www_authenticate": ['Bearer error="invalid_token"'] },
    };
    expect(cause({ result })).toEqual({
      errorType: "tool_error",
      errorSource: "tool",
      authChallenge: { kind: "tool_result_meta" },
    });
  });

  it("rules 6 and 7: the caller's signal tells a timeout from a cancel", () => {
    const timedOut = new AbortController();
    timedOut.abort(new DOMException("late", "TimeoutError"));
    const timeoutCode = coded("REQUEST_TIMEOUT");
    expect(cause({ error: timeoutCode, signal: timedOut.signal })).toEqual({
      errorType: "timeout",
      errorSource: "client",
    });
    const cancelled = new AbortController();
    cancelled.abort();
    expect(cause({ error: timeoutCode, signal: cancelled.signal })).toEqual({
      errorType: "cancelled",
      errorSource: "client",
    });
    const abort = Object.assign(new Error("stop"), { name: "AbortError" });
    expect(cause({ error: abort })).toEqual({
      errorType: "cancelled",
      errorSource: "client",
    });
  });

  it("rule 8: the manager's output-schema raise, even under a wrapper", () => {
    const error = new Error("wrapped", { cause: outputSchemaError("bad") });
    expect(cause({ error })).toEqual({
      errorType: "output_schema_error",
      errorSource: "client",
    });
  });

  it("rule 9: a response stream that ended is a closed connection", () => {
    expect(cause({ error: new ToolResponseStreamEndedError() })).toEqual({
      errorType: "connection_closed",
      errorSource: "transport",
    });
  });

  it("rule 10: a code an answer from this server explains is the server's", () => {
    const tool = toolWith({ codes: [-32602, 404] });
    for (const code of [-32602, 404]) {
      expect(
        describeMcpCall({ tool, startedAt: 0, error: coded(code) })
      ).toMatchObject({ errorType: String(code), errorSource: "server" });
    }
    // Found through the cause chain.
    const error = new Error("outer", { cause: coded(-32602) });
    expect(describeMcpCall({ tool, startedAt: 0, error })).toMatchObject({
      errorType: "-32602",
      errorSource: "server",
    });
  });

  it("rule 11a: without facts, a negative code reads as the server's", () => {
    expect(describeMcpCall({ error: coded(-32602) })).toEqual({
      errorType: "-32602",
      errorSource: "server",
    });
    // Without a start time the wire is not read either.
    expect(
      describeMcpCall({ tool: toolWith(), error: coded(-32602) })
    ).toMatchObject({ errorType: "-32602", errorSource: "server" });
  });

  it("rule 11b: an unexplained code on a tool with an output schema", () => {
    const wire = { errorCodes: new Set<number>() };
    const arrived = toolWith({
      outputSchemaDeclared: true,
      wire: { ...wire, toolRequestSent: true, toolResultArrived: true },
    });
    const neverSent = toolWith({
      outputSchemaDeclared: true,
      wire: { ...wire, toolRequestSent: false, toolResultArrived: false },
    });
    for (const tool of [arrived, neverSent]) {
      expect(
        describeMcpCall({ tool, startedAt: 0, error: coded(-32602) })
      ).toMatchObject({
        errorType: "output_schema_error",
        errorSource: "client",
      });
    }
  });

  it("rule 11c: otherwise an unexplained code is _OTHER/client", () => {
    const noSchema = toolWith({
      wire: {
        errorCodes: new Set(),
        toolRequestSent: true,
        toolResultArrived: true,
      },
    });
    const sentNoResult = toolWith({ outputSchemaDeclared: true });
    for (const tool of [noSchema, sentNoResult]) {
      expect(
        describeMcpCall({ tool, startedAt: 0, error: coded(-32600) })
      ).toMatchObject({ errorType: "_OTHER", errorSource: "client" });
    }
  });

  it("rule 12: a challenge read from the error precedes its HTTP status", () => {
    const error = coded("CLIENT_HTTP_AUTHENTICATION", {
      data: {
        status: 401,
        authChallenge: {
          source: "http_401",
          facets: {
            challengeHeader: "bearer",
            hasResourceMetadata: false,
            hasScope: false,
            hasErrorParams: false,
          },
        },
      },
    });
    expect(cause({ error })).toEqual({
      errorType: "401",
      errorSource: "transport",
      authChallenge: { kind: "http_401", status: 401 },
    });
    const scope = Object.assign(new Error("scope"), {
      name: "InsufficientScopeError",
    });
    expect(cause({ error: scope })).toMatchObject({
      errorType: "403",
      authChallenge: { kind: "http_403_insufficient_scope", status: 403 },
    });
  });

  it("rule 13: a 2025 HTTP error whose body is a JSON-RPC error", () => {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      error: { code: -32602, message: "Invalid params" },
    });
    const error = coded("CLIENT_HTTP_NOT_IMPLEMENTED", {
      data: { status: 400, text: body },
    });
    expect(cause({ error })).toEqual({
      errorType: "-32602",
      errorSource: "server",
    });
    const plain = coded("CLIENT_HTTP_NOT_IMPLEMENTED", {
      data: { status: 400, text: "Bad Request" },
    });
    expect(cause({ error: plain })).toEqual({
      errorType: "400",
      errorSource: "transport",
    });
  });

  it("rules 14 and 15: the client's timeout and a closed connection", () => {
    expect(cause({ error: coded("REQUEST_TIMEOUT") })).toEqual({
      errorType: "timeout",
      errorSource: "client",
    });
    const timeout = Object.assign(new Error("t"), { name: "TimeoutError" });
    expect(cause({ error: timeout })).toEqual({
      errorType: "timeout",
      errorSource: "client",
    });
    expect(cause({ error: coded("CONNECTION_CLOSED") })).toEqual({
      errorType: "connection_closed",
      errorSource: "transport",
    });
  });

  it("rule 16: an HTTP status anywhere in the chain", () => {
    expect(cause({ error: coded("X", { data: { status: 502 } }) })).toEqual({
      errorType: "502",
      errorSource: "transport",
    });
    expect(
      cause({ error: Object.assign(new Error("s"), { statusCode: 503 }) })
    ).toEqual({
      errorType: "503",
      errorSource: "transport",
    });
    // A positive code no answer explains is an HTTP status, not the server's.
    expect(cause({ error: coded(404) })).toEqual({
      errorType: "404",
      errorSource: "transport",
    });
  });

  it("rule 17: a string code, by who raises it", () => {
    const refused = new Error("connect failed", {
      cause: coded("ECONNREFUSED"),
    });
    expect(cause({ error: refused })).toEqual({
      errorType: "ECONNREFUSED",
      errorSource: "transport",
    });
    for (const code of ["UND_ERR_SOCKET", "SEND_FAILED", "NOT_CONNECTED"]) {
      expect(cause({ error: coded(code) }).errorSource).toBe("transport");
    }
    expect(cause({ error: coded("INVALID_RESULT") })).toEqual({
      errorType: "INVALID_RESULT",
      errorSource: "client",
    });
  });

  it("rule 18: a standard error name, else _OTHER", () => {
    expect(cause({ error: new TypeError("t") })).toEqual({
      errorType: "TypeError",
      errorSource: "client",
    });
    expect(cause({ error: new Error("plain") })).toEqual({
      errorType: "_OTHER",
      errorSource: "client",
    });
    expect(cause({ error: "a string" })).toEqual({
      errorType: "_OTHER",
      errorSource: "client",
    });
  });

  it("walks at most five causes", () => {
    let error: Error = coded("ECONNREFUSED");
    for (let i = 0; i < 5; i += 1)
      error = new Error(`wrap ${i}`, { cause: error });
    expect(cause({ error }).errorType).toBe("ECONNREFUSED");
    error = new Error("one more", { cause: error });
    expect(cause({ error }).errorType).toBe("_OTHER");
  });

  it("unwraps an era-negotiation wrapper before reading the cause", () => {
    const error = Object.assign(new Error("negotiation failed"), {
      code: "ERA_NEGOTIATION_FAILED",
      data: { cause: coded("ECONNREFUSED") },
    });
    expect(cause({ error })).toEqual({
      errorType: "ECONNREFUSED",
      errorSource: "transport",
    });
  });
});

describe("sameMcpDestination", () => {
  const stdio = { command: "node", args: ["./server.js"], cwd: "/srv/a" };

  it("matches the same URL, or the same stdio command, args and folder", () => {
    expect(
      sameMcpDestination({ url: "http://a/mcp" }, { url: "http://a/mcp" })
    ).toBe(true);
    expect(sameMcpDestination(stdio, { ...stdio })).toBe(true);
  });

  it("tells apart another URL, folder, args or transport", () => {
    expect(
      sameMcpDestination({ url: "http://a/mcp" }, { url: "http://b/mcp" })
    ).toBe(false);
    expect(sameMcpDestination(stdio, { ...stdio, cwd: "/srv/b" })).toBe(false);
    expect(sameMcpDestination(stdio, { ...stdio, args: [] })).toBe(false);
    expect(sameMcpDestination(stdio, { url: "http://a/mcp" })).toBe(false);
  });
});
