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

  it("skips a schema with a regex keyword, so a server's pattern cannot stall the check", () => {
    const pathological = { type: "string", pattern: "^(a+)+$" };
    const started = performance.now();
    for (const inputSchema of [
      { type: "object", properties: { q: pathological } },
      { type: "object", patternProperties: { "^(a+)+$": {} } },
      {
        type: "object",
        $defs: { q: pathological },
        properties: { q: { $ref: "#/$defs/q" } },
      },
      { type: "object", properties: { q: { type: "string", format: "url" } } },
    ]) {
      expect(
        invalidArgumentPaths({
          arguments: { q: `${"a".repeat(40)}!`, ["a".repeat(40) + "!"]: 1 },
          inputSchema,
        })
      ).toBeUndefined();
    }
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("checks a schema whose instance data holds a format or pattern key", () => {
    for (const q of [
      { type: "object", const: { format: "x" } },
      { type: "object", default: { format: "x", pattern: "^(a+)+$" } },
      { enum: [{ pattern: "x" }], examples: [{ format: "x" }] },
    ]) {
      expect(
        invalidArgumentPaths({
          arguments: { q: 1 },
          inputSchema: { type: "object", properties: { q } },
        })
      ).toEqual(["q"]);
    }
  });

  it("still skips a real pattern nested under $defs, items or a property named default", () => {
    const pathological = { type: "string", pattern: "^(a+)+$" };
    for (const inputSchema of [
      { type: "object", $defs: { deep: { items: pathological } } },
      {
        type: "object",
        properties: { q: { type: "array", items: pathological } },
      },
      { type: "object", properties: { default: pathological } },
      { type: "object", properties: { q: { anyOf: [{ not: pathological }] } } },
    ]) {
      expect(
        invalidArgumentPaths({ arguments: { q: ["a"] }, inputSchema })
      ).toBeUndefined();
    }
  });

  it("skips a schema with a reference, so shared references cannot blow up the check", () => {
    const $defs: Record<string, unknown> = { s0: { type: "object" } };
    for (let n = 1; n <= 26; n++) {
      const previous = { $ref: `#/$defs/s${n - 1}` };
      $defs[`s${n}`] = { allOf: [previous, previous] };
    }
    const started = performance.now();
    expect(
      invalidArgumentPaths({
        arguments: {},
        inputSchema: { $defs, $ref: "#/$defs/s26" },
      })
    ).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(500);
    for (const key of ["$dynamicRef", "$recursiveRef"]) {
      expect(
        invalidArgumentPaths({
          arguments: { q: 1 },
          inputSchema: {
            type: "object",
            properties: { q: { [key]: "#" } },
          },
        })
      ).toBeUndefined();
    }
  });

  it("skips a schema and arguments whose product is over the work budget", () => {
    const properties = Object.fromEntries(
      Array.from({ length: 150 }, (_, i) => [`p${i}`, { type: "string" }])
    );
    const inputSchema = {
      type: "object",
      properties: { ...properties, list: { type: "array" } },
    };
    expect(invalidArgumentPaths({ arguments: { p0: 1 }, inputSchema })).toEqual(
      ["p0"]
    );
    expect(
      invalidArgumentPaths({
        arguments: { p0: 1, list: Array.from({ length: 1_500 }, () => 0) },
        inputSchema,
      })
    ).toBeUndefined();
    expect(
      invalidArgumentPaths({
        arguments: { query: 1, tags: Array.from({ length: 2_001 }, () => 0) },
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
        },
      })
    ).toBeUndefined();
  });

  it("counts instance data toward the work budget", () => {
    const list = Array.from({ length: 300 }, () => ({ a: 1 }));
    const started = performance.now();
    for (const items of [
      { enum: Array.from({ length: 3_000 }, (_, i) => ({ a: { b: [i] } })) },
      { const: Array.from({ length: 500 }, (_, i) => ({ a: i })) },
      { default: { deep: Array.from({ length: 600 }, () => [1]) } },
    ]) {
      expect(
        invalidArgumentPaths({
          arguments: { list },
          inputSchema: {
            type: "object",
            properties: { list: { type: "array", items } },
          },
        })
      ).toBeUndefined();
    }
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("skips a schema over 64 KiB of UTF-8", () => {
    const inputSchema = {
      ...schema,
      description: "é".repeat(33_000),
    };
    expect(
      invalidArgumentPaths({ arguments: { limit: 500 }, inputSchema })
    ).toBeUndefined();
    expect(
      invalidArgumentPaths({
        arguments: { limit: 500 },
        inputSchema: { ...schema, description: "é".repeat(30_000) },
      })
    ).toEqual(["limit", "query"]);
  });

  it("measures the argument cap in UTF-8 bytes", () => {
    const base = new TextEncoder().encode(
      JSON.stringify({ query: "", limit: 500 })
    ).length;
    const fits = Math.floor((32_768 - base) / 2);
    expect(
      invalidArgumentPaths({
        arguments: { query: "é".repeat(fits), limit: 500 },
        inputSchema: schema,
      })
    ).toEqual(["limit"]);
    expect(
      invalidArgumentPaths({
        arguments: { query: "é".repeat(fits + 1), limit: 500 },
        inputSchema: schema,
      })
    ).toBeUndefined();
  });

  it("reads keys of properties as argument names, not keywords", () => {
    expect(
      invalidArgumentPaths({
        arguments: { patternProperties: 1 },
        inputSchema: {
          type: "object",
          properties: { patternProperties: { type: "string" } },
        },
      })
    ).toEqual(["patternProperties"]);
  });

  it("checks an argument named pattern or format", () => {
    expect(
      invalidArgumentPaths({
        arguments: { pattern: 1, format: "a" },
        inputSchema: {
          type: "object",
          properties: {
            pattern: { type: "string" },
            format: { type: "string" },
          },
        },
      })
    ).toEqual(["pattern"]);
  });

  it("skips a schema or arguments too large to check in bounded time", () => {
    const wide = Object.fromEntries(
      Array.from({ length: 2_500 }, (_, i) => [`p${i}`, { type: "string" }])
    );
    expect(
      invalidArgumentPaths({
        arguments: { p0: 1 },
        inputSchema: { type: "object", properties: wide },
      })
    ).toBeUndefined();
    expect(
      invalidArgumentPaths({
        arguments: { query: "a".repeat(40_000), limit: 500 },
        inputSchema: schema,
      })
    ).toBeUndefined();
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

  it("records no check for a failed call whose schema has a pathological pattern", () => {
    const started = performance.now();
    const fields = describeMcpCall({
      tool: {
        inputSchema: jsonSchema({
          type: "object",
          properties: { q: { type: "string", pattern: "^(a+)+$" } },
        }),
      },
      arguments: { q: `${"a".repeat(40)}!` },
      result: failed,
    });
    expect(performance.now() - started).toBeLessThan(500);
    expect(fields).toEqual({ errorType: "tool_error", errorSource: "tool" });
  });
});
