import { randomUUID } from "node:crypto";
import { resolveAppVersion } from "./log-events.js";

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
