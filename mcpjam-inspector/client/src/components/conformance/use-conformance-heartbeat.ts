import { useEffect } from "react";
import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";

const HEARTBEAT_MS = 20_000;
const heartbeatMutation = makeFunctionReference<
  "mutation",
  { runId: string },
  { ok: boolean }
>("conformanceRuns:heartbeat");

export function useConformanceHeartbeat(runId: string | null | undefined) {
  const heartbeat = useMutation(heartbeatMutation);
  useEffect(() => {
    if (!runId) return;
    const timer = window.setInterval(() => {
      void heartbeat({ runId }).catch(() => {
        // A transient failure should not stop the next heartbeat or the run.
        console.warn("Could not update the conformance run heartbeat.");
      });
    }, HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [heartbeat, runId]);
}
