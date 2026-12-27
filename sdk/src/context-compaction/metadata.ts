import { isContextCompactionObject } from "./types.js";
import type { ContextCompactionMessage } from "./types.js";

function stripMetadata(value: unknown): { value: unknown; changed: boolean } {
  if (!isContextCompactionObject(value)) return { value, changed: false };
  let next = value;
  let changed = false;
  for (const key of ["providerOptions", "providerMetadata"] as const) {
    const container = isContextCompactionObject(next[key])
      ? next[key]
      : undefined;
    const mcpjam = isContextCompactionObject(container?.mcpjam)
      ? container.mcpjam
      : undefined;
    if (!container || !mcpjam) continue;
    if (!("compaction" in mcpjam) && !("usage" in mcpjam)) continue;
    const nextMcpjam = { ...mcpjam };
    delete nextMcpjam.compaction;
    delete nextMcpjam.usage;
    const nextContainer = { ...container };
    if (Object.keys(nextMcpjam).length === 0) {
      delete nextContainer.mcpjam;
    } else {
      nextContainer.mcpjam = nextMcpjam;
    }
    const nextObject = { ...next };
    if (Object.keys(nextContainer).length === 0) {
      delete nextObject[key];
    } else {
      nextObject[key] = nextContainer;
    }
    next = nextObject;
    changed = true;
  }
  return { value: changed ? next : value, changed };
}

function stripPart(value: unknown): unknown {
  return stripMetadata(value).value;
}

export function stripContextCompactionMetadata<
  T extends ContextCompactionMessage,
>(message: T): T {
  let next = message as ContextCompactionMessage;
  let changed = false;
  for (const key of ["providerOptions", "providerMetadata"] as const) {
    const result = stripMetadata({ [key]: next[key] });
    if (!result.changed) continue;
    next = { ...next, [key]: (result.value as Record<string, unknown>)[key] };
    changed = true;
  }
  for (const key of ["content", "parts"] as const) {
    if (!Array.isArray(next[key])) continue;
    const values = next[key] as unknown[];
    const stripped = values.map(stripPart);
    if (stripped.some((value, index) => value !== values[index])) {
      next = { ...next, [key]: stripped };
      changed = true;
    }
  }
  return changed ? (next as T) : message;
}
