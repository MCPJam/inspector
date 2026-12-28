/**
 * OAuth 2.1 §3.2.3: “The authorization server MUST include the HTTP
 * Cache-Control response header field (see Section 5.2 of [RFC9111]) with a
 * value of no-store in any response containing tokens, credentials, or other
 * sensitive information.”
 * A successful token response may include other cache directives alongside no-store.
 */
import type { OAuthHttpResponse } from "../../oauth/state-machines/types.js";
import type { StepResult } from "../types.js";

export const TOKEN_RESPONSE_NO_STORE = "oauth_token_response_no_store";

export function gradeTokenResponseNoStore(input: {
  applicable: boolean;
  tokenResponse?: OAuthHttpResponse;
}): Pick<StepResult, "status" | "skipReason" | "error"> {
  if (!input.applicable) {
    return { status: "skipped", skipReason: "not-applicable" };
  }
  const response = input.tokenResponse;
  if (!response || response.status < 200 || response.status >= 300) {
    return {
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message: "No successful OAuth token response was available to check.",
      },
    };
  }

  const directives = response.headers["cache-control"]?.match(
    /(?:"(?:\\[\s\S]|[^"\\])*"|[^",])+/g
  );
  if (
    directives?.some(
      (directive) => directive.trim().toLowerCase() === "no-store"
    )
  ) {
    return { status: "passed" };
  }
  return {
    status: "failed",
    error: {
      message:
        "The successful token response did not include the Cache-Control: no-store directive.",
    },
  };
}
