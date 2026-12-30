import { ERROR_CATALOG, type NormalizedError } from "@mcpjam/sdk/browser";

export const CONNECT_OUTCOMES = [
  "success",
  "failure",
  "timeout",
  "cancelled",
] as const;
export const CONNECT_ERROR_SLUGS = Object.keys(ERROR_CATALOG);
export const CONNECT_FAILURE_ORIGINS = [
  "mcpjam",
  "user_server",
  "network",
  "unknown",
] as const;
export type ConnectFailureOrigin = (typeof CONNECT_FAILURE_ORIGINS)[number];

// Observed at the dispatch site. Never infer an OAuth phase or blame from
// a callback description, which can contain arbitrary provider text.
export const SIGN_IN_REASONS = [
  "configuration",
  "start",
  "authorize",
  "consent_required",
  "callback",
  "access_denied",
  "expired",
] as const;
export type SignInReason = (typeof SIGN_IN_REASONS)[number];

export const CONNECT_FAILURE_STEPS = [
  "reach",
  "sign_in",
  "handshake",
  "list_tools",
  "setup",
  "connect",
  "unknown",
] as const;
export const CONNECT_ERROR_TYPES = [
  "http",
  "network",
  "timeout",
  "auth",
  "jsonrpc",
  "type_error",
  "syntax_error",
  "abort",
  "error",
  "other",
] as const;

export type ConnectFailureStep = (typeof CONNECT_FAILURE_STEPS)[number];
export type ConnectErrorType = (typeof CONNECT_ERROR_TYPES)[number];

// The first tool listing also waits for the SDK to connect. A specific
// transport or negotiation failure identifies an earlier step in that call.
export function resolveConnectStep(
  step: ConnectFailureStep | undefined,
  slug: string | undefined,
): ConnectFailureStep | undefined {
  if (!step || step === "connect" || step === "list_tools") {
    switch (slug) {
      case "transport/econnrefused":
      case "transport/enotfound":
      case "transport/eai_again":
      case "transport/tls_untrusted":
        return "reach";
      case "jsonrpc/unsupported_protocol_version":
        return "handshake";
    }
  }
  return step;
}

/** Optional metadata on an Inspector connection error, including older servers. */
export type ConnectFailureError = NormalizedError & {
  inspectorStatus?: number;
  inspectorOnly?: boolean;
  connectFailure?: {
    errorType: ConnectErrorType;
    origin?: ConnectFailureOrigin;
    /** The UI can describe both transports. These diagnostics refer only to the primary. */
    primaryAttempt?: boolean;
    step?: ConnectFailureStep;
    upstreamStatus?: number;
    causeSlug?: string;
  };
};

/** A throwing getter on an SDK error must not replace the original response. */
export function addConnectDiagnostics(
  normalized: NormalizedError,
  read: () => NonNullable<ConnectFailureError["connectFailure"]>,
): ConnectFailureError {
  try {
    return { ...normalized, connectFailure: read() };
  } catch {
    return normalized;
  }
}

export function httpStatus(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 100 &&
    value <= 599
    ? value
    : undefined;
}

export function connectErrorType(error: unknown): ConnectErrorType {
  if (!(error instanceof Error)) return "other";
  switch (error.name) {
    case "TimeoutError":
      return "timeout";
    case "TypeError":
      return "type_error";
    case "SyntaxError":
      return "syntax_error";
    case "AbortError":
      return "abort";
    case "UnauthorizedError":
      return "auth";
    default:
      return "error";
  }
}
