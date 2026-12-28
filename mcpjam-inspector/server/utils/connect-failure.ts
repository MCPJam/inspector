import { describeError, type NormalizedError } from "@mcpjam/sdk";
import {
  addConnectDiagnostics,
  connectErrorType,
  httpStatus,
  resolveConnectStep,
  type ConnectFailureStep,
  type ConnectFailureError,
} from "../../shared/connect-failure.js";
import { WebRouteError } from "../routes/web/errors.js";

/** Keep the projected error intact. Hosted projection removes the original cause. */
export function withConnectFailure(
  normalized: NormalizedError,
  error: unknown,
  attemptedStep: ConnectFailureStep,
): ConnectFailureError {
  return addConnectDiagnostics(normalized, () => {
    const step =
      error instanceof WebRouteError && error.setupFailureSource
        ? "setup"
        : attemptedStep;
    const cause =
      step !== "setup" && error instanceof Error ? error.cause : undefined;
    const recovered =
      normalized.slug === "internal/unknown" && cause
        ? describeError(cause, { surface: "mcpServer" })
        : undefined;
    const upstream =
      step === "setup" || error instanceof WebRouteError ? undefined : error;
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
      upstreamStatus,
      causeSlug: recovered?.slug,
    };
  });
}
