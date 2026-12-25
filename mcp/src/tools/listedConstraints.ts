import { z } from "zod";

const selectors = [
  ["study", "scenario"],
  ["goalId", "journey"],
  ["swarmRun", "wave"],
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Zod exports trim().min(1) and min(1) identically. Only the former
// rejects whitespace. Check the individual string once per schema, never
// the whole operation (which could have unrelated required inputs).
const nonblank = new WeakMap<z.ZodString, boolean>();

function requiresText(field: unknown): boolean {
  const string = field instanceof z.ZodOptional ? field.unwrap() : field;
  if (!(string instanceof z.ZodString)) return false;
  const known = nonblank.get(string);
  if (known !== undefined) return known;
  const required = !string.safeParse(" ").success;
  nonblank.set(string, required);
  return required;
}

/** Restore constraints lost when publishing a Zod object without its aliases. */
export function listedConstraints<T extends Record<string, unknown>>(
  schema: unknown,
  json: T
): T {
  const fields = json.properties;
  if (!(schema instanceof z.ZodObject) || !isRecord(fields)) return json;

  // These operations fold exactly one of the two names at execution.
  // Other inputs such as unpublish_study really do allow omission.
  const required = new Set(Array.isArray(json.required) ? json.required : []);
  for (const [current, legacy] of selectors) {
    const alias = fields[legacy];
    if (fields[current] && isRecord(alias) && alias.deprecated === true) {
      required.add(current);
    }
  }

  const properties = { ...fields };
  for (const [key, field] of Object.entries(fields)) {
    if (
      isRecord(field) &&
      field.type === "string" &&
      field.minLength === 1 &&
      field.pattern === undefined &&
      requiresText(schema.shape[key])
    ) {
      properties[key] = { ...field, pattern: "\\S" };
    }
  }
  return {
    ...json,
    properties,
    ...(required.size ? { required: [...required] } : {}),
  };
}
