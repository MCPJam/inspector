import { useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import { ErrorCard } from "@/components/ui/error-card";
import { reportDate } from "@/shared/evaluation-report-sections";
import { continueReport, type ReportView } from "./report-api";
import { reportWriteFailure, type ReportWriteFailure } from "./report-errors";
import { ProductLink } from "./report-parts";
import { useReportVersions } from "./report-version-api";

/** Recent versions, their source runs and the next draft of the same sessions. */
export function PublishedHistory({
  report,
  projectId,
}: {
  report: ReportView;
  projectId: string;
}) {
  const versions = useReportVersions(report.reportId);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<ReportWriteFailure>();
  const latest = versions?.find((row) => row.status === "published");
  const launch = report.launch;

  async function redraft() {
    if (!latest || saving) return;
    setSaving(true);
    setFailure(undefined);
    try {
      await continueReport(projectId, report.reportId, {
        step: "published",
        action: "redraft",
        version: latest.version,
      });
    } catch (error) {
      setFailure(reportWriteFailure("Couldn't start the new draft. Try again.", error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3" aria-label="Version history">
      <h2 className="text-sm font-semibold">Version history</h2>
      <ol className="space-y-2 text-sm">
        {versions?.slice(0, 5).map((row) => (
          <li key={row.version}>
            <span className="font-medium">Version {row.version}</span>
            <p className="text-xs text-muted-foreground">
              {row.publishedAt === null
                ? `Drafted ${reportDate(row.createdAt)}`
                : `Published ${reportDate(row.publishedAt)}`}
              {row.pdfUrl && " · PDF exported"}
            </p>
          </li>
        ))}
      </ol>
      {launch && (
        <div className="flex flex-col gap-1">
          <ProductLink
            projectId={projectId}
            link={{ kind: "swarm_run", id: launch.swarmRunGroupId }}
          >
            Swarm run
          </ProductLink>
          {launch.conformanceRunId && (
            <ProductLink
              projectId={projectId}
              link={{ kind: "conformance_run", id: launch.conformanceRunId }}
            >
              Conformance run
            </ProductLink>
          )}
        </div>
      )}
      {latest && (
        <>
          <p className="text-xs text-muted-foreground">
            A new draft uses the same sessions. Published versions stay
            available.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => void redraft()}
          >
            {saving ? "Starting draft" : "Re-draft report"}
          </Button>
        </>
      )}
      {failure && (
        <ErrorCard
          error={failure.error}
          onRetry={failure.retryable ? () => void redraft() : undefined}
        />
      )}
    </section>
  );
}
