/**
 * The backend's code for "there is no browser to attach to" — one was never
 * reserved, or it was released or auto-paused under an open panel.
 *
 * Expected and user-actionable, not a fault, so polling loops must
 * STOP on it. They used to swallow every failure with `.catch(() => {})`,
 * which combined badly with minting a token per request: a single released
 * computer logged one uncaught server error per minute per open tab, for as
 * long as the tab stayed open, while the panel showed nothing at all.
 *
 * Kept in sync with `browserUnavailable` in mcpjam-backend
 * `convex/projectComputers.ts`.
 */
const BROWSER_UNAVAILABLE = "browser_unavailable";

/**
 * The message to show when a mint failed because there is no browser, or
 * `null` when this is some other (possibly transient) failure.
 *
 * Reads the `ConvexError` payload rather than `.message`, because Convex masks
 * the message to "Server Error" in production — the payload is the only part
 * that survives the boundary.
 */
export function browserUnavailableMessage(error: unknown): string | null {
  const data = (error as { data?: unknown })?.data;
  if (!data || typeof data !== "object") return null;
  if ((data as { kind?: unknown }).kind !== BROWSER_UNAVAILABLE) return null;
  const message = (data as { message?: unknown }).message;
  return typeof message === "string" && message.length > 0
    ? message
    : "No browser is running on this computer yet.";
}
