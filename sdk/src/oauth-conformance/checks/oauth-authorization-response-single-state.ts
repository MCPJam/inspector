/**
 * OAuth 2.1 §3.1: “Request and response parameters defined by this
 * specification MUST NOT be included more than once.”
 * §4.1.2 defines the `state` query parameter in the authorization response.
 */
import type { StepResult } from "../types.js";

export const AUTHORIZATION_RESPONSE_SINGLE_STATE =
  "oauth_authorization_response_single_state";

export function gradeAuthorizationResponseState(input: {
  applicable: boolean;
  stateParameterCount?: number;
}): Pick<StepResult, "status" | "skipReason" | "error"> {
  if (!input.applicable) {
    return { status: "skipped", skipReason: "not-applicable" };
  }
  if (input.stateParameterCount === undefined) {
    return {
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message:
          "The callback query was not available to check for repeated state parameters.",
      },
    };
  }
  if (input.stateParameterCount > 1) {
    return {
      status: "failed",
      error: {
        message:
          "The authorization response included the state parameter more than once.",
      },
    };
  }
  return { status: "passed" };
}
