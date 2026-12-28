/**
 * OAuth 2.1 §3.1: “Request and response parameters defined by this
 * specification MUST NOT be included more than once.”
 * §4.1.2 defines the `state` query parameter in the authorization response.
 */
import type { StepResult } from "../types.js";

export const AUTHORIZATION_RESPONSE_SINGLE_STATE =
  "oauth_authorization_response_single_state";

export function gradeAuthorizationResponseState(input: {
  notApplicableMessage?: string;
  stateParameterCount?: number;
  earlierStepFailed?: boolean;
}): Pick<StepResult, "status" | "skipReason" | "error"> {
  if (input.notApplicableMessage) {
    return {
      status: "skipped",
      skipReason: "not-applicable",
      error: { message: input.notApplicableMessage },
    };
  }
  if (input.stateParameterCount === undefined) {
    return {
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message: input.earlierStepFailed
          ? "An earlier step failed, so this check did not run. Fix that step and run again."
          : "The client could not see the callback URL to check for repeated state parameters.",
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
  if (input.stateParameterCount === 0) {
    return {
      status: "skipped",
      skipReason: "could-not-run",
      error: { message: "The callback carried no state to check" },
    };
  }
  return { status: "passed" };
}
