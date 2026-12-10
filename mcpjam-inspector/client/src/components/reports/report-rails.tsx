/**
 * The report page's two rails: contents on the left, with each numbered
 * section's state, and on the right the open checkpoint or what the report is
 * doing now, above the list of steps.
 */
import { useState, type ReactNode } from "react";
import {
  Check,
  Circle,
  CircleAlert,
  CircleDot,
  Info,
  Loader2,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import { Card } from "@mcpjam/design-system/card";
import { PreflightNotice } from "@/components/evaluate/preflight-notice";
import { useSwarmClock } from "@/components/swarms/use-swarm-clock";
import { ErrorCard } from "@/components/ui/error-card";
import { cn } from "@/lib/utils";
import { REPORT_SECTIONS } from "@/shared/evaluation-report-outline";
import {
  COVERAGE_SECONDS,
  continueReport,
  type ReportPeople,
  type ReportView,
} from "./report-api";
import { reportWriteFailure, type ReportWriteFailure } from "./report-errors";
import { sectionAnchor, ReportSlot } from "./report-parts";
import {
  reachedStep,
  reportStepRows,
  sectionState,
  type StepState,
} from "./report-status";

export function ContentsRail({ report }: { report: ReportView }) {
  const reached = reachedStep(report);
  return (
    <nav
      aria-label="Report contents"
      className="space-y-3"
      data-testid="contents-rail"
    >
      <p className="text-sm font-semibold text-foreground">Contents</p>
      <ol className="space-y-0.5">
        {REPORT_SECTIONS.map((section) => {
          const state = sectionState(report.step, section.n, reached);
          const body = (
            <>
              <span className="w-5 shrink-0 text-xs tabular-nums text-muted-foreground">
                {section.n}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block">{section.title}</span>
                {state.label ? (
                  <span
                    className={cn(
                      "block text-xs",
                      state.tone === "active"
                        ? "text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {state.label}
                  </span>
                ) : null}
              </span>
            </>
          );
          const className = cn(
            "flex items-baseline gap-2 rounded-md px-2 py-1 text-sm",
            state.tone === "waiting"
              ? "text-muted-foreground"
              : "text-foreground",
            state.tone === "active" && "bg-muted font-medium",
          );
          return (
            <li key={section.n} data-section-state={state.tone}>
              {state.onPage ? (
                <a
                  href={`#${sectionAnchor(section.n)}`}
                  className={cn(className, "hover:bg-muted/60")}
                >
                  {body}
                </a>
              ) : (
                <span className={className}>{body}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

const STEP_ICON: Record<StepState, ReactNode> = {
  done: <Check className="size-4 text-success" aria-label="Done" />,
  current: (
    <CircleDot className="size-4 text-foreground" aria-label="Current" />
  ),
  upcoming: (
    <Circle className="size-4 text-muted-foreground" aria-label="Not started" />
  ),
  failed: <X className="size-4 text-destructive" aria-label="Failed" />,
  warning: (
    <TriangleAlert
      className="size-4 text-warning"
      aria-label="Done with problems"
    />
  ),
};

export function StepList({
  report,
  people,
}: {
  report: ReportView;
  people: ReportPeople;
}) {
  const rows = reportStepRows(report, people);
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold text-foreground">Steps</h2>
      <ol data-testid="step-list">
        {rows.map((row, index) => (
          <li
            key={row.title}
            className="relative flex gap-3 pb-3"
            data-step-state={row.state}
          >
            {index < rows.length - 1 ? (
              <span
                className="absolute top-5 bottom-0 left-[7.5px] w-px bg-border"
                aria-hidden
              />
            ) : null}
            <span className="relative mt-0.5 shrink-0 bg-background">
              {STEP_ICON[row.state]}
            </span>
            <div className="min-w-0">
              <p
                className={cn(
                  "text-sm",
                  row.state === "current" && "font-semibold",
                  row.state === "upcoming" && "text-muted-foreground",
                )}
              >
                {row.title}
              </p>
              {row.meta ? (
                <p className="text-xs text-muted-foreground">{row.meta}</p>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Busy({ children }: { children: ReactNode }) {
  return (
    <Card
      className="flex-row gap-2.5 p-4 text-sm shadow-none"
      data-testid="now-card"
    >
      <Loader2
        className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
        aria-hidden
      />
      <p>{children}</p>
    </Card>
  );
}

/**
 * A launch that failed, with its reason. Only the person who approved
 * checkpoint 2 can try again: the launch is theirs. Trying again reuses the
 * same keys, so runs that already started aren't started twice.
 */
function LaunchFailed({
  report,
  projectId,
  people,
  title = "Check the launch details before trying again.",
  error,
}: {
  report: ReportView;
  projectId: string;
  people: ReportPeople;
  title?: string;
  error: string;
}) {
  const [retrying, setRetrying] = useState(false);
  const [failure, setFailure] = useState<ReportWriteFailure>();
  const launcher = report.launch?.launchedBy;
  const canRetry = Boolean(launcher && launcher === people.you);
  const retry = async () => {
    setRetrying(true);
    setFailure(undefined);
    try {
      await continueReport(projectId, report.reportId, {
        step: "launching",
        action: "retry",
      });
    } catch (error) {
      setFailure(reportWriteFailure("Couldn't try again", error));
    } finally {
      setRetrying(false);
    }
  };
  const launcherName = people.nameOf(launcher);
  return (
    <div className="space-y-3" data-testid="launch-failed">
      <PreflightNotice
        tone="error"
        action={
          canRetry ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={retrying}
              onClick={() => void retry()}
            >
              {retrying ? "Trying again" : "Try again"}
            </Button>
          ) : undefined
        }
      >
        <p className="font-medium text-foreground">{title}</p>
        <p className="text-muted-foreground">{error}</p>
        <p className="text-muted-foreground">
          {canRetry
            ? "Trying again doesn't start runs that already started."
            : `Only ${launcherName ?? "the person who approved checkpoint 2"} can try again.`}
        </p>
      </PreflightNotice>
      {failure ? (
        <ErrorCard
          error={failure.error}
          onRetry={failure.retryable ? () => void retry() : undefined}
        />
      ) : null}
    </div>
  );
}

/** How long a launch can sit with no error before the launcher can try again. */
export const LAUNCH_STALL_MINUTES = 5;

/**
 * The launch while it runs, or why it stopped. The launch can stop before it
 * records the runs or an error, which leaves the report in `launching` with no
 * error; after a few quiet minutes, trying again finds the runs that already
 * started by their keys.
 */
function Launching({
  report,
  projectId,
  people,
}: {
  report: ReportView;
  projectId: string;
  people: ReportPeople;
}) {
  const stalledAt = report.stepStartedAt + LAUNCH_STALL_MINUTES * 60_000;
  const now = useSwarmClock(stalledAt);
  if (report.launch?.error) {
    return (
      <LaunchFailed
        report={report}
        projectId={projectId}
        people={people}
        error={report.launch.error.message}
      />
    );
  }
  if (now >= stalledAt) {
    return (
      <LaunchFailed
        report={report}
        projectId={projectId}
        people={people}
        title={`The runs haven't started after ${LAUNCH_STALL_MINUTES} minutes`}
        error="Starting them usually takes under a minute."
      />
    );
  }
  return <Busy>Starting the swarm and the conformance run.</Busy>;
}

/** What the report is doing when no checkpoint is open. */
export function NowCard({
  report,
  projectId,
  people,
}: {
  report: ReportView;
  projectId: string;
  people: ReportPeople;
}) {
  switch (report.step) {
    case "coverage":
      return (
        <Busy>
          Reading the product's website. Checkpoint 1 opens when the search
          ends, within {COVERAGE_SECONDS} seconds.
        </Busy>
      );
    case "generation":
      return (
        <Busy>
          Drafting personas and goals for the features in the inventory.
          Checkpoint 2 opens when they're ready.
        </Busy>
      );
    case "launching":
      return (
        <Launching report={report} projectId={projectId} people={people} />
      );
    case "running":
      return (
        <Busy>
          The swarm and conformance runs are going. They continue if you leave
          this page.
        </Busy>
      );
    case "drafting":
      return (
        <Busy>Writing the draft. Checkpoint 3 opens when it's ready.</Busy>
      );
    case "published":
      // Slot: I5 puts the history rail (versions and exports) here.
      return (
        <ReportSlot slot="history" title="History">
          Versions and exports aren't listed on this page yet.
        </ReportSlot>
      );
    case "failed":
      return (
        <Alert layout="detailed" tone="error" data-testid="now-card">
          <CircleAlert data-slot="alert-icon" aria-hidden />
          <AlertTitle className="text-sm">The report stopped</AlertTitle>
          <AlertDescription className="text-sm text-foreground">
            {report.failure?.reason ?? "A step failed after its retries."} Start
            a new report to try again.
          </AlertDescription>
        </Alert>
      );
    case "cancelled": {
      const by = people.nameOf(report.cancellation?.cancelledBy);
      return (
        <Alert layout="detailed" tone="info" data-testid="now-card">
          <Info data-slot="alert-icon" aria-hidden />
          <AlertTitle className="text-sm">
            {by ? `${by} cancelled this report` : "This report was cancelled"}
          </AlertTitle>
          <AlertDescription className="text-sm text-foreground">
            Runs it started keep going on the Swarms and Conformance pages.
          </AlertDescription>
        </Alert>
      );
    }
    default:
      return null;
  }
}
