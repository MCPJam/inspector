/**
 * A mock's changes read against the real server's listing saved with it, in
 * the two forms a climb needs. `roundChanges` is what one round changed on the
 * mock, each field with its value before and after. `serverChanges` is what a
 * server's owner changes in its code so the server matches a mock a climb
 * kept, each field with the real server's value now and the value to set. The
 * real values come from the listing a mock saves when it is made of a server
 * and carries to every later version. Browser-safe: data in, data out.
 */
import { mockPathOf } from "./change-kinds.js";
import {
  diffMockDefinitions,
  type MockChange,
  type MockChangeKind,
  type MockChangeTarget,
  type MockFieldChange,
} from "./change-list.js";
import {
  answersItself,
  realAnswerOf,
  realToolNameFor,
  type JsonValue,
  type MockDefinition,
  type MockTool,
} from "./definition-types.js";

/** The real server's listing as a mock saves it: MCP's own list shapes. */
export interface ServerListing {
  serverInfo?: unknown;
  instructions?: unknown;
  capabilities?: unknown;
  tools?: readonly unknown[];
  prompts?: readonly unknown[];
  resources?: readonly unknown[];
  resourceTemplates?: readonly unknown[];
}

/** One field a round changed on the mock. */
export interface RoundFieldChange {
  target: MockChangeTarget;
  /** The tool, prompt, resource or template a client sees; absent for the server. */
  name?: string;
  /** Where the field sits in the definition, such as `tools.search.description`. */
  path: string;
  kind: MockChangeKind;
  /** One sentence, as the mock's change list words it. */
  summary: string;
  /** The value before the round: the earlier version's, else the real server's. */
  before?: JsonValue;
  beforeFrom?: "mock" | "server";
  /** The value the round ran with: the mock's, else the real server's again. */
  after?: JsonValue;
  afterFrom?: "mock" | "server";
}

/** One change a server's owner makes in its code to match the mock. */
export interface ServerChange {
  target: MockChangeTarget;
  name?: string;
  /** Where the mock states it, such as `tools.search.description`. */
  path: string;
  /** What to do in the server's code, in one sentence. */
  instruction: string;
  /** The real server's value now, from the listing saved with the mock. */
  now?: JsonValue;
  /** The value to set: what the mock ran with. */
  to?: JsonValue;
  /** The mock answered by itself here, so no code does this yet. */
  standIn?: true;
}

type Obj = { [key: string]: unknown };
type Family = "tools" | "prompts" | "resources" | "resourceTemplates";

const isObj = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const at = (value: unknown, keys: readonly string[]): unknown =>
  keys.reduce<unknown>((v, key) => (isObj(v) ? v[key] : undefined), value);
const json = (value: unknown): JsonValue | undefined =>
  value === undefined ? undefined : (value as JsonValue);

const FAMILY_OF: Record<Exclude<MockChangeTarget, "server">, Family> = {
  tool: "tools",
  prompt: "prompts",
  resource: "resources",
  skill: "resources",
  app: "resources",
  resourceTemplate: "resourceTemplates",
};
// How a listing names each family's entries.
const KEY_OF: Record<Family, string> = {
  tools: "name",
  prompts: "name",
  resources: "uri",
  resourceTemplates: "uriTemplate",
};
const NOUN: Record<Exclude<MockChangeTarget, "server" | "tool">, string> = {
  prompt: "prompt",
  resource: "resource",
  skill: "skill file",
  app: "app",
  resourceTemplate: "resource template",
};
/** Fields that say what an entry does rather than what it lists: no listing has them. */
const NOT_LISTED = new Set([
  "hidden",
  "answer",
  "state",
  "messages",
  "text",
  "blob",
]);

function listed(
  listing: ServerListing | undefined,
  family: Family,
  key: string
): Obj | undefined {
  const items = listing?.[family];
  if (!Array.isArray(items)) return undefined;
  return items.find(
    (item): item is Obj => isObj(item) && item[KEY_OF[family]] === key
  );
}

/** Whether the listing has the family at all: a large one is saved with its tools only. */
const hasFamily = (listing: ServerListing | undefined, family: Family) =>
  Array.isArray(listing?.[family]);

/** The real tool behind a tool entry: the one it renames, else its own name. */
function realToolOf(name: string, entry: MockTool | undefined): string {
  return entry ? realToolNameFor(name, entry) : name;
}

/**
 * The real server's value of one field of a change, read from the listing, or
 * undefined when the listing has none. A parameter's description is read from
 * the tool's input schema, and a hidden or fixed parameter is its schema.
 */
function realValue(
  listing: ServerListing | undefined,
  change: Pick<MockChange, "target" | "name">,
  path: string,
  entry?: MockTool
): JsonValue | undefined {
  if (!listing) return undefined;
  const keys = path.split(".");
  const head = keys[0] ?? "";
  if (change.target === "server") {
    if (head === "instructions") return json(listing.instructions);
    if (head === "serverInfo")
      return json(at(listing.serverInfo, keys.slice(1)));
    if (head === "capabilities")
      return json(at(listing.capabilities, keys.slice(1)));
    return undefined;
  }
  if (NOT_LISTED.has(head)) return undefined;
  const family = FAMILY_OF[change.target];
  const key =
    change.target === "tool"
      ? realToolOf(change.name ?? "", entry)
      : (change.name ?? "");
  const item = listed(listing, family, key);
  if (change.target === "tool" && head === "params") {
    const param = at(item, ["inputSchema", "properties", keys[1] ?? ""]);
    return json(keys[2] === "description" ? at(param, ["description"]) : param);
  }
  return json(at(item, keys));
}

function toolEntry(
  definition: MockDefinition | undefined,
  name?: string
): MockTool | undefined {
  return name === undefined ? undefined : definition?.tools?.[name];
}

/**
 * What a round changed on the mock: one entry per field, in the change list's
 * order, each with its value before and after. A value the mock did not state
 * is the real server's, read from the listing when it has one.
 */
export function roundChanges(
  before: MockDefinition | undefined,
  after: MockDefinition,
  listing?: ServerListing
): RoundFieldChange[] {
  return diffMockDefinitions(before, after).flatMap((change) =>
    change.details.map((detail): RoundFieldChange => {
      // Each side falls back to the real tool its own entry answers from.
      const beforeEntry =
        toolEntry(before, change.name) ?? toolEntry(after, change.name);
      const afterEntry =
        toolEntry(after, change.name) ?? toolEntry(before, change.name);
      // A JSON null is a value the mock stated, so only a missing one is the server's.
      const was =
        detail.before !== undefined
          ? detail.before
          : realValue(listing, change, detail.path, beforeEntry);
      const now =
        detail.after !== undefined
          ? detail.after
          : realValue(listing, change, detail.path, afterEntry);
      return {
        target: change.target,
        ...(change.name === undefined ? {} : { name: change.name }),
        path: mockPathOf(change, detail.path),
        kind: detail.kind,
        summary: roundSummary(
          change,
          detail,
          hasFamily(listing, "tools") && was === undefined
        ),
        ...(was === undefined
          ? {}
          : {
              before: was,
              beforeFrom: detail.before === undefined ? "server" : "mock",
            }),
        ...(now === undefined
          ? {}
          : {
              after: now,
              afterFrom: detail.after === undefined ? "server" : "mock",
            }),
      };
    })
  );
}

/**
 * The change list's words for a field, except a description nothing stated
 * before the round, where the real server's listing has none either: the round
 * gave the tool or parameter a description rather than rewriting one.
 */
function roundSummary(
  change: MockChange,
  detail: MockFieldChange,
  nothingBefore: boolean
): string {
  if (detail.path === "seed") return "Changed the records the mock starts from";
  if (nothingBefore && change.target === "tool" && detail.kind !== "removed") {
    if (detail.path === "description")
      return `Gave "${change.name}" a description`;
    const param = /^params\.([^.]+)\.description$/.exec(detail.path);
    if (param)
      return `Gave the parameter "${param[1]}" of "${change.name}" a description`;
  }
  return detail.summary;
}

const words = (path: string) => path.replace(/([A-Z])/g, " $1").toLowerCase();

function serverInstruction(detail: MockFieldChange): string | null {
  const [head, key] = detail.path.split(".");
  if (head === "seed") return null;
  if (head === "instructions") return "Change the server's instructions.";
  if (head === "serverInfo") return `Set "${key}" in the server's info.`;
  if (head === "capabilities") {
    return detail.after === null
      ? `Stop declaring the server's "${key}" capability.`
      : `Change the server's "${key}" capability.`;
  }
  if (head === "pageSize")
    return "List tools, prompts and resources in pages of this many entries.";
  if (head === "completions")
    return "Suggest these completions for prompt and template arguments.";
  return `Change the server's ${words(detail.path)}.`;
}

/** `absent`: the real server's listing was read, and it has no value here. */
function toolInstruction(
  name: string,
  detail: MockFieldChange,
  absent: boolean
): string | null {
  const q = `"${name}"`;
  const [head, second, third] = detail.path.split(".");
  if (
    head === "hidden" ||
    detail.path === "answer.tool" ||
    detail.path === "answer.from"
  )
    return null;
  if (head === "params") {
    const p = `the parameter "${second}"`;
    if (third === "hidden") return `Remove ${p} from the tool ${q}.`;
    if (third === "fixed")
      return `Remove ${p} from the tool ${q}, and use this value for it in the server.`;
    return absent
      ? `Give ${p} of the tool ${q} this description.`
      : `Change the description of ${p} of the tool ${q}.`;
  }
  if (head === "annotations")
    return `Set the "${second}" annotation of the tool ${q}.`;
  if (head === "_meta") return `Set "${second}" in the _meta of the tool ${q}.`;
  if (detail.path === "answer.arguments") {
    return `Use these argument values on every call of the tool ${q}, whatever the client sends.`;
  }
  if (detail.path === "answer.cases") {
    return `Make the tool ${q} answer as these saved cases did: each is an input it matched and the result the mock returned.`;
  }
  if (head === "state")
    return `Make the tool ${q} keep records the way the mock did.`;
  const what = words(detail.path);
  return absent
    ? `Give the tool ${q} this ${what}.`
    : `Change the ${what} of the tool ${q}.`;
}

function itemInstruction(noun: string, name: string, path: string): string {
  const q = `"${name}"`;
  if (path === "text" || path === "blob")
    return `Change the content of the ${noun} ${q}.`;
  return `Change the ${words(path)} of the ${noun} ${q}.`;
}

/** The tools of `definition` that rename a real tool: real name to the name a client sees. */
function renames(definition: MockDefinition): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, entry] of Object.entries(definition.tools ?? {})) {
    const real = realAnswerOf(entry)?.tool;
    if (real !== undefined && real !== name) out.set(real, name);
  }
  return out;
}

function toolChanges(
  change: MockChange,
  best: MockDefinition,
  listing: ServerListing | undefined,
  renamed: Map<string, string>
): ServerChange[] {
  const name = change.name ?? "";
  const entry = best.tools?.[name];
  const base = { target: change.target, name, path: `tools.${name}` };
  if (!entry) return [];
  if (entry.hidden) {
    // A rename's own entry says it; hiding the old name is part of it.
    if (renamed.has(name)) return [];
    return [{ ...base, instruction: `Stop listing the tool "${name}".` }];
  }
  const real = realToolOf(name, entry);
  const isNew =
    hasFamily(listing, "tools") && listed(listing, "tools", real) === undefined;
  if (isNew) {
    // The entry was parsed from the definition's JSON, so it is JSON.
    const tool: Obj = { ...entry };
    return [
      {
        ...base,
        instruction: `Add the tool "${name}". The mock answered its calls by itself, so write the code its answers describe.`,
        to: tool as JsonValue,
        ...(answersItself(entry) ? { standIn: true as const } : {}),
      },
    ];
  }
  const out: ServerChange[] = [];
  if (real !== name) {
    out.push({
      ...base,
      path: `tools.${name}.answer.tool`,
      instruction: best.tools?.[real]?.hidden
        ? `Rename the tool "${real}" to "${name}".`
        : `Also list the tool "${real}" under the name "${name}".`,
      now: real,
      to: name,
    });
  }
  const saved = entry.answer?.from === "saved" || entry.state !== undefined;
  for (const detail of change.details) {
    if (detail.kind === "removed") continue;
    const now = realValue(listing, change, detail.path, entry);
    const instruction = toolInstruction(
      name,
      detail,
      hasFamily(listing, "tools") && now === undefined
    );
    if (!instruction) continue;
    const standIn =
      saved &&
      (detail.path === "answer.cases" || detail.path.startsWith("state"));
    out.push({
      ...base,
      path: mockPathOf(change, detail.path),
      instruction,
      ...(now === undefined ? {} : { now }),
      ...(detail.after === undefined ? {} : { to: detail.after }),
      ...(standIn ? { standIn: true as const } : {}),
    });
  }
  return out;
}

function itemChanges(
  change: MockChange,
  best: MockDefinition,
  listing: ServerListing | undefined
): ServerChange[] {
  const target = change.target as Exclude<MockChangeTarget, "server" | "tool">;
  const family = FAMILY_OF[target];
  const name = change.name ?? "";
  const entry = ((best[family] ?? {}) as Record<string, Obj>)[name];
  const base = { target, name, path: `${family}.${name}` };
  if (!entry) return [];
  if (entry.hidden)
    return [
      { ...base, instruction: `Stop listing the ${NOUN[target]} "${name}".` },
    ];
  if (
    hasFamily(listing, family) &&
    listed(listing, family, name) === undefined
  ) {
    return [
      {
        ...base,
        instruction: `Add the ${NOUN[target]} "${name}".`,
        to: entry as JsonValue,
      },
    ];
  }
  return change.details
    .filter((detail) => detail.kind !== "removed")
    .map((detail) => {
      const now = realValue(listing, change, detail.path);
      return {
        ...base,
        path: mockPathOf(change, detail.path),
        instruction: itemInstruction(NOUN[target], name, detail.path),
        ...(now === undefined ? {} : { now }),
        ...(detail.after === undefined ? {} : { to: detail.after }),
      };
    });
}

/**
 * What a server's owner changes in its code so the server matches `best`,
 * where `base` is the mock the climb started from (unchanged, so usually
 * empty). Each change gives the real server's value now when the listing has
 * it, and the value to set. A field `best` stops stating needs no change: the
 * server already has its real value. The records a mock starts from are left
 * out: they are test data, not the server.
 */
export function serverChanges(
  base: MockDefinition | undefined,
  best: MockDefinition,
  listing?: ServerListing
): ServerChange[] {
  const renamed = renames(best);
  return diffMockDefinitions(base, best).flatMap((change): ServerChange[] => {
    if (change.kind === "removed") return [];
    if (change.target === "tool")
      return toolChanges(change, best, listing, renamed);
    if (change.target !== "server") return itemChanges(change, best, listing);
    return change.details.flatMap((detail): ServerChange[] => {
      const instruction =
        detail.kind === "removed" ? null : serverInstruction(detail);
      if (!instruction) return [];
      const now = realValue(listing, change, detail.path);
      return [
        {
          target: "server",
          path: detail.path,
          instruction,
          ...(now === undefined ? {} : { now }),
          ...(detail.after === undefined ? {} : { to: detail.after }),
        },
      ];
    });
  });
}
