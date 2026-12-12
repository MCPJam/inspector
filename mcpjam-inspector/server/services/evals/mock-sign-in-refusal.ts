import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { convexErrorData } from "../../routes/v1/convex-errors.js";
import { readMockRunSignInRefusal } from "@/shared/mock-sign-in-refusal";

/**
 * `startTestSuiteRun`'s refusal of a mock whose sign-in the person must fix,
 * as a 409 that keeps which mock and what to fix in `details`, so the Set up
 * run sheet and `submit_climb_round` can offer the fix. The backend's message
 * is forwarded as it is. Null for anything else.
 */
export function mockSignInRefusalError(error: unknown): WebRouteError | null {
  const data = convexErrorData(error) as {
    code?: unknown;
    message?: unknown;
    details?: unknown;
  } | null;
  const message = typeof data?.message === "string" ? data.message.trim() : "";
  const details =
    data?.details && typeof data.details === "object" ? data.details : {};
  const refusal = readMockRunSignInRefusal(
    { ...details, code: data?.code },
    "reason",
  );
  if (!refusal || !message) return null;
  return new WebRouteError(409, ErrorCode.CONFLICT, message, refusal);
}
