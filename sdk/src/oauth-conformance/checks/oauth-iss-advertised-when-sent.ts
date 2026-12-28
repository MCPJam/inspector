/**
 * 2026-07-28, basic/authorization/index.mdx, "Authorization Response
 * Validation": "Authorization servers that include the `iss` parameter MUST
 * advertise this by setting `authorization_response_iss_parameter_supported`
 * to `true` in their metadata". Earlier versions have no such rule.
 */
import type { StepResult } from "../types.js";

export const ISS_ADVERTISED_WHEN_SENT = "oauth_iss_advertised_when_sent";

const METADATA_FIELD = "authorization_response_iss_parameter_supported";

type Grade = Pick<StepResult, "status" | "skipReason" | "error">;

const skipped = (
  skipReason: NonNullable<StepResult["skipReason"]>,
  message: string
): Grade => ({ status: "skipped", skipReason, error: { message } });

export function gradeIssAdvertisedWhenSent(input: {
  /** The MCP version whose OAuth rules graded this run. */
  protocolVersion: string;
  /** The server asked for no sign-in. */
  noOAuth: boolean;
  /** The run signed in with client credentials. */
  clientCredentials: boolean;
  /** The authorization response the run saw; undefined when it saw none. */
  authorizationResponse: { iss?: string } | undefined;
  /** The authorization server metadata the run used. */
  metadata: Record<string, unknown> | undefined;
}): Grade {
  if (input.protocolVersion < "2026-07-28") {
    return skipped("not-applicable", "This rule starts with MCP 2026-07-28.");
  }
  if (input.noOAuth) {
    return skipped("not-applicable", "The MCP server does not use OAuth.");
  }
  if (input.clientCredentials) {
    return skipped(
      "not-applicable",
      "Client credentials sign-in has no authorization response."
    );
  }
  if (!input.authorizationResponse) {
    return skipped(
      "could-not-run",
      "Sign-in did not get back to the callback, so there was no authorization response to read. Fix the failed step and run again."
    );
  }
  if (!input.authorizationResponse.iss) {
    return skipped(
      "not-applicable",
      "The authorization response had no iss, so this rule does not apply."
    );
  }
  const advertised = input.metadata?.[METADATA_FIELD];
  if (advertised === true) return { status: "passed" };
  return {
    status: "failed",
    error: {
      message:
        advertised === undefined
          ? `The authorization response had iss, but the authorization server metadata has no ${METADATA_FIELD}. Set it to true.`
          : `The authorization response had iss, but the authorization server metadata sets ${METADATA_FIELD} to ${JSON.stringify(advertised)}. Set it to true.`,
    },
  };
}
