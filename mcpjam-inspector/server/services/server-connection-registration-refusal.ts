/**
 * Telling a registration REFUSAL apart from a registration that failed.
 *
 * RFC 7591 §3.2.2 has the authorization server answer a registration it will
 * not perform with a 4xx and a JSON body naming an `error` code
 * (`invalid_redirect_uri`, `invalid_client_metadata`, or a provider's own, such
 * as Dropbox's `registration_not_supported`). That is a verdict about this
 * client and this redirect URI, and asking again gets the same answer. A 5xx,
 * a dropped connection, a timeout, a 408 or a 429 says nothing of the kind, so
 * those stay temporary.
 *
 * Both halves are required. The SDK's `registerClient` turns any JSON error body
 * into an error carrying `code`, but it drops the HTTP status, so a 503 with
 * `{"error":"server_error"}` would look the same as a refusal. The caller
 * records the status off the wire and hands it in.
 */

export interface RegistrationRefusal {
  /** The RFC 7591 `error` code, verbatim. */
  error: string;
  /** The server's `error_description`, trimmed and bounded, when it sent one. */
  description?: string;
  status: number;
}

/** Third-party text shown on a page and in a CLI; bounded so a hostile or
 * chatty server cannot fill either. */
const MAX_DESCRIPTION_LENGTH = 300;

function isPermanentStatus(status: number | undefined): status is number {
  return (
    typeof status === "number" &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 429
  );
}

function clean(value: string): string {
  // Control characters would let the server's text forge extra lines in a
  // terminal or a log.
  const flattened = value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  return flattened.length > MAX_DESCRIPTION_LENGTH
    ? `${flattened.slice(0, MAX_DESCRIPTION_LENGTH - 1)}…`
    : flattened;
}

/**
 * The refusal in `error`, or `null` when the failure may clear on its own.
 *
 * `error` is what `registerClient` threw: its `code` is the body's `error` and
 * its message is `error_description`, falling back to the code itself.
 */
export function readRegistrationRefusal(
  error: unknown,
  status: number | undefined,
): RegistrationRefusal | null {
  if (!isPermanentStatus(status) || !(error instanceof Error)) return null;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "string" || !code.trim()) return null;
  const errorCode = clean(code);
  const description = clean(error.message);
  return {
    error: errorCode,
    status,
    ...(description && description !== errorCode ? { description } : {}),
  };
}

/** What the user reads: what happened, the server's own reason, and the two
 * ways that still work. Retrying is not one of them. */
export function registrationRefusalMessage(
  refusal: RegistrationRefusal,
): string {
  const reason = refusal.description
    ? `${refusal.error}: "${refusal.description}"`
    : refusal.error;
  return (
    `This server's authorization server refused to register MCPJam as an OAuth client (${reason}). ` +
    "Trying again will not change that. " +
    "If the provider gave you an OAuth client ID and secret, add the server with them. " +
    "Otherwise, sign in locally with `mcpjam oauth login`, which uses a loopback redirect, " +
    "and upload the token with `mcpjam cloud server-accounts set`."
  );
}
