import * as Sentry from "@sentry/node";
import { HOSTED_MODE } from "../config.js";
import type { RequestLogContext } from "./log-events.js";
import { isTrackingDisabled } from "./logger.js";
import { readRequestTrace } from "./request-trace.js";
import { runWithSentryIdentity } from "./sentry-request-identity.js";

const PROJECTS_ROUTE = "/api/v1/projects";

// The matched handler pattern and method limit volume to the list operation.
// Capture the completed root without activating a span or propagating its IDs.
export function captureProjectsTransaction(
  context: RequestLogContext,
  startedAt: number,
  durationMs: number,
  status: number,
): void {
  if (
    !HOSTED_MODE ||
    context.method !== "GET" ||
    context.route !== PROJECTS_ROUTE ||
    isTrackingDisabled()
  )
    return;
  const trace = readRequestTrace(context);
  if (
    !trace ||
    !Sentry.isEnabled() ||
    Sentry.getClient()?.getOptions().sampleRate === 0
  )
    return;

  runWithSentryIdentity(
    () => null,
    () =>
      Sentry.captureEvent({
        type: "transaction",
        transaction: PROJECTS_ROUTE,
        start_timestamp: startedAt / 1000,
        timestamp: (startedAt + durationMs) / 1000,
        contexts: {
          trace: {
            trace_id: trace.trace_id,
            span_id: trace.span_id,
            op: "http.server",
            status: Sentry.getSpanStatusFromHttpCode(status).message ?? "ok",
            data: {
              "http.request.method": "GET",
              "http.route": PROJECTS_ROUTE,
              "http.response.status_code": status,
            },
          },
        },
        spans: [],
      }),
  );
}
