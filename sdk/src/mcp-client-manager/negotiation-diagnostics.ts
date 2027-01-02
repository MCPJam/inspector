import {
  InsufficientScopeError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { RETRYABLE_NODE_ERROR_CODES } from "../error-describer/node-errno.js";
import {
  negotiationHttpFailure,
  type NegotiationFailure,
} from "../internal/negotiation-evidence.js";
import {
  classifyNegotiationFailureClass,
  unwrapEraNegotiationCause,
} from "./errors.js";

/** Preserve the local SDK callback's class. Only failure travels to the log. */
export function negotiationDiagnostics(
  error: unknown,
  signal?: AbortSignal
): {
  failureClass: string;
  failure: NegotiationFailure;
} {
  const failureClass = localClass(error);
  try {
    // A caller can abort while SSE is in flight. The combined error may
    // still describe the earlier HTTP response. Never inspect reason text.
    const reason = signal?.aborted ? signal.reason : undefined;
    const interrupted =
      reason instanceof DOMException && reason.name === "TimeoutError"
        ? "timeout"
        : "cancelled";
    return {
      failureClass,
      failure: signal?.aborted
        ? { cause: interrupted }
        : negotiationFailure(error),
    };
  } catch {
    // A malformed diagnostic getter must not erase the failed attempt.
    return { failureClass, failure: { cause: "unknown" } };
  }
}

// Unreadable local metadata cannot invalidate independent evidence.
function localClass(error: unknown): string {
  try {
    return classifyNegotiationFailureClass(unwrapEraNegotiationCause(error));
  } catch {
    return "unknown";
  }
}

function field(input: unknown, key: string): unknown {
  if (!input || typeof input !== "object") return undefined;
  try {
    return Object.getOwnPropertyDescriptor(input, key)?.value;
  } catch {
    return undefined;
  }
}

function httpFailure(error: SdkHttpError): NegotiationFailure {
  const data = field(error, "data");
  const status = field(data, "status");
  if (typeof status !== "number") return { cause: "unknown" };
  const challenge = field(data, "authChallenge");
  if (
    status === 401 &&
    field(challenge, "source") === "http_401" &&
    field(field(challenge, "facets"), "challengeHeader") === "bearer"
  ) {
    return negotiationHttpFailure(
      status,
      field(challenge, "error") === "invalid_token"
        ? "auth_rejected"
        : "auth_challenge"
    );
  }
  return negotiationHttpFailure(status);
}

/**
 * A combined failure keeps the primary attempt on streamableCause. Its
 * ordinary cause is SSE, and its outer auth status may come from either.
 * Never use the wrapper status or parse a server-controlled message.
 */
function negotiationFailure(error: unknown): NegotiationFailure {
  let current = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
    const primary = Object.getOwnPropertyDescriptor(current, "streamableCause");
    if (primary) {
      current = primary.value;
      continue;
    }
    if (current instanceof SdkHttpError) return httpFailure(current);
    if (current instanceof InsufficientScopeError)
      return { cause: "auth_challenge", status: 403 };
    if (current instanceof UnauthorizedError) return { cause: "auth_required" };
    const name =
      current instanceof DOMException ? current.name : field(current, "name");
    if (name === "AbortError") return { cause: "cancelled" };
    const code = field(current, "code");
    if (
      name === "TimeoutError" ||
      code === SdkErrorCode.RequestTimeout ||
      code === "ETIMEDOUT" ||
      code === "UND_ERR_CONNECT_TIMEOUT" ||
      code === "UND_ERR_HEADERS_TIMEOUT"
    )
      return { cause: "timeout" };
    if (typeof code === "string" && RETRYABLE_NODE_ERROR_CODES.has(code))
      return { cause: "network" };
    const dataCause =
      current instanceof SdkError && code === SdkErrorCode.EraNegotiationFailed
        ? field(field(current, "data"), "cause")
        : undefined;
    current = dataCause ?? field(current, "cause");
  }
  return { cause: "unknown" };
}
