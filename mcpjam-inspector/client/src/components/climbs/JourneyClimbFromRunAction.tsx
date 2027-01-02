import { useConvexAuth } from "convex/react";
import { useEvalsPreview } from "@/hooks/useEvalsPreview";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { ClimbFromRunButton } from "./ClimbFromRunButton";

type JourneySourceEligibility =
  | { eligible: true; serverId?: string }
  | { eligible: false; code: string; message: string }
  | null;

export function JourneyClimbFromRunAction({
  projectId,
  runId,
  findingId,
  completed,
  referenceServerId,
  inPreview,
}: {
  inPreview?: boolean;
  projectId: string | undefined;
  runId: string;
  findingId?: string;
  completed: boolean;
  referenceServerId: string | undefined;
}) {
  const climbs = useFeatureFlagEnabled("climbs-enabled") === true;
  const { isAuthenticated } = useConvexAuth();
  const enabled =
    climbs && isAuthenticated &&
    import.meta.env.VITE_MCPJAM_PRIVATE_EVAL_AUTHORING === "true";
  const preview = useEvalsPreview(enabled ? projectId : undefined);
  const gatedProjectId = enabled && preview === true ? projectId : undefined;
  const launch = useSoftQuery<boolean>(
    "climbs:experimentLaunchEnabled",
    inPreview && gatedProjectId ? { projectId: gatedProjectId } : "skip",
  );
  const { data, error } = useSoftQuery<JourneySourceEligibility>(
    "climbs:journeySourceEligibility",
    gatedProjectId && completed
      ? { projectId: gatedProjectId, baselineRunId: runId }
      : "skip",
  );
  if (!gatedProjectId || (completed && !error && data === null)) return null;
  if (inPreview && (launch.error || launch.data !== true)) return null;
  const serverId = data?.eligible === true ? data.serverId ?? referenceServerId : undefined;
  if (completed && !error && serverId && (!referenceServerId || referenceServerId === serverId)) {
    return (
      <ClimbFromRunButton
        findingId={findingId}
        previewSource={inPreview ? "Journey" : undefined}
        key={`${gatedProjectId}:${runId}:${serverId}`}
        projectId={gatedProjectId}
        runId={runId}
        serverOptions={[{ id: serverId, name: referenceServerId ? "Journey reference server" : "Benchmark server" }]}
      />
    );
  }
  const reason = !completed
    ? "Choose a completed Journey run."
    : !error && data?.eligible === false
      ? data.message
      : !error && data === undefined
        ? "Checking Climb eligibility…"
        : "Couldn’t check Climb eligibility for this Journey. Reload the page or choose a different run.";
  return <p className="text-sm text-muted-foreground" role="status">{reason}</p>;
}
