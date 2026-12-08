/**
 * S494 (`modern-stream-notifications-relate-to-request`), 2026-07-28
 * basic/transports/streamable-http.mdx:112-116: on the SSE stream that answers
 * a request, the server "**MAY** send JSON-RPC _notifications_ ... before the
 * final response. These notifications **MUST** relate to the originating
 * client request." The 2025 revisions only say SHOULD, so the check is
 * modern-only.
 *
 * The spec does not say what "relate" means, and a log record carries no
 * request id, so the check fails only what the spec itself places elsewhere:
 *
 * - A change notification. Those are delivered on a `subscriptions/listen`
 *   stream (streamable-http.mdx:127-131, basic/patterns/subscriptions.mdx:44-47),
 *   not on the answer to some other request.
 * - `notifications/progress` naming a token this request did not carry. A
 *   progress notification "**MUST** only reference tokens that ... were
 *   provided in an active request" (basic/patterns/progress.mdx:60), and it
 *   flows "only on the response stream of the request [it relates] to"
 *   (streamable-http.mdx:132-134). The check sends its own token, so any
 *   other token on this stream belongs to another request.
 *
 * Logs, progress with the check's own token, and methods the spec does not
 * place elsewhere are never a failure. Only notifications sent BEFORE the
 * final response count: the sentence is about those.
 *
 * Nothing in a tool's metadata says which tool streams notifications, so the
 * check calls the operator's logging tool with a log level, the same tool the
 * logging checks call.
 */

import type { MCPCheckResult } from "../types.js";
import { jsonRpcMessages, type RawHttpResult } from "../raw-http.js";
import { needsSetupDetails } from "../../conformance-input.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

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
 * The notifications on a response before its final JSON-RPC response, in
 * stream order. Anything after the response is not covered by the rule.
 */
export function notificationsBeforeResponse(
  result: RawHttpResult
): Array<Record<string, unknown>> {
  const notifications: Array<Record<string, unknown>> = [];
  // An SSE event cut off before its blank line was never dispatched.
  const delivered = result.sse
    ? { ...result, sse: result.sse.filter((event) => event.terminated) }
    : result;
  for (const message of jsonRpcMessages(delivered)) {
    const record = asRecord(message);
    if (!record) continue;
    if (record.id !== undefined && ("result" in record || "error" in record)) {
      break;
    }
    if (typeof record.method === "string" && record.id === undefined) {
      notifications.push(record);
    }
  }
  return notifications;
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
      return `notifications/progress for token ${JSON.stringify(token)}`;
    }
  }
  return undefined;
}

export async function runStreamNotificationsCheck(
  meta: CheckMetadata,
  startedAt: number,
  deps: {
    probe: StreamNotificationsProbe | undefined;
    /**
     * Sends the probe's `tools/call` with a log level and the check's
     * progress token. `attempts` holds every answer, a refused first try
     * included; `unavailable` is set when the call threw.
     */
    call: (probe: StreamNotificationsProbe) => Promise<
      | { response: RawHttpResult; attempts: RawHttpResult[] }
      | { unavailable: MCPCheckResult; attempts: RawHttpResult[] }
    >;
    /** A could-not-run when the call did not complete, else undefined. */
    unavailable: (
      response: RawHttpResult,
      toolName: string
    ) => MCPCheckResult | undefined;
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

  const call = await deps.call(probe);
  // Every answer counts, a refused first try included: an unrelated
  // notification is the violation whether or not the call went on to succeed.
  const seen = call.attempts.flatMap(notificationsBeforeResponse);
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
    const reasons = [...new Set(unrelated)];
    return failedResult(
      meta,
      Date.now() - startedAt,
      `The stream answering tools/call ${probe.toolName} carried ${unrelated.length} notification(s) about something other than that request: ${reasons.join(", ")}`,
      { ...details, unrelatedNotifications: reasons }
    );
  }
  if ("unavailable" in call) return call.unavailable;

  const gap = deps.unavailable(call.response, probe.toolName);
  if (gap) {
    return (
      (await deps.badArgs(
        probe.toolName,
        probe.arguments,
        call.response.status
      )) ?? gap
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
