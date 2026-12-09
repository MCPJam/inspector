/**
 * OAuth 2.1 §3.1: “Request and response parameters defined by this
 * specification MUST NOT be included more than once.”
 * §4.1.2 defines the `code` query parameter in a successful callback.
 */
import type { StepResult } from "../types.js";

export const AUTHORIZATION_RESPONSE_SINGLE_CODE =
  "oauth_authorization_response_single_code";

export function gradeAuthorizationResponseCode(input: {
  applicable: boolean;
  codeParameterCount?: number;
}): Pick<StepResult, "status" | "skipReason" | "error"> {
  if (!input.applicable) {
    return { status: "skipped", skipReason: "not-applicable" };
  }
  if (input.codeParameterCount === undefined) {
    return {
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message: "The callback query was not available to check for repeated code parameters.",
      },
    };
  }
  if (input.codeParameterCount > 1) {
    return {
      status: "failed",
      error: {
        message: "The authorization response included the code parameter more than once.",
      },
    };
  }
  return { status: "passed" };
}
