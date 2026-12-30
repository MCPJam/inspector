import { currentSessionBearer } from "@/lib/apis/web/context";
import { authFetch } from "@/lib/session-token";

const users = new Set<string>();

async function sendLogin(token: string | null): Promise<void> {
  if (!token) return;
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

/** AuthKit renewed the signed-in person's login, or they just signed in. */
export function onLoginRenewed(token: string): void {
  if (users.size > 0) void sendLogin(token);
}

/**
 * The local server renews MCPJam URLs in the background with the login it last
 * saw, which lasts only minutes. While any `user` wants it, send each new one.
 */
export function keepLocalLoginFresh(user: string, wanted: boolean): void {
  if (!wanted) {
    users.delete(user);
    return;
  }
  const first = users.size === 0;
  users.add(user);
  // A reloaded page may have missed the renewal since the last request.
  if (first) void currentSessionBearer().then(sendLogin);
}
