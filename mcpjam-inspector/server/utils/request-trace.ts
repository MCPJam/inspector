import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import { resolveAppVersion, type LogEventName } from "./log-events.js";

// The private symbol survives context spreads (including stream close), but
// JSON, incoming headers and string-keyed logger fields cannot supply it.
const root = Symbol("request trace");

function version() {
  const value = resolveAppVersion();
  return value &&
    value.length <= 64 &&
    /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(value)
    ? { appVersion: value }
    : {};
}

class RequestTrace {
  // UUIDv4 version and variant bits keep each ID nonzero. A local root has
  // no parent. Never borrow a client-provided trace or the public request ID.
  readonly fields = Object.freeze({
    trace_schema_version: 1,
    trace_id: randomUUID().replaceAll("-", ""),
    span_id: randomUUID().replaceAll("-", "").slice(-16),
    ...version(),
  });
}

export function createRequestTrace() {
  return { [root]: Object.freeze(new RequestTrace()) };
}

export function readRequestTrace(context: object) {
  if (root in context && context[root] instanceof RequestTrace)
    return context[root].fields;
}

// Keep the response-only join outside the shared context and Sentry trace.
// Only the frozen local root can carry it across middleware context spreads.
const backendIds = new WeakMap<object, string>();
const productionOrigin = "https://rt-http.mcpjam.com";
const projectsRoute = "/api/v1/projects";
const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function recordProjectsBackendId(
  c: Context,
  configured: string,
  target: URL,
  response: Response,
) {
  const context = c.var.requestLogContext;
  if (
    context?.environment !== "prod" ||
    c.req.method !== "GET" ||
    c.req.routePath !== projectsRoute ||
    (configured !== productionOrigin &&
      configured !== productionOrigin + "/") ||
    target.origin !== productionOrigin ||
    target.pathname !== "/v1/projects" ||
    target.username ||
    target.password ||
    target.hash ||
    response.redirected !== false ||
    response.url !== target.href
  )
    return;

  const trace = readRequestTrace(context);
  const id = response.headers.get("x-request-id");
  if (trace && id?.length === 36 && uuidV4.test(id)) backendIds.set(trace, id);
}

export function readAxiomRequestTrace(context: object, event: LogEventName) {
  const trace = readRequestTrace(context);
  if (
    !trace ||
    (event !== "http.request.completed" && event !== "http.request.failed")
  ) {
    return trace;
  }
  const id = backendIds.get(trace);
  return id ? { ...trace, backend_request_id: id } : trace;
}
