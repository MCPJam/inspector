/**
 * What checkpoint 3 asks before the draft is published, above the draft
 * itself: the reviewer's call on each sampled verdict, what happens to each
 * flagged session, and a severity for each finding the draft didn't rate.
 * One answer per item; nothing is answered for the reviewer.
 */
import {
  EVALUATION_REPORT_BLOCKING_DISAGREEMENTS,
  EVALUATION_REPORT_SEVERITIES,
  type EvaluationReportSeverity,
} from "@mcpjam/sdk/contract";
import { Input } from "@mcpjam/design-system/input";
import { CheckpointGroup, Choice, DecisionItem } from "./decision-list";
import { ProductLink } from "./report-parts";
import type {
  FlagDecision,
  ReviewAnswers,
  ReviewSession,
  ReviewSummary,
  VerdictAnswer,
} from "./review-draft";

type Call = "agree" | "disagree";

const CALLS = [
  { value: "agree", label: "Agree" },
  { value: "disagree", label: "Disagree" },
] as const;

const FLAG_CHOICES = [
  { value: "exclude", label: "Move to test-setup exclusions" },
  { value: "keep", label: "Keep it counted" },
] as const;

const SEVERITY_CHOICES = EVALUATION_REPORT_SEVERITIES.map((severity) => ({
  value: severity,
  label: severity,
}));

const VERDICT_LABEL: Record<string, string> = {
  pass: "Passed",
  fail: "Failed",
};

/** The record with `key` set to `value`, or without it when `value` is undefined. */
function withAnswer<T>(
  record: Readonly<Record<string, T>>,
  key: string,
  value: T | undefined,
): Record<string, T> {
  const rest = Object.fromEntries(
    Object.entries(record).filter(([other]) => other !== key),
  );
  return value === undefined ? rest : { ...rest, [key]: value };
}

function sessionName(session: ReviewSession): string {
  return `${session.goal}, ${session.client}`;
}

function SessionLine({
  session,
  projectId,
}: {
  session: ReviewSession;
  projectId: string;
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span>
        {session.persona
          ? `${session.client}, as ${session.persona}`
          : session.client}
      </span>
      {session.session ? (
        <ProductLink projectId={projectId} link={session.session}>
          Open the session
        </ProductLink>
      ) : null}
    </p>
  );
}

function SampleItem({
  row,
  projectId,
  onAnswer,
}: {
  row: ReviewSummary["sample"][number];
  projectId: string;
  onAnswer: (answer: VerdictAnswer) => void;
}) {
  const name = sessionName(row);
  const { answer } = row;
  const call: Call | undefined = answer
    ? answer.agrees
      ? "agree"
      : "disagree"
    : undefined;
  const reason = row.run?.judge.assessment.trim();
  return (
    <li
      className="space-y-2 rounded-lg border border-border bg-card p-3 text-sm"
      data-testid={`sample-${row.runId}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56 space-y-0.5">
          <p className="font-medium text-foreground">{row.goal}</p>
          <SessionLine session={row} projectId={projectId} />
        </div>
        <Choice
          value={call}
          options={CALLS}
          label={`Do you agree with the judge on ${name}?`}
          onChange={(next) =>
            onAnswer({ agrees: next === "agree", note: answer?.note ?? "" })
          }
        />
      </div>
      <p>
        <span className="font-medium text-foreground">
          {VERDICT_LABEL[row.run?.status ?? ""] ?? "Graded"}.
        </span>{" "}
        <span className="text-muted-foreground">
          {reason ? reason : "The judge gave no reason."}
        </span>
      </p>
      {answer ? (
        <Input
          aria-label={`Note on ${name}`}
          placeholder="Add a note (optional)"
          maxLength={1000}
          value={answer.note}
          onChange={(event) =>
            onAnswer({ ...answer, note: event.target.value })
          }
        />
      ) : null}
    </li>
  );
}

export function ReviewDecisions({
  summary,
  projectId,
  onAnswers,
}: {
  summary: ReviewSummary;
  projectId: string;
  onAnswers: (change: (answers: ReviewAnswers) => ReviewAnswers) => void;
}) {
  const { sample, flagged, unrated } = summary;
  const answered = sample.filter(({ answer }) => answer).length;
  const setVerdict = (runId: string, answer: VerdictAnswer) =>
    onAnswers((answers) => ({
      ...answers,
      verdicts: withAnswer(answers.verdicts, runId, answer),
    }));
  const setFlag = (runId: string, decision: FlagDecision | undefined) =>
    onAnswers((answers) => ({
      ...answers,
      flags: withAnswer(answers.flags, runId, decision),
    }));
  const setSeverity = (
    findingId: string,
    severity: EvaluationReportSeverity | undefined,
  ) =>
    onAnswers((answers) => ({
      ...answers,
      severities: withAnswer(answers.severities, findingId, severity),
    }));
  if (sample.length + flagged.length + unrated.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Nothing in this draft needs a decision. Read it below, then approve and
        publish it.
      </p>
    );
  }
  return (
    <CheckpointGroup
      title={summary.pending > 0 ? "Needs a decision" : "Decisions"}
      count={summary.pending || undefined}
      testId="review-decisions"
    >
      <div className="space-y-6">
        {sample.length > 0 ? (
          <section className="space-y-2" data-testid="verdict-sample">
            <h4 className="text-sm font-medium text-foreground">
              Sampled verdicts
            </h4>
            <p className="text-sm text-muted-foreground">
              Read each session and say whether the judge got it right. With{" "}
              {EVALUATION_REPORT_BLOCKING_DISAGREEMENTS} or more disagreements,
              the draft can't be published.
            </p>
            <ul className="space-y-2">
              {sample.map((row) => (
                <SampleItem
                  key={row.runId}
                  row={row}
                  projectId={projectId}
                  onAnswer={(answer) => setVerdict(row.runId, answer)}
                />
              ))}
            </ul>
            <p className="text-xs tabular-nums text-muted-foreground">
              {answered} of {sample.length} answered
              {summary.disagreements > 0
                ? `, ${summary.disagreements} you disagree with`
                : ""}
              .
            </p>
          </section>
        ) : null}
        {flagged.length > 0 ? (
          <section className="space-y-2" data-testid="flagged-sessions">
            <h4 className="text-sm font-medium text-foreground">
              Flagged sessions
            </h4>
            <p className="text-sm text-muted-foreground">
              Drafting flagged these sessions for changing a record they didn't
              create. A session moved to test-setup exclusions leaves every
              count.
            </p>
            {flagged.map((row) => (
              <DecisionItem
                key={row.runId}
                testId={`flagged-${row.runId}`}
                title={sessionName(row)}
                label={`What to do with ${sessionName(row)}`}
                value={row.decision}
                options={FLAG_CHOICES}
                onChange={(decision) => setFlag(row.runId, decision)}
                decidedText={(decision) =>
                  decision === "exclude"
                    ? "Moved to test-setup exclusions"
                    : "Kept in the counts"
                }
              >
                <p>{row.reason}</p>
                <SessionLine session={row} projectId={projectId} />
              </DecisionItem>
            ))}
          </section>
        ) : null}
        {unrated.length > 0 ? (
          <section className="space-y-2" data-testid="unrated-findings">
            <h4 className="text-sm font-medium text-foreground">
              Findings without a severity
            </h4>
            <p className="text-sm text-muted-foreground">
              The draft didn't rate these. Only a reviewer can rate a finding
              Critical.
            </p>
            {unrated.map((finding) => (
              <DecisionItem
                key={finding.id}
                testId={`severity-${finding.id}`}
                title={finding.title}
                label={`Severity of ${finding.title}`}
                value={finding.chosen}
                options={SEVERITY_CHOICES}
                onChange={(severity) => setSeverity(finding.id, severity)}
                decidedText={(severity) => `${severity} severity`}
              >
                {finding.summary}
              </DecisionItem>
            ))}
          </section>
        ) : null}
      </div>
    </CheckpointGroup>
  );
}
