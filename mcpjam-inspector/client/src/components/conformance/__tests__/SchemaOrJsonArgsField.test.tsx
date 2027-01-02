import { useState } from "react";
import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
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

it("shows required fields first and keeps optional values when collapsed", () => {
  const schema = {
    properties: {
      topic: { type: "string", description: "Only matching events" },
      active: { type: "boolean" },
      project: { type: "string" },
    },
    required: ["project"],
  };
  function Form() {
    const [value, setValue] = useState('{"project":"demo"}');
    return (
      <SchemaOrJsonArgsField
        label="Subscription arguments"
        schema={schema}
        valueJson={value}
        onChangeJson={setValue}
      />
    );
  }
  render(<Form />);
  expect(screen.getByDisplayValue("demo")).toBeVisible();
  const topic = screen.getByPlaceholderText("Enter topic");
  expect(topic).not.toBeVisible();
  const toggle = screen.getByText("Show optional arguments (2)");
  fireEvent.click(toggle);
  expect(screen.getByText("Only matching events")).toBeVisible();
  expect(screen.getAllByText("(optional)")).toHaveLength(2);
  fireEvent.change(topic, { target: { value: "orders" } });
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "false" },
  });
  fireEvent.click(toggle);
  expect(topic).not.toBeVisible();
  fireEvent.click(screen.getByText("Raw JSON"));
  fireEvent.click(screen.getByText("Form"));
  expect(screen.getByDisplayValue("orders")).toBeVisible();
  expect(screen.getByRole("combobox")).toHaveValue("false");
});

it("reveals saved optional arguments on opening the form", () => {
  show({ properties: { topic: { type: "string" } } }, '{"topic":"orders"}');
  expect(screen.getByDisplayValue("orders")).toBeVisible();
});

it("sends an empty choice picked from the list", () => {
  const onChangeJson = vi.fn();
  render(
    <SchemaOrJsonArgsField
      label="Arguments"
      schema={{ properties: { mode: { type: "string", enum: ["", "fast"] } } }}
      valueJson='{"mode":"fast"}'
      onChangeJson={onChangeJson}
    />,
  );
  const empty = screen.getByRole<HTMLOptionElement>("option", {
    name: "(empty)",
  });
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: empty.value },
  });
  expect(JSON.parse(onChangeJson.mock.lastCall![0])).toEqual({ mode: "" });
});
