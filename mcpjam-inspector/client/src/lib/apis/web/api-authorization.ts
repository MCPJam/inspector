import { getGuestBearerToken } from "@/lib/guest-session";
import { getApiAuthorizationHeader as resolveHeader } from "./context";

/**
 * The `Authorization` header the app's own API requests carry: the member's
 * bearer, or this tab's guest bearer. The API context takes the guest bearer
 * from here because a client page reaches that module for its request
 * context, and the page imports no sign-in.
 */
export function getApiAuthorizationHeader(
  signal?: AbortSignal | null,
): Promise<string | null> {
  return waitForAuthorization(() => resolveHeader(getGuestBearerToken), signal);
}

// Stop waiting for this request only. Token resolution and refresh may be
// shared by other requests and must keep their normal actor/cache checks.
export function waitForAuthorization(
  read: () => Promise<string | null>,
  signal?: AbortSignal | null,
): Promise<string | null> {
  if (!signal) return read();
  let abort: (() => void) | undefined;
  return new Promise<string | null>((resolve, reject) => {
    signal.throwIfAborted();
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    read().then(resolve, reject);
  }).finally(() => {
    if (abort) signal.removeEventListener("abort", abort);
  });
}
