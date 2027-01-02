import { ErrorCard } from "@/components/ui/error-card";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { ClimbList } from "@/components/climbs/ClimbList";
import { ClimbRouteDetail } from "@/components/climbs/ClimbRouteDetail";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";

export function PreviewExperimentsPanel({
  projectId,
  climbId,
}: {
  projectId: string;
  climbId?: string;
}) {
  const enabled = useFeatureFlagEnabled("climbs-enabled");
  if (enabled === undefined) return <Skeleton className="h-24 w-full" />;
  if (!enabled) {
    return (
      <p className="p-6 text-sm text-muted-foreground" role="status">
        Climbs are unavailable. Open Benchmarks to review your runs.
      </p>
    );
  }
  return (
    <ErrorBoundary
      key={`${projectId}:${climbId ?? ""}`}
      name="preview-climbs"
      fallback={({ error, reset }) => (
        <div className="p-6">
          <ErrorCard error={error} onRetry={reset} />
        </div>
      )}
    >
      {climbId ? (
        <ClimbRouteDetail projectId={projectId} climbId={climbId} preview />
      ) : (
        <ClimbList projectId={projectId} preview />
      )}
    </ErrorBoundary>
  );
}
