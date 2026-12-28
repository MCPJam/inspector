/**
 * S232 (`modern-missing-envelope-status-400`), 2026-07-28 basic/index.mdx,
 * Per-request protocol fields: "A request missing any required field is
 * malformed; the server **MUST** reject it with JSON-RPC error code `-32602`
 * (Invalid params). On HTTP, the response status **MUST** be `400 Bad
 * Request`."
 *
 * This check grades the second sentence, the HTTP status. It sends the normal
 * `tools/list` with only the client capabilities left out of `_meta`. HTTP
 * 400 passes. The error code is not graded here: the three
 * `modern-missing-*-rejected` checks grade it. A server that refuses with
 * another status, such as HTTP 200 with `-32602`, or that serves the request,
 * fails. The probe is in `missing-meta-probe.ts`.
 */

import type { MCPCheckResult, RawHttpCheckContext } from "../types.js";
import { couldNotRunResult, failedResult, passedResult } from "./helpers.js";
import {
  MISSING_META_LABEL,
  missingMetaDetails,
  sendMissingMetaProbe,
  unjudgedMissingMetaAnswer,
  withMissingMetaProbe,
} from "./missing-meta-probe.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** Request ids of the `tools/list` probe and its `server/discover` fallback. */
export const MISSING_ENVELOPE_STATUS_PROBE_IDS = [7326, 7327] as const;

export async function runMissingEnvelopeStatusCheck(
  meta: CheckMetadata,
  ctx: RawHttpCheckContext
): Promise<MCPCheckResult> {
  const startedAt = Date.now();
  return await withMissingMetaProbe(meta, ctx, async () => {
    const answer = await sendMissingMetaProbe(
      ctx,
      "clientCapabilities",
      MISSING_ENVELOPE_STATUS_PROBE_IDS
    );
    const { result, error, served, method } = answer;
    const details = missingMetaDetails(answer);
    const request = `${method} with ${MISSING_META_LABEL.clientCapabilities}`;

    // A bare 400 is the status the rule names, so it is the server's own.
    const unjudged = unjudgedMissingMetaAnswer(answer, `A ${request}`, 400);
    if (unjudged) return couldNotRunResult(meta, unjudged, details);

    if (result.status === 400 && !served) {
      return passedResult(meta, Date.now() - startedAt, details);
    }
    const answered = served
      ? `served it with a normal result (HTTP ${result.status})`
      : error
        ? `refused it with ${error.code} but HTTP ${result.status}`
        : `answered HTTP ${result.status} with no JSON-RPC error`;
    return failedResult(
      meta,
      Date.now() - startedAt,
      `MCPJam sent ${request}. The server ${answered}. A server must refuse a request that lacks a required _meta field with HTTP 400 Bad Request.`,
      details
    );
  });
}
