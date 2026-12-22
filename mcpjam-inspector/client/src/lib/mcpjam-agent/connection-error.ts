import type { NormalizedError } from "@mcpjam/sdk/browser";
import { formatErrorMessage } from "@/components/chat-v2/shared/chat-helpers";

/**
 * Transport failures, as each runtime words them: undici on the Inspector
 * server ("fetch failed", "terminated"), Chrome ("Failed to fetch", "network
 * error"), Safari ("Load failed") and Firefox ("NetworkError when attempting
 * to fetch resource."). The message is all a turn's error keeps.
 */
const CONNECTION_FAILURE =
  /^(?:TypeError: )?(?:fetch failed|terminated|failed to fetch|network error|load failed|networkerror when attempting to fetch resource)\.?$/i;

/**
 * The card for a dropped connection. Once tools ran, resending would repeat
 * them, so that turn asks for a new message instead of offering Retry.
 */
export function describeAgentConnectionError(
  error: Error,
  canRetry: boolean,
): NormalizedError {
  return {
    slug: "transport/fetch_failed",
    title: canRetry ? "Couldn't reach Ask MCPJam" : "Couldn't finish the reply",
    oneLine: canRetry
      ? "Check your connection and try again."
      : "Check your connection, then send a message to continue.",
    likelyCauses: [],
    nextSteps: [],
    docsAnchor: "/troubleshooting/error-codes#fetch-failed",
    severity: "error",
    origin: "ambiguous",
    // Only the matched transport text, never the route's response body.
    rawMessage: connectionFailureText(error) ?? "",
  };
}

/** The transport failure's own text, or null when the turn failed otherwise. */
function connectionFailureText(error: Error | undefined): string | null {
  if (!error) return null;
  const message = error.message.trim();
  if (CONNECTION_FAILURE.test(message)) return message;
  // A route error carries the same text inside its JSON envelope.
  const formatted = formatErrorMessage(error)?.message?.trim();
  return formatted !== undefined && CONNECTION_FAILURE.test(formatted)
    ? formatted
    : null;
}

/** True when the turn never reached MCPJam or its connection dropped. */
export function isAgentConnectionError(error: Error | undefined): boolean {
  return connectionFailureText(error) !== null;
}
