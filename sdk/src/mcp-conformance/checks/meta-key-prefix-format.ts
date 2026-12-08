import { getNumericStatus } from "../../mcp-client-manager/errors.js";
import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import type { MCPCheckResult, MCPClientCheckDefinition } from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const ID = "meta-key-prefix-format";
const metadata = {
  id: ID,
  category: "core",
  ...PROTOCOL_CHECK_CATALOG[ID],
} as const;

// Only follow MCP containers. Schemas, structuredContent, arguments, and
// metadata values may themselves contain arbitrary objects named _meta.
const containers = [
  "tools",
  "prompts",
  "resources",
  "resourceTemplates",
  "contents",
  "messages",
  "content",
  "resource",
  "roots",
  "tasks",
  "task",
] as const;

function* metadataKeys(value: unknown): Generator<string> {
  const pending = [value];
  while (pending.length) {
    const current = pending.pop();
    if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
      continue;
    }
    if (!isObject(current)) continue;
    if (isObject(current._meta)) yield* Object.keys(current._meta);
    for (const field of containers) {
      if (field in current) pending.push(current[field]);
    }
    if (isObject(current.inputRequests)) {
      for (const request of Object.values(current.inputRequests)) {
        if (isObject(request)) pending.push(request.params);
      }
    }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function grade(
  observations: readonly ObservedWireMessage[],
  durationMs: number
): MCPCheckResult {
  let prefixCount = 0;
  for (const { message, origin } of observations) {
    if (!isObject(message)) continue;
    for (const key of metadataKeys(message.result ?? message.params)) {
      const slash = key.indexOf("/");
      if (slash < 0) continue;
      // Audit-4 covers separators. Label characters and the name after
      // the slash have their own rules (audits 5–7).
      const prefix = key.slice(0, slash);
      if (prefix.split(".").includes("")) {
        return failedResult(
          metadata,
          durationMs,
          "The server sent a metadata key with an empty prefix label.",
          { key, origin }
        );
      }
      prefixCount++;
    }
  }
  if (prefixCount === 0) {
    return notApplicableResult(
      metadata,
      "The server sent no prefixed _meta keys.",
      { prefixCount }
    );
  }
  return passedResult(metadata, durationMs, { prefixCount });
}

export const META_KEY_PREFIX_CHECK: MCPClientCheckDefinition = {
  ...metadata,
  async run(ctx) {
    const startedAt = Date.now();
    const observations = ctx.recorder?.observations ?? [];
    const needsPing =
      ctx.config.era === "legacy" &&
      !observations.some(({ requestMethod, message }) =>
        requestMethod === "ping" && isObject(message) && isObject(message.result)
      );
    if (needsPing) {
      const existing = grade(observations, Date.now() - startedAt);
      // Ping is a fallback for missing evidence. Later checks can still reveal a bad key.
      if (existing.status !== "skipped") return existing;
      try {
        await ctx.manager.pingServer(ctx.serverId, {
          signal: ctx.config.signal,
        });
      } catch (error) {
        ctx.config.signal?.throwIfAborted();
        const observed = grade(observations, Date.now() - startedAt);
        if (observed.status === "failed") return observed;
        return couldNotRunResult(
          metadata,
          "The server did not return a usable ping reply to check for metadata.",
          { pingFailed: true, reason: errorMessage(error), status: getNumericStatus(error) }
        );
      }
    }
    return grade(observations, Date.now() - startedAt);
  },
};

// Later checks can discover the first prefixed key or an invalid one.
// Only revisit results that actually inspected metadata, preserving version
// skips, connection failures, and login requirements.
export function withRecordedMetaPrefixes(
  checks: MCPCheckResult[],
  observations: readonly ObservedWireMessage[]
): MCPCheckResult[] {
  return checks.map((check) => {
    if (check.id !== ID) return check;
    if (check.details?.pingFailed && check.details.status !== 401) {
      const observed = grade(observations, check.durationMs);
      return observed.status === "failed" ? observed : check;
    }
    return check.details?.prefixCount !== undefined
      ? grade(observations, check.durationMs)
      : check;
  });
}
