/**
 * A request that was not a connect learned that a server's saved sign-in is
 * gone (`details.oauthRequired`). The server state subscribes and marks that
 * server failed, so its card stops saying Connected.
 *
 * Callers report every error; this module keeps only the ones that name a
 * server and say a sign-in is needed. Same shape as `notifyMCPJamLimitError`:
 * API code reports, app state decides what to do with it.
 */
export type ServerOAuthRequiredEvent = {
  serverId: string;
  message: string;
  /** The backend's reason for withholding the token, when it gave one. */
  reason?: string;
  /** When the failing request started, in epoch milliseconds. */
  startedAt: number;
};

type Listener = (event: ServerOAuthRequiredEvent) => void;

const listeners = new Set<Listener>();

/**
 * The backend's reason, or the same fact from the refresh paths that only set
 * a flag (a rejected stored or local refresh token).
 */
function reasonOf(details: Record<string, unknown>): string | undefined {
  if (typeof details.oauthUnavailableReason === "string")
    return details.oauthUnavailableReason;
  if (details.refreshTokenUnavailable === true)
    return "refresh_token_unavailable";
  if (details.refreshTokenInvalid === true) return "refresh_token_invalid";
  return undefined;
}

export function reportServerOAuthRequired(input: {
  details: unknown;
  message: string;
  startedAt: number;
}): void {
  if (!input.details || typeof input.details !== "object") return;
  const details = input.details as Record<string, unknown>;
  if (details.oauthRequired !== true) return;
  if (typeof details.serverId !== "string" || !details.serverId) return;
  const reason = reasonOf(details);
  const event: ServerOAuthRequiredEvent = {
    serverId: details.serverId,
    message: input.message,
    startedAt: input.startedAt,
    ...(reason ? { reason } : {}),
  };
  for (const listener of [...listeners]) listener(event);
}

export function subscribeServerOAuthRequired(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
