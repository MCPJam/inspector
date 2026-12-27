import { useState } from "react";
import { useConvexAuth } from "convex/react";
import {
  type HostSnapshotResolution,
  useHostSnapshotForHost,
  useHostSnapshotForSession,
} from "@/hooks/use-host-snapshot";

export function useLiveSessionHost(
  selection: { chatSessionId: string; hostId: string } | null,
  sessionId: string | null,
) {
  const { isAuthenticated } = useConvexAuth();
  const sessionHost = useHostSnapshotForSession(sessionId);
  const targetHost = useHostSnapshotForHost(
    sessionId ? null : (selection?.hostId ?? null),
    isAuthenticated,
  );

  // A live session can acquire its database ID before its pinned host loads.
  // Only bridge that gap for the target already shown in this pane.
  const [live, setLive] = useState<{
    chatSessionId: string;
    hostId: string;
    host: HostSnapshotResolution;
  } | null>(null);
  const sameTarget =
    live &&
    selection &&
    live.chatSessionId === selection.chatSessionId &&
    live.hostId === selection.hostId;
  if (!sessionId && selection && targetHost.status === "ready") {
    if (!sameTarget) setLive({ ...selection, host: targetHost });
    return targetHost;
  }
  if (sessionId && sameTarget && sessionHost.status === "loading") {
    return live.host;
  }
  if (live) setLive(null);
  return sessionId ? sessionHost : targetHost;
}
