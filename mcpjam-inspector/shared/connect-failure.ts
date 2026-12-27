import { ERROR_CATALOG, type NormalizedError } from "@mcpjam/sdk/browser";

export const CONNECT_OUTCOMES = [
  "success",
  "failure",
  "timeout",
  "cancelled",
] as const;
export const CONNECT_ERROR_SLUGS = Object.keys(ERROR_CATALOG);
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

/** Optional metadata on an Inspector connection error, including older servers. */
export type ConnectFailureError = NormalizedError & {
  inspectorStatus?: number;
  inspectorOnly?: boolean;
  connectFailure?: {
    errorType: ConnectErrorType;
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
