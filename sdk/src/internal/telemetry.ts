export { rebuildNegotiationFailure } from "./negotiation-evidence.js";
import { sentryEnvelopeHeaders, sentryEventId, sentryProtocolMetadata, rebuildSentryClientReport, sentryDropCategory, type SentryBuildMetadata, type SentryDropCounter } from "./sentry-protocol.js";
import { toolNameTags } from "./tool-name-rejection.js";
export { reportToolNameRejection, toolNameRejectionTags } from "./tool-name-rejection.js";
import { rebuildSentryFacts } from "./sentry-facts.js";
export { sentryEnvelopeHeaders, sentryEventId, sentryInjectedDebugId, rebuildSentryClientReport, sentryDropCategory } from "./sentry-protocol.js";
export type { SentryDropCounter } from "./sentry-protocol.js";

/** Framework-free, reconstructive boundary for first-party telemetry clients. */
export interface TelemetryCatalog extends SentryBuildMetadata {
  files?: readonly string[];
  frameAliases?: Readonly<Record<string, string>>;
  routes?: readonly string[];
  errors?: readonly string[];
  messages?: readonly string[];
  convexQueries?: readonly string[];
  reporterSources?: readonly string[];
  slugs?: readonly string[];
  diagnosticFields?: Readonly<Record<string, readonly string[]>>;
}

type Fields = Record<string, unknown>;
const CLASSES = [
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "AbortError",
  "EvalReportingError",
];
const LEVELS = ["fatal", "error", "warning", "info", "debug", "log"];
const TAGS: Record<string, readonly string[]> = {
  deployment: ["hosted", "self_hosted"],
  actor_kind: ["user", "signedIn", "guest", "installation", "unknown"],
  platform: ["web", "npm", "electron", "darwin", "win32", "linux"],
  origin: ["mcpjam", "dependency", "external", "unknown"],
  kind: ["bug", "expected", "dependency", "unknown"],
  severity: ["error", "warning", "info"],
  error_origin: ["user_server", "user_config", "mcpjam", "ambiguous"],
  page_class: ["incident", "routine"],
  xaa_failure: ["authorization_rejected", "authorization_server_unknown"],
  ...toolNameTags,
  surface: ["tool_naming", "mcpjam_agent", "action", "api", "desktop", "sdk"],
  entrypoint: [
    "uploadEvalArtifact",
    "evalRunReporter.flush",
    "evalRunReporter.finalize",
    "reportEvalResults",
  ],
  http_status: Array.from({ length: 500 }, (_, index) => String(index + 100)),
};

export function telemetryRecord(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : {};
}

function member(value: unknown, values: readonly string[]): string | undefined {
  return typeof value === "string" && values.includes(value)
    ? value
    : undefined;
}

function bounded(value: unknown, max: number): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= max
    ? value
    : undefined;
}

function token(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

export function telemetryActorId(value: unknown): string | undefined {
  return token(
    value,
    /^(?:user_[0-9A-HJKMNP-TV-Z]{26}|(?:(?:installation:|local-runtime-)?)[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[0-9a-f]{16})$/
  );
}

export function rebuildSentryBreadcrumb<T extends object>(input: T): T | null {
  const source = telemetryRecord(input);
  const category = member(source.category, [
    "navigation",
    "ui.click",
    "http",
    "console",
    "app",
    "lifecycle",
    "process",
    "eval",
    "auth",
  ]);
  const type = member(source.type, [
    "default",
    "debug",
    "error",
    "navigation",
    "http",
    "info",
    "user",
  ]);
  return category || type
    ? ({ ...(category ? { category } : {}), ...(type ? { type } : {}) } as T)
    : null;
}

function frames(
  input: unknown,
  catalog: TelemetryCatalog
): { frames: Fields[]; dropped: number } {
  const values = Array.isArray(input) ? input : [];
  const kept: Fields[] = [];
  for (const raw of values.slice(-100)) {
    const frame = telemetryRecord(raw);
    const rawFilename =
      typeof frame.filename === "string" ? frame.filename : "";
    const ownedFile = catalog.frameAliases?.[rawFilename] ?? rawFilename;
    if (!catalog.files?.includes(ownedFile)) continue;
    const filename = catalog.frameOutputNames?.[ownedFile] ?? ownedFile;
    const lineno = bounded(frame.lineno, 1000000);
    if (lineno === undefined || !Number.isInteger(lineno) || lineno < 1) continue;
    const column = bounded(frame.colno, 1000000);
    const colno = column !== undefined && Number.isInteger(column) ? column : undefined;
    kept.push({
      filename,
      in_app: true,
      ...(lineno === undefined ? {} : { lineno }),
      ...(colno === undefined ? {} : { colno }),
    });
  }
  return { frames: kept, dropped: values.length - kept.length };
}

function exceptions(input: unknown, catalog: TelemetryCatalog) {
  const values = telemetryRecord(input).values;
  let dropped = 0;
  const kept = (Array.isArray(values) ? values.slice(-8) : []).map((raw) => {
    const value = telemetryRecord(raw);
    const type =
      member(value.type, [...CLASSES, ...(catalog.errors ?? [])]) ??
      "UnknownError";
    const stack = frames(telemetryRecord(value.stacktrace).frames, catalog);
    dropped += stack.dropped;
    return {
      type,
      value: type,
      ...(stack.frames.length ? { stacktrace: { frames: stack.frames } } : {}),
    };
  });
  return { values: kept, dropped };
}

// Open-domain tags with a bounded shape instead of a finite vocabulary: the
// HTTP status an XAA authorization server answered with, and its RFC 6749
// `error` code (section 5.2 charset, kept short).
const SHAPED_TAGS: Record<string, (value: unknown) => string | undefined> = {
  xaa_as_status: (value) =>
    typeof value === "string" && /^[1-5]\d{2}$/.test(value) ? value : undefined,
  xaa_as_error: (value) =>
    typeof value === "string" && /^[\x20-\x21\x23-\x5B\x5D-\x7E]{1,64}$/.test(value)
      ? value
      : undefined,
};

function tags(input: unknown): Fields {
  const source = telemetryRecord(input);
  const output: Fields = {};
  for (const [key, values] of Object.entries(TAGS)) {
    const value = member(source[key], values);
    if (value) output[key] = value;
  }
  for (const [key, shaped] of Object.entries(SHAPED_TAGS)) {
    const value = shaped(source[key]);
    if (value) output[key] = value;
  }
  return output;
}

/** Only the caller's authenticated/minted identity may be supplied here. */
export interface SentryBoundaryOptions extends TelemetryCatalog {
  inspectorServer?: boolean;
  actorId?: string;
  release?: string;
  environment?: "dev" | "staging" | "prod" | "preview" | "production" | "local" | "test";
}

function envelope(source: Fields, options: SentryBoundaryOptions): Fields {
  const eventId = sentryEventId(source.event_id);
  const timestamp = bounded(source.timestamp, 100000000000);
  const actor = telemetryActorId(options.actorId);
  const release = token(
    options.release,
    /^(?:mcpjam-sdk@)?\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$|^[0-9a-f]{7,40}$/
  );
  return {
    ...sentryProtocolMetadata([], options),
    ...(eventId ? { event_id: eventId } : {}),
    ...(timestamp === undefined ? {} : { timestamp }),
    ...(actor ? { user: { id: actor } } : {}),
    ...(release ? { release } : {}),
    ...(options.environment ? { environment: options.environment } : {}),
    tags: tags(source.tags),
  };
}

// The Node integration captures outside Inspector's logger. Only its exact
// unhandled mechanism can stand in for the cataloged process event.
function fatalServerTitle(
  source: Fields,
  options: SentryBoundaryOptions,
  capturedBy: string | undefined,
): string | undefined {
  if (!options.inspectorServer || options.platform !== "node" || source.level !== "fatal")
    return undefined;
  if (capturedBy) return capturedBy;
  const values = telemetryRecord(source.exception).values;
  if (!Array.isArray(values)) return undefined;
  const mechanism = telemetryRecord(telemetryRecord(values.at(-1)).mechanism);
  if (mechanism.type !== "auto.node.onuncaughtexception" || mechanism.handled !== false)
    return undefined;
  return member("process.uncaught_exception", options.diagnosticFields?.event ?? []);
}

// Updater events cross the same boundary as renderer events. Reconstruct
// only known values, never the native error, feed URL or local paths.
function desktopUpdateTags(
  source: Fields,
  options: SentryBoundaryOptions
): Record<string, string> | undefined {
  if (options.dist !== "electron-mac" && options.dist !== "electron-win")
    return;
  const raw = telemetryRecord(source.tags);
  if (raw.component !== "desktop-updater") return;
  const reason = member(raw.update_reason, [
    "updater_error",
    "download_timeout",
    "no_update",
    "install_refused",
    "install_threw",
    "install_timeout",
    "shutdown_stuck",
    "restart_failed",
    "recovery_expired",
    "marker_invalid",
    "marker_write_failed",
    "version_unchanged",
    "download_recovered",
    "install_verified",
    "install_outcome",
  ]);
  if (!reason) return;
  const result: Record<string, string> = {
    component: "desktop-updater",
    update_reason: reason,
  };
  const stage = member(raw.update_stage, [
    "downloading",
    "retry_waiting",
    "recovering",
    "installing",
    "failed",
  ]);
  const notification = member(raw.update_notification, ["failure", "outcome"]);
  const id = token(
    raw.update_attempt_id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  if (stage) result.update_stage = stage;
  if (notification) result.update_notification = notification;
  if (id) result.update_attempt_id = id;
  const contexts = telemetryRecord(source.contexts);
  const update = telemetryRecord(contexts.update);
  const outcome = member(update.install_outcome, [
    "installed",
    "not_installed",
    "unknown",
  ]);
  if (outcome) result.update_install_outcome = outcome;
  for (const key of ["from_version", "target_version", "running_version"]) {
    const version = token(update[key], /^\d{1,5}\.\d{1,5}\.\d{1,5}$/);
    if (version) result[`update_${key}`] = version;
  }
  const diagnostics = telemetryRecord(contexts.update_diagnostics);
  const domain = member(diagnostics.last_native_domain, [
    "NSURLErrorDomain",
    "NSCocoaErrorDomain",
    "SQRLUpdaterErrorDomain",
    "RACCommandErrorDomain",
  ]);
  const code = member(diagnostics.last_native_code, [
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ENOSPC",
    "EACCES",
    "EPERM",
  ]);
  if (domain) result.update_native_domain = domain;
  if (code) result.update_native_code = code;
  return result;
}

export function rebuildSentryEvent<T extends object>(
  input: T,
  options: SentryBoundaryOptions = {}
): T {
  const source = telemetryRecord(input);
  const chain = exceptions(source.exception, options);
  const extra = telemetryRecord(source.extra);
  const approvedMessage =
    member(source.message, options.messages ?? []) ??
    member(extra.message, options.messages ?? []);
  const update = desktopUpdateTags(source, options);
  const message = update
    ? `Desktop update: ${update.update_reason}`
    : approvedMessage ?? "telemetry_event";
  const safeTags = { ...tags(source.tags), ...update };
  const rawTags = telemetryRecord(source.tags);
  const query = member(rawTags.convex_function, options.convexQueries ?? []);
  const reporter = member(rawTags.source, options.reporterSources ?? []);
  if (query) safeTags.convex_function = query;
  if (reporter) safeTags.source = reporter;
  // Reconstruct XAA groups from the allowlisted reason, never raw fingerprints.
  const xaaFingerprint = safeTags.xaa_failure
    ? ["xaa.connect.mint", safeTags.xaa_failure]
    : undefined;
  const naming = safeTags.surface === "tool_naming"
    ? [safeTags.tool_provider, safeTags.tool_harness, safeTags.tool_restriction]
        .filter((tag): tag is string => typeof tag === "string")
    : [];
  const breadcrumbs = Array.isArray(source.breadcrumbs)
    ? source.breadcrumbs
        .slice(-20)
        .map((value) => rebuildSentryBreadcrumb(telemetryRecord(value)))
        .filter(Boolean)
    : [];
  const ownedFrames = chain.values.flatMap((value) => value.stacktrace?.frames ?? []);
  const facts = rebuildSentryFacts(extra, options);
  const code = typeof facts.code === "string" ? facts.code : typeof facts.slug === "string" ? facts.slug : undefined;
  const capturedBy = typeof facts.event === "string" ? facts.event : undefined;
  const last = chain.values.at(-1);
  // Give generic exceptions a searchable title even where the dashboard
  // shows only the final exception value. Never fall back to its raw text.
  if (last) {
    const title = last.type === "Error" && !ownedFrames.length
      ? fatalServerTitle(source, options, capturedBy)
      : undefined;
    last.value = code ?? query ?? reporter ?? title ?? last.type;
  }
  return {
    ...envelope(source, options),
    tags: safeTags,
    ...sentryProtocolMetadata(ownedFrames.map((frame) => String(frame.filename)), options),
    level: member(source.level, LEVELS) ?? "error",
    ...(chain.values.length
      ? {
          exception: { values: chain.values },
          ...(approvedMessage ? { message } : {}),
        }
      : { message }),
    // Exceptions keep Sentry's default hash, which groups source-mapped frames
    // across builds; emitted file/line positions move with every build. A
    // message-only event has no stack, so its finite message is the group.
    // An exception thrown wholly inside dependency code keeps no frame, so the
    // event that captured it is what separates it from every other such throw.
    // With an owned frame the stack already names the throw site, and adding
    // the event would only split and reopen groups that are correct today.
    fingerprint: xaaFingerprint ?? [
      ...(chain.values.length ? ["{{ default }}"] : []),
      chain.values.at(-1)?.type ?? message,
      ...(update?.update_stage ? [update.update_stage] : []),
      ...naming,
      // Subscription failures share one observer stack across unrelated queries.
      ...(chain.values.length && query ? [query] : []),
      ...(chain.values.length && approvedMessage ? [approvedMessage] : []),
      ...(chain.values.length && !ownedFrames.length && capturedBy
        ? [capturedBy]
        : []),
      ...(code ? [code] : []),
    ],
    extra: {
      ...facts,
      dropped_frames: Math.min(
        1000000,
        chain.dropped
      ),
    },
    ...(breadcrumbs.length ? { breadcrumbs } : {}),
  } as T;
}

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

// Only literal templates from the application catalog. Never infer a template
// from a URL or strip a query string to make an untrusted name match.
function spanName(value: unknown, routes: readonly string[] = []) {
  if (typeof value !== "string") return undefined;
  if (routes.includes(value)) return value;
  const space = value.indexOf(" ");
  return space > 0 && HTTP_METHODS.includes(value.slice(0, space)) &&
    routes.includes(value.slice(space + 1)) ? value : undefined;
}

function spanTiming(source: Fields) {
  const start = bounded(source.start_timestamp, 100000000000) ?? 0;
  const end = bounded(source.timestamp, 100000000000) ?? start;
  return { start_timestamp: start, timestamp: Math.max(start, end) };
}

const SPAN_ID = /^(?!0{16}$)[0-9a-f]{16}$/;
const TRACE_ID = /^(?!0{32}$)[0-9a-f]{32}$/;

export function rebuildSentrySpan<T extends object>(
  input: T,
  options: TelemetryCatalog = {}
): T | null {
  const source = telemetryRecord(input);
  const spanId = token(source.span_id, SPAN_ID);
  const traceId = token(source.trace_id, TRACE_ID);
  if (!spanId || !traceId) return null;
  const parentId = token(source.parent_span_id, SPAN_ID);
  const data = telemetryRecord(source.data);
  const method = member(data["http.request.method"], HTTP_METHODS);
  const code = bounded(data["http.response.status_code"], 599);
  const route = member(data["http.route"], options.routes ?? []);
  const description = spanName(source.description, options.routes) ?? route ?? "unknown_operation";
  const status = member(source.status, [
    "ok", "cancelled", "unknown_error", "invalid_argument", "deadline_exceeded",
    "not_found", "already_exists", "permission_denied", "resource_exhausted",
    "failed_precondition", "aborted", "out_of_range", "unimplemented",
    "internal_error", "unavailable", "data_loss", "unauthenticated",
  ]);
  return {
    description,
    op:
      member(source.op, [
        "http.server",
        "http.client",
        "function",
        "navigation",
        "pageload",
        "resource.script",
        "resource.css",
        "resource.img",
        "ui.long-task",
        "ui.interaction.click",
        "ui.action",
      ]) ?? "function",
    span_id: spanId,
    trace_id: traceId,
    ...(parentId && parentId !== spanId
      ? { parent_span_id: parentId } : {}),
    ...(status ? { status } : {}),
    ...spanTiming(source),
    data: {
      ...(method ? { "http.request.method": method } : {}),
      ...(code !== undefined && code >= 100 && Number.isInteger(code)
        ? { "http.response.status_code": code } : {}),
      ...(route ? { "http.route": route } : {}),
    },
  } as T;
}

export function rebuildSentryTransaction<T extends object>(
  input: T,
  options: SentryBoundaryOptions = {}
): T | null {
  const source = telemetryRecord(input);
  const trace = rebuildSentrySpan(
    telemetryRecord(telemetryRecord(source.contexts).trace),
    options
  );
  const children = Array.isArray(source.spans) ? source.spans : [];
  if (!trace) return null;
  const seen = new Set([trace.span_id]);
  const spans: Fields[] = [];
  for (const child of children) {
    const span = rebuildSentrySpan(telemetryRecord(child), options);
    if (!span || span.trace_id !== trace.trace_id || seen.has(span.span_id)) continue;
    seen.add(span.span_id);
    spans.push(span);
  }
  return {
    // Hosted request spans correlate through trace IDs, never actor identity.
    ...envelope(source, options.inspectorServer ? { ...options, actorId: undefined } : options),
    type: "transaction",
    transaction:
      spanName(source.transaction, options.routes) ?? trace.description,
    ...spanTiming(source),
    contexts: {
      trace: {
        trace_id: trace.trace_id, span_id: trace.span_id, op: trace.op,
        ...(trace.parent_span_id ? { parent_span_id: trace.parent_span_id } : {}),
        ...(trace.status ? { status: trace.status } : {}),
        data: trace.data,
      },
    },
    spans,
  } as T;
}

/** The final transport serializer denies unrelated envelope families. */
export function restrictSentryEnvelope(
  envelope: { 0: unknown; 1: unknown[] },
  options: SentryBoundaryOptions = {}
): void {
  let hasEvent = false;
  const items = envelope[1].flatMap((item) => {
    if (!Array.isArray(item)) return [];
    const type = telemetryRecord(item[0]).type;
    if (type === "client_report") {
      const report = rebuildSentryClientReport(telemetryRecord(item[1]));
      return report ? [[{ type }, report]] : [];
    }
    if (type !== "event" && type !== "transaction" && type !== "span") return [];
    if (type !== "span" && hasEvent) return [];
    if (
      typeof item[1] !== "object" ||
      item[1] === null ||
      Array.isArray(item[1])
    )
      return [];
    const value =
      type === "event"
        ? rebuildSentryEvent(item[1], options)
        : type === "transaction"
          ? rebuildSentryTransaction(item[1], options)
          : rebuildSentrySpan(item[1], options);
    if (!value) return [];
    if (type !== "span") hasEvent = true;
    return [[{ type }, value]];
  });
  envelope[1].splice(0, envelope[1].length, ...items);
  const event = items.find((item) => ["event", "transaction"].includes(String(telemetryRecord(item[0]).type)));
  envelope[0] = sentryEnvelopeHeaders(telemetryRecord(event?.[1]).event_id);
}

function itemType(item: unknown) {
  return Array.isArray(item) ? telemetryRecord(item[0]).type : undefined;
}

function transactionSpans(items: unknown[]) {
  let count = 0;
  for (const item of items) {
    if (!Array.isArray(item) || itemType(item) !== "transaction") continue;
    const spans = telemetryRecord(item[1]).spans;
    count += 1 + (Array.isArray(spans) ? spans.length : 0);
  }
  return count;
}

export function recordSentryDrops(
  before: unknown[],
  after: unknown[],
  onDrop: SentryDropCounter
) {
  // Sentry counts a rejected transaction and all its spans, including the root.
  // Compare totals because a later transaction may have taken an invalid one's slot.
  const dropped = transactionSpans(before) - transactionSpans(after);
  if (dropped > 0) onDrop("before_send", "span", Math.min(1_000_000, dropped));
  const kept = after.map(itemType);
  for (const item of before) {
    const type = itemType(item);
    const index = kept.indexOf(type);
    if (index >= 0) kept.splice(index, 1);
    else if (type !== "client_report") onDrop("before_send", sentryDropCategory(type), 1);
  }
}

/** The only serializer before a vendor transport; all other families are denied. */
export function withSentryBoundary<T extends {
  send(envelope: never): PromiseLike<unknown>;
  flush(timeout?: number): PromiseLike<boolean>;
}>(transport: T, options: () => SentryBoundaryOptions, disabled: () => boolean, onDrop?: SentryDropCounter): T {
  return {
    ...transport,
    send: async (value: { 0: unknown; 1: unknown[] }) => {
      if (disabled()) return {};
      const before = onDrop ? value[1].slice() : [];
      restrictSentryEnvelope(value, options());
      if (onDrop) recordSentryDrops(before, value[1], onDrop);
      return value[1].length ? transport.send(value as never) : {};
    },
    flush: (timeout?: number) => transport.flush(timeout),
  } as T;
}

/** Full-policy events still expose only verified file/line frame locations. */
export function rebuildSentryFrameLocations<T extends object>(input: T, catalog: TelemetryCatalog): T {
  const source = telemetryRecord(input);
  const stack = (value: unknown) => ({ frames: frames(telemetryRecord(value).frames, catalog).frames });
  const chain = (value: unknown) => {
    const row = telemetryRecord(value);
    return { ...row, values: (Array.isArray(row.values) ? row.values : []).map((entry) => {
      const item = telemetryRecord(entry);
      return { ...item, ...(item.stacktrace ? { stacktrace: stack(item.stacktrace) } : {}) };
    }) };
  };
  const result: Fields = { ...source,
    ...(source.stacktrace ? { stacktrace: stack(source.stacktrace) } : {}),
    ...(source.exception ? { exception: chain(source.exception) } : {}),
    ...(source.threads ? { threads: chain(source.threads) } : {}),
  };
  delete result.debug_meta;
  const kept = [result.stacktrace, ...[result.exception, result.threads].flatMap((value) =>
    (Array.isArray(telemetryRecord(value).values) ? telemetryRecord(value).values as unknown[] : [])
      .map((entry) => telemetryRecord(entry).stacktrace))];
  const files = kept.flatMap((value) => {
    const values = telemetryRecord(value).frames;
    return (Array.isArray(values) ? values : []).map((frame) => String(telemetryRecord(frame).filename));
  });
  return { ...result, ...sentryProtocolMetadata(files, catalog) } as T;
}

/**
 * Which agent an MCP client is, as a closed value telemetry may carry.
 *
 * `clientInfo.name` and user agents are caller-chosen text, and telemetry
 * forwards only literal unions. Matching known agents by substring keeps the
 * question "which agents use us" answerable without forwarding what a client
 * typed; anything unrecognized is `other`. Order matters: the more specific
 * pattern comes first (`claude-code` before `claude`, `cursor` before `vscode`).
 */
const MCP_CLIENT_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ["claude-code", /claude[-_ ]?code/],
  ["claude-ai", /claude/],
  ["cursor", /cursor/],
  ["windsurf", /windsurf|codeium/],
  ["codex", /codex/],
  ["copilot", /copilot/],
  ["vscode", /vscode|visual studio code/],
  ["chatgpt", /chatgpt|openai/],
  ["gemini-cli", /gemini/],
  ["goose", /goose/],
  ["opencode", /opencode/],
  ["cline", /cline/],
  ["zed", /\bzed\b/],
  ["mcp-inspector", /mcp[-_ ]inspector/],
  ["mcpjam", /mcpjam/],
];

export const MCP_CLIENT_FAMILIES = [
  ...MCP_CLIENT_PATTERNS.map(([family]) => family),
  "other",
] as const;

export function mcpClientFamily(name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  const normalized = name.trim().toLowerCase().slice(0, 200);
  if (!normalized) return undefined;
  return (
    MCP_CLIENT_PATTERNS.find(([, pattern]) => pattern.test(normalized))?.[0] ??
    "other"
  );
}
export {
  TunnelAttempt,
  relayFailureCode,
  type TunnelEvent,
  type TunnelStage,
} from "./tunnel-telemetry.js";
