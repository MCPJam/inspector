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
 * wrote, so it skips any call whose work it cannot bound.
 */
const MAX_SCHEMA_NODES = 2_000;
const MAX_ARGUMENT_CHARS = 32_768;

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
/** Keywords whose value maps names to subschemas. */
const SCHEMA_MAP_KEYS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);

/**
 * Whether the schema can be checked in bounded time: no regex keyword
 * (`pattern`, `patternProperties`, `format`) in any subschema, since the
 * engine runs regexes on the event loop and a server-written one such as
 * `^(a+)+$` can take seconds, and at most `MAX_SCHEMA_NODES` objects and
 * arrays. Instance data such as `const` or `default` is not a subschema, so a
 * `format` key inside it is not a keyword.
 */
function boundedSchema(schema: Record<string, unknown>): boolean {
  const pending: Array<{ node: unknown; names?: true }> = [{ node: schema }];
  let nodes = 0;
  while (pending.length > 0) {
    const { node, names } = pending.pop()!;
    if (!node || typeof node !== "object") continue;
    if (++nodes > MAX_SCHEMA_NODES) return false;
    if (Array.isArray(node)) {
      pending.push(...node.map((part) => ({ node: part })));
      continue;
    }
    const record = node as Record<string, unknown>;
    if (names) {
      pending.push(...Object.values(record).map((part) => ({ node: part })));
      continue;
    }
    if (
      typeof record.pattern === "string" ||
      typeof record.format === "string" ||
      isRecord(record.patternProperties)
    ) {
      return false;
    }
    for (const [key, value] of Object.entries(record)) {
      if (INSTANCE_DATA_KEYS.has(key)) continue;
      pending.push(
        SCHEMA_MAP_KEYS.has(key) && isRecord(value)
          ? { node: value, names: true }
          : { node: value }
      );
    }
  }
  return true;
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
 * not be checked: no usable schema, a schema or arguments too large or with a
 * regex keyword to check in bounded time, a dialect the engine cannot read, or
 * a failure that names no argument. Never throws.
 */
export function invalidArgumentPaths(
  input: InvalidArgumentsInput
): string[] | undefined {
  try {
    if (!isRecord(input.inputSchema) || !isRecord(input.arguments)) {
      return undefined;
    }
    if (
      !boundedSchema(input.inputSchema) ||
      JSON.stringify(input.arguments).length > MAX_ARGUMENT_CHARS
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
