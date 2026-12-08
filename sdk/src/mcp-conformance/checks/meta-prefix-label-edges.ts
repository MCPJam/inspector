import { isAuthorizationRefusal } from "../../conformance-authorization.js";
import { getNumericStatus } from "../../mcp-client-manager/errors.js";
import { BLOCKED_BY_DETAIL } from "../../conformance-blocked.js";
import { isTimedOutCheck } from "../../conformance-timeout.js";
import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import { MCP_ERROR_CODES } from "../../mcp-client-manager/mcp-error-codes.js";
import {
  hasRecordedPingResult,
  metadataKeys,
  needsMetadataPing,
  pingForMetadata,
  recordedMetadataPayload,
} from "./meta-key-prefix-format.js";
import { getWireField } from "../raw-capture.js";
import type { MCPCheckResult, MCPClientCheckDefinition } from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const ID = "meta-key-prefix-label-edges";
const metadata = {
  id: ID,
  category: "core",
  ...PROTOCOL_CHECK_CATALOG[ID],
} as const;

export const META_PREFIX_LABEL_EDGES_CHECK: MCPClientCheckDefinition = {
  ...metadata,
  async run(ctx) {
    const start = Date.now();
    const observations = ctx.recorder?.observations ?? [];
    if (
      needsMetadataPing(ctx) &&
      observedLabels(observations, ctx.config.protocolVersion).next().done
    ) {
      try {
        await pingForMetadata(ctx);
      } catch (error) {
        ctx.config.signal?.throwIfAborted();
        if (!hasRecordedPingResult(observations)) {
          const login =
            isAuthorizationRefusal(error) || getNumericStatus(error) === 401;
          return couldNotRunResult(metadata, "Could not read the ping reply.", {
            incomplete: true,
            pingFailed: !ctx.unlisted?.length,
            ...(login ? { status: 401 } : {}),
          });
        }
      }
    }
    if (ctx.unlisted?.length) {
      const login = [...(ctx.listingErrors?.values() ?? [])].some(
        (error) =>
          isAuthorizationRefusal(error) || getNumericStatus(error) === 401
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

function* messageKeys(
  entry: ObservedWireMessage,
  version?: string
): Generator<string> {
  yield* metadataKeys(recordedMetadataPayload(entry));
  const { message } = entry;
  // Only November 2025 gives this error a list of MCP request parameters.
  if (
    version === "2025-11-25" &&
    entry.requestMethod !== undefined &&
    getWireField(message, "jsonrpc") === "2.0" &&
    typeof getWireField(message, "method") !== "string" &&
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
}

function* observedLabels(
  observations: readonly ObservedWireMessage[],
  protocolVersion?: string
) {
  for (const entry of observations) {
    const version =
      entry.requestProtocolVersion ?? entry.sseStream?.protocolVersion;
    if (version && protocolVersion && version !== protocolVersion) continue;
    for (const key of messageKeys(entry, version ?? protocolVersion)) {
      const slash = key.indexOf("/");
      if (slash <= 0) continue;
      for (const label of key.slice(0, slash).split(".")) {
        // Audit 4 covers empty labels. Audit 6 covers interior characters.
        if (label) yield { entry, key, label };
      }
    }
  }
}

export function gradeMetaPrefixLabelEdges(
  check: MCPCheckResult,
  observations: readonly ObservedWireMessage[],
  protocolVersion?: string
): MCPCheckResult {
  if (check.id !== ID) return check;
  const missingPing =
    check.details?.pingFailed ||
    check.details?.[BLOCKED_BY_DETAIL] === "ping" ||
    isTimedOutCheck(check);
  if (check.status !== "passed" && !missingPing && !check.details?.incomplete) {
    return check;
  }

  let labelsChecked = 0;
  for (const { entry, key, label } of observedLabels(
    observations,
    protocolVersion
  )) {
    labelsChecked++;
    if (/^[A-Za-z]/.test(label) && /[A-Za-z0-9]$/.test(label)) continue;
    const method = entry.requestMethod ?? getWireField(entry.message, "method");
    return failedResult(
      metadata,
      check.durationMs,
      `The prefix label ${JSON.stringify(label)} in _meta key ${JSON.stringify(key)} must start with a letter and end with a letter or digit.`,
      { key, label, method: typeof method === "string" ? method : undefined }
    );
  }

  if (
    labelsChecked &&
    (check.status === "passed" ||
      (missingPing && check.details?.status !== 401))
  ) {
    return passedResult(metadata, check.durationMs, { labelsChecked });
  }
  if (check.status !== "passed") return check;
  return notApplicableResult(
    metadata,
    "The server sent no _meta prefix labels to check."
  );
}
