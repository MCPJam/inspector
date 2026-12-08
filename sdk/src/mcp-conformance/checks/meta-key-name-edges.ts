import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import { isAuthorizationRefusal } from "../../conformance-authorization.js";
import { CHECK_FIRST_PROTOCOL_VERSION } from "../check-eras.js";
import type { MCPCheckResult, MCPClientCheckDefinition } from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const ID = "meta-key-name-edges";
const meta = {
  id: ID,
  category: "core",
  ...PROTOCOL_CHECK_CATALOG[ID],
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Follow MCP fields only. A tool's JSON Schema, structured output, log data
// or a metadata value can itself contain a property named "_meta".
const CHILD_FIELDS = [
  "tools",
  "prompts",
  "resources",
  "resourceTemplates",
  "contents",
  "messages",
  "content",
  "resource",
  "params",
] as const;

function* metadataKeys(message: unknown): Generator<string> {
  if (!isRecord(message)) return;
  const pending = [message.result, message.params];
  while (pending.length) {
    const item = pending.pop();
    if (!isRecord(item)) continue;
    if (isRecord(item._meta)) yield* Object.keys(item._meta);
    for (const field of CHILD_FIELDS) {
      const child = item[field];
      if (Array.isArray(child)) {
        for (const entry of child) pending.push(entry);
      } else if (isRecord(child)) {
        pending.push(child);
      }
    }
    if (isRecord(item.inputRequests)) {
      for (const request of Object.values(item.inputRequests))
        pending.push(request);
    }
  }
}

// Audit-7, basic/index.mdx. Only the name after the optional prefix is
// graded here. An empty name is allowed, even after a slash.
function grade(
  observations: readonly ObservedWireMessage[],
  offset = 0,
  previousCount = 0
): MCPCheckResult {
  const startedAt = Date.now();
  const first = CHECK_FIRST_PROTOCOL_VERSION[ID];
  let keysChecked = previousCount;
  for (const entry of observations.slice(offset)) {
    const version =
      entry.requestProtocolVersion ?? entry.sseStream?.protocolVersion;
    if (version && first && version < first) continue;
    for (const key of metadataKeys(entry.message)) {
      keysChecked++;
      const name = key.slice(key.indexOf("/") + 1);
      if (!name || (/^[A-Za-z0-9]/.test(name) && /[A-Za-z0-9]$/.test(name))) {
        continue;
      }
      return failedResult(
        meta,
        Date.now() - startedAt,
        `The name in _meta key ${JSON.stringify(key)} must start and end with a letter or digit.`,
        { key, method: entry.requestMethod, keysChecked }
      );
    }
  }
  const details = { keysChecked, messagesChecked: observations.length };
  return keysChecked
    ? passedResult(meta, Date.now() - startedAt, details)
    : notApplicableResult(meta, "The server sent no _meta keys.", details);
}

export const META_KEY_NAME_CHECK: MCPClientCheckDefinition = {
  ...meta,
  async run(ctx) {
    if (!ctx.observations?.length) {
      return couldNotRunResult(
        meta,
        "No server messages were available to check."
      );
    }
    const result = grade(ctx.observations);
    if (result.status === "failed") return result;
    if (ctx.unlisted?.length) {
      const login = [...(ctx.listingErrors?.values() ?? [])].some(
        isAuthorizationRefusal
      );
      return couldNotRunResult(
        meta,
        "Some server lists could not be read to check their _meta keys.",
        { ...result.details, ...(login && { status: 401 }) }
      );
    }
    return result;
  },
};

/** Include later replies and notifications without changing version or setup skips. */
export function withRecordedMetaKeys(
  check: MCPCheckResult,
  observations: readonly ObservedWireMessage[]
): MCPCheckResult {
  if (check.id !== ID) return check;
  const { messagesChecked, keysChecked } = check.details ?? {};
  if (
    typeof messagesChecked !== "number" ||
    typeof keysChecked !== "number" ||
    messagesChecked === observations.length
  ) {
    return check;
  }
  const result = grade(observations, messagesChecked, keysChecked);
  if (check.skipReason === "could-not-run" && result.status !== "failed") {
    return check;
  }
  return { ...result, durationMs: result.durationMs + check.durationMs };
}
