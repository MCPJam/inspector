import type { ClaudeInventory } from "@/shared/claude-inventory";

type Attempt = ClaudeInventory["attempts"][number];
type Entry = Attempt["entries"][number];
const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The model API a request was written for. */
export type DispatchWire = "anthropic" | "openai";

export function projectDispatch(
  body: string,
  id: string,
  wire: DispatchWire = "anthropic"
): Attempt | undefined {
  const request: unknown = JSON.parse(body);
  if (!record(request)) return;
  const tools = Array.isArray(request.tools) ? request.tools : undefined;
  const attempt: Attempt = { id, entries: [] };
  let hasDefinitions = tools !== undefined;
  let remaining = 4096;
  function add(kind: Entry[0], name: unknown) {
    if (
      typeof name !== "string" ||
      !name ||
      name.trim() !== name ||
      /[\p{Cc}\p{Cs}]/u.test(name) ||
      name.length > 128 ||
      encoder.encode(name).length > 128 ||
      attempt.entries.length >= 256
    ) {
      attempt.partial = true;
      return;
    }
    const entry: Entry = [kind, name];
    remaining -= bytes(entry) + 1;
    if (remaining < 0) attempt.partial = true;
    else attempt.entries.push(entry);
  }
  // OpenAI Responses groups tools in a namespace and the model calls one as
  // `namespace.tool`. Chat Completions nests the name under `function`, and a
  // built-in such as `web_search` has only its type.
  function define(tool: unknown, namespace?: string, deferred = false) {
    if (attempt.partial) return;
    if (!record(tool)) {
      attempt.partial = true;
      return;
    }
    const kind =
      deferred || tool.defer_loading === true ? "deferred" : "inline";
    if (wire === "anthropic") {
      if (tool.type === "tool_reference") add("reference", tool.tool_name);
      else add(kind, tool.name);
    } else if (tool.type === "namespace") {
      if (
        namespace !== undefined ||
        typeof tool.name !== "string" ||
        !Array.isArray(tool.tools)
      ) {
        attempt.partial = true;
        return;
      }
      for (const nested of tool.tools)
        define(nested, tool.name, kind === "deferred");
    } else {
      const nested = tool.type === "custom" ? tool.custom : tool.function;
      const builtIn =
        tool.type === "function" || tool.type === "custom"
          ? undefined
          : tool.type;
      const name = tool.name ?? (record(nested) ? nested.name : builtIn);
      add(
        kind,
        namespace !== undefined && typeof name === "string"
          ? namespace + "." + name
          : name
      );
    }
  }
  for (const tool of tools ?? []) define(tool);
  let budget = 2048;
  // Only read structured Responses tool lists, never message or output text.
  if (wire === "openai" && Array.isArray(request.input)) {
    for (const item of request.input) {
      if (attempt.partial) break;
      if (--budget < 0) {
        attempt.partial = true;
        break;
      }
      if (
        !record(item) ||
        (item.type !== "additional_tools" && item.type !== "tool_search_output")
      )
        continue;
      hasDefinitions = true;
      if (!Array.isArray(item.tools)) {
        attempt.partial = true;
        break;
      }
      for (const tool of item.tools) define(tool);
    }
  }
  // A namespace can hold no tools, which leaves nothing to list.
  if (hasDefinitions && !attempt.entries.length && !attempt.partial)
    attempt.empty = true;

  // Only Anthropic content blocks and one level of tool_result content.
  function visit(value: unknown, nested = false) {
    if (!Array.isArray(value)) return;
    for (const block of value) {
      if (attempt.partial) return;
      if (--budget < 0) {
        attempt.partial = true;
        return;
      }
      if (!record(block)) continue;
      if (block.type === "tool_reference") add("reference", block.tool_name);
      if (!nested && block.type === "tool_result") visit(block.content, true);
    }
  }
  if (wire === "anthropic" && Array.isArray(request.messages)) {
    for (const message of request.messages) {
      if (attempt.partial) break;
      if (--budget < 0) {
        attempt.partial = true;
        break;
      }
      if (record(message)) visit(message.content);
    }
  }
  return hasDefinitions || attempt.entries.length || attempt.partial
    ? attempt
    : undefined;
}

// Reserve both gap flags before admitting a whole entry or attempt.
export function limitInventory(input: ClaudeInventory): ClaudeInventory {
  const result: ClaudeInventory = {
    source: input.source,
    attempts: [],
    partial: true,
  };
  let remaining = 4096 - bytes(result);
  const lists = new Map<string, number>();
  for (const attempt of input.attempts) {
    if (result.attempts.length === 32) return result;
    const key = JSON.stringify([
      attempt.entries,
      attempt.empty,
      attempt.partial,
    ]);
    const prior = lists.get(key);
    if (prior !== undefined) {
      remaining -= bytes({ ...attempt, entries: prior }) + 1;
      if (remaining < 0) return result;
      result.attempts.push(attempt);
      continue;
    }
    lists.set(key, result.attempts.length);
    const next: Attempt = { ...attempt, entries: [], partial: true };
    remaining -= bytes(next) + (result.attempts.length ? 1 : 0);
    if (remaining < 0) return result;
    result.attempts.push(next);
    for (const entry of attempt.entries) {
      remaining -= bytes(entry) + (next.entries.length ? 1 : 0);
      if (remaining < 0) break;
      next.entries.push(entry);
    }
    if (next.entries.length < attempt.entries.length) {
      if (!input.partial && result.attempts.length === input.attempts.length)
        delete result.partial;
      return result;
    }
    if (!attempt.partial) {
      delete next.partial;
      remaining += 15;
    }
  }
  if (!input.partial) delete result.partial;
  return result;
}
