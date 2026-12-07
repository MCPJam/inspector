/**
 * The top-level arguments of one failed tool call that break the tool's input
 * schema, recorded on its span as `invalidArguments`, as the backend's
 * stored-schema check names them, so the two checks group the same calls.
 *
 * The check runs synchronously in the hosted process, with a schema the MCP
 * server wrote. A general JSON Schema validator there let a server stall the
 * event loop (a catastrophic `pattern`, a `$ref` chain, a huge `enum` copied
 * into every error message), so this checker reads only the root's
 * `properties`, `required` and `additionalProperties: false`, and per argument
 * only `type`, primitive `enum` and primitive `const`. It builds no messages,
 * never descends into an argument's value, and does work linear in the
 * arguments and the schema. Nested schemas, combinators, references, `pattern`
 * and `format` are not checked.
 */

/** MCPJam's account selector on a tool several accounts share. */
const LINK_ID = "link_id";
/** The backend keeps a list of at most 8 paths of 1-128 characters. */
const MAX_PATHS = 8;
const MAX_PATH_CHARS = 128;
/** Cheap early exits before any reading. */
const MAX_ARGUMENT_BYTES = 32_768;
const MAX_SCHEMA_BYTES = 65_536;
/** An `enum` or `type` list longer than this is not checked. */
const MAX_CANDIDATES = 100;

type Primitive = string | number | boolean | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isPrimitive(value: unknown): value is Primitive {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function has(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * The UTF-8 bytes of `JSON.stringify(value)`, counted piece by piece so a huge
 * value costs no more than `cap` bytes of work; `undefined` once over `cap`, or
 * for a value JSON would not carry as plain data.
 */
function jsonBytesWithin(value: unknown, cap: number): number | undefined {
  const encoder = new TextEncoder();
  const pending: unknown[] = [value];
  let total = 0;
  const add = (bytes: number) => (total += bytes) <= cap;
  // A UTF-16 unit takes at least one UTF-8 byte, so a long string is over
  // before it is encoded.
  const stringBytes = (text: string) =>
    text.length > cap - total
      ? Infinity
      : encoder.encode(JSON.stringify(text)).length;
  const omitted = (item: unknown) =>
    item === undefined ||
    typeof item === "function" ||
    typeof item === "symbol";

  while (pending.length > 0) {
    const item = pending.pop();
    let fits: boolean;
    if (item === null || typeof item === "boolean") {
      fits = add(item === false ? 5 : 4);
    } else if (typeof item === "number") {
      fits = add(JSON.stringify(item).length);
    } else if (typeof item === "string") {
      fits = add(stringBytes(item));
    } else if (Array.isArray(item)) {
      fits = add(2);
      for (let i = 0; fits && i < item.length; i++) {
        fits = add(i > 0 ? 1 : 0);
        pending.push(omitted(item[i]) ? null : item[i]);
      }
    } else if (
      typeof item === "object" &&
      typeof (item as { toJSON?: unknown }).toJSON !== "function"
    ) {
      fits = add(2);
      let first = true;
      for (const key in item) {
        if (!fits) break;
        if (!Object.prototype.hasOwnProperty.call(item, key)) continue;
        const entry = (item as Record<string, unknown>)[key];
        if (omitted(entry)) continue;
        fits = add((first ? 0 : 1) + stringBytes(key) + 1);
        first = false;
        pending.push(entry);
      }
    } else {
      return undefined;
    }
    if (!fits) return undefined;
  }
  return total;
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

/** Whether a value has one of the JSON Schema type names; unknown names give `undefined`. */
function hasType(value: unknown, name: string): boolean | undefined {
  switch (name) {
    case "string":
    case "boolean":
      return typeof value === name;
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return Number.isInteger(value);
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return isRecord(value);
    default:
      return undefined;
  }
}

/** Whether one argument breaks its property schema; `false` when unsure. */
function breaksProperty(value: unknown, schema: unknown): boolean {
  if (schema === false) return true;
  if (!isRecord(schema)) return false;

  const types =
    typeof schema.type === "string"
      ? [schema.type]
      : Array.isArray(schema.type) && schema.type.length <= MAX_CANDIDATES
        ? schema.type
        : [];
  if (types.length > 0) {
    const matches = types.map((name: unknown) =>
      typeof name === "string" ? hasType(value, name) : undefined
    );
    if (!matches.includes(undefined) && !matches.includes(true)) return true;
  }

  if (has(schema, "const") && isPrimitive(schema.const)) {
    if (value !== schema.const) return true;
  }

  const candidates = schema.enum;
  if (
    Array.isArray(candidates) &&
    candidates.length <= MAX_CANDIDATES &&
    candidates.every(isPrimitive) &&
    !candidates.some((candidate) => candidate === value)
  ) {
    return true;
  }
  return false;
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
 * Sorted top-level argument names, `[]` when none breaks what this checker
 * reads, or `undefined` when the call could not be checked: the root is not an
 * object schema with `properties`, the arguments are not an object, or either
 * is over its size cap. Never throws.
 */
export function invalidArgumentPaths(
  input: InvalidArgumentsInput
): string[] | undefined {
  try {
    const { inputSchema: schema, arguments: args } = input;
    if (!isRecord(schema) || !isRecord(args) || !isRecord(schema.properties)) {
      return undefined;
    }
    if (
      schema.type !== undefined &&
      schema.type !== "object" &&
      !(Array.isArray(schema.type) && schema.type.includes("object"))
    ) {
      return undefined;
    }
    if (
      jsonBytesWithin(args, MAX_ARGUMENT_BYTES) === undefined ||
      jsonBytesWithin(schema, MAX_SCHEMA_BYTES) === undefined
    ) {
      return undefined;
    }

    // MCPJam's selector is checked only when the server's own schema has it:
    // declared as a property, or required at the root.
    const skipLinkId =
      input.linkIdAdded === true ||
      (input.linkIdAdded === undefined &&
        !declaresLinkId(schema) &&
        !(Array.isArray(schema.required) && schema.required.includes(LINK_ID)));
    const properties = schema.properties;
    const invalid = new Set<string>();

    if (Array.isArray(schema.required)) {
      for (const name of schema.required) {
        if (typeof name !== "string") continue;
        if (skipLinkId && name === LINK_ID) continue;
        if (!has(args, name)) invalid.add(name);
      }
    }
    // Names a pattern would admit cannot be told without running a regex.
    const closed =
      schema.additionalProperties === false &&
      schema.patternProperties === undefined;
    for (const [name, value] of Object.entries(args)) {
      if (skipLinkId && name === LINK_ID) continue;
      if (!has(properties, name)) {
        if (closed) invalid.add(name);
        continue;
      }
      if (breaksProperty(value, properties[name])) invalid.add(name);
    }

    const kept = [...invalid]
      .filter((path) => path.length >= 1 && path.length <= MAX_PATH_CHARS)
      .sort()
      .slice(0, MAX_PATHS);
    return invalid.size > 0 && kept.length === 0 ? undefined : kept;
  } catch {
    return undefined;
  }
}
