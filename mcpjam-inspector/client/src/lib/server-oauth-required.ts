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

export function reportServerOAuthRequired(input: {
  details: unknown;
  message: string;
  startedAt: number;
}): void {
  if (!input.details || typeof input.details !== "object") return;
  const details = input.details as Record<string, unknown>;
  if (details.oauthRequired !== true) return;
  if (typeof details.serverId !== "string" || !details.serverId) return;
  const event: ServerOAuthRequiredEvent = {
    serverId: details.serverId,
    message: input.message,
    startedAt: input.startedAt,
    ...(typeof details.oauthUnavailableReason === "string"
      ? { reason: details.oauthUnavailableReason }
      : {}),
  };
  for (const listener of [...listeners]) listener(event);
}

export function subscribeServerOAuthRequired(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
