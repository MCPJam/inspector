import { Mountain } from "lucide-react";
import { useParams } from "react-router";
import { useAppRouteContext } from "@/lib/app-route-context";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { routePaths, useCurrentLocationParts } from "@/lib/app-navigation";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { ErrorCard } from "@/components/ui/error-card";
import { ScopedNavigate } from "@/components/routing/scoped-navigate";
import { ClimbList } from "./ClimbList";
import { ClimbRouteDetail } from "./ClimbRouteDetail";
import { previewClimbPath } from "./climb-format";
import { usePreviewNavigation } from "@/hooks/useEvalsPreview";

/** `/climbs` and `/climbs/:climbId`, behind the `climbs-enabled` flag. */
export function ClimbsRoute() {
  const { convexProjectId, evalsBillingPending, evalsBillingDenied } =
    useAppRouteContext();
  const enabled = useFeatureFlagEnabled("climbs-enabled");
  const { climbId } = useParams<{ climbId?: string }>();
  const { search, hash } = useCurrentLocationParts();
  const { experiments } = usePreviewNavigation(
    convexProjectId,
    evalsBillingDenied,
    evalsBillingPending,
  );

  // Redirect only on an explicit `false`: the flag is `undefined` while it loads.
  if (enabled === false) {
    return <ScopedNavigate to={routePaths.servers} replace />;
  }
  if (enabled === undefined) return null;
  if (!convexProjectId) {
    return (
      <EmptyState
        icon={Mountain}
        title="Climb needs a project"
        description="Sign in and select a project to see its climbs."
      />
    );
  }
  if (experiments === undefined) return null;
  if (experiments) {
    return (
      <ScopedNavigate
        to={previewClimbPath(convexProjectId, climbId, search) + hash}
        replace
      />
    );
  }
  return (
    <ErrorBoundary
      key={convexProjectId}
      name="climbs"
      fallback={({ error, reset }) => (
        <div className="p-6">
          <ErrorCard error={error} onRetry={reset} />
        </div>
      )}
    >
      {climbId ? (
        <ClimbRouteDetail
          key={climbId}
          climbId={climbId}
          projectId={convexProjectId}
        />
      ) : (
        <ClimbList projectId={convexProjectId} />
      )}
    </ErrorBoundary>
  );
}
