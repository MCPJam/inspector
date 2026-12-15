/**
 * S237 (`modern-missing-protocol-version-rejected`), 2026-07-28
 * basic/index.mdx, Per-request protocol fields:
 * `io.modelcontextprotocol/protocolVersion` is marked required, and "A
 * request missing any required field is malformed; the server **MUST** reject
 * it with JSON-RPC error code `-32602` (Invalid params)."
 *
 * The check sends the normal `tools/list` with only the protocol version left
 * out of `_meta`. The `MCP-Protocol-Version` header stays, as the normal
 * client sends it, so the one thing wrong is the missing body field. Only
 * `-32602` passes: a server that serves the request, or refuses it with
 * another code such as `-32600` or the header error `-32020`, fails. The
 * probe and the grading are in `missing-meta-probe.ts`.
 */

import type { MCPCheckResult, RawHttpCheckContext } from "../types.js";
import type { passedResult } from "./helpers.js";
import { runMissingMetaCodeCheck } from "./missing-meta-probe.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** Request ids of the `tools/list` probe and its `server/discover` fallback. */
export const MISSING_PROTOCOL_VERSION_PROBE_IDS = [7324, 7325] as const;

export async function runMissingProtocolVersionCheck(
  meta: CheckMetadata,
  ctx: RawHttpCheckContext
): Promise<MCPCheckResult> {
  return await runMissingMetaCodeCheck(
    meta,
    ctx,
    "protocolVersion",
    MISSING_PROTOCOL_VERSION_PROBE_IDS
  );
}
