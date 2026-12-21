import { useEffect, useMemo, useState } from "react";

const FINISHING_TIMEOUT_MS = 10_000;

/** Whether "Finishing authorization" has waited long enough to offer a reload. */
export function useFinishingTimedOut(
  isFinishingOAuth: boolean,
  pendingOAuthServers: ReadonlyArray<{
    server: { serverId: string };
    state: { status: string };
  }>,
): boolean {
  const [finishingTimedOut, setFinishingTimedOut] = useState(false);

  /** When still "finishing", any change to which servers or statuses are in-flight restarts the slow-timeout timer. */
  const finishingOAuthSignature = useMemo(() => {
    if (!isFinishingOAuth) return "";
    return [...pendingOAuthServers]
      .map(({ server, state }) => `${server.serverId}:${state.status}`)
      .sort()
      .join("|");
  }, [isFinishingOAuth, pendingOAuthServers]);

  useEffect(() => {
    if (!isFinishingOAuth) {
      setFinishingTimedOut(false);
      return;
    }
    setFinishingTimedOut(false);
    const timer = window.setTimeout(
      () => setFinishingTimedOut(true),
      FINISHING_TIMEOUT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [isFinishingOAuth, finishingOAuthSignature]);

  return finishingTimedOut;
}
