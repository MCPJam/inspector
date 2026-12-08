/**
 * S494 (`modern-stream-notifications-relate-to-request`), 2026-07-28
 * basic/transports/streamable-http.mdx:112-116, about the notifications a
 * server sends on the SSE stream that answers a request, before the final
 * response: "These notifications **MUST** relate to the originating client
 * request." The 2025 revisions only say SHOULD, so the check is modern-only.
 *
 * The spec does not say what "relate" means, and a log record carries no
 * request id, so the check fails only what the spec itself places elsewhere:
 *
 * - A change notification. Those are delivered on a `subscriptions/listen`
 *   stream (streamable-http.mdx:127-131, basic/patterns/subscriptions.mdx:44-47),
 *   not on the answer to some other request.
 * - `notifications/progress` naming a token this request did not carry. A
 *   progress notification must only name a token given in an active request
 *   (basic/patterns/progress.mdx:60-62), and request-scoped notifications
 *   "flow only on the response stream of the request they relate to."
 *   (streamable-http.mdx:132-134). The check sends its own token, so any
 *   other token on this stream belongs to another request.
 *
 * Logs, progress with the check's own token, and methods the spec does not
 * place elsewhere are never a failure. Only notifications sent BEFORE the
 * final response count: the sentence is about those. The rule is about an
 * SSE response stream, so a plain JSON body is never judged.
 *
 * Nothing in a tool's metadata says which tool streams notifications, so the
 * check calls the operator's logging tool with a log level, the same tool the
 * logging checks call. The call has side effects, so it is sent once and never
 * again: with the `Mcp-Param-*` headers the run's tool listing asks for, and no
 * second try after a header refusal.
 */

import type { MCPCheckResult } from "../types.js";
import {
  answeredInFrontOfServer,
  inFrontOfServerMessage,
  jsonRpcError,
  jsonRpcMessages,
  mcpParamHeaders,
  type RawHttpResult,
} from "../raw-http.js";
import { needsSetupDetails } from "../../conformance-input.js";
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";
import { isUnansweredRequest } from "./request-errors.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/**
 * Change notifications. The spec delivers each one on a `subscriptions/listen`
 * stream only, so none of them is about the request this stream answers.
 */
export const UNRELATED_NOTIFICATION_METHODS = [
  "notifications/tools/list_changed",
  "notifications/prompts/list_changed",
  "notifications/resources/list_changed",
  "notifications/resources/updated",
] as const;

/** The progress token the check puts on its request. */
export const STREAM_NOTIFICATIONS_PROGRESS_TOKEN = "mcpjam-s494-progress";

/** The log level the check asks for, so a logging tool has something to send. */
export const STREAM_NOTIFICATIONS_LOG_LEVEL = "debug";

const NO_PROBE =
  "No logging tool was given, so no request was sent that the server streams notifications for. To run this check, pick a tool that sends logs when asked.";
const NO_PROBE_HINT =
  "Select a tool that sends logs in setup, then run again.";

export interface StreamNotificationsProbe {
  toolName: string;
  arguments?: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The answer with only the SSE events a client dispatches as JSON-RPC: an
 * event cut off before its blank line was never dispatched, and a custom
 * `event:` type is not a JSON-RPC message (only the default type, `message`,
 * is).
 */
function dispatched(result: RawHttpResult): RawHttpResult {
  return result.sse
    ? {
        ...result,
        sse: result.sse.filter(
          (event) =>
            event.terminated &&
            (event.event === undefined ||
              event.event === "" ||
              event.event === "message")
        ),
      }
    : result;
}

function isResponse(record: Record<string, unknown>): boolean {
  return (
    record.jsonrpc === "2.0" &&
    record.id !== undefined &&
    ("result" in record || "error" in record)
  );
}

/**
 * Whether `record` is the response to the request `result` answers. When the
 * capture has no request id, any response counts.
 */
function answersOwnRequest(
  result: RawHttpResult,
  record: Record<string, unknown>
): boolean {
  const requestId = asRecord(result.exchange?.request?.json)?.id;
  return (
    isResponse(record) &&
    // JSON-RPC echoes the same id value: 7910 is not "7910".
    (requestId === undefined || record.id === requestId)
  );
}

/**
 * The notifications on a response before its final JSON-RPC response, in
 * stream order. Anything after the response is not covered by the rule.
 */
export function notificationsBeforeResponse(
  result: RawHttpResult
): Array<Record<string, unknown>> {
  const notifications: Array<Record<string, unknown>> = [];
  // The rule covers an SSE response stream only: a plain JSON body that looks
  // like a notification is not one sent on a stream.
  if (!result.sse) return notifications;
  for (const message of jsonRpcMessages(dispatched(result))) {
    const record = asRecord(message);
    if (!record) continue;
    // A response to another request is not this request's final response.
    if (answersOwnRequest(result, record)) break;
    if (isResponse(record)) continue;
    if (
      record.jsonrpc === "2.0" &&
      typeof record.method === "string" &&
      record.id === undefined
    ) {
      notifications.push(record);
    }
  }
  return notifications;
}

/**
 * Why the call did not show a finished stream, or undefined when it did. A
 * finished tool result means the request ran, whatever the HTTP status.
 */
function unfinishedCall(
  meta: CheckMetadata,
  response: RawHttpResult,
  probedTool: string
): { gap: MCPCheckResult; inFront: boolean } | undefined {
  // A non-2xx with no JSON-RPC reply came from in front of the server.
  if (answeredInFrontOfServer(response)) {
    return {
      inFront: true,
      gap: couldNotRunResult(
        meta,
        inFrontOfServerMessage(`tools/call ${probedTool}`, response),
        { probedTool, httpStatus: response.status }
      ),
    };
  }
  const delivered = dispatched(response);
  const own = jsonRpcMessages(delivered)
    .map((message) => asRecord(message))
    .find(
      (record): record is Record<string, unknown> =>
        record !== undefined && answersOwnRequest(response, record)
    );
  const result = asRecord(own?.result);
  const error = jsonRpcError(delivered);
  // A stream that breaks after the delivered response already showed it.
  if (
    own !== undefined &&
    !("error" in own) &&
    result?.resultType === "complete" &&
    result.isError !== true
  ) {
    return undefined;
  }
  return {
    inFront: false,
    gap: couldNotRunResult(
      meta,
      "Could not complete the supplied logging tool call",
      {
        probedTool,
        httpStatus: response.status,
        jsonRpcCode: error?.code,
        bodyError: response.bodyError,
        resultType: result?.resultType,
        toolError: result?.isError === true,
      }
    ),
  };
}

/** Server text kept in a report is cut to this many characters. */
const MAX_TEXT = 80;
/** At most this many distinct reasons are listed; the count covers the rest. */
const MAX_REASONS = 10;

function shortText(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

/** Why one notification is not about this request, or undefined when it may be. */
export function unrelatedReason(
  notification: Record<string, unknown>,
  progressToken: string | number
): string | undefined {
  const method = notification.method as string;
  if ((UNRELATED_NOTIFICATION_METHODS as readonly string[]).includes(method)) {
    return method;
  }
  if (method === "notifications/progress") {
    const token = asRecord(notification.params)?.progressToken;
    // A missing token is the schema's to grade (Wire Schema Valid).
    if (token !== undefined && token !== progressToken) {
      return `notifications/progress for token ${shortText(JSON.stringify(token) ?? String(token))}`;
    }
  }
  return undefined;
}

export async function runStreamNotificationsCheck(
  meta: CheckMetadata,
  startedAt: number,
  deps: {
    probe: StreamNotificationsProbe | undefined;
    /** The tool's `inputSchema` from the run's tool listing, if it has one. */
    inputSchema: (toolName: string) => Promise<unknown>;
    /**
     * Sends the probe's `tools/call` once, with a log level, the check's
     * progress token and these `Mcp-Param-*` headers.
     */
    send: (
      probe: StreamNotificationsProbe,
      paramHeaders: Record<string, string>
    ) => Promise<RawHttpResult>;
    /** The run's own cancel signal. */
    signal?: AbortSignal;
    /** A could-not-run for arguments that do not fit the tool, if they do not. */
    badArgs: (
      toolName: string,
      args: Record<string, unknown> | undefined,
      httpStatus: number
    ) => Promise<MCPCheckResult | undefined>;
  }
): Promise<MCPCheckResult> {
  const probe = deps.probe;
  if (!probe) {
    return couldNotRunResult(
      meta,
      NO_PROBE,
      needsSetupDetails("logProbe", NO_PROBE_HINT)
    );
  }

  let known: unknown;
  try {
    known = await deps.inputSchema(probe.toolName);
  } catch {
    // The listing could not be read, so the schema is unknown. The call still
    // goes out, with no `Mcp-Param-*` headers, as it would for an unlisted tool.
    known = undefined;
  }
  let response: RawHttpResult;
  try {
    response = await deps.send(
      probe,
      mcpParamHeaders(known, probe.arguments ?? {})
    );
  } catch (error) {
    // A cancelled run stops here, and the check's timer is reported by the
    // caller's timeout wrapper; neither is a call the server failed.
    deps.signal?.throwIfAborted();
    if (isUnansweredRequest(error)) throw error;
    return couldNotRunResult(
      meta,
      `Could not complete the logging probe: ${errorMessage(error)}`,
      {
        probedTool: probe.toolName,
        requestedLogLevel: STREAM_NOTIFICATIONS_LOG_LEVEL,
      }
    );
  }
  // An unrelated notification is the violation whether or not the call went
  // on to finish.
  const seen = notificationsBeforeResponse(response);
  const details = {
    probedTool: probe.toolName,
    requestedLogLevel: STREAM_NOTIFICATIONS_LOG_LEVEL,
    progressToken: STREAM_NOTIFICATIONS_PROGRESS_TOKEN,
    notificationCount: seen.length,
    notificationMethods: [
      ...new Set(seen.map((notification) => notification.method as string)),
    ],
  };
  const unrelated = seen
    .map((notification) =>
      unrelatedReason(notification, STREAM_NOTIFICATIONS_PROGRESS_TOKEN)
    )
    .filter((reason): reason is string => reason !== undefined);
  if (unrelated.length > 0) {
    const distinct = [...new Set(unrelated)];
    const reasons = distinct.slice(0, MAX_REASONS);
    if (distinct.length > reasons.length) {
      reasons.push(`and ${distinct.length - reasons.length} more`);
    }
    return failedResult(
      meta,
      Date.now() - startedAt,
      `The stream answering tools/call ${probe.toolName} carried ${unrelated.length} notification(s) about something other than that request: ${reasons.join(", ")}`,
      { ...details, unrelatedNotifications: reasons }
    );
  }
  const unfinished = unfinishedCall(meta, response, probe.toolName);
  if (unfinished) {
    // An answer from in front of the server says nothing about the arguments.
    if (unfinished.inFront) return unfinished.gap;
    return (
      (await deps.badArgs(
        probe.toolName,
        probe.arguments,
        response.status
      )) ?? unfinished.gap
    );
  }
  if (seen.length === 0) {
    return notApplicableResult(
      meta,
      `The server sent no notification before answering tools/call ${probe.toolName}, so there was nothing to judge.`,
      details
    );
  }
  return passedResult(meta, Date.now() - startedAt, details);
}
