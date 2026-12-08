import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import type { MCPCheckResult, MCPClientCheckDefinition } from "../types.js";
import { eraForProtocolVersion } from "../validation.js";
import { getWireField } from "../raw-capture.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableMessage,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const ID = "meta-key-prefix-label-chars";
const metadata = {
  id: ID,
  category: "core",
  ...PROTOCOL_CHECK_CATALOG[ID],
} as const;

// The client already collected discovery and listings. On 2025, include the
// normal ping reply even when the operator selected only this check.
export const META_PREFIX_CHECK: MCPClientCheckDefinition = {
  ...metadata,
  async run(ctx) {
    const start = Date.now();
    if (
      ctx.config.era === "legacy" &&
      ctx.config.checkIds &&
      !ctx.config.checkIds.includes("ping")
    ) {
      try {
        await ctx.manager.pingServer(ctx.serverId, {
          signal: ctx.config.signal,
        });
      } catch (error) {
        ctx.config.signal?.throwIfAborted();
        return couldNotRunResult(
          metadata,
          "The ping reply could not be read.",
          {
            pingUnavailable: true,
            reason: error instanceof Error ? error.message : String(error),
          }
        );
      }
    }
    if (ctx.unlisted?.length) {
      return couldNotRunResult(
        metadata,
        "Some server listings could not be read.",
        {
          unlisted: ctx.unlisted,
        }
      );
    }
    // Collection succeeded. Grade the full record once the other checks finish.
    return passedResult(metadata, Date.now() - start);
  },
};

// Only walk MCP objects. Schemas, structuredContent, log data and values
// inside _meta can contain arbitrary user data, including fields named _meta.
const CHILD_FIELDS = new Set([
  "tools",
  "prompts",
  "resources",
  "resourceTemplates",
  "contents",
  "messages",
  "content",
  "resource",
  "roots",
  "params",
]);

function* metaKeys(message: unknown): Generator<string> {
  const pending = [
    getWireField(message, "result"),
    getWireField(message, "params"),
  ];
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== "object") continue;
    if (Array.isArray(item)) {
      for (const child of item) pending.push(child);
      continue;
    }
    for (const [field, value] of Object.entries(item)) {
      if (!value || typeof value !== "object") continue;
      if (field === "_meta" && !Array.isArray(value)) {
        yield* Object.keys(value);
      } else if (field === "inputRequests") {
        for (const request of Object.values(value)) pending.push(request);
      } else if (CHILD_FIELDS.has(field)) {
        pending.push(value);
      }
    }
  }
}

export function gradeMetaPrefixes(
  check: MCPCheckResult,
  observations: readonly ObservedWireMessage[],
  protocolVersion: string
): MCPCheckResult {
  if (check.id !== ID) return check;
  // A login challenge can precede the client check's version gate.
  if (check.details?.authorizationRequired) {
    const skip = notApplicableMessage(
      ID,
      eraForProtocolVersion(protocolVersion),
      protocolVersion
    );
    if (skip) return notApplicableResult(metadata, skip);
  }
  // A bad key is conclusive even when a different listing or ping failed.
  if (
    check.status !== "passed" &&
    !check.details?.unlisted &&
    !check.details?.pingUnavailable
  ) {
    return check;
  }

  let prefixedKeys = 0;
  for (const {
    message,
    requestMethod,
    requestProtocolVersion,
  } of observations) {
    if (requestProtocolVersion && requestProtocolVersion !== protocolVersion) {
      continue;
    }
    for (const key of metaKeys(message)) {
      const slash = key.indexOf("/");
      if (slash <= 0) continue;
      prefixedKeys++;
      // Audit 4 covers empty labels and audit 5 covers their first and last characters.
      const label = key
        .slice(0, slash)
        .split(".")
        .find((part) => /[^A-Za-z0-9-]/.test(part));
      if (label !== undefined) {
        const name = requestMethod ?? getWireField(message, "method");
        const method = typeof name === "string" ? name : "server message";
        return failedResult(
          metadata,
          check.durationMs,
          `The _meta key ${JSON.stringify(key)} in ${method} has an invalid prefix label ${JSON.stringify(label)}. Use only letters, digits and hyphens.`,
          { method, key, label }
        );
      }
    }
  }
  if (check.status !== "passed") return check;
  return prefixedKeys
    ? passedResult(metadata, check.durationMs, { prefixedKeys })
    : notApplicableResult(
        metadata,
        "The server sent no _meta keys with a prefix."
      );
}
