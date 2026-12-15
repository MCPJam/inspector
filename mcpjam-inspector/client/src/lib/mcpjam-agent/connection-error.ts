import { formatErrorMessage } from "@/components/chat-v2/shared/chat-helpers";

/**
 * Transport failures, as each runtime words them: undici on the Inspector
 * server ("fetch failed", "terminated"), Chrome ("Failed to fetch", "network
 * error"), Safari ("Load failed") and Firefox ("NetworkError when attempting
 * to fetch resource."). The message is all a turn's error keeps.
 */
const CONNECTION_FAILURE =
  /^(?:TypeError: )?(?:fetch failed|terminated|failed to fetch|network error|load failed|networkerror when attempting to fetch resource)\.?$/i;

export const AGENT_CONNECTION_ERROR_MESSAGE =
  "Couldn't reach Ask MCPJam. Check your connection and try again.";

export const AGENT_CONNECTION_LOST_AFTER_TOOLS_MESSAGE =
  "Couldn't finish the reply. Check your connection, then send a message to continue.";

/** True when the turn never reached MCPJam or its connection dropped. */
export function isAgentConnectionError(error: Error | undefined): boolean {
  if (!error) return false;
  const message = error.message.trim();
  if (CONNECTION_FAILURE.test(message)) return true;
  // A route error carries the same text inside its JSON envelope.
  const formatted = formatErrorMessage(error)?.message?.trim();
  return formatted !== undefined && CONNECTION_FAILURE.test(formatted);
}
