/**
 * Generates the Python API's protocol layer from the driver's protocol:
 *
 *   sdk/src/driver/protocol.schema.json  ->  src/mcpjam/_generated/protocol.py
 *
 * It emits a Pydantic model for every object schema (snake_case fields with
 * camelCase aliases) and, for every `Class.method`, an async method on a
 * `<Class>Methods` base that the hand-written classes in `mcpjam/_api.py`
 * extend. `--check` fails when the committed file is stale.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type Schema = {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  oneOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  description?: string;
  $defs?: Record<string, Schema>;
};

type Protocol = {
  protocolVersion: string;
  methods: Record<string, { params: Schema; result: Schema }>;
  constants?: Record<string, unknown>;
};

const here = dirname(fileURLToPath(import.meta.url));
const protocolPath = join(here, "..", "..", "sdk", "src", "driver", "protocol.schema.json");
const outputPath = join(here, "..", "src", "mcpjam", "_generated", "protocol.py");

/** Shapes that are references, not models. */
const HANDLE = "HandleRef";
const CALLBACK = "CallbackRef";
const PYTHON_RESERVED = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif",
  "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda",
  "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
  "self", "copy", "dict", "json", "list", "schema", "validate",
]);

// Pydantic rejects field names with a leading underscore, so MCP's `_meta`
// becomes `meta` (its alias keeps the wire name).
export const snake = (name: string) =>
  name
    .replace(/^[$_]+/, "")
    // One word in Python names: `deriveOAuthEmulation` is `derive_oauth_emulation`.
    .replace(/OAuth/g, "Oauth")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();

const pyName = (name: string) => {
  const s = snake(name);
  return PYTHON_RESERVED.has(s) ? `${s}_` : s;
};
const pascal = (name: string) =>
  name.replace(/(^|[_\s-])(\w)/g, (_m, _p, c: string) => c.toUpperCase()).replace(/^\$/, "");

const models = new Map<string, string>(); // name -> class source
const modelSchemas = new Map<string, string>(); // name -> canonical JSON of its schema
const modelOrder: string[] = [];
let defs: Record<string, Schema> = {};

const refName = (ref: string) => ref.replace("#/$defs/", "");

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item
  );

/** Whether `name` is new; throws when two different schemas would share it. */
function claimModelName(name: string, schema: Schema): boolean {
  const seen = modelSchemas.get(name);
  if (seen !== undefined && seen !== canonical(schema)) {
    throw new Error(`Two different schemas are both named ${name}; rename one in the driver protocol.`);
  }
  modelSchemas.set(name, canonical(schema));
  return seen === undefined;
}

function pyLiteral(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "True" : "False";
  if (value === null) return "None";
  return String(value);
}

/** Union aliases emitted for named discriminated unions, by name. */
const unionAliases = new Map<string, string>();

/**
 * A discriminated union (zod's `discriminatedUnion` emits `oneOf`): one model
 * per variant, named from its literal discriminator (`kind: "judge"` gives
 * `<Name>Judge`), plus a `<Name>` alias for the union.
 */
function variantHint(name: string, variant: Schema, index: number): string {
  const literal = Object.values(variant.properties ?? {}).find((prop) => typeof prop.const === "string")?.const;
  return `${name}${typeof literal === "string" ? pascal(literal) : index}`;
}

function unionOf(name: string, variants: Schema[]): string {
  const parts = variants.map((variant, index) => typeOf(variant, variantHint(name, variant, index)));
  unionAliases.set(name, `${name} = ${parts.join(" | ")}`);
  return name;
}

/** The Python annotation for a schema, emitting models as needed. */
function typeOf(schema: Schema, nameHint: string): string {
  if (schema.$ref) {
    const name = refName(schema.$ref);
    if (name === HANDLE) return "Remote";
    if (name === CALLBACK) return "Callable[..., Any]";
    const target = defs[name] ?? {};
    // A named union, discriminated (`oneOf`) or not (`anyOf`), becomes an alias.
    const variants = target.oneOf ?? target.anyOf;
    if (variants) return unionOf(name, variants);
    emitModel(name, target);
    return name;
  }
  if (schema.oneOf) return unionOf(nameHint, schema.oneOf);
  if (schema.anyOf) {
    const parts = [...new Set(schema.anyOf.map((s, i) => typeOf(s, `${nameHint}${i}`)))];
    return parts.join(" | ");
  }
  if (schema.const !== undefined) return `Literal[${pyLiteral(schema.const)}]`;
  if (schema.enum) return `Literal[${schema.enum.map(pyLiteral).join(", ")}]`;
  if (Array.isArray(schema.type)) {
    return schema.type.map((type) => typeOf({ ...schema, type }, nameHint)).join(" | ");
  }
  switch (schema.type) {
    case "string":
      return "str";
    case "integer":
      return "int";
    case "number":
      return "float";
    case "boolean":
      return "bool";
    case "null":
      return "None";
    case "array":
      return `list[${schema.items ? typeOf(schema.items, `${nameHint}Item`) : "Any"}]`;
    case "object":
      if (schema.properties && Object.keys(schema.properties).length > 0) {
        emitModel(nameHint, schema);
        return nameHint;
      }
      if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        return `dict[str, ${typeOf(schema.additionalProperties, `${nameHint}Value`)}]`;
      }
      return "dict[str, Any]";
    default:
      return "Any";
  }
}

/** The models a value may be coerced into, for a param's top-level type. */
function modelsOf(schema: Schema, nameHint: string): string[] {
  if (schema.$ref) {
    const name = refName(schema.$ref);
    if (name === HANDLE || name === CALLBACK) return [];
    // A named union coerces into whichever variant model fits.
    const target = defs[name];
    if (target?.oneOf) return target.oneOf.flatMap((s, i) => modelsOf(s, variantHint(name, s, i)));
    const variants = target?.anyOf;
    return variants ? variants.flatMap((s, i) => modelsOf(s, `${name}${i}`)) : [name];
  }
  if (schema.anyOf) return schema.anyOf.flatMap((s, i) => modelsOf(s, `${nameHint}${i}`));
  if (schema.type === "object" && schema.properties && Object.keys(schema.properties).length > 0) {
    return [nameHint];
  }
  return [];
}

/** Whether a property's schema allows `null` (zod's `.nullable()`). */
function allowsNull(schema: Schema): boolean {
  if (schema.type === "null") return true;
  if (Array.isArray(schema.type)) return schema.type.includes("null");
  return (schema.anyOf ?? schema.oneOf ?? []).some(allowsNull);
}

function emitModel(name: string, schema: Schema): void {
  if (!claimModelName(name, schema)) return;
  models.set(name, ""); // reserve before recursing
  const required = new Set(schema.required ?? []);
  const extra = schema.additionalProperties === false ? "forbid" : "allow";
  const lines = [`class ${name}(_Model):`];
  if (schema.description) lines.push(`    """${schema.description.replace(/"""/g, "'")}"""`);
  lines.push(
    `    model_config = ConfigDict(populate_by_name=True, extra="${extra}", arbitrary_types_allowed=True, protected_namespaces=())`
  );
  const nullable: string[] = [];
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    if (allowsNull(prop)) nullable.push(pyName(key));
    let annotation = typeOf(prop, `${name}${pascal(key)}`);
    if (annotation === "Remote" || annotation.startsWith("Callable")) annotation = "Any";
    const field = pyName(key);
    const alias = field === key ? "" : `alias="${key}"`;
    if (required.has(key)) {
      lines.push(alias ? `    ${field}: ${annotation} = Field(${alias})` : `    ${field}: ${annotation}`);
    } else {
      lines.push(`    ${field}: ${annotation} | None = Field(default=None${alias ? `, ${alias}` : ""})`);
    }
  }
  if (nullable.length > 0) {
    const names = nullable.map((field) => JSON.stringify(field)).join(", ");
    lines.push(`    _nullable: ClassVar[frozenset[str]] = frozenset({${names}})`);
  }
  if (lines.length === 2) lines.push("    pass");
  models.set(name, lines.join("\n"));
  modelOrder.push(name);
}

/** Module-level functions generated from `functions.*` methods. */
const functionNames: string[] = [];

function emitMethods(protocol: Protocol): string[] {
  const byClass = new Map<string, string[]>();
  functionNames.length = 0;
  for (const [method, { params, result }] of Object.entries(protocol.methods).sort()) {
    const [className, member] = method.split(".") as [string, string];
    // The runtime speaks `driver.*` itself; nothing user-facing to generate.
    if (className === "driver") continue;
    for (const source of [params.$defs ?? {}, result?.$defs ?? {}]) {
      for (const [name, schema] of Object.entries(source)) {
        if (defs[name] && canonical(defs[name]) !== canonical(schema)) {
          throw new Error(`Two methods define different schemas named ${name}; rename one.`);
        }
        defs[name] = schema;
      }
    }
    // Named result schemas (`.meta({ id })`) become models the hand-written
    // classes parse results into, such as PromptResultData.
    for (const name of Object.keys(result?.$defs ?? {})) typeOf({ $ref: `#/$defs/${name}` }, name);
    // Models for every method's params, including constructors (`new`), which
    // the hand-written classes use.
    for (const [key, prop] of Object.entries(params.properties ?? {})) {
      if (key !== "self") typeOf(prop, `${className}${pascal(member)}${pascal(key)}`);
    }
    if (member === "new") continue;
    const required = new Set(params.required ?? []);
    const args: string[] = [];
    const body: string[] = [];
    const ordered = Object.entries(params.properties ?? {}).filter(([k]) => k !== "self");
    ordered.sort(([a], [b]) => Number(required.has(b)) - Number(required.has(a)));
    for (const [key, prop] of ordered) {
      const hint = `${className}${pascal(member)}${pascal(key)}`;
      const annotation = typeOf(prop, hint);
      const coerceInto = modelsOf(prop, hint);
      // A list of models takes mappings too, and each item is coerced.
      const itemModels =
        prop.type === "array" && prop.items ? modelsOf(prop.items, `${hint}Item`) : [];
      const accepts = coerceInto.length
        ? `${annotation} | Mapping[str, Any]`
        : itemModels.length
          ? `Sequence[${typeOf(prop.items as Schema, `${hint}Item`)} | Mapping[str, Any]]`
          : annotation;
      const arg = pyName(key);
      args.push(required.has(key) ? `${arg}: ${accepts}` : `${arg}: ${accepts} | None = None`);
      const coerceItems = `[coerce(item, (${itemModels.join(", ")},)) for item in ${arg}]`;
      const value = coerceInto.length
        ? `coerce(${arg}, (${coerceInto.join(", ")},))`
        : itemModels.length
          ? required.has(key)
            ? coerceItems
            : `None if ${arg} is None else ${coerceItems}`
          : arg;
      body.push(`            ${JSON.stringify(key)}: ${value},`);
    }
    if (className === "functions") {
      functionNames.push(snake(member));
      const lines = [
        `async def ${snake(member)}(${args.join(", ")}) -> Any:`,
        `    """Calls \`\`${method}\`\` on the driver."""`,
        `    return await call_function(`,
        `        ${JSON.stringify(member)},`,
        `        {`,
        ...body.map((line) => line.slice(4)),
        `        },`,
        `    )`,
      ];
      byClass.set(className, [...(byClass.get(className) ?? []), lines.join("\n")]);
      continue;
    }
    const signature = ["self", ...args].join(", ");
    // A leading underscore marks plumbing the package uses itself (the
    // pytest plugin's gate); it stays private, so it gets no sync twin.
    const name = member.startsWith("_") ? `_${snake(member)}` : snake(member);
    const lines = [
      `    async def ${name}(${signature}) -> Any:`,
      `        """Calls \`\`${method}\`\` on the driver."""`,
      `        return await self._invoke(`,
      `            ${JSON.stringify(method)},`,
      `            {`,
      ...body,
      `            },`,
      `        )`,
    ];
    byClass.set(className, [...(byClass.get(className) ?? []), lines.join("\n")]);
  }
  return [...byClass.entries()].map(([className, methods]) =>
    className === "functions"
      ? methods.join("\n\n\n")
      : `class ${className}Methods(Remote):\n    _kind = ${JSON.stringify(className)}\n\n${methods.join("\n\n")}`
  );
}

export function generate(protocol: Protocol): string {
  models.clear();
  modelSchemas.clear();
  modelOrder.length = 0;
  unionAliases.clear();
  defs = {};
  const methodClasses = emitMethods(protocol);
  return [
    "# Generated by python/scripts/generate.ts from sdk/src/driver/protocol.schema.json.",
    "# Do not edit; run `npm run generate -w @mcpjam/python`.",
    "# ruff: noqa: E501",
    "from __future__ import annotations",
    "",
    "import json as _json",
    "from collections.abc import Callable, Mapping, Sequence",
    "from typing import Any, ClassVar, Literal",
    "",
    "from pydantic import BaseModel, ConfigDict, Field, SerializationInfo, SerializerFunctionWrapHandler, model_serializer",
    "",
    "from .._runtime.remote import Remote, call_function, coerce",
    "",
    `PROTOCOL_VERSION = ${JSON.stringify(protocol.protocolVersion)}`,
    "",
    "",
    "class _Model(BaseModel):",
    '    model_config = ConfigDict(populate_by_name=True, extra="forbid", arbitrary_types_allowed=True, protected_namespaces=())',
    "    #: Fields whose schema allows null. ``None`` elsewhere means absent and is",
    "    #: left out; ``None`` set on one of these is sent as null.",
    "    _nullable: ClassVar[frozenset[str]] = frozenset()",
    "",
    '    @model_serializer(mode="wrap")',
    "    def _keep_nulls(self, handler: SerializerFunctionWrapHandler, info: SerializationInfo) -> Any:",
    "        data = handler(self)",
    "        for name in self._nullable & self.model_fields_set:",
    "            if getattr(self, name) is None:",
    "                alias = type(self).model_fields[name].alias",
    "                data[alias if info.by_alias and alias else name] = None",
    "        return data",
    "",
    "",
    ...modelOrder.map((name) => `${models.get(name)}\n\n`),
    ...[...unionAliases.values()].map((alias) => `${alias}\n\n`),
    ...methodClasses.map((source) => `${source}\n\n`),
    ...Object.entries(protocol.constants ?? {}).map(
      ([name, value]) =>
        `#: \`\`${name}\`\` from \`\`@mcpjam/sdk\`\`, as data.\n${name}: Any = _json.loads(${JSON.stringify(JSON.stringify(value))})\n\n`
    ),
    "#: The module-level functions above; the sync API mirrors each one.",
    `FUNCTIONS = (${functionNames.map((name) => JSON.stringify(name)).join(", ")}${functionNames.length === 1 ? "," : ""})`,
  ]
    .join("\n")
    .replace(/\n{3,}$/, "\n")
    .replace(/\n+$/, "\n");
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const protocol = JSON.parse(readFileSync(protocolPath, "utf8")) as Protocol;
  const output = generate(protocol);
  if (process.argv.includes("--check")) {
    if (readFileSync(outputPath, "utf8") !== output) {
      console.error(
        "python/src/mcpjam/_generated/protocol.py is stale. Run `npm run generate -w @mcpjam/python` and commit it."
      );
      process.exit(1);
    }
  } else {
    writeFileSync(outputPath, output);
  }
}
