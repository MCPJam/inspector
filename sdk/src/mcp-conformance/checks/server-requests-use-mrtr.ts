/**
 * S501 (`modern-server-requests-use-mrtr`), 2026-07-28
 * basic/patterns/mrtr.mdx:10: "Servers **MUST** send server-to-client requests
 * (such as `roots/list`, `sampling/createMessage`, or `elicitation/create`)
 * using the MRTR pattern. The previous pattern of server-initiated requests is
 * no longer supported."
 *
 * MRTR: the server answers `input_required` and puts its questions in
 * `inputRequests`; the client calls again with the answers. The old way is a
 * JSON-RPC request of the server's own (a `method` and an `id`) sent while it
 * answers the call, e.g. on the SSE stream of the answer.
 *
 * Nothing in a tool's metadata says which tool asks for input, so the check
 * calls the operator's `serverRequestsProbe` (else the shared
 * `inputRequiredProbe`) the way S132 does: declaring
 * elicitation, sampling and roots, so the server may ask for any of them, and
 * retrying a state-only answer with its `requestState`.
 */

import type { MCPCheckResult } from "../types.js";
import {
  jsonRpcError,
  jsonRpcResult,
  type RawHttpResult,
} from "../raw-http.js";
import {
  callInputRequestProbe,
  readInputRequests,
  type InputRequestDeps,
} from "./input-request-kinds.js";
import { couldNotRunResult, failedResult, passedResult } from "./helpers.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** A request the server sent of its own while answering the probe's call. */
export interface ServerRequestSeen {
  method: string;
  id: unknown;
}

/** What S501 needs: S132's deps, plus every answer the sends got. */
export interface ServerRequestsDeps extends InputRequestDeps {
  /**
   * Every HTTP answer to the probe's calls, in order, filled while the check
   * runs: each round, and an answer a header retry replaced. A request on any
   * of them was sent, whatever came after it.
   */
  seen: readonly RawHttpResult[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The messages the server sent on one answer. An SSE frame counts once it
 * was closed by its blank line; a cut-off tail was not fully sent.
 */
function messagesOn(result: RawHttpResult): unknown[] {
  if (result.sse) {
    return result.sse
      .filter((event) => event.terminated && event.json !== undefined)
      .map((event) => event.json);
  }
  return result.json === undefined ? [] : [result.json];
}

/** JSON-RPC requests on the answers: a string `method` and an `id`. */
export function serverRequestsOn(
  answers: readonly RawHttpResult[]
): ServerRequestSeen[] {
  return answers.flatMap((round) =>
    messagesOn(round).flatMap((message) => {
      const record = asRecord(message);
      return typeof record?.method === "string" && "id" in record
        ? [{ method: record.method, id: record.id }]
        : [];
    })
  );
}

/** The Fail for requests the server sent of its own, if it sent any. */
function failOnServerRequests(
  meta: CheckMetadata,
  startedAt: number,
  toolName: string,
  details: Record<string, unknown>,
  seen: readonly RawHttpResult[]
): MCPCheckResult | undefined {
  const requests = serverRequestsOn(seen);
  if (requests.length === 0) return undefined;
  const methods = [...new Set(requests.map((request) => request.method))];
  const count = requests.length;
  return failedResult(
    meta,
    Date.now() - startedAt,
    `MCPJam called tool "${toolName}", declaring elicitation (form and URL), sampling (with tools) and roots. The server sent ${
      count === 1
        ? "its own JSON-RPC request"
        : `${count} JSON-RPC requests of its own`
    } (${methods.join(", ")}) while answering the call. On 2026-07-28 a server asks the client for input only inside an input_required answer, in inputRequests.`,
    { ...details, serverRequests: requests }
  );
}

export async function runServerRequestsUseMrtrCheck(
  meta: CheckMetadata,
  startedAt: number,
  deps: ServerRequestsDeps
): Promise<MCPCheckResult> {
  let called: Awaited<ReturnType<typeof callInputRequestProbe>>;
  try {
    called = await callInputRequestProbe(meta, deps);
  } catch (error) {
    // A later round timed out or broke, but a request already sent still
    // fails the check.
    const toolName = deps.probe?.toolName;
    const failed =
      toolName === undefined
        ? undefined
        : failOnServerRequests(
            meta,
            startedAt,
            toolName,
            { probedTool: toolName, httpStatus: deps.seen.at(-1)?.status },
            deps.seen
          );
    if (failed) return failed;
    throw error;
  }
  if ("done" in called) return called.done;

  const { answer } = called;
  const toolName = answer.probe.toolName;
  const { result } = answer;
  const details: Record<string, unknown> = {
    probedTool: toolName,
    httpStatus: result.status,
    ...(answer.retries > 0 ? { retries: answer.retries } : {}),
  };

  // A request already sent fails the check, whatever came after it.
  const failed = failOnServerRequests(
    meta,
    startedAt,
    toolName,
    details,
    deps.seen
  );
  if (failed) return failed;

  // The stream ended (or the timer did) before the answer to the call, and
  // carried no request before that: nothing to grade either way. An answer
  // cut off before its blank line counts as missing: SSE drops that event.
  const finished = result.sse && {
    ...result,
    sse: result.sse.filter((event) => event.terminated),
  };
  if (
    finished &&
    result.status >= 200 &&
    result.status < 300 &&
    !jsonRpcResult(finished) &&
    !jsonRpcError(finished)
  ) {
    return couldNotRunResult(
      meta,
      `The SSE stream answering the call to "${toolName}" ended before its final response and carried no server request, so how the server asks for input was not seen`,
      {
        ...details,
        ...(result.bodyError ? { bodyError: result.bodyError } : {}),
      }
    );
  }

  const read = await readInputRequests(meta, answer, deps.badArgs);
  if ("done" in read) return read.done;
  const inputRequests = Object.fromEntries(
    read.entries.map(([key, value]) => [key, asRecord(value)?.method])
  );
  return passedResult(meta, Date.now() - startedAt, {
    ...read.details,
    inputRequests,
  });
}
