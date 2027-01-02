import { setTimeout as delay } from "node:timers/promises";
import { DEFAULT_MAX_MRTR_ROUNDS } from "../mcp-client-manager/mrtr-driver.js";
import { jsonRpcResult, type RawHttpResult } from "./raw-http.js";

// Match the client SDK's pacing when nothing needs to be collected between calls.
const STATE_ONLY_RETRY_DELAY_MS = 250;

function stateOnlyRequestState(result: RawHttpResult): string | undefined {
  const payload = jsonRpcResult(result);
  if (
    result.status < 200 ||
    result.status >= 300 ||
    payload?.resultType !== "input_required" ||
    typeof payload.requestState !== "string"
  ) {
    return undefined;
  }

  const requests = payload.inputRequests;
  if (
    requests === undefined ||
    (requests !== null &&
      typeof requests === "object" &&
      !Array.isArray(requests) &&
      Object.keys(requests).length === 0)
  ) {
    return payload.requestState;
  }
  return undefined;
}

/** Follow state-only rounds while preserving the raw reply for HTTP and JSON-RPC grading. */
export async function probeStateOnlyRounds(
  send: (round: number, requestState?: string) => Promise<RawHttpResult>,
  signal?: AbortSignal
) {
  let retries = 0;
  let result = await send(retries);
  let requestState = stateOnlyRequestState(result);
  while (requestState !== undefined && retries < DEFAULT_MAX_MRTR_ROUNDS) {
    await delay(STATE_ONLY_RETRY_DELAY_MS, undefined, { signal });
    retries += 1;
    result = await send(retries, requestState);
    requestState = stateOnlyRequestState(result);
  }
  return { result, retries, stateOnly: requestState !== undefined };
}
