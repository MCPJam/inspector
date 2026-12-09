import { SdkHttpError } from "@modelcontextprotocol/client";
import { isAuthorizationRefusal } from "../../conformance-authorization.js";
import { getNumericStatus } from "../../mcp-client-manager/errors.js";
import { BLOCKED_BY_DETAIL } from "../../conformance-blocked.js";
import { isTimedOutCheck } from "../../conformance-timeout.js";
import { MCP_ERROR_CODES } from "../../mcp-client-manager/mcp-error-codes.js";
import {
  hasRecordedPingResult,
  metadataKeys,
  needsMetadataPing,
  pingForMetadata,
  recordedMetadataPayload,
} from "./meta-key-prefix-format.js";
import { getWireField } from "../raw-capture.js";
import type { MCPCheckResult, MCPClientCheckContext } from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import { gradeDeclaredListings } from "./capability-listings.js";
import { couldNotRunResult, passedResult } from "./helpers.js";

function needsLogin(error: unknown): boolean {
  return (
    isAuthorizationRefusal(error) ||
    getNumericStatus(error) === 401 ||
    (error instanceof SdkHttpError && error.data.status === 401)
  );
}

// Discovery and lists are already recorded. Share the 2025 ping even when
// several checks are selected and the request fails without a reply.
export async function collectMetadata(
  ctx: MCPClientCheckContext,
  metadata: Parameters<typeof passedResult>[0],
  { skipFallbackPing = false }: { skipFallbackPing?: boolean } = {}
): Promise<MCPCheckResult> {
  const start = Date.now();
  const { answers } = gradeDeclaredListings(ctx, {
    ...ctx.initializationInfo?.serverCapabilities,
  });
  const incompleteListings =
    Boolean(ctx.unlisted?.length) || Object.keys(answers).length > 0;
  try {
    if (!skipFallbackPing && needsMetadataPing(ctx)) await pingForMetadata(ctx);
  } catch (error) {
    ctx.config.signal?.throwIfAborted();
    if (!hasRecordedPingResult(ctx.recorder?.observations ?? [])) {
      return couldNotRunResult(metadata, "Could not read the ping reply.", {
        incomplete: true,
        pingFailed: !incompleteListings,
        ...(needsLogin(error) ? { status: 401 } : {}),
      });
    }
  }
  if (incompleteListings) {
    const login = [...(ctx.listingErrors?.values() ?? [])].some(needsLogin);
    return couldNotRunResult(metadata, "Could not read all server lists.", {
      incomplete: true,
      unlisted: ctx.unlisted,
      ...(login ? { status: 401 } : {}),
    });
  }
  // Grade the complete record after all selected checks have finished.
  return passedResult(metadata, Date.now() - start);
}

// A bad key is conclusive even when a later listing or ping timed out.
export function canGradeMetadata(check: MCPCheckResult): boolean {
  return (
    check.status === "passed" ||
    check.details?.incomplete === true ||
    check.details?.[BLOCKED_BY_DETAIL] === "ping" ||
    isTimedOutCheck(check)
  );
}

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

export function* recordedMetadata(
  observations: readonly ObservedWireMessage[],
  protocolVersion?: string
) {
  for (const entry of observations) {
    const version =
      entry.requestProtocolVersion ?? entry.sseStream?.protocolVersion;
    if (version && protocolVersion && version !== protocolVersion) continue;
    const method = entry.requestMethod ?? getWireField(entry.message, "method");
    for (const key of messageKeys(entry, version ?? protocolVersion)) {
      yield { key, method: typeof method === "string" ? method : undefined };
    }
  }
}
