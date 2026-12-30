/** events-1 against `sdk/verification/Conformance/Events1.lean`. */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { events1 } from "../../src/events-conformance/rules/events-1.js";
import {
  descriptorChange,
  schemaChange,
} from "../../src/events-conformance/rules/schema-change.js";
import { replayRuleTable } from "./events-rule-table.js";
import { loadFixtureTable } from "./lean-table.js";

const Change = z.enum(["none", "additive", "other"]);
const Fields = z.array(
  z.strictObject({ name: z.string(), type: z.string(), required: z.boolean() })
);

replayRuleTable(
  events1,
  z.strictObject({
    opened: z.boolean(),
    change: Change,
    after: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("event") }),
      z.strictObject({
        kind: z.literal("terminated"),
        code: z.number().nullable(),
      }),
      z.strictObject({ kind: z.literal("nothing") }),
    ]),
  })
);

const { schemas } = loadFixtureTable(
  "events-1.json",
  z.object({
    schemas: z.array(
      z.strictObject({
        id: z.string(),
        before: Fields,
        after: Fields,
        expected: Change,
      })
    ),
  })
);

/** The model's fields as the JSON Schema a descriptor carries. */
const jsonSchema = (fields: z.infer<typeof Fields>) => ({
  type: "object",
  properties: Object.fromEntries(
    fields.map(({ name, type }) => [name, { type }])
  ),
  required: fields.filter((field) => field.required).map(({ name }) => name),
});

describe("what counts as a purely additive change", () => {
  it.each(schemas)("$id", ({ before, after, expected }) => {
    expect(schemaChange(jsonSchema(before), jsonSchema(after))).toBe(expected);
    // Either schema of the descriptor, and at any depth.
    for (const key of ["inputSchema", "payloadSchema"]) {
      const nest = (fields: z.infer<typeof Fields>) => ({
        [key]: { type: "object", properties: { inner: jsonSchema(fields) } },
      });
      expect(descriptorChange(nest(before), nest(after))).toBe(expected);
    }
  });

  it("reads anything it does not model as another change", () => {
    const schema = { type: "object", properties: { a: { type: "string" } } };
    const added = {
      ...schema,
      properties: { ...schema.properties, b: { type: "string" } },
    };
    const type = { delivery: ["push"], payloadSchema: schema };
    expect(descriptorChange(type, { ...type, payloadSchema: added })).toBe(
      "additive"
    );
    expect(
      descriptorChange(type, {
        delivery: ["push", "poll"],
        payloadSchema: added,
      })
    ).toBe("other");
    expect(
      schemaChange(schema, { ...added, additionalProperties: false })
    ).toBe("other");
    expect(schemaChange(schema, undefined)).toBe("other");
    // JSON Schema can require a name that is not among the properties.
    const external = { ...schema, required: ["external"] };
    expect(schemaChange(schema, external)).toBe("other");
    expect(schemaChange(schema, { ...added, ...external })).toBe("other");
    expect(schemaChange(external, { ...added, required: ["external"] })).toBe(
      "additive"
    );
    // Text for people is not part of the contract.
    expect(descriptorChange(type, { ...type, description: "new words" })).toBe(
      "none"
    );
  });
});
