import { rebuildNegotiationFailure } from "@mcpjam/sdk/internal/telemetry";
import { admissionReasons } from "./admission-reasons.js";
import { sha256Hex } from "@mcpjam/sdk/contract";
import { INTERNAL_TO_V1_CODE, V1_ERROR_CODES } from "@mcpjam/sdk/public-api";
import catalog from "./telemetry-catalog.generated.json";
import { ONBOARDING_TURN_PHASES } from "./onboarding-trace.js";

type Fields = Record<string, unknown>;
export type StrictLogFieldRule = {
  kind?: string;
  values?: readonly string[];
  max?: number;
  integer?: true;
};
const rules: Record<string, StrictLogFieldRule> = catalog.fields;
const messages = new Set<string>(catalog.messages);
const ERROR_CLASSES = [
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "AbortError",
  ...catalog.errors,
];
// Entry points are fixed by the manager's construction site. The shared
// hosted manager also serves workers, so its label says nothing about users.
const NEGOTIATION_SURFACES = [
  "local-inspector", "hosted-direct", "hosted-chat", "evals",
] as const;
export type NegotiationSurface = (typeof NEGOTIATION_SURFACES)[number];

const ENUMS: Record<string, readonly string[]> = {
  admissionReason: admissionReasons,
  environment: ["prod", "staging", "preview", "dev", "local", "test"],
  authType: ["signedIn", "guest", "system", "unknown"],
  origin: ["mcpjam", "user_server", "user_config", "ambiguous"],
  method: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
  level: ["debug", "info", "warn", "error"],
  // The error describer's catalog keys, the slug behind an `origin`.
  slug: catalog.slugs,
};

/**
 * A Convex document ID: the shape the backend collector's `convexId` rule
 * keeps and the error-class-spike monitor counts. Only a shape; the value's
 * provenance is its writer's (`LogConvexId`, `server/utils/log-convex-id.ts`).
 */
export function isLogConvexIdShape(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9]{32}$/.test(value);
}

/** Own keys only: a field named `toString` or `constructor` has no rule. */
function own<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

/** The rule a context or payload field must meet to be copied into a row. */
export function strictLogFieldRule(key: string): StrictLogFieldRule | undefined {
  const rule = own(rules, key);
  const values = own(ENUMS, key) ?? rule?.values;
  if (values) return { values };
  if (rule?.kind === "number") {
    if (key === "outputTokens")
      return { kind: "number", max: 1_000_000, integer: true };
    return { kind: "number", max: key === "durationMs" ? 86400000 : 1000000000 };
  }
  return rule;
}

function approved(value: unknown, values: readonly string[]) {
  return typeof value === "string" && values.includes(value)
    ? value
    : undefined;
}

export function strictLogError(error: unknown): string {
  try {
    const name = error instanceof Error ? error.name : undefined;
    return approved(name, ERROR_CLASSES) ?? "UnknownError";
  } catch {
    return "UnknownError";
  }
}

// Match static fragments in order. Never interpolate values back into the row.
// Ambiguous matches stay unknown, and no input can trigger regex backtracking.
function templateMessage(message: string): string | undefined {
  let match: string | undefined;
  for (const parts of catalog.logTemplates) {
    const prefix = parts[0];
    const suffix = parts[parts.length - 1];
    if (!message.startsWith(prefix) || !message.endsWith(suffix)) continue;
    let offset = prefix.length;
    const end = message.length - suffix.length;
    for (let i = 1; i < parts.length - 1; i++) {
      const index = message.indexOf(parts[i], offset);
      if (index === -1) {
        offset = end + 1;
        break;
      }
      offset = index + parts[i].length;
    }
    if (offset > end) continue;
    if (match) return undefined;
    match = parts.join("{}");
  }
  return match;
}

/** Legacy callsites keep code-owned prefixes; their free text is never emitted. */
export function buildLegacyLogRow(
  message: string,
  context: Fields,
  error?: unknown,
): Fields {
  const event = message.startsWith("[harness][timing] ")
    ? "harness.timing"
    : message.startsWith("[harness][bootstrap] turn=failed")
      ? "harness.bootstrap"
      : message === "[harness] turn failed"
        ? "harness.turn.failed"
        : "log.unknown";
  // A legacy caller passes whatever it holds, so its context names no ID.
  const untrusted = Object.fromEntries(
    Object.entries(context).filter(
      ([key]) => strictLogFieldRule(key)?.kind !== "convexId",
    ),
  );
  const row = buildStrictLogRow(event, untrusted, {}, error);
  if (event !== "log.unknown") return row;
  // Debug calls have no templates of their own. They can share a prefix
  // with a warning, so only an exact catalog match may identify them.
  const exact = messages.has(message);
  if (context.level === "debug" && !exact) return row;
  const label = exact ? message : templateMessage(message);
  if (label) {
    row.event = `log.${sha256Hex(label).slice(0, 16)}`;
    row.message = label;
    row.fingerprint = `${row.event}:${row.route}:${row.errorClass ?? "none"}`;
  }
  return row;
}

/**
 * Context is resolved by the server; event payload fields cannot replace it.
 * Convex IDs are copied from that context alone: a payload ID is never a
 * fallback, also when the context holds null or no such field.
 */
export function buildStrictLogRow(
  name: string,
  context: Fields,
  payload: Fields = {},
  error?: unknown,
): Fields {
  const event = approved(name, catalog.events) ?? "log.unknown";
  const row: Fields = { event, timestamp: new Date().toISOString() };
  copySafeLogContext(row, context, payload);
  copyOnboardingTrace(row, event, payload);
  if (event === "mcp.connection.negotiated") {
    // Other events use "surface" for unrelated values. Do not expand the
    // global catalog or accept a generic status on a system log.
    delete row.surface;
    const surface = approved(payload.surface, NEGOTIATION_SURFACES);
    if (surface) row.surface = surface;
    if (row.outcome === "failed") {
      delete row.negotiatedEra;
      const failure = rebuildNegotiationFailure(payload.failure, row.transport === "http");
      row.negotiationCause = failure.cause;
      if (failure.status !== undefined) row.negotiationStatus = failure.status;
    }
  }
  if (event === "model_catalog.refresh.failed") {
    row.level = "warn";
    delete row.reason;
    const reason = approved(payload.reason, [
      "fetch_failed",
      "invalid_catalog",
    ]);
    if (reason) row.reason = reason;
  }
  // The web routes classify an HTTP answer from an MCP dependency as
  // 424. This code is deliberately absent from the public v1 API.
  const webDependencyFailure =
    event === "http.request.failed" &&
    row.statusCode === 424 &&
    typeof row.route === "string" &&
    row.route.startsWith("/api/web/") &&
    !row.route.endsWith("*");
  const code = approved(payload.errorCode, [
    ...(webDependencyFailure ? ["UPSTREAM_HTTP_ERROR"] : []),
    ...V1_ERROR_CODES,
    ...Object.keys(INTERNAL_TO_V1_CODE),
    "agent_billing_rejected",
    "abort",
    "connection_closed",
    "mcp_error",
    "unhandled_exception",
    "unknown",
  ]);
  if (code) row.errorCode = code;
  if (
    event === "route.operation.failed" &&
    code === "agent_billing_rejected" &&
    (context.reason ?? payload.reason) === "payment_not_confirmed"
  )
    row.reason = "payment_not_confirmed";
  if (error !== undefined || event.endsWith(".failed")) {
    row.errorClass = strictLogError(error);
    row.knownError = row.errorClass !== "UnknownError";
    row.errorCode = code ?? "unknown";
  }
  row.fingerprint = [
    event,
    row.route,
    row.statusCode ?? "none",
    row.errorClass ?? "none",
    code ?? "none",
  ].join(":");
  if (event === "telemetry_canary") {
    row.route = "inspector";
    row.canaryRoute = "inspector";
    row.slot = Math.floor(Date.parse(String(row.timestamp)) / 300000);
    row.emittedAt = row.timestamp;
    row.canaryId = sha256Hex(`inspector:${row.slot}`);
  }
  return row;
}

/** Caller-supplied IDs become diagnostic hashes, never raw IDs or authority. */
function copyOnboardingTrace(row: Fields, event: string, payload: Fields) {
  if (
    event !== "plugin.onboarding.turn" &&
    event !== "plugin.onboarding.turn.stalled"
  ) return;
  if (
    typeof payload.attemptId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(payload.attemptId)
  ) row.onboardingAttemptHash = sha256Hex(`plugin.onboarding.attempt:${payload.attemptId}`);
  if (isLogConvexIdShape(payload.pluginVersionId))
    row.onboardingVersionHash = sha256Hex(`plugin.onboarding.version:${payload.pluginVersionId}`);
  if (
    event === "plugin.onboarding.turn.stalled" &&
    typeof payload.lastPhase === "string" &&
    ["received", ...ONBOARDING_TURN_PHASES].includes(payload.lastPhase)
  ) row.lastPhase = payload.lastPhase;
  if (
    event === "plugin.onboarding.turn" &&
    typeof payload.code === "string" &&
    (["stream_error", "ended_without_finish"].includes(payload.code) ||
      /^http_[1-5][0-9]{2}$/.test(payload.code))
  ) row.code = payload.code;
  const value = payload.phases;
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const phases: Fields = {};
  for (const phase of ONBOARDING_TURN_PHASES) {
    const elapsed = Object.getOwnPropertyDescriptor(value, phase)?.value;
    if (
      typeof elapsed === "number" && Number.isInteger(elapsed) &&
      elapsed >= 0 && elapsed <= 86_400_000
    ) phases[phase] = elapsed;
  }
  if (Object.keys(phases).length) row.phases = phases;
}

function copySafeLogContext(row: Fields, context: Fields, payload: Fields) {
  for (const [key, value] of Object.entries({ ...payload, ...context })) {
    const rule = strictLogFieldRule(key);
    if (rule?.values) {
      const kept = approved(value, rule.values);
      if (kept !== undefined) row[key] = kept;
    } else if (rule?.kind === "boolean" && typeof value === "boolean")
      row[key] = value;
    else if (
      rule?.kind === "number" &&
      typeof value === "number" &&
      Number.isFinite(value) &&
      (!rule.integer || Number.isInteger(value)) &&
      value >= 0 &&
      value <= (rule.max ?? 0)
    )
      row[key] = value;
  }
  for (const [key, value] of Object.entries(context))
    if (strictLogFieldRule(key)?.kind === "convexId" && isLogConvexIdShape(value))
      row[key] = value;
  if (
    typeof context.requestId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      context.requestId,
    )
  )
    row.requestId = context.requestId;
  const ua = context.userAgent;
  row.userAgentFamily =
    typeof ua !== "string"
      ? "other"
      : ua.startsWith("mcpjam-mcp-worker")
        ? "mcpjam-mcp-worker"
        : ua.startsWith("mcpjam-sdk")
          ? "sdk"
          : ua.startsWith("curl/")
            ? "curl"
            : ua.startsWith("Mozilla/")
              ? "browser"
              : "other";
  const path =
    typeof context.route === "string"
      ? context.route.replace(/\/$/, "") || "/"
      : "";
  // Hono dispatches HEAD through the GET handler but logs the original method.
  const handlerMethod = context.method === "HEAD" ? "GET" : context.method;
  const approvedRoute = (pattern: string, handlerOnly = false) =>
    catalog.routeEntries.some(
      (entry) =>
        entry.path === pattern &&
        (!handlerOnly || !entry.middleware) &&
        (entry.method === "ALL" || entry.method === handlerMethod),
    );
  row.route = approvedRoute(path) ? path : "unknown_route";
  // Early middleware replies carry the mount and the intended handler.
  // Only a registered template within that mount can replace the wildcard.
  const target = context.targetRoute;
  if (
    row.route === path &&
    path.endsWith("/*") &&
    typeof target === "string" &&
    target.startsWith(path.slice(0, -1)) &&
    !target.endsWith("*") &&
    approvedRoute(target, true)
  )
    row.route = target;
  const release = context.release;
  if (
    typeof release === "string" &&
    /^(?:\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?|[0-9a-f]{7,40})$/.test(release)
  )
    row.release = release;
  // `environment` is whatever ENVIRONMENT the deploy carries, and a preview
  // copied from staging carries `staging`. The Railway environment name and
  // public host tell a preview's rows apart from staging's.
  const name = context.deploymentName;
  if (
    typeof name === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)
  )
    row.deploymentName = name;
  const host = context.deploymentHost;
  if (
    typeof host === "string" &&
    host.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)
  )
    row.deploymentHost = host;
}
