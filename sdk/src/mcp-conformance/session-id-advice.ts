import { READINESS_CATALOG } from "../conformance-catalog.js";
import {
  jsonRpcResult,
  modernHeaders,
  modernRequestBody,
  rawRequest,
  type RawHttpResult,
} from "./raw-http.js";
import type { MCPReadinessOutcome, RawHttpCheckContext } from "./types.js";

export const SESSION_ID_ADVICE = "readiness-no-session-id";

/** Exercise the older-client header that a modern server SHOULD ignore. */
export async function probeSessionId(
  ctx: RawHttpCheckContext
): Promise<RawHttpResult | undefined> {
  const method = "server/discover";
  const protocolVersion = ctx.config.protocolVersion ?? "2026-07-28";
  try {
    return await rawRequest(ctx, {
      headers: {
        ...modernHeaders({ protocolVersion, method }),
        "Mcp-Session-Id": "mcpjam-session-probe",
      },
      body: modernRequestBody({ id: 9403, method, protocolVersion }),
      timeoutMs: Math.min(ctx.config.checkTimeout, 5_000),
    });
  } catch {
    ctx.config.signal?.throwIfAborted();
    // Other responses may still supply positive evidence.
    return undefined;
  }
}

/** Grade after all probes finish, including the wire-schema fixtures. */
export function sessionIdOutcome(
  probe: RawHttpResult | undefined,
  observedOn: string | undefined
): MCPReadinessOutcome | undefined {
  const id = SESSION_ID_ADVICE;
  const title = READINESS_CATALOG[id].title;
  if (observedOn !== undefined) {
    return {
      id,
      title,
      severity: "warning",
      specStrength: "SHOULD",
      message: `The server sent Mcp-Session-Id on its ${observedOn} response. A 2026-07-28 server SHOULD ignore the incoming session ID and avoid minting or echoing IDs.`,
      details: { method: observedOn },
    };
  }
  if (
    probe &&
    probe.status >= 200 &&
    probe.status < 300 &&
    jsonRpcResult(probe)
  ) {
    return { id, title, specStrength: "SHOULD" };
  }
  return undefined;
}
