import { HOSTED_MODE } from "@/lib/config";
import { authFetch } from "@/lib/session-token";

/**
 * Pass on the login AuthKit just got: at page load, at sign-in, and at each
 * renewal. The local server renews MCPJam URLs in the background, whatever
 * page is open, and the login it last saw is good for only minutes.
 */
export async function sendLoginToLocalServer(token: string): Promise<void> {
  if (HOSTED_MODE) return;
  try {
    // The local server remembers the login of any request it gets.
    await authFetch("/api/mcp/events/subscriptions", {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Unreachable means it stopped, and its subscriptions ended with it.
    return;
  }
}
