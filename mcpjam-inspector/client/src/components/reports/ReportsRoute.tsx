import { FileText } from "lucide-react";
import { useParams } from "react-router";
import { useAppRouteContext } from "@/lib/app-route-context";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { routePaths } from "@/lib/app-navigation";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { ErrorCard } from "@/components/ui/error-card";
import { ScopedNavigate } from "@/components/routing/scoped-navigate";
import { ReportsList } from "./ReportsList";
import { ReportPage } from "./ReportPage";

/** `/reports` and `/reports/:reportId`, behind the `evaluation-reports` flag. */
export function ReportsRoute() {
  const { convexProjectId } = useAppRouteContext();
  const enabled = useFeatureFlagEnabled("evaluation-reports");
  const { reportId } = useParams<{ reportId?: string }>();

  // Redirect only on an explicit `false`: the flag is `undefined` while it loads.
  if (enabled === false) {
    return <ScopedNavigate to={routePaths.servers} replace />;
  }
  if (enabled === undefined) return null;
  if (!convexProjectId) {
    return (
      <EmptyState
        icon={FileText}
        title="Reports need a project"
        description="Sign in and select a project to see its reports."
      />
    );
  }
  return (
    <ErrorBoundary
      name="reports"
      fallback={({ error, reset }) => (
        <div className="p-6">
          <ErrorCard error={error} onRetry={reset} />
        </div>
      )}
    >
      {reportId ? (
        <ReportPage
          key={reportId}
          reportId={reportId}
          projectId={convexProjectId}
        />
      ) : (
        <ReportsList projectId={convexProjectId} />
      )}
    </ErrorBoundary>
  );
}
