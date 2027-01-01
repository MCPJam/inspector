import { describe, expect, it } from "vitest";
import {
  buildParametersFromFields,
  generateFormFieldsFromSchema,
} from "../tool-form";

const pick = (schema: any, value: string) =>
  buildParametersFromFields(
    generateFormFieldsFromSchema(schema).map((f) => ({ ...f, value })),
  );

describe("enum fields keep the schema's value types", () => {
  it("sends a number for an integer enum picked in the select", () => {
    const schema = {
      type: "object",
      properties: { level: { type: "integer", enum: [1, 2, 3] } },
      required: ["level"],
    };
    expect(pick(schema, "2")).toEqual({ level: 2 });
  });

  it("sends a number for a oneOf/const enum, picked or default", () => {
    const schema = {
      type: "object",
      properties: {
        priority: {
          type: "integer",
          oneOf: [
            { const: 1, title: "Low" },
            { const: 2, title: "High" },
          ],
        },
      },
      required: ["priority"],
    };
    expect(
      buildParametersFromFields(generateFormFieldsFromSchema(schema)),
    ).toEqual({ priority: 1 });
    expect(pick(schema, "2")).toEqual({ priority: 2 });
  });

  it("leaves string enums as strings", () => {
    const schema = {
      type: "object",
      properties: { color: { type: "string", enum: ["red", "blue"] } },
      required: ["color"],
    };
    expect(pick(schema, "blue")).toEqual({ color: "blue" });
  });
});
