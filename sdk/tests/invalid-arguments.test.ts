import { jsonSchema } from "ai";
import { describe, expect, it } from "vitest";
import { invalidArgumentPaths } from "../src/mcp-client-manager/invalid-arguments.js";
import {
  describeMcpCall,
  outputSchemaError,
} from "../src/mcp-client-manager/mcp-call-fields.js";

const schema = {
  type: "object",
  properties: {
    query: { type: "string" },
    limit: { type: "integer", maximum: 100 },
    filter: {
      type: "object",
      properties: { tag: { enum: ["open", "closed"] } },
    },
  },
  required: ["query"],
  additionalProperties: false,
};

const failed = { isError: true, content: [{ type: "text", text: "failed" }] };

describe("invalidArgumentPaths", () => {
  it("names the top-level argument of each violation, sorted", () => {
    expect(
      invalidArgumentPaths({
        arguments: { limit: 500, filter: { tag: "x" }, extra: 1 },
        inputSchema: schema,
      })
    ).toEqual(["extra", "filter", "limit", "query"]);
  });

  it("returns an empty list for arguments that pass", () => {
    expect(
      invalidArgumentPaths({ arguments: { query: "a" }, inputSchema: schema })
    ).toEqual([]);
  });

  it("returns nothing when the schema cannot be checked", () => {
    const exotic = {
      ...schema,
      $schema: "https://json-schema.org/draft/2019-09/schema",
    };
    expect(
      invalidArgumentPaths({ arguments: { limit: 500 }, inputSchema: exotic })
    ).toBeUndefined();
    expect(
      invalidArgumentPaths({
        arguments: { limit: 500 },
        inputSchema: undefined,
      })
    ).toBeUndefined();
    expect(
      invalidArgumentPaths({ arguments: "limit=500", inputSchema: schema })
    ).toBeUndefined();
  });

  it("keeps at most 8 paths", () => {
    const properties = Object.fromEntries(
      "abcdefghij".split("").map((name) => [name, { type: "string" }])
    );
    const args = Object.fromEntries(
      "abcdefghij".split("").map((name) => [name, 1])
    );
    expect(
      invalidArgumentPaths({
        arguments: args,
        inputSchema: { type: "object", properties },
      })
    ).toEqual(["a", "b", "c", "d", "e", "f", "g", "h"]);
  });

  it("drops the link_id MCPJam added, from the arguments and the schema", () => {
    const withSelector = {
      ...schema,
      properties: { ...schema.properties, link_id: { enum: ["acct-1"] } },
      required: ["query", "link_id"],
    };
    expect(
      invalidArgumentPaths({
        arguments: { query: "a", link_id: "acct-1" },
        inputSchema: withSelector,
        linkIdAdded: true,
      })
    ).toEqual([]);
    // A listed schema without it: the stored arguments still carry it.
    expect(
      invalidArgumentPaths({
        arguments: { query: "a", link_id: "acct-1" },
        inputSchema: schema,
      })
    ).toEqual([]);
  });

  it("keeps a link_id the tool's own schema declares", () => {
    const own = {
      type: "object",
      properties: { link_id: { type: "integer" } },
      required: ["link_id"],
    };
    expect(
      invalidArgumentPaths({ arguments: { link_id: "x" }, inputSchema: own })
    ).toEqual(["link_id"]);
  });

  it("keeps a link_id the tool's own schema declares inside allOf, anyOf or oneOf", () => {
    const own = { type: "integer" };
    for (const key of ["allOf", "anyOf", "oneOf"]) {
      const composed = {
        type: "object",
        // Not required: dropping link_id would hide its wrong type.
        [key]: [{ properties: { link_id: own } }],
      };
      expect(
        invalidArgumentPaths({
          arguments: { link_id: "x" },
          inputSchema: composed,
        })
      ).toEqual(["link_id"]);
    }
  });

  it("leaves link_id in the arguments of a tool MCPJam did not merge", () => {
    const closed = { ...schema, additionalProperties: false };
    expect(
      invalidArgumentPaths({
        arguments: { query: "a", link_id: "acct-1" },
        inputSchema: closed,
        linkIdAdded: false,
      })
    ).toEqual(["link_id"]);
  });
});

describe("describeMcpCall argument check", () => {
  const tool = { inputSchema: jsonSchema(schema) };

  it("checks a tool error result against the schema the model was given", () => {
    expect(
      describeMcpCall({
        tool,
        arguments: { query: "a", limit: 500 },
        result: failed,
      })
    ).toEqual({
      errorType: "tool_error",
      errorSource: "tool",
      invalidArguments: ["limit"],
    });
  });

  it("records an empty list when the arguments pass", () => {
    expect(
      describeMcpCall({ tool, arguments: { query: "a" }, result: failed })
    ).toMatchObject({ invalidArguments: [] });
  });

  it("checks an over-limit call the server answered with rate-limit text", () => {
    const rateLimited = {
      isError: true,
      content: [{ type: "text", text: "Rate limit exceeded" }],
    };
    expect(
      describeMcpCall({
        tool,
        arguments: { query: "a", limit: 500 },
        result: rateLimited,
      }).invalidArguments
    ).toEqual(["limit"]);
  });

  it("checks the server's -32602", () => {
    expect(
      describeMcpCall({
        tool,
        arguments: { query: "a", limit: 500 },
        error: Object.assign(new Error("Invalid params"), { code: -32602 }),
      })
    ).toEqual({
      errorType: "-32602",
      errorSource: "server",
      invalidArguments: ["limit"],
    });
  });

  it("uses a passed schema over the tool's", () => {
    expect(
      describeMcpCall({
        arguments: { query: "a", limit: 500 },
        inputSchema: schema,
        result: failed,
      }).invalidArguments
    ).toEqual(["limit"]);
  });

  it("checks no other failure", () => {
    const args = { query: "a", limit: 500 };
    const http429 = Object.assign(new Error("Too Many Requests"), {
      code: 429,
    });
    const signIn = {
      ...failed,
      _meta: { "mcp/www_authenticate": ['Bearer error="invalid_token"'] },
    };
    for (const outcome of [
      { error: http429 },
      { error: outputSchemaError("output broke the schema") },
      { result: signIn },
      { result: { content: [] } },
    ]) {
      expect(
        describeMcpCall({ tool, arguments: args, ...outcome })
      ).not.toHaveProperty("invalidArguments");
    }
  });

  it("drops link_id on a tool several accounts share", () => {
    const shared = {
      _connectionIds: ["acct-1", "acct-2"],
      inputSchema: jsonSchema({
        ...schema,
        properties: {
          ...schema.properties,
          link_id: { type: "string", enum: ["acct-1", "acct-2"] },
        },
        required: ["query", "link_id"],
      }),
    };
    expect(
      describeMcpCall({
        tool: shared,
        arguments: { query: "a", limit: 500, link_id: "acct-2" },
        result: failed,
      }).invalidArguments
    ).toEqual(["limit"]);
  });
});
