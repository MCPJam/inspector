import {
  isAuthorizationRefusal,
  isAuthorizationRequiredCheck,
} from "../../conformance-authorization.js";
import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import { MCP_ERROR_CODES } from "../../mcp-client-manager/mcp-error-codes.js";
import { getWireField } from "../raw-capture.js";
import type {
  MCPCheckResult,
  MCPClientCheckDefinition,
  NormalizedMCPConformanceConfig,
} from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableMessage,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const ID = "meta-key-prefix-label-edges";
const metadata = {
  id: ID,
  category: "core",
  ...PROTOCOL_CHECK_CATALOG[ID],
} as const;

// The client already captured discovery and the lists. When selected alone
// on 2025, collect the same ping reply the normal core run would see.
export const META_PREFIX_LABEL_EDGES_CHECK: MCPClientCheckDefinition = {
  ...metadata,
  async run(ctx) {
    const start = Date.now();
    const { checkIds, era, signal } = ctx.config;
    if (era === "legacy" && checkIds && !checkIds.includes("ping")) {
      try {
        await ctx.manager.pingServer(ctx.serverId, { signal });
      } catch (error) {
        signal?.throwIfAborted();
        return couldNotRunResult(metadata, "Could not read the ping reply.", {
          incomplete: true,
          ...(isAuthorizationRefusal(error) ? { status: 401 } : {}),
        });
      }
    }
    if (ctx.unlisted?.length) {
      const login = [...(ctx.listingErrors?.values() ?? [])].some(
        isAuthorizationRefusal
      );
      return couldNotRunResult(metadata, "Could not read all server lists.", {
        incomplete: true,
        unlisted: ctx.unlisted,
        ...(login ? { status: 401 } : {}),
      });
    }
    // Collection succeeded. Grade once every selected check has finished.
    return passedResult(metadata, Date.now() - start);
  },
};

// Visit only MCP containers. User data, JSON Schemas and metadata values
// can have their own unrelated properties called _meta.
const MCP_CHILDREN = new Set([
  "tools",
  "prompts",
  "resources",
  "resourceTemplates",
  "contents",
  "messages",
  "content",
  "resource",
  "params",
  "roots",
]);

function* metadataKeys(message: unknown, version?: string): Generator<string> {
  // Only November 2025 gives this error a list of MCP request parameters.
  if (
    version === "2025-11-25" &&
    getWireField(message, "error.code") ===
      MCP_ERROR_CODES.UrlElicitationRequired
  ) {
    const elicitations = getWireField(message, "error.data.elicitations");
    if (Array.isArray(elicitations)) {
      for (const params of elicitations) {
        const meta = getWireField(params, "_meta");
        if (meta && typeof meta === "object" && !Array.isArray(meta)) {
          yield* Object.keys(meta);
        }
      }
    }
  }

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
      } else if (MCP_CHILDREN.has(field)) {
        pending.push(value);
      }
    }
  }
}

export function gradeMetaPrefixLabelEdges(
  check: MCPCheckResult,
  observations: readonly ObservedWireMessage[],
  config: Pick<NormalizedMCPConformanceConfig, "protocolVersion" | "era">
): MCPCheckResult {
  if (check.id !== ID) return check;
  // A login challenge can arrive before the normal version gate.
  if (isAuthorizationRequiredCheck(check)) {
    const skip = notApplicableMessage(ID, config.era, config.protocolVersion);
    return skip ? notApplicableResult(metadata, skip) : check;
  }
  if (check.status !== "passed" && !check.details?.incomplete) return check;

  let labelsChecked = 0;
  for (const entry of observations) {
    const version =
      entry.requestProtocolVersion ?? entry.sseStream?.protocolVersion;
    if (version && config.protocolVersion && version !== config.protocolVersion)
      continue;
    for (const key of metadataKeys(
      entry.message,
      version ?? config.protocolVersion
    )) {
      const slash = key.indexOf("/");
      if (slash <= 0) continue;
      for (const label of key.slice(0, slash).split(".")) {
        // Audit 4 covers empty labels. Audit 6 covers interior characters.
        if (!label) continue;
        labelsChecked++;
        if (/^[A-Za-z]/.test(label) && /[A-Za-z0-9]$/.test(label)) continue;
        const method =
          entry.requestMethod ?? getWireField(entry.message, "method");
        return failedResult(
          metadata,
          check.durationMs,
          `The prefix label ${JSON.stringify(label)} in _meta key ${JSON.stringify(key)} must start with a letter and end with a letter or digit.`,
          {
            key,
            label,
            method: typeof method === "string" ? method : undefined,
          }
        );
      }
    }
  }
  // A confirmed violation is decisive even when another reply was lost.
  if (check.status !== "passed") return check;
  return labelsChecked
    ? passedResult(metadata, check.durationMs, { labelsChecked })
    : notApplicableResult(
        metadata,
        "The server sent no _meta prefix labels to check."
      );
}
