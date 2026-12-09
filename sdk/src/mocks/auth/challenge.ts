/**
 * How a mock asks for sign-in: a 401 or 403 with an RFC 6750
 * `WWW-Authenticate: Bearer` challenge, or a tool result that carries the same
 * challenge in `_meta["mcp/www_authenticate"]`, the shape ChatGPT reads.
 */

/** The `_meta` key of a tool-result challenge. */
export const MOCK_AUTH_META_KEY = "mcp/www_authenticate";

export interface MockChallengeInput {
  /** The resource metadata URL the challenge points at. */
  resourceMetadata: string;
  /** The scopes to ask for; left out of the challenge when empty. */
  scopes: readonly string[];
  /** A sentence for the person, sent as `error_description` with an error code. */
  description?: string;
}

export interface MockHttpChallenge {
  status: 401 | 403;
  wwwAuthenticate: string;
  body: { error: string; error_description?: string };
}

/**
 * RFC 9110 quoted-string: backslashes and quotes are escaped. A header value
 * holds printable ASCII only (RFC 6750 asks the same of `error_description`),
 * so each run of anything else, such as a line break, becomes one space. The
 * body and the tool-result text keep the original.
 */
const quote = (value: string) =>
  `"${value.replace(/[^\x20-\x7e]+/g, " ").replace(/[\\"]/g, "\\$&")}"`;

function bearer(input: MockChallengeInput, error: string | undefined): string {
  const params: [string, string | undefined][] = [
    ["error", error],
    ["error_description", error && input.description],
    ["scope", input.scopes.join(" ")],
    ["resource_metadata", input.resourceMetadata],
  ];
  return `Bearer ${params.flatMap(([key, value]) => (value ? [`${key}=${quote(value)}`] : [])).join(", ")}`;
}

function http(
  status: 401 | 403,
  input: MockChallengeInput,
  error?: string
): MockHttpChallenge {
  const body = {
    error: error ?? "invalid_token",
    ...(input.description && { error_description: input.description }),
  };
  return { status, wwwAuthenticate: bearer(input, error), body };
}

/** The 401 for a request with no token (no error code, as RFC 6750 asks) or one the mock refuses (`invalid_token`). */
export function unauthorizedChallenge(
  input: MockChallengeInput & { invalidToken?: boolean }
): MockHttpChallenge {
  return http(401, input, input.invalidToken ? "invalid_token" : undefined);
}

/** The 403 for a token that lacks scopes. `scopes` names those the call needs plus those granted. */
export function insufficientScopeChallenge(
  input: MockChallengeInput
): MockHttpChallenge {
  return http(403, input, "insufficient_scope");
}

/** A tool result that asks for sign-in or more scopes, with the challenge as a one-item list. */
export function toolResultChallenge(
  input: MockChallengeInput & { description: string }
) {
  return {
    content: [{ type: "text" as const, text: input.description }],
    isError: true as const,
    _meta: { [MOCK_AUTH_META_KEY]: [bearer(input, "insufficient_scope")] },
  };
}
