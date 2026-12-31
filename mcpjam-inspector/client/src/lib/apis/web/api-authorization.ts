import { getGuestBearerToken } from "@/lib/guest-session";
import { getApiAuthorizationHeader as resolveHeader } from "./context";

/**
 * The `Authorization` header the app's own API requests carry: the member's
 * bearer, or this tab's guest bearer. The API context takes the guest bearer
 * from here because a client page reaches that module for its request
 * context, and the page imports no sign-in.
 */
export function getApiAuthorizationHeader(): Promise<string | null> {
  return resolveHeader(getGuestBearerToken);
}
