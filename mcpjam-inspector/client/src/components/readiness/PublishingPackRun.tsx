import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { PlatformReadinessRunReceipt } from "@mcpjam/sdk/platform";
import { ErrorBoundary } from "@/components/ui/error-boundary";

const receipt = makeFunctionReference<
  "query",
  { runId: string },
  { projectId: string; status: PlatformReadinessRunReceipt["status"] } | null
>("claudeReadinessRuns:getReadinessRun");
const labels = {
  pending: "Queued",
  running: "Running",
  completed: "Completed",
  cancelled: "Cancelled",
  failed: "Failed",
};

function RunStatus({ projectId, runId }: { projectId: string; runId: string }) {
  const run = useQuery(receipt, { runId });
  const label =
    run === undefined
      ? "Loading"
      : run?.projectId === projectId
        ? labels[run.status]
        : "Unavailable";
  return (
    <p role="status" className="text-sm">
      Reviewer run {runId} · {label}
    </p>
  );
}
export function PublishingPackRun(props: { projectId: string; runId: string }) {
  return (
    <ErrorBoundary
      name="publishing-run"
      fallback={
        <p role="alert">
          The run status is unavailable. Refresh evidence to check for a result.
        </p>
      }
    >
      <RunStatus {...props} />
    </ErrorBoundary>
  );
}
