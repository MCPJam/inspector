import * as Sentry from "@sentry/node";
import { tryDecodeURI } from "hono/utils/url";
import { HOSTED_MODE } from "../config.js";
import type { RequestLogContext } from "./log-events.js";
import { isTrackingDisabled, logger } from "./logger.js";
import { readRequestTrace } from "./request-trace.js";
import { runWithSentryIdentity } from "./sentry-request-identity.js";

const PROJECTS_ROUTE = "/api/v1/projects";

// A sampled parent can override tracesSampleRate: 0. Keep the HTTP integration's
// request isolation, but let the matched handler alone supply this local root.
function ignoreProjectsRequestSpan(url: string, request: { method?: string }) {
  return (
    HOSTED_MODE &&
    request.method === "GET" &&
    tryDecodeURI(url.split(/[?#]/, 1)[0]) === PROJECTS_ROUTE
  );
}

// The SDK also filters 401–404 on manually captured HTTP transactions.
// Preserve only our marked root. All other events keep the SDK's own policy.
export function projectsHttpIntegration() {
  const http = Sentry.httpIntegration({
    ignoreIncomingRequests: ignoreProjectsRequestSpan,
  });
  const process = http.processEvent?.bind(http);
  if (process) {
    http.processEvent = (event, hint, client) =>
      event.type === "transaction" &&
      event.transaction === PROJECTS_ROUTE &&
      event.sdkProcessingMetadata?.projectsListRoot === true
        ? event
        : process(event, hint, client);
  }
  return http;
}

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
    (context.targetRoute ?? context.route) !== PROJECTS_ROUTE ||
    isTrackingDisabled()
  )
    return;
  try {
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
          sdkProcessingMetadata: { projectsListRoot: true },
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
  } catch {
    // A synchronous SDK error after next() would replace the handler's response.
    logger.warn("Failed to record the projects list transaction");
  }
}
