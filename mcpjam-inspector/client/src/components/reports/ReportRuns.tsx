/**
 * The centre of a report from the launch to the draft: what the draft waits
 * for, then the swarm run and the conformance run, read live from the same
 * queries as their own pages, each with a link to that page.
 */
import type { ReactNode } from "react";
import { Check, Circle, CircleAlert, Loader2 } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { Badge } from "@mcpjam/design-system/badge";
import { Progress } from "@mcpjam/design-system/progress";
import type { ConformanceRunListItem } from "@/components/conformance/ConformanceHistory";
import { RunResultRing } from "@/components/conformance/RunResultRing";
import { swarmWaveRunStateLabel } from "@/components/swarms/swarm-overview-panel";
import { SwarmSessionsMetricStrip } from "@/components/swarms/swarm-sessions-metric-strip";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import type { SwarmRunState, SwarmRunView } from "@/lib/swarm-run-view";
import type { ReportBadgeTone } from "./ReportStatusBadge";
import {
  useReportConformanceRun,
  useReportSwarmRun,
  type ReportView,
} from "./report-api";
import { ProductLink, Prose, SectionHeading } from "./report-parts";
import {
  CONFORMANCE_SECTION,
  RESULTS_SECTION,
  REVISION_SECTION,
  formatWhen,
  sectionState,
} from "./report-status";
import {
  DRAFT_CUTOFF_HOURS,
  draftCutoff,
  waitLines,
  type WaitState,
} from "./report-waiting";

const WAIT_ICON: Record<WaitState, ReactNode> = {
  done: <Check className="size-4 text-success" aria-label="Done" />,
  active: (
    <Loader2
      className="size-4 animate-spin text-muted-foreground motion-reduce:animate-none"
      aria-label="In progress"
    />
  ),
  waiting: (
    <Circle className="size-4 text-muted-foreground" aria-label="Not started" />
  ),
  missing: (
    <CircleAlert className="size-4 text-warning" aria-label="Not finished" />
  ),
};

function WaitingList({
  report,
  swarm,
}: {
  report: ReportView;
  swarm: SwarmRunView | null | undefined;
}) {
  const lines = waitLines(report, swarm);
  const drafting = report.step === "drafting";
  const cutoff = draftCutoff(report);
  let intro =
    "The draft is written once the swarm run ends and its grading, findings and analysis finish, so it never describes a partial run.";
  if (drafting) {
    intro = lines.some((line) => line.state === "missing")
      ? "The cut-off came first, so the draft is written with what exists and says what's missing."
      : "Everything the draft needs has finished.";
  } else if (cutoff) {
    intro += ` If anything is still going at ${formatWhen(cutoff)}, ${DRAFT_CUTOFF_HOURS} hours after the runs started, the draft is written with what exists.`;
  }
  return (
    <section
      className="space-y-3"
      aria-labelledby="report-waiting-title"
      data-testid="report-waiting"
    >
      <h2
        id="report-waiting-title"
        className="text-lg font-semibold tracking-tight text-foreground"
      >
        {drafting ? "Writing the draft" : "What the draft waits for"}
      </h2>
      <Prose>{intro}</Prose>
      <ul className="divide-y divide-border rounded-lg border border-border px-4">
        {lines.map((line) => (
          <li
            key={line.key}
            className="flex gap-3 py-3"
            data-wait={line.key}
            data-wait-state={line.state}
          >
            <span className="mt-0.5 shrink-0">{WAIT_ICON[line.state]}</span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {line.title}
              </p>
              <p className="text-sm text-muted-foreground">{line.detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const SWARM_TONE: Record<SwarmRunState, ReportBadgeTone> = {
  launching: "pending",
  running: "pending",
  stopping: "neutral",
  stopped: "neutral",
  issues: "warning",
  complete: "success",
};

/** What the swarm run has done so far, or why it isn't shown. */
function SwarmProgress({
  report,
  swarm,
}: {
  report: ReportView;
  swarm: SwarmRunView | null | undefined;
}) {
  if (swarm === undefined) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Loading the swarm run.
      </p>
    );
  }
  if (swarm === null) {
    if (report.step !== "launching") {
      return (
        <p className="text-sm text-muted-foreground">
          Couldn't find the swarm run. Open the Swarms page to check that it
          still exists.
        </p>
      );
    }
    return (
      <p className="text-sm text-muted-foreground">
        {report.launch?.error
          ? "The swarm run didn't start."
          : "Starting the swarm run."}
      </p>
    );
  }
  const { succeeded, errored, rateLimited, total } = swarm.totals.sessions;
  const done = succeeded + errored + rateLimited;
  const started = `Started at ${formatWhen(swarm.createdAt)}.`;
  return (
    <div className="space-y-2">
      <Prose>
        {total === 0
          ? `${started} No session has started yet.`
          : `${started} ${done} of ${total} sessions finished.`}
      </Prose>
      {swarm.settled || total === 0 ? null : (
        <Progress
          value={Math.round((done / total) * 100)}
          className="h-1.5"
          aria-label="Sessions finished"
        />
      )}
    </div>
  );
}

function SwarmRunSection({
  report,
  projectId,
  swarm,
}: {
  report: ReportView;
  projectId: string;
  swarm: SwarmRunView | null | undefined;
}) {
  const runIds = swarm?.runs.map((run) => run.runId) ?? [];
  const swarmRunId = report.launch?.swarmRunGroupId;
  return (
    <section className="space-y-3" data-testid="report-swarm-run">
      <SectionHeading
        n={RESULTS_SECTION}
        title="Results by client"
        status={sectionState(report.step, RESULTS_SECTION).label}
      />
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-foreground">Swarm run</h3>
        {swarm ? (
          <Badge tone={SWARM_TONE[swarm.state]}>
            {swarmWaveRunStateLabel(swarm.state)}
          </Badge>
        ) : null}
      </div>
      <SwarmProgress report={report} swarm={swarm} />
      {runIds.length > 0 ? (
        <ErrorBoundary name="report-swarm-metrics" fallback={null}>
          <SwarmSessionsMetricStrip
            projectId={projectId}
            personaRefId={null}
            journeyRunIds={runIds}
          />
        </ErrorBoundary>
      ) : null}
      {swarm && swarmRunId ? (
        <ProductLink
          projectId={projectId}
          link={{ kind: "swarm_run", id: swarmRunId }}
        >
          Open the swarm run
        </ProductLink>
      ) : null}
    </section>
  );
}

function conformanceText(
  report: ReportView,
  run: ConformanceRunListItem | null | undefined,
): string {
  if (run === undefined) return "Loading the conformance run.";
  if (run === null) {
    if (report.launch?.conformanceRunId) {
      return "Couldn't find the conformance run. Open the Conformance page to check that it still exists.";
    }
    return report.launch?.error
      ? "The conformance run didn't start."
      : "Starting the conformance run.";
  }
  switch (run.status) {
    case "completed": {
      if (run.applicable <= 0) return "No check applied to this server.";
      const couldNotRun =
        run.couldNotRun > 0 ? ` ${run.couldNotRun} couldn't run.` : "";
      return `${run.passed} of ${run.applicable} applicable checks passed.${couldNotRun}`;
    }
    case "cancelled":
      return "The conformance run was cancelled before it finished.";
    case "timed_out":
      return "The conformance run timed out before it finished.";
    default:
      return "Running.";
  }
}

function ConformanceSection({
  report,
  projectId,
  run,
}: {
  report: ReportView;
  projectId: string;
  run: ConformanceRunListItem | null | undefined;
}) {
  return (
    <section className="space-y-3" data-testid="report-conformance-run">
      <SectionHeading
        n={CONFORMANCE_SECTION}
        title="Protocol conformance"
        status={sectionState(report.step, CONFORMANCE_SECTION).label}
      />
      <h3 className="text-sm font-semibold text-foreground">Conformance run</h3>
      <div className="flex items-center gap-2">
        {run?.status === "completed" ? <RunResultRing run={run} /> : null}
        <Prose>{conformanceText(report, run)}</Prose>
      </div>
      {run ? (
        <ProductLink
          projectId={projectId}
          link={{ kind: "conformance_run", id: run._id }}
        >
          Open the conformance run
        </ProductLink>
      ) : null}
    </section>
  );
}

function revisionText(report: ReportView): string {
  if (report.step === "launching") {
    return "MCPJam captures the server's tools, prompts and resources when the runs start, and again when they end.";
  }
  return report.launch?.launchRevisionId
    ? "MCPJam captured the server's tools, prompts and resources when the runs started. It captures them again when the runs end, and the report flags any change."
    : "The server wasn't captured when the runs started, so the report can't say which revision the runs started on.";
}

function RunsBody({
  report,
  projectId,
}: {
  report: ReportView;
  projectId: string;
}) {
  const launch = report.launch;
  const swarm = useReportSwarmRun(projectId, launch?.swarmRunGroupId ?? null);
  const conformance = useReportConformanceRun(launch?.conformanceRunId ?? null);
  return (
    <div className="space-y-10" data-testid="report-runs">
      {report.step === "launching" ? null : (
        <WaitingList report={report} swarm={swarm} />
      )}
      <SwarmRunSection report={report} projectId={projectId} swarm={swarm} />
      <ConformanceSection
        report={report}
        projectId={projectId}
        run={conformance}
      />
      <section className="space-y-3">
        <SectionHeading
          n={REVISION_SECTION}
          title="Server revision"
          status={sectionState(report.step, REVISION_SECTION).label}
        />
        <Prose>{revisionText(report)}</Prose>
      </section>
    </div>
  );
}

/** The runs view for `launching`, `running` and `drafting`. */
export function ReportRuns({
  report,
  projectId,
}: {
  report: ReportView;
  projectId: string;
}) {
  return (
    <ErrorBoundary
      name="report-runs"
      fallback={
        <Alert layout="detailed" tone="error" data-testid="report-runs-failed">
          <CircleAlert data-slot="alert-icon" aria-hidden />
          <AlertTitle className="text-sm">Couldn't show the runs</AlertTitle>
          <AlertDescription className="text-sm text-foreground">
            The report keeps going. Reload the page, or open the runs from the
            Swarms and Conformance pages.
          </AlertDescription>
        </Alert>
      }
    >
      <RunsBody report={report} projectId={projectId} />
    </ErrorBoundary>
  );
}
