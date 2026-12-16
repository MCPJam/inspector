/**
 * Display-only server-name and transport-error enrichment for failed tool calls
 * in persisted trace views. Model-visible `error-text` is never modified; this
 * joins trace spans (`serverId`, `mcpServerName`, `errorSource`, `errorType`)
 * and optional `serverNamesById` at render time so both new and old sessions
 * show which server stopped answering and why.
 */

export interface TraceSpanErrorInfo {
  toolCallId?: string;
  serverId?: string;
  mcpServerName?: string;
  errorSource?: string;
  errorType?: string;
}

export interface TraceToolErrorDetail {
  serverName?: string;
  errorType?: string;
  errorReason: string;
}

export interface TraceToolErrorLookup {
  spansByToolCallId: Map<string, TraceSpanErrorInfo>;
  serverNamesById?: Readonly<Record<string, string>>;
}

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Plain-English reason for a server/transport/timeout failure.
 * Returns undefined for normal tool errors (`tool`), JSON-RPC server errors
 * (`server`), and 4xx HTTP statuses so they never read as server outages.
 */
export function describeTraceTransportErrorReason(
  errorSource: string | undefined,
  errorType: string | undefined,
): string | undefined {
  const source = nonEmpty(errorSource);
  const type = nonEmpty(errorType);
  if (!source) return undefined;

  if (source === "client") {
    return type === "timeout" ? "timed out" : undefined;
  }
  if (source !== "transport") return undefined;

  if (!type) return "transport error";
  const upper = type.toUpperCase();
  if (upper === "ECONNREFUSED") return "connection refused (ECONNREFUSED)";
  if (upper === "ECONNRESET") return "connection reset (ECONNRESET)";
  if (
    upper === "ETIMEDOUT" ||
    upper === "UND_ERR_CONNECT_TIMEOUT" ||
    upper === "UND_ERR_HEADERS_TIMEOUT" ||
    type === "timeout"
  ) {
    return "timed out";
  }
  if (upper === "ENOTFOUND") return "server address not found (ENOTFOUND)";
  if (type === "connection_closed" || upper === "UND_ERR_SOCKET") {
    return "connection closed";
  }
  if (upper === "_OTHER") return "server unreachable";
  if (/^5\d{2}$/.test(type)) return `HTTP ${type}`;
  if (/^4\d{2}$/.test(type)) return undefined;
  return `transport error (${type})`;
}

/**
 * Resolve a server's user-facing display name:
 * saved project name -> MCP serverInfo.name -> raw serverId.
 */
export function resolveTraceServerName(
  serverId: string | undefined,
  serverNamesById?: Readonly<Record<string, string>>,
  mcpServerName?: string,
): string | undefined {
  const id = nonEmpty(serverId);
  if (
    id &&
    serverNamesById &&
    Object.prototype.hasOwnProperty.call(serverNamesById, id)
  ) {
    const saved = nonEmpty(serverNamesById[id]);
    if (saved) return saved;
  }
  return nonEmpty(mcpServerName) ?? id;
}

export function buildTraceToolErrorLookup(
  trace: unknown,
): TraceToolErrorLookup {
  const spansByToolCallId = new Map<string, TraceSpanErrorInfo>();
  if (!isRecord(trace)) {
    return { spansByToolCallId };
  }
  if (Array.isArray(trace.spans)) {
    for (const raw of trace.spans) {
      if (!isRecord(raw)) continue;
      const toolCallId = nonEmpty(raw.toolCallId);
      if (!toolCallId) continue;
      const prev = spansByToolCallId.get(toolCallId);
      spansByToolCallId.set(toolCallId, {
        toolCallId,
        serverId: nonEmpty(raw.serverId) ?? prev?.serverId,
        mcpServerName: nonEmpty(raw.mcpServerName) ?? prev?.mcpServerName,
        errorSource: nonEmpty(raw.errorSource) ?? prev?.errorSource,
        errorType: nonEmpty(raw.errorType) ?? prev?.errorType,
      });
    }
  }
  let serverNamesById: Record<string, string> | undefined;
  if (isRecord(trace.serverNamesById)) {
    const map: Record<string, string> = {};
    for (const [k, v] of Object.entries(trace.serverNamesById)) {
      const name = nonEmpty(v);
      if (name) map[k] = name;
    }
    if (Object.keys(map).length > 0) {
      serverNamesById = map;
    }
  }
  return { spansByToolCallId, serverNamesById };
}

export function resolveTraceToolErrorDetail(
  toolCallId: string,
  originServerId: string | undefined,
  lookup: TraceToolErrorLookup | undefined,
): TraceToolErrorDetail | undefined {
  if (!lookup) return undefined;
  const span = lookup.spansByToolCallId.get(toolCallId);
  if (!span) return undefined;
  const errorReason = describeTraceTransportErrorReason(
    span.errorSource,
    span.errorType,
  );
  if (!errorReason) return undefined;
  const serverName = resolveTraceServerName(
    originServerId ?? span.serverId,
    lookup.serverNamesById,
    span.mcpServerName,
  );
  return {
    ...(serverName ? { serverName } : {}),
    ...(span.errorType ? { errorType: span.errorType } : {}),
    errorReason,
  };
}

export function formatTraceToolErrorLine(
  errorText: string,
  detail: TraceToolErrorDetail | undefined,
): string {
  if (!detail) return `Tool error: ${errorText}`;
  if (detail.serverName) {
    return `${detail.serverName} (${detail.errorReason}): ${errorText}`;
  }
  return `Tool error (${detail.errorReason}): ${errorText}`;
}

export function readTraceToolErrorDetail(
  part: unknown,
): TraceToolErrorDetail | undefined {
  if (!isRecord(part)) return undefined;
  const meta = part.callProviderMetadata;
  if (!isRecord(meta) || !isRecord(meta.mcpjam)) return undefined;
  const errorReason = nonEmpty(meta.mcpjam.errorReason);
  if (!errorReason) return undefined;
  const serverName = nonEmpty(meta.mcpjam.serverName);
  const errorType = nonEmpty(meta.mcpjam.errorType);
  return {
    ...(serverName ? { serverName } : {}),
    ...(errorType ? { errorType } : {}),
    errorReason,
  };
}
