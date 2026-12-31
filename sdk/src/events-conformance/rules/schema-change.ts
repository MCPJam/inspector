/**
 * What changed between two descriptors of one event type. The Lean model is
 * `change` in `sdk/verification/Conformance/Events1.lean`; this reads the same
 * definition off JSON Schema, and calls whatever it does not model `other`.
 */
import { stableStringifyJson } from "../../widget-runtime/json-utils.js";
import { isRecord } from "./reading.js";

/** `additive`: the type gained optional fields and is otherwise as it was. */
export type SchemaChange = "none" | "additive" | "other";

function same(a: unknown, b: unknown): boolean {
  return stableStringifyJson(a ?? null) === stableStringifyJson(b ?? null);
}

function worst(changes: readonly SchemaChange[]): SchemaChange {
  if (changes.includes("other")) return "other";
  return changes.includes("additive") ? "additive" : "none";
}

/** An object schema split into its fields and everything else. */
function readSchema(schema: unknown) {
  if (!isRecord(schema)) return undefined;
  const { properties, required, ...rest } = schema;
  return {
    fields: isRecord(properties) ? properties : {},
    /** In any order. JSON Schema lets it name what is no property. */
    required: Array.isArray(required) ? [...required].sort() : [],
    rest,
  };
}

export function schemaChange(before: unknown, after: unknown): SchemaChange {
  if (same(before, after)) return "none";
  const old = readSchema(before);
  const now = readSchema(after);
  if (!old || !now || !same(old.rest, now.rest)) return "other";
  if (!same(old.required, now.required)) return "other";
  const names = new Set([
    ...Object.keys(old.fields),
    ...Object.keys(now.fields),
  ]);
  return worst(
    [...names].map((name): SchemaChange => {
      if (!Object.hasOwn(now.fields, name)) return "other";
      if (!Object.hasOwn(old.fields, name))
        return now.required.includes(name) ? "other" : "additive";
      return schemaChange(old.fields[name], now.fields[name]);
    })
  );
}

/** The change a subscription can feel: its schemas and its delivery modes. */
export function descriptorChange(
  before: Record<string, unknown>,
  after: Record<string, unknown>
): SchemaChange {
  const modes = (descriptor: Record<string, unknown>) =>
    Array.isArray(descriptor.delivery) ? [...descriptor.delivery].sort() : [];
  return worst([
    schemaChange(before.inputSchema, after.inputSchema),
    schemaChange(before.payloadSchema, after.payloadSchema),
    same(modes(before), modes(after)) ? "none" : "other",
  ]);
}
