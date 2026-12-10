/**
 * Checkpoint 3: the newest draft in the centre, under the decisions it needs,
 * and on the right the approval that publishes it. When the reviewer
 * disagrees with too many sampled verdicts, the card offers a re-draft
 * instead: the judge doesn't grade the sessions again.
 */
import { Suspense, useState, type ReactNode } from "react";
import { CircleAlert, Loader2 } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { ErrorCard } from "@/components/ui/error-card";
import { CheckpointCard, type CheckpointTodo } from "./CheckpointCard";
import { ReportFrame, type ReportPageProps } from "./ReportFrame";
import { ReportSections } from "./ReportSections";
import { ReviewDecisions } from "./ReviewDecisions";
import { continueReport } from "./report-api";
import { reportWriteFailure, type ReportWriteFailure } from "./report-errors";
import { countOf } from "./report-format";
import {
  ReportVersionError,
  reportVersionKey,
  retryReportDocument,
  useReportDocument,
  useReportVersions,
  type ReportVersion,
} from "./report-version-api";
import {
  NO_ANSWERS,
  reviewBlockers,
  reviewBody,
  summarizeReview,
  type ReviewSummary,
} from "./review-draft";

const TITLE = "Review the draft";

/** The rail while the draft can't be reviewed yet. */
function WaitingCard({ reason }: { reason: string }) {
  return (
    <CheckpointCard
      number={3}
      title={TITLE}
      todos={[]}
      approveLabel="Approve and publish"
      approvingLabel="Publishing"
      blockedReason={reason}
      failureTitle="Couldn't publish the report"
      onApprove={async () => undefined}
    />
  );
}

function LoadFailure({
  error,
  onRetry,
}: {
  error: Error | null;
  onRetry: () => void;
}) {
  return (
    <Alert layout="detailed" tone="error" data-testid="draft-load-failure">
      <CircleAlert data-slot="alert-icon" aria-hidden />
      <AlertTitle className="text-sm">Couldn't load the draft</AlertTitle>
      <AlertDescription className="text-sm text-foreground">
        {error instanceof ReportVersionError
          ? error.message
          : "Check your connection, then try again."}
        <Button
          variant="outline"
          size="sm"
          className="mt-2 w-fit"
          onClick={onRetry}
        >
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function Waiting(
  props: ReportPageProps & { center: ReactNode; reason: string },
) {
  return (
    <ReportFrame
      {...props}
      center={props.center}
      activity={<WaitingCard reason={props.reason} />}
    />
  );
}

const LOADING = (
  <p className="text-sm text-muted-foreground" role="status">
    Loading the draft.
  </p>
);

export function ReviewCheckpoint(props: ReportPageProps) {
  return (
    <ErrorBoundary
      name="report-review"
      fallback={({ error, reset }) => (
        <Waiting
          {...props}
          center={<LoadFailure error={error} onRetry={reset} />}
          reason="Publishing opens once the draft loads."
        />
      )}
    >
      <DraftLoader {...props} />
    </ErrorBoundary>
  );
}

function DraftLoader(props: ReportPageProps) {
  const versions = useReportVersions(props.report.reportId);
  if (versions === undefined) {
    return (
      <Waiting
        {...props}
        center={LOADING}
        reason="Publishing opens once the draft loads."
      />
    );
  }
  // Newest first, so the first draft is the one to review.
  const draft = versions.find((version) => version.status === "draft");
  if (!draft) {
    return (
      <Waiting
        {...props}
        center={
          <p className="text-sm text-muted-foreground">
            The draft isn't listed yet. It shows here as soon as it is.
          </p>
        }
        reason="Publishing opens once the draft is listed."
      />
    );
  }
  return (
    <ErrorBoundary
      key={reportVersionKey(draft)}
      name="report-review-draft"
      fallback={({ error, reset }) => (
        <Waiting
          {...props}
          center={
            <LoadFailure
              error={error}
              onRetry={() => {
                retryReportDocument(draft);
                reset();
              }}
            />
          }
          reason="Publishing opens once the draft loads."
        />
      )}
    >
      <Suspense
        fallback={
          <Waiting
            {...props}
            center={LOADING}
            reason="Publishing opens once the draft loads."
          />
        }
      >
        <DraftReview {...props} version={draft} />
      </Suspense>
    </ErrorBoundary>
  );
}

function DraftReview(props: ReportPageProps & { version: ReportVersion }) {
  const { report, projectId, version } = props;
  const document = useReportDocument(version);
  const [answers, setAnswers] = useState(NO_ANSWERS);
  const summary = summarizeReview(document, answers);
  const blockers = reviewBlockers(document, summary);
  const review = reviewBody(summary, "approve");
  return (
    <ReportFrame
      {...props}
      center={
        <div className="space-y-10" data-testid="review-draft">
          <ReviewDecisions
            summary={summary}
            projectId={projectId}
            onAnswers={setAnswers}
          />
          <ReportSections
            document={document}
            version={{ version: version.version, status: "draft" }}
            projectId={projectId}
          />
        </div>
      }
      activity={
        <CheckpointCard
          number={3}
          title={TITLE}
          todos={reviewTodos(summary)}
          approveLabel="Approve and publish"
          approvingLabel="Publishing"
          blockedReason={blockers[0]}
          failureTitle="Couldn't publish the report"
          onApprove={() =>
            continueReport(projectId, report.reportId, {
              step: "report_review",
              action: "approve",
              version: version.version,
              ...(review ? { review } : {}),
            })
          }
        >
          {summary.blocked ||
          summary.flagged.some((row) => row.decision === "exclude") ? (
            <Redraft
              projectId={projectId}
              reportId={report.reportId}
              version={version.version}
              summary={summary}
            />
          ) : (
            <p>Approving publishes version {version.version} of the report.</p>
          )}
        </CheckpointCard>
      }
    />
  );
}

function reviewTodos(summary: ReviewSummary): CheckpointTodo[] {
  const { sample, flagged, unrated } = summary;
  return [
    ...(sample.length > 0
      ? [
          {
            label: `Answer ${countOf(sample.length, "sampled verdict")}`,
            done: sample.every(({ answer }) => answer),
          },
        ]
      : []),
    ...(flagged.length > 0
      ? [
          {
            label: `Keep or exclude ${countOf(flagged.length, "flagged session")}`,
            done: flagged.every(({ decision }) => decision),
          },
        ]
      : []),
    ...(unrated.length > 0
      ? [
          {
            label: `Set a severity for ${countOf(unrated.length, "finding")}`,
            done: unrated.every(({ chosen }) => chosen),
          },
        ]
      : []),
  ];
}

/**
 * Too many sampled verdicts are wrong to publish this draft. A re-draft
 * writes the next version from the same sessions with a new sample, and
 * keeps the exclusions and severities set here.
 */
function Redraft({
  projectId,
  reportId,
  version,
  summary,
}: {
  projectId: string;
  reportId: string;
  version: number;
  summary: ReviewSummary;
}) {
  const [redrafting, setRedrafting] = useState(false);
  const [failure, setFailure] = useState<ReportWriteFailure>();
  const redraft = async () => {
    setRedrafting(true);
    setFailure(undefined);
    const review = reviewBody(summary, "redraft");
    try {
      await continueReport(projectId, reportId, {
        step: "report_review",
        action: "redraft",
        version,
        ...(review ? { review } : {}),
      });
    } catch (error) {
      setFailure(reportWriteFailure("Couldn't re-draft the report", error));
    } finally {
      setRedrafting(false);
    }
  };
  return (
    <div className="space-y-2" data-testid="redraft">
      {summary.blocked ? (
        <p className="font-medium text-foreground">
          You disagree with {countOf(summary.disagreements, "sampled verdict")}
        </p>
      ) : null}
      <p>
        Re-drafting takes a new sample from the same sessions and keeps your
        exclusions and severities.
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={redrafting}
        onClick={() => void redraft()}
      >
        {redrafting ? (
          <Loader2
            className="size-4 animate-spin motion-reduce:animate-none"
            aria-hidden
          />
        ) : null}
        {redrafting ? "Re-drafting" : "Re-draft"}
      </Button>
      {failure ? (
        <ErrorCard
          error={failure.error}
          onRetry={failure.retryable ? () => void redraft() : undefined}
        />
      ) : null}
    </div>
  );
}
