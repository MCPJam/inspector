import { describe, expect, it } from "vitest";
import { checkToolInputSchema } from "../../src/mcp-conformance/checks/tool-input-schema.js";

describe("tool input schema grading", () => {
  it.each([{ nullable: true }, { type: 42 }])(
    "grades a linked rule the same way as an inline rule: %j",
    (rule) => {
      const inline = { type: "object", properties: { name: rule } };
      const linked = {
        type: "object",
        properties: { name: { $ref: "#/$defs/name" } },
        $defs: { name: rule },
      };
      const expected = "type" in rule ? "invalid" : undefined;
      expect(checkToolInputSchema(inline)?.status).toBe(expected);
      expect(checkToolInputSchema(linked)?.status).toBe(expected);
    }
  );

  it("rejects a non-string dialect", () => {
    expect(checkToolInputSchema({ type: "object", $schema: 42 })).toMatchObject(
      {
        status: "invalid",
        reason: expect.stringContaining("$schema"),
      }
    );
  });

  it("resolves escaped pointers and boolean targets", () => {
    expect(
      checkToolInputSchema({
        type: "object",
        $ref: "#/$defs/a~1b%20c",
        $defs: { "a/b c": false },
      })
    ).toBeUndefined();
  });

  it("checks a dynamic reference against an embedded resource", () => {
    const schema = {
      type: "object",
      $id: "https://example.com/input.json",
      $defs: {
        child: { $id: "child.json", $dynamicAnchor: "node", type: "string" },
      },
    };
    expect(
      checkToolInputSchema({ ...schema, $dynamicRef: "child.json#node" })
    ).toBeUndefined();
    expect(
      checkToolInputSchema({ ...schema, $dynamicRef: "child.json#missing" })
        ?.status
    ).toBe("invalid");
  });

  it("checks local draft-07 definitions and fragment identifiers", () => {
    const schema = {
      type: "object",
      $schema: "http://json-schema.org/draft-07/schema#",
      definitions: { name: { $id: "#name", type: "string" } },
    };
    expect(checkToolInputSchema({ ...schema, $ref: "#name" })).toBeUndefined();
    expect(
      checkToolInputSchema({ ...schema, $ref: "#/definitions/missing" })?.status
    ).toBe("invalid");
  });

  it("ignores sibling applicators on Draft-07 reference objects", () => {
    const schema = {
      type: "object",
      definitions: { name: { type: "string" } },
      properties: {
        name: {
          $ref: "#/definitions/name",
          allOf: [{ $ref: "#/missing" }],
        },
      },
    };
    expect(
      checkToolInputSchema({
        ...schema,
        $schema: "http://json-schema.org/draft-07/schema#",
      })
    ).toBeUndefined();
    expect(checkToolInputSchema(schema)).toMatchObject({
      status: "invalid",
      reason: expect.stringContaining("#/missing"),
    });
  });

  it("ignores a sibling $id on a Draft-07 reference object", () => {
    const schema = {
      type: "object",
      $id: "https://example.com/root.json",
      definitions: { name: { type: "string" } },
      properties: {
        name: { $id: "child.json", $ref: "#/definitions/name" },
      },
    };
    expect(
      checkToolInputSchema({
        ...schema,
        $schema: "http://json-schema.org/draft-07/schema#",
      })
    ).toBeUndefined();
    expect(checkToolInputSchema(schema)?.status).toBe("invalid");
  });

  it.each([
    ["2020-12", "https://json-schema.org/draft/2020-12/schema", "$defs"],
    ["draft-07", "http://json-schema.org/draft-07/schema#", "definitions"],
    ["draft-07", "http://json-schema.org/draft-07/schema#", "$defs"],
  ])(
    "only follows links in %s %s %s once they are reached",
    (_draft, $schema, keyword) => {
      const schema = {
        type: "object",
        $schema,
        [keyword]: {
          first: { $ref: `#/${keyword}/second` },
          second: { $ref: `#/${keyword}/missing` },
          external: { $ref: "https://example.com/unavailable.json" },
        },
      };
      expect(checkToolInputSchema(schema)).toBeUndefined();
      const reached = {
        ...schema,
        properties: { name: { $ref: `#/${keyword}/first` } },
      };
      expect(checkToolInputSchema(reached)).toMatchObject({
        status: "invalid",
        reason: expect.stringContaining(`#/${keyword}/missing`),
      });
    }
  );

  it("resolves a local anchor declared in contentSchema", () => {
    expect(
      checkToolInputSchema({
        type: "object",
        properties: {
          encoded: {
            type: "string",
            contentMediaType: "application/json",
            contentSchema: { $anchor: "payload", type: "object" },
          },
          decoded: { $ref: "#payload" },
        },
      })
    ).toBeUndefined();
  });

  it("follows references inside contentSchema only when the schema is used as a target", () => {
    const encoded = {
      type: "string",
      contentSchema: { $anchor: "payload", $ref: "#/missing" },
    };
    expect(
      checkToolInputSchema({ type: "object", properties: { encoded } })
    ).toBeUndefined();
    expect(
      checkToolInputSchema({
        type: "object",
        properties: { encoded, decoded: { $ref: "#payload" } },
      })?.status
    ).toBe("invalid");
  });

  it("follows recursive local references without revisiting the same schema", () => {
    expect(
      checkToolInputSchema({
        type: "object",
        properties: { child: { $ref: "#/$defs/node" } },
        $defs: {
          node: {
            type: "object",
            properties: { child: { $ref: "#/$defs/node" } },
          },
        },
      })
    ).toBeUndefined();
  });

  it("treats references in sample data as ordinary values", () => {
    expect(
      checkToolInputSchema({
        type: "object",
        examples: [{ $ref: "#/missing" }],
      })
    ).toBeUndefined();
  });

  it("fails a broken local link even when an outside schema is unavailable", () => {
    expect(
      checkToolInputSchema({
        type: "object",
        properties: {
          first: { $ref: "https://example.com/first.json" },
          second: { $ref: "#/$defs/missing" },
        },
      })?.status
    ).toBe("invalid");
  });
});
