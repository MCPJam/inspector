/**
 * The page around every step of a report: the header with its cancel action,
 * the contents rail on the left, the centre, and on the right the open
 * checkpoint or what the report is doing now, above its steps.
 */
import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@mcpjam/design-system/alert-dialog";
import { Button } from "@mcpjam/design-system/button";
import { DetailPageHeader } from "@/components/shared/detail-page-header";
import { ErrorCard } from "@/components/ui/error-card";
import type { RemoteServer } from "@/hooks/useProjects";
import { useAppNavigate } from "@/lib/app-navigation";
import { formatDate, cn } from "@/lib/utils";
import { ReportReader } from "./ReportReader";
import { ReportStatusBadge } from "./ReportStatusBadge";
import {
  continueReport,
  type ReportPeople,
  type ReportView,
} from "./report-api";
import { reportWriteFailure, type ReportWriteFailure } from "./report-errors";
import { SourceLink } from "./report-parts";
import { ContentsRail, StepList } from "./report-rails";
import { formatWhen, reportStatus, reportStatusDetail } from "./report-status";

const ENDED = new Set(["published", "failed", "cancelled"]);

export type ReportPageProps = {
  report: ReportView;
  projectId: string;
  server: RemoteServer | undefined;
  people: ReportPeople;
};

function CancelReport({
  report,
  projectId,
}: {
  report: ReportView;
  projectId: string;
}) {
  const [open, setOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [failure, setFailure] = useState<ReportWriteFailure>();
  if (ENDED.has(report.step)) return null;
  const cancel = async () => {
    setCancelling(true);
    setFailure(undefined);
    try {
      await continueReport(projectId, report.reportId, {
        step: report.step,
        action: "cancel",
      });
      setOpen(false);
    } catch (error) {
      setFailure(reportWriteFailure("Couldn't cancel the report. Try again.", error));
    } finally {
      setCancelling(false);
    }
  };
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        data-testid="cancel-report"
      >
        Cancel report
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => !cancelling && setOpen(next)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this report?</AlertDialogTitle>
            <AlertDialogDescription>
              The report stops where it is and can't be continued. Runs it
              started keep going on the Swarms and Conformance pages, where you
              can stop them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {failure ? (
            <ErrorCard
              error={failure.error}
              onRetry={failure.retryable ? () => void cancel() : undefined}
            />
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelling}>
              Keep report
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={cancelling}
              onClick={(event) => {
                // Stay open until the request answers, so a failure can be shown.
                event.preventDefault();
                void cancel();
              }}
            >
              {cancelling ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : null}
              Cancel report
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function ReportFrame({
  report,
  projectId,
  server,
  people,
  center,
  activity,
}: ReportPageProps & { center: ReactNode; activity: ReactNode }) {
  const [readVersions, setReadVersions] = useState(false);
  const navigate = useAppNavigate();
  const hasPublishedHistory =
    report.step !== "published" &&
    report.history.some((row) => row.step === "published");
  const historical = readVersions && hasPublishedHistory;
  const detail = reportStatusDetail(report);
  const started = formatWhen(report.createdAt);
  const starter = people.nameOf(report.createdBy);
  const rail =
    "min-w-0 lg:sticky lg:top-4 lg:max-h-[calc(100svh-2rem)] lg:overflow-y-auto";
  return (
    <div
      className="flex min-w-0 flex-col"
      data-testid="report-page"
      data-step={report.step}
    >
      <DetailPageHeader
        backLabel="Reports"
        onBack={() => navigate("/reports")}
        stackWhenNarrow
        title={
          <h1 className="truncate text-xl font-bold tracking-tight text-foreground">
            {server?.name ?? report.productName},{" "}
            {formatDate(new Date(report.createdAt), "MMM d, yyyy")}
          </h1>
        }
        meta={
          <span className="flex items-center gap-2">
            <ReportStatusBadge status={reportStatus(report)} />
            {detail ? (
              <span className="text-xs text-muted-foreground">{detail}</span>
            ) : null}
          </span>
        }
        actions={<CancelReport report={report} projectId={projectId} />}
      >
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {server?.url ? <span className="font-mono">{server.url}</span> : null}
          <span>
            {report.productName},{" "}
            <SourceLink url={report.website} className="inline" />
          </span>
          <span>
            {starter
              ? `Started by ${starter} at ${started}`
              : `Started ${started}`}
          </span>
        </p>
      </DetailPageHeader>
      <div className="grid items-start gap-6 px-4 pt-6 pb-16 sm:px-8 lg:grid-cols-[minmax(0,1fr)_288px] lg:gap-8 xl:grid-cols-[208px_minmax(0,1fr)_304px]">
        <aside className={cn(rail, "hidden xl:block")}>
          <ContentsRail report={report} />
        </aside>
        <main className="min-w-0">
          {hasPublishedHistory && (
            <Button
              variant="outline"
              size="sm"
              className="mb-4"
              aria-expanded={readVersions}
              onClick={() => setReadVersions((open) => !open)}
            >
              {readVersions
                ? "Return to current report"
                : "Read earlier versions"}
            </Button>
          )}
          {historical ? (
            <ReportReader
              reportId={report.reportId}
              projectId={projectId}
              publishedOnly
            />
          ) : (
            center
          )}
        </main>
        <aside
          className={cn(rail, "order-first space-y-5 lg:order-none")}
          data-testid="activity-rail"
        >
          {historical ? null : activity}
          <StepList report={report} people={people} />
        </aside>
      </div>
    </div>
  );
}
