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
  it("names each top-level argument that breaks the root schema, sorted", () => {
    expect(
      invalidArgumentPaths({
        arguments: { limit: "500", filter: "open", extra: 1 },
        inputSchema: schema,
      })
    ).toEqual(["extra", "filter", "limit", "query"]);
  });

  it("returns an empty list for arguments that pass", () => {
    expect(
      invalidArgumentPaths({ arguments: { query: "a" }, inputSchema: schema })
    ).toEqual([]);
  });

  it("returns nothing when the root is not an object schema with properties", () => {
    for (const inputSchema of [
      undefined,
      { type: "object" },
      { type: "object", allOf: [{ properties: { q: { type: "string" } } }] },
      { type: "string", properties: { q: { type: "string" } } },
    ]) {
      expect(
        invalidArgumentPaths({ arguments: { q: 1 }, inputSchema })
      ).toBeUndefined();
    }
    expect(
      invalidArgumentPaths({ arguments: "limit=500", inputSchema: schema })
    ).toBeUndefined();
  });

  it("checks required, type, primitive enum and const, and a closed root", () => {
    const inputSchema = {
      type: "object",
      properties: {
        name: { type: "string" },
        count: { type: "integer" },
        ratio: { type: "number" },
        note: { type: ["string", "null"] },
        state: { enum: ["open", "closed"] },
        kind: { const: "issue" },
        never: false,
      },
      required: ["name"],
      additionalProperties: false,
    };
    const check = (args: Record<string, unknown>) =>
      invalidArgumentPaths({ arguments: args, inputSchema });
    expect(check({ name: "a", count: 2, ratio: 2, note: null })).toEqual([]);
    expect(check({ count: 2 })).toEqual(["name"]);
    expect(check({ name: 1, count: 1.5, ratio: "1", note: 0 })).toEqual([
      "count",
      "name",
      "note",
      "ratio",
    ]);
    expect(check({ name: "a", state: "lost", kind: "pr" })).toEqual([
      "kind",
      "state",
    ]);
    expect(check({ name: "a", extra: 1, never: 1 })).toEqual([
      "extra",
      "never",
    ]);
  });

  it("does not check what it cannot read cheaply or exactly", () => {
    const inputSchema = {
      type: "object",
      properties: {
        many: { enum: Array.from({ length: 101 }, (_, i) => i) },
        nested: { enum: [{ a: 1 }] },
        shaped: { const: { a: 1 } },
        odd: { type: ["string", "custom"] },
        deep: { type: "object", properties: { x: { type: "string" } } },
        either: { anyOf: [{ type: "string" }] },
      },
      patternProperties: { "^x-": {} },
      additionalProperties: false,
    };
    expect(
      invalidArgumentPaths({
        arguments: {
          many: 500,
          nested: { a: 2 },
          shaped: { a: 2 },
          odd: 1,
          deep: { x: 1 },
          either: 1,
          "x-extra": 1,
          other: 1,
        },
        inputSchema,
      })
    ).toEqual([]);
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
      // The root is closed, so keeping link_id flags it; dropping it would not.
      const composed = {
        type: "object",
        properties: {},
        additionalProperties: false,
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

  it("keeps a link_id the root requires without declaring it", () => {
    const own = { type: "object", properties: {}, required: ["link_id"] };
    expect(invalidArgumentPaths({ arguments: {}, inputSchema: own })).toEqual([
      "link_id",
    ]);
    expect(
      invalidArgumentPaths({
        arguments: {},
        inputSchema: own,
        linkIdAdded: true,
      })
    ).toEqual([]);
  });

  it("reads keys of properties as argument names, not keywords", () => {
    expect(
      invalidArgumentPaths({
        arguments: { patternProperties: 1, pattern: 1, format: "a" },
        inputSchema: {
          type: "object",
          properties: {
            patternProperties: { type: "string" },
            pattern: { type: "string" },
            format: { type: "string" },
          },
        },
      })
    ).toEqual(["pattern", "patternProperties"]);
  });

  it("checks a schema whose instance data holds a format or pattern key", () => {
    for (const q of [
      { type: "object", const: { format: "x" } },
      { type: "object", default: { format: "x", pattern: "^(a+)+$" } },
      { type: "object", enum: [{ pattern: "x" }], examples: [{ format: "x" }] },
    ]) {
      expect(
        invalidArgumentPaths({
          arguments: { q: 1 },
          inputSchema: { type: "object", properties: { q } },
        })
      ).toEqual(["q"]);
    }
  });

  it("skips arguments or a schema over their UTF-8 size caps", () => {
    const base = new TextEncoder().encode(
      JSON.stringify({ query: "", limit: "500" })
    ).length;
    const fits = Math.floor((32_768 - base) / 2);
    expect(
      invalidArgumentPaths({
        arguments: { query: "é".repeat(fits), limit: "500" },
        inputSchema: schema,
      })
    ).toEqual(["limit"]);
    expect(
      invalidArgumentPaths({
        arguments: { query: "é".repeat(fits + 1), limit: "500" },
        inputSchema: schema,
      })
    ).toBeUndefined();
    expect(
      invalidArgumentPaths({
        arguments: { limit: "500" },
        inputSchema: { ...schema, description: "é".repeat(33_000) },
      })
    ).toBeUndefined();
    expect(
      invalidArgumentPaths({
        arguments: { limit: "500" },
        inputSchema: { ...schema, description: "é".repeat(30_000) },
      })
    ).toEqual(["limit", "query"]);
  });

  it("counts the schema's UTF-8 bytes exactly up to the cap", () => {
    const base = {
      type: "object",
      properties: { q: { type: "string" }, ü: { type: "integer" } },
      examples: [1.5, -0, null, true, false, 'é"\n', { a: [false] }],
      description: "",
    };
    const pad = 65_536 - new TextEncoder().encode(JSON.stringify(base)).length;
    const at = { ...base, description: "x".repeat(pad) };
    const over = { ...base, description: "x".repeat(pad + 1) };
    expect(
      invalidArgumentPaths({ arguments: { q: 1 }, inputSchema: at })
    ).toEqual(["q"]);
    expect(
      invalidArgumentPaths({ arguments: { q: 1 }, inputSchema: over })
    ).toBeUndefined();
  });

  describe("schemas that stalled a general validator return at once", () => {
    const pathological = { type: "string", pattern: "^(a+)+$" };
    const quickly = (inputSchema: unknown, args: Record<string, unknown>) => {
      const started = performance.now();
      const paths = invalidArgumentPaths({ arguments: args, inputSchema });
      expect(performance.now() - started).toBeLessThan(500);
      return paths;
    };

    it("a catastrophic pattern, at the root, nested or under $defs", () => {
      const evil = `${"a".repeat(40)}!`;
      for (const [inputSchema, q] of [
        [{ type: "object", properties: { q: pathological } }, evil],
        [
          { type: "object", properties: { q: { items: pathological } } },
          [evil],
        ],
        [
          {
            type: "object",
            properties: { q: { anyOf: [{ not: pathological }] } },
          },
          evil,
        ],
        [
          {
            type: "object",
            $defs: { q: pathological },
            properties: { q: { $ref: "#/$defs/q" } },
          },
          evil,
        ],
        [
          {
            type: "object",
            properties: { q: { type: "string", format: "url" } },
          },
          evil,
        ],
      ] as const) {
        expect(quickly(inputSchema, { q })).toEqual([]);
      }
      expect(
        quickly(
          {
            type: "object",
            properties: {},
            patternProperties: { "^(a+)+$": {} },
          },
          { [evil]: 1 }
        )
      ).toEqual([]);
    });

    it("an oversized examples array, counted only up to the cap", () => {
      const examples = Array.from({ length: 1_000_000 }, (_, i) => ({ i }));
      expect(
        quickly(
          { type: "object", properties: { q: { type: "string" } }, examples },
          { q: 1 }
        )
      ).toBeUndefined();
    });

    it("a 26-level chain of shared references", () => {
      const $defs: Record<string, unknown> = {
        s0: { type: "object", properties: {} },
      };
      for (let n = 1; n <= 26; n++) {
        const previous = { $ref: `#/$defs/s${n - 1}` };
        $defs[`s${n}`] = { allOf: [previous, previous] };
      }
      expect(quickly({ $defs, $ref: "#/$defs/s26" }, {})).toBeUndefined();
      expect(
        quickly(
          {
            type: "object",
            properties: { q: { $ref: "#/$defs/s26" } },
            $defs,
          },
          { q: {} }
        )
      ).toEqual([]);
      for (const key of ["$dynamicRef", "$recursiveRef"]) {
        expect(
          quickly(
            { type: "object", properties: { q: { [key]: "#" } } },
            { q: 1 }
          )
        ).toEqual([]);
      }
    });

    it("a big enum or deep const against a few hundred values", () => {
      const list = Array.from({ length: 300 }, () => ({ a: 1 }));
      for (const items of [
        { enum: Array.from({ length: 3_000 }, (_, i) => ({ a: { b: [i] } })) },
        { const: Array.from({ length: 500 }, (_, i) => ({ a: i })) },
        { default: { deep: Array.from({ length: 600 }, () => [1]) } },
      ]) {
        expect(
          quickly(
            {
              type: "object",
              properties: { list: { type: "array", items } },
            },
            { list }
          )
        ).toEqual([]);
      }
    });

    it("an enum of one 60 KiB string against 2,000 items", () => {
      expect(
        quickly(
          {
            type: "object",
            properties: {
              list: { type: "array", items: { enum: ["x".repeat(61_440)] } },
            },
          },
          { list: Array.from({ length: 2_000 }, () => "y") }
        )
      ).toEqual([]);
      expect(
        quickly(
          {
            type: "object",
            properties: { q: { enum: ["x".repeat(61_440)] } },
          },
          { q: "y" }
        )
      ).toEqual(["q"]);
    });
  });
});

describe("describeMcpCall argument check", () => {
  const tool = { inputSchema: jsonSchema(schema) };

  it("checks a tool error result against the schema the model was given", () => {
    expect(
      describeMcpCall({
        tool,
        arguments: { query: "a", limit: "500" },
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

  it("checks a call the server answered with rate-limit text", () => {
    const rateLimited = {
      isError: true,
      content: [{ type: "text", text: "Rate limit exceeded" }],
    };
    expect(
      describeMcpCall({
        tool,
        arguments: { query: "a", limit: "500" },
        result: rateLimited,
      }).invalidArguments
    ).toEqual(["limit"]);
  });

  it("checks the server's -32602", () => {
    expect(
      describeMcpCall({
        tool,
        arguments: { query: "a", limit: "500" },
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
        arguments: { query: "a", limit: "500" },
        inputSchema: schema,
        result: failed,
      }).invalidArguments
    ).toEqual(["limit"]);
  });

  it("checks no other failure", () => {
    const args = { query: "a", limit: "500" };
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
        arguments: { query: "a", limit: "500", link_id: "acct-2" },
        result: failed,
      }).invalidArguments
    ).toEqual(["limit"]);
  });

  it("checks a failed call whose schema has a pathological pattern at once", () => {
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
    expect(fields).toEqual({
      errorType: "tool_error",
      errorSource: "tool",
      invalidArguments: [],
    });
  });
});
