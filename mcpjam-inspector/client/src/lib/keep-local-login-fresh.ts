import { currentSessionBearer } from "@/lib/apis/web/context";
import { authFetch } from "@/lib/session-token";

/** Shorter than the 10 seconds before expiry when AuthKit renews a login. */
const CHECK_INTERVAL_MS = 5_000;

const users = new Set<string>();
let timer: ReturnType<typeof setInterval> | undefined;
let sent: string | undefined;

async function sendNewLogin(): Promise<void> {
  try {
    const token = await currentSessionBearer();
    if (!token || token === sent) return;
    // The local server remembers the login of any request it gets.
    const response = await authFetch("/api/mcp/events/subscriptions", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.ok) sent = token;
  } catch {
    // The local server is restarting or unreachable. The next check retries.
    return;
  }
}

/**
 * The local server renews MCPJam URLs in the background with the login it last
 * saw, which lasts only minutes. While any `user` wants it, send each new one.
 */
export function keepLocalLoginFresh(user: string, wanted: boolean): void {
  if (wanted) users.add(user);
  else users.delete(user);
  if (users.size === 0) {
    clearInterval(timer);
    timer = undefined;
  } else {
    timer ??= setInterval(() => void sendNewLogin(), CHECK_INTERVAL_MS);
  }
}
