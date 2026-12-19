/** Long enough for SSO with MFA; shorter would end slow but real sign-ins. */
export const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;

export const SIGN_IN_TIMED_OUT_MESSAGE =
  "Sign-in timed out. Reconnect to try again.";

/**
 * Calls `onTimeout` if a browser sign-in is still waiting after
 * SIGN_IN_TIMEOUT_MS. The returned function stops the clock; call it when the
 * sign-in completes or is canceled.
 */
export function startSignInTimeout(onTimeout: () => void): () => void {
  const stop = new AbortController();
  AbortSignal.timeout(SIGN_IN_TIMEOUT_MS).addEventListener(
    "abort",
    () => onTimeout(),
    { once: true, signal: stop.signal },
  );
  return () => stop.abort();
}
