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
  jsonRpcMessages,
  jsonRpcResult,
  type RawHttpResult,
} from "../raw-http.js";
import {
  callInputRequestProbe,
  readInputRequests,
  type InputRequestDeps,
} from "./input-request-kinds.js";
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  passedResult,
} from "./helpers.js";
import { isUnreachable } from "./request-errors.js";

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
 * One answer as a client gets it. An SSE event counts once its blank line
 * closed it (SSE drops a cut-off tail), and only as a message event: the
 * client SDK skips other named events.
 */
function delivered(result: RawHttpResult): RawHttpResult {
  if (!result.sse) return result;
  return {
    ...result,
    sse: result.sse.filter(
      (event) => event.terminated && (!event.event || event.event === "message")
    ),
  };
}

/** The messages the server sent on one answer. */
function messagesOn(result: RawHttpResult): unknown[] {
  return jsonRpcMessages(delivered(result));
}

/**
 * JSON-RPC requests on the answers: `jsonrpc: "2.0"`, a string `method` and
 * an `id`. JSON without that envelope (a gateway's own) is not one.
 */
export function serverRequestsOn(
  answers: readonly RawHttpResult[]
): ServerRequestSeen[] {
  return answers.flatMap((round) =>
    messagesOn(round).flatMap((message) => {
      const record = asRecord(message);
      return record?.jsonrpc === "2.0" &&
        typeof record.method === "string" &&
        "id" in record
        ? [{ method: record.method, id: record.id }]
        : [];
    })
  );
}

/** Stops the tool calls: an answer already carried a server request. */
class RequestAlreadySeen extends Error {
  constructor() {
    super("The server sent its own request, so the tool is not called again");
  }
}

/**
 * Keeps each HTTP answer the calls get in `seen` (a header retry's first
 * answer too), and stops at the first one that carries a server request.
 * That already fails the check, so the tool, which may have side effects, is
 * not called again by a `requestState` retry or a header retry.
 */
export function answerRecorder(
  seen: RawHttpResult[]
): Pick<RawHttpResult[], "push"> {
  return {
    push(...results) {
      seen.push(...results);
      if (serverRequestsOn(results).length > 0) throw new RequestAlreadySeen();
      return seen.length;
    },
  };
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
  // Grade and retry on the answers as a client gets them; `seen` keeps them
  // as sent.
  const probeDeps: InputRequestDeps = {
    ...deps,
    send: async (params, round) => delivered(await deps.send(params, round)),
  };
  let called: Awaited<ReturnType<typeof callInputRequestProbe>>;
  try {
    called = await callInputRequestProbe(meta, probeDeps);
  } catch (error) {
    // A cancelled run ends here, without a grade.
    deps.signal?.throwIfAborted();
    // A request already sent fails the check: the calls stopped at it
    // (`answerRecorder`), or a later round timed out or broke.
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
    if (isUnreachable(error)) {
      return couldNotRunResult(
        meta,
        `The server could not be reached, so how it asks for input was not seen: ${errorMessage(error)}`
      );
    }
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
  // cut off before its blank line is missing here too (see `delivered`).
  if (
    result.sse &&
    result.status >= 200 &&
    result.status < 300 &&
    !jsonRpcResult(result) &&
    !jsonRpcError(result)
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

  // A tool error is not graded, even one that also carries inputRequests.
  const payload = jsonRpcResult(result);
  if (payload?.resultType === "input_required" && payload.isError === true) {
    return (
      (await deps.badArgs(toolName, answer.probe.arguments, result.status)) ??
      couldNotRunResult(
        meta,
        `Tool "${toolName}" answered input_required with isError: true, a tool error, so how it asks for input was not graded`,
        { ...details, toolError: true }
      )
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
