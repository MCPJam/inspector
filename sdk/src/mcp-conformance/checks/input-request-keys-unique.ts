/**
 * S500 (`modern-input-request-keys-unique`), 2026-07-28
 * basic/patterns/mrtr.mdx:228: "`inputRequests` keys are server assigned
 * identifiers and **MUST** be unique within the scope of the request."
 *
 * `inputRequests` is a JSON object, and `JSON.parse` keeps only the last of a
 * repeated key, so the parsed answer never shows a repeat. The check reads
 * the keys from the raw text of the message that carried the answer.
 *
 * Only the answer that asked is graded. The client answers under these keys
 * (mrtr.mdx:102), and a server SHOULD ask again for what a client left out
 * (mrtr.mdx:267), so the same key in a later round is not a repeat.
 *
 * It calls the operator's `inputRequestKeysProbe` (else the shared
 * `inputRequiredProbe`) the way S132 does: declaring elicitation, sampling and
 * roots, and retrying a state-only answer with its `requestState`.
 */

import type { MCPCheckResult } from "../types.js";
import { jsonRpcResult, type RawHttpResult } from "../raw-http.js";
import { rawObjectKeys, repeatedKeys } from "../raw-json-keys.js";
import {
  callInputRequestProbe,
  readInputRequests,
  type InputRequestDeps,
} from "./input-request-kinds.js";
import { couldNotRunResult, failedResult, passedResult } from "./helpers.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

const RESULT_INPUT_REQUESTS = ["result", "inputRequests"] as const;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The raw text of the JSON-RPC message that carried `payload`: the SSE frame
 * whose parsed result it is, or the whole body of a JSON answer.
 */
export function rawMessageText(
  result: RawHttpResult,
  payload: Record<string, unknown>
): string | undefined {
  if (result.sse) {
    return result.sse.find((event) => asRecord(event.json)?.result === payload)
      ?.data;
  }
  return result.bodyText;
}

export async function runInputRequestKeysUniqueCheck(
  meta: CheckMetadata,
  startedAt: number,
  deps: InputRequestDeps
): Promise<MCPCheckResult> {
  const called = await callInputRequestProbe(meta, deps);
  if ("done" in called) return called.done;
  const read = await readInputRequests(meta, called.answer, deps.badArgs);
  if ("done" in read) return read.done;

  const { result } = called.answer;
  const toolName = called.answer.probe.toolName;
  const payload = jsonRpcResult(result);
  const text = payload && rawMessageText(result, payload);
  const keys =
    text === undefined ? undefined : rawObjectKeys(text, RESULT_INPUT_REQUESTS);
  if (!keys) {
    return couldNotRunResult(
      meta,
      `Tool "${toolName}" answered input_required, but MCPJam could not find inputRequests in the raw text of the answer, so it could not read the keys as written`,
      read.details
    );
  }

  const repeats = repeatedKeys(keys);
  const details = { ...read.details, inputRequestKeys: keys };
  if (repeats.size === 0) {
    return passedResult(meta, Date.now() - startedAt, details);
  }
  const named = [...repeats]
    .map(([key, count]) => `"${key}" ${count} times`)
    .join(", ");
  return failedResult(
    meta,
    Date.now() - startedAt,
    `MCPJam called tool "${toolName}", declaring elicitation (form and URL), sampling (with tools) and roots. The server answered input_required, and its inputRequests writes the key ${named}. Each key must be used once: a client reading the JSON keeps only one of them, so the other input request is lost.`,
    { ...details, repeatedKeys: Object.fromEntries(repeats) }
  );
}
