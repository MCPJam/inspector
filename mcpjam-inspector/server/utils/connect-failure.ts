import { describeError, type NormalizedError } from "@mcpjam/sdk";
import {
  addConnectDiagnostics,
  connectErrorType,
  httpStatus,
  resolveConnectStep,
  type ConnectFailureOrigin,
  type ConnectFailureStep,
  type ConnectFailureError,
} from "../../shared/connect-failure.js";
import { WebRouteError } from "../routes/web/errors.js";
import {
  combinedAttempts,
  hasConnectionNetworkCode,
  upstreamTransportStatus,
} from "./hosted-connect-failure.js";

// Classify before projection discards the transport class. A status on an
// arbitrary wrapper, a message-derived slug or an SSE fallback cannot identify
// the failing hop.
function failureOrigin(
  primary: unknown,
  status: number | undefined,
): ConnectFailureOrigin | undefined {
  // Auth, rate limits and gateway failures do not establish responsibility.
  if (status !== undefined)
    return status === 500 || status === 503 ? "user_server" : undefined;
  return hasConnectionNetworkCode(primary) ? "network" : undefined;
}

/** Server-only context for a validation whose first operation can also connect. */
export type ConnectAttempt = {
  step: ConnectFailureStep;
  inProcessMock: boolean;
};

/** Read transport evidence from the original cause before it leaves the server. */
export function withConnectFailure(
  normalized: NormalizedError,
  error: unknown,
  attempt: ConnectFailureStep | ConnectAttempt,
): ConnectFailureError {
  const { step: attemptedStep, inProcessMock } = typeof attempt === "string"
    ? { step: attempt, inProcessMock: false }
    : attempt;
  // The SDK also wraps responses from our in-process mock handler in
  // SdkHttpError. Here its 500/503 is no evidence about a remote server.
  if (inProcessMock && normalized.origin === "user_server") {
    normalized = { ...normalized, origin: "ambiguous" };
  }
  return addConnectDiagnostics(normalized, () => {
    const step =
      error instanceof WebRouteError && error.setupFailureSource
        ? "setup"
        : attemptedStep;
    const upstream =
      step === "setup" || error instanceof WebRouteError ? undefined : error;
    const attempts = combinedAttempts(upstream);
    const primary = attempts ? attempts.streamable : upstream;
    const status = upstreamTransportStatus(primary);
    const origin = inProcessMock ? undefined : failureOrigin(primary, status);
    // The wrapper keeps the SSE fallback in cause. Its status and wording
    // must never be paired with the primary attempt's origin.
    if (attempts) {
      const causeSlug = origin === "network"
        ? "transport/fetch_failed"
        : describeError(primary, { surface: "mcpServer" }).slug;
      return {
        primaryAttempt: true,
        origin,
        upstreamStatus: status,
        causeSlug,
        step: origin === "network" ? "reach" : resolveConnectStep(step, causeSlug),
        errorType: connectErrorType(primary),
      };
    }
    const cause =
      step !== "setup" && error instanceof Error ? error.cause : undefined;
    const recovered =
      normalized.slug === "internal/unknown" && cause
        ? describeError(cause, { surface: "mcpServer" })
        : undefined;
    const upstreamStatus =
      httpStatus(recovered?.rawCode) ??
      (upstream instanceof Error && "statusCode" in upstream
        ? httpStatus(upstream.statusCode)
        : undefined) ??
      (upstream instanceof Error && "status" in upstream
        ? httpStatus(upstream.status)
        : undefined);
    return {
      step:
        step === "list_tools"
          ? resolveConnectStep(step, recovered?.slug ?? normalized.slug)
          : step,
      errorType: connectErrorType(error),
      origin,
      upstreamStatus,
      causeSlug: recovered?.slug,
    };
  });
}
