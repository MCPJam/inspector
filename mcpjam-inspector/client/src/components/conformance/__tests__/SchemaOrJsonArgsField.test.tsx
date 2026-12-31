import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { SchemaOrJsonArgsField } from "../SchemaOrJsonArgsField";

const show = (schema?: Record<string, unknown>, valueJson = "") =>
  render(
    <SchemaOrJsonArgsField
      label="Arguments"
      schema={schema}
      valueJson={valueJson}
      onChangeJson={vi.fn()}
    />,
  ).container;

it.each([
  { type: "object" },
  { $schema: "x", type: "object", properties: {}, additionalProperties: false },
  { type: "object", properties: {}, required: [] },
])("shows nothing for a schema that takes no arguments: %j", (schema) => {
  expect(show(schema)).toBeEmptyDOMElement();
});

it.each([
  ["no schema", undefined, ""],
  ["saved arguments", { type: "object" }, '{"topic":"a"}'],
  ["an argument that is only required", { required: ["topic"] }, ""],
  ["a choice of schemas", { anyOf: [{ required: ["topic"] }] }, ""],
  ["open arguments", { type: "object", additionalProperties: true }, ""],
  ["a listed argument", { properties: { topic: { type: "string" } } }, ""],
])("keeps the field for %s", (_, schema, valueJson) => {
  show(schema, valueJson);
  expect(screen.getByText("Arguments")).toBeVisible();
});
