/**
 * The argument paths of one failed tool call that break the tool's input
 * schema, recorded on its span as `invalidArguments`. A path is a top-level
 * argument name, as the backend's stored-schema check names it, so the two
 * checks group the same calls together.
 */

import { validateAgainstSchema } from "@mcpjam/evaluators/internal/predicates/schema-validation";

/** MCPJam's account selector on a tool several accounts share. */
const LINK_ID = "link_id";
/** The backend keeps a list of at most 8 paths of 1-128 characters. */
const MAX_PATHS = 8;
const MAX_PATH_CHARS = 128;
/**
 * The check runs on the server's event loop with a schema the MCP server
 * wrote, so it skips any call whose work it cannot bound. With no regex and
 * no reference, the engine applies each subschema at most once to each
 * argument value, so its work grows with schema nodes times argument values
 * (`uniqueItems` compares values in pairs, hence the cap on values alone).
 */
const MAX_SCHEMA_NODES = 5_000;
/** One upper bound on anything the counts miss. */
const MAX_SCHEMA_BYTES = 65_536;
const MAX_ARGUMENT_VALUES = 2_000;
const MAX_WORK = 200_000;
const MAX_ARGUMENT_BYTES = 32_768;

// The engine names the property in its message when the failure sits on the
// arguments object itself rather than under one argument.
const NAMED_AT_ROOT = [
  /^Instance does not have required property "(.*)"\.$/,
  /^Property "(.*)" does not match (?:additional|unevaluated) properties schema\.$/,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The first segment of a JSON pointer such as `#/filter/limit`. */
function topSegment(at: string): string | undefined {
  const segment = at.replace(/^#?\//, "").split("/")[0];
  if (!segment || segment === "#") return undefined;
  const unescaped = segment.replace(/~1/g, "/").replace(/~0/g, "~");
  try {
    return decodeURIComponent(unescaped);
  } catch {
    return unescaped;
  }
}

/** Whether the schema declares `link_id`, through `allOf`/`anyOf`/`oneOf` too. */
function declaresLinkId(schema: unknown, depth = 0): boolean {
  if (!isRecord(schema) || depth > 8) return false;
  if (
    isRecord(schema.properties) &&
    Object.prototype.hasOwnProperty.call(schema.properties, LINK_ID)
  ) {
    return true;
  }
  return ["allOf", "anyOf", "oneOf"].some(
    (key) =>
      Array.isArray(schema[key]) &&
      (schema[key] as unknown[]).some((part) => declaresLinkId(part, depth + 1))
  );
}

/** Keywords whose value is instance data, never a subschema. */
const INSTANCE_DATA_KEYS = new Set([
  "enum",
  "const",
  "default",
  "examples",
  "example",
]);
/**
 * The engine resolves references with no cache, so a reference used twice per
 * level costs 2^levels calls from a small schema.
 */
const REFERENCE_KEYS = ["$ref", "$dynamicRef", "$recursiveRef"];
/** Keywords whose value maps names to subschemas. */
const SCHEMA_MAP_KEYS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
  "dependencies",
]);

/**
 * How many values the schema holds, its instance data (`enum`, `const`,
 * `default`, `examples`) included since the engine compares that data with
 * each argument value, or `undefined` when it cannot be checked in bounded
 * time: a regex keyword (`pattern`, `patternProperties`, `format`) in any
 * subschema, since the engine runs regexes on the event loop and a
 * server-written one such as `^(a+)+$` can take seconds; a reference; or more
 * than `MAX_SCHEMA_NODES` values. Instance data is not a subschema, and the
 * keys of `properties` are names, so a `format` key in either is not a
 * keyword.
 */
function schemaNodes(schema: Record<string, unknown>): number | undefined {
  type Kind = "schema" | "names" | "data";
  const pending: Array<{ node: unknown; kind: Kind }> = [
    { node: schema, kind: "schema" },
  ];
  let nodes = 0;
  while (pending.length > 0) {
    const { node, kind } = pending.pop()!;
    if (++nodes > MAX_SCHEMA_NODES) return undefined;
    if (!node || typeof node !== "object") continue;
    // Array items and the values of a name map are subschemas; anything
    // under instance data is more data.
    if (kind !== "schema" || Array.isArray(node)) {
      const inner: Kind = kind === "data" ? "data" : "schema";
      for (const part of Object.values(node)) {
        pending.push({ node: part, kind: inner });
      }
      continue;
    }
    const record = node as Record<string, unknown>;
    if (
      typeof record.pattern === "string" ||
      typeof record.format === "string" ||
      isRecord(record.patternProperties) ||
      REFERENCE_KEYS.some((key) => key in record)
    ) {
      return undefined;
    }
    for (const [key, value] of Object.entries(record)) {
      const inner: Kind = INSTANCE_DATA_KEYS.has(key)
        ? "data"
        : SCHEMA_MAP_KEYS.has(key) && isRecord(value)
          ? "names"
          : "schema";
      pending.push({ node: value, kind: inner });
    }
  }
  return nodes;
}

/** How many values the arguments hold, or `undefined` past `MAX_ARGUMENT_VALUES`. */
function argumentValues(args: Record<string, unknown>): number | undefined {
  const pending: unknown[] = [args];
  let values = 0;
  while (pending.length > 0) {
    const value = pending.pop();
    if (++values > MAX_ARGUMENT_VALUES) return undefined;
    if (value && typeof value === "object") {
      pending.push(...Object.values(value));
    }
  }
  return values;
}

function utf8Bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function withoutLinkId(
  schema: Record<string, unknown>
): Record<string, unknown> {
  const properties = isRecord(schema.properties)
    ? { ...schema.properties }
    : {};
  delete properties[LINK_ID];
  const required = Array.isArray(schema.required)
    ? schema.required.filter((name) => name !== LINK_ID)
    : schema.required;
  return { ...schema, properties, required };
}

export type InvalidArgumentsInput = {
  arguments: unknown;
  /** The input schema the model was given, as JSON Schema. */
  inputSchema: unknown;
  /**
   * Whether MCPJam added `link_id` to this schema (a tool several accounts
   * share). Unknown when only stored arguments are at hand: `link_id` is then
   * the server's only when its schema declares it.
   */
  linkIdAdded?: boolean;
};

/**
 * Sorted paths, `[]` when the arguments pass, or `undefined` when they could
 * not be checked: no usable schema, a schema with a regex keyword or a
 * reference, a schema and arguments too large to check in bounded time, a
 * dialect the engine cannot read, or a failure that names no argument. Never
 * throws.
 */
export function invalidArgumentPaths(
  input: InvalidArgumentsInput
): string[] | undefined {
  try {
    if (!isRecord(input.inputSchema) || !isRecord(input.arguments)) {
      return undefined;
    }
    const nodes = schemaNodes(input.inputSchema);
    const values = argumentValues(input.arguments);
    if (
      nodes === undefined ||
      values === undefined ||
      nodes * values > MAX_WORK ||
      utf8Bytes(input.arguments) > MAX_ARGUMENT_BYTES ||
      utf8Bytes(input.inputSchema) > MAX_SCHEMA_BYTES
    ) {
      return undefined;
    }
    let schema = input.inputSchema;
    const args = { ...input.arguments };
    if (input.linkIdAdded === true) {
      schema = withoutLinkId(schema);
      delete args[LINK_ID];
    } else if (input.linkIdAdded === undefined && !declaresLinkId(schema)) {
      delete args[LINK_ID];
    }

    const validation = validateAgainstSchema(schema, args);
    if (validation.outcome === "valid") return [];
    if (validation.outcome !== "invalid") return undefined;
    const paths = new Set<string>();
    for (const violation of validation.violations) {
      const named = NAMED_AT_ROOT.map((pattern) =>
        violation.message.match(pattern)
      ).find(Boolean)?.[1];
      const path = topSegment(violation.at) ?? named;
      if (path !== undefined) paths.add(path);
    }
    const kept = [...paths]
      .filter((path) => path.length >= 1 && path.length <= MAX_PATH_CHARS)
      .sort()
      .slice(0, MAX_PATHS);
    return kept.length > 0 ? kept : undefined;
  } catch {
    return undefined;
  }
}
