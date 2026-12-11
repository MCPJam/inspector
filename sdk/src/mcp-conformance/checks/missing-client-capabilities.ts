/**
 * S235 (`modern-missing-client-capabilities-rejected`), 2026-07-28
 * basic/index.mdx, Per-request protocol fields:
 * `io.modelcontextprotocol/clientCapabilities` is marked required, and "A
 * request missing any required field is malformed; the server **MUST** reject
 * it with JSON-RPC error code `-32602` (Invalid params)."
 *
 * The check sends the normal `tools/list` with only the client capabilities
 * left out of `_meta`. Only `-32602` passes: a server that serves the
 * request, or refuses it with another code such as `-32600` or `-32020`,
 * fails. The probe and the grading are in `missing-meta-probe.ts`.
 */

import type { MCPCheckResult, RawHttpCheckContext } from "../types.js";
import type { passedResult } from "./helpers.js";
import { runMissingMetaCodeCheck } from "./missing-meta-probe.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** Request ids of the `tools/list` probe and its `server/discover` fallback. */
export const MISSING_CLIENT_CAPABILITIES_PROBE_IDS = [7320, 7321] as const;

export async function runMissingClientCapabilitiesCheck(
  meta: CheckMetadata,
  ctx: RawHttpCheckContext
): Promise<MCPCheckResult> {
  return await runMissingMetaCodeCheck(
    meta,
    ctx,
    "clientCapabilities",
    MISSING_CLIENT_CAPABILITIES_PROBE_IDS
  );
}
