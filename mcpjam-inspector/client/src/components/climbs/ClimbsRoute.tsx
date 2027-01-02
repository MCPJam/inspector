import { useCallback } from "react";
import { Mountain } from "lucide-react";
import { useParams, useSearchParams } from "react-router";
import { useAppRouteContext } from "@/lib/app-route-context";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { routePaths } from "@/lib/app-navigation";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { ErrorCard } from "@/components/ui/error-card";
import { ScopedNavigate } from "@/components/routing/scoped-navigate";
import { ClimbList } from "./ClimbList";
import { ClimbPage } from "./ClimbPage";

/** `/climbs` and `/climbs/:climbId`, behind the `climbs-enabled` flag. */
export function ClimbsRoute() {
  const { convexProjectId } = useAppRouteContext();
  const enabled = useFeatureFlagEnabled("climbs-enabled");
  const { climbId } = useParams<{ climbId?: string }>();
  // An agent's sign-in link names the mock: `/climbs/<climb>?signIn=<mock>`.
  const [params, setParams] = useSearchParams();
  const linkMockId = params.get("signIn") ?? undefined;
  const dropLink = useCallback(
    () =>
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete("signIn");
          return next;
        },
        { replace: true },
      ),
    [setParams],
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
  return (
    <ErrorBoundary
      name="climbs"
      fallback={({ error, reset }) => (
        <div className="p-6">
          <ErrorCard error={error} onRetry={reset} />
        </div>
      )}
    >
      {climbId ? (
        <ClimbPage
          key={climbId}
          climbId={climbId}
          projectId={convexProjectId}
          linkMockId={linkMockId}
          onLinkDone={dropLink}
        />
      ) : (
        <ClimbList projectId={convexProjectId} />
      )}
    </ErrorBoundary>
  );
}
