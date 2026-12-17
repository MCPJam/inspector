import {
  OAUTH_CALLBACK_EXPIRED_DESCRIPTION,
  OAUTH_CALLBACK_EXPIRED_ERROR,
} from "@/lib/oauth-callback-inbox";

// Shaped like a registered OAuth error code, so a forged callback cannot put a
// sentence here.
const ERROR_CODE = /^[a-z_]{1,40}$/;

/**
 * The failure to show for a callback that came back without the `state` its
 * sign-in issued. The callback's own text is not trusted; the reload answer is
 * the exception, because MCPJam writes that one itself.
 */
export function describeUnconfirmedCallback(
  error: string | null,
  errorDescription: string | null,
): string {
  if (
    error === OAUTH_CALLBACK_EXPIRED_ERROR &&
    errorDescription === OAUTH_CALLBACK_EXPIRED_DESCRIPTION
  )
    return OAUTH_CALLBACK_EXPIRED_DESCRIPTION;
  const detail =
    error && ERROR_CODE.test(error) ? ` Error code: ${error}.` : "";
  return `The response had no \`state\`, so MCPJam can't confirm it belongs to this sign-in.${detail} Reconnect to try again.`;
}
