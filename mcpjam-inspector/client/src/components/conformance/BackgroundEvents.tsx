import type { ReactNode } from "react";
import type { ScoreSummary } from "./conformance-ui";
import { useState } from "react";
import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Button } from "@mcpjam/design-system/button";
import { useArtifactQuery } from "@/lib/artifact-query";
import { toast } from "@/lib/toast";
import { useSavedRunReports } from "./use-saved-run-reports";
import { SavedSuiteRow, type SavedSuiteReport } from "./SavedSuiteRow";

const cancel = makeFunctionReference<
  "mutation",
  { runId: string; eventsOnly?: boolean }
>("conformanceRuns:cancelRun");

export function StopBackgroundRun({
  runId,
  mixed,
}: {
  runId: string;
  mixed: boolean;
}) {
  const stop = useMutation(cancel);
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await stop({ runId, ...(mixed ? { eventsOnly: true } : {}) });
        } catch {
          toast.error("Could not stop this run. Try again.");
        } finally {
          setBusy(false);
        }
      }}
    >
      Stop Events run
    </Button>
  );
}

export type BackgroundDetail = Omit<ScoreSummary, "outcome"> & {
  status: string;
  outcome: ScoreSummary["outcome"] | null;
  reports: SavedSuiteReport[];
};

export function BackgroundDetailProvider({
  runId,
  children,
}: {
  runId: string;
  children: (detail: BackgroundDetail | undefined) => ReactNode;
}) {
  const detail = useArtifactQuery<BackgroundDetail>("conformanceRuns:getRun", {
    runId,
  });
  return children(detail);
}

export function BackgroundEvents({
  runId,
  detail,
}: {
  runId: string;
  detail?: BackgroundDetail;
}) {
  const report = detail?.reports.find((row) => row.suiteKind === "events");
  const { loadReport } = useSavedRunReports(runId, report ? [report] : []);
  if (!detail || !report) return <p role="status">Loading Events checks…</p>;
  const settled = !["queued", "running", "awaiting_authorization"].includes(
    detail.status,
  );
  return (
    <>
      <SavedSuiteRow
        report={report}
        loadReport={loadReport}
        runSettled={settled}
      />
      {!settled && ["pending", "running"].includes(report.status) && (
        <div className="flex items-center justify-between gap-3 py-2 text-xs text-muted-foreground">
          <span role="status">
            Events continues in the background. View progress in History.
          </span>
          <StopBackgroundRun runId={runId} mixed={detail.reports.length > 1} />
        </div>
      )}
    </>
  );
}
