/**
 * Checkpoint 2: personas, goals, launch settings and the test-account answer
 * in the centre, and the approval that saves the goals and starts the runs on
 * the right. The edits stay on this page until they are approved.
 */
import { useMemo, useState } from "react";
import { CheckpointCard } from "./CheckpointCard";
import { GoalsReview } from "./GoalsReview";
import { ReportFrame, type ReportPageProps } from "./ReportFrame";
import {
  goalsBlockers,
  goalsBody,
  initialGoalsDraft,
  personasInPlay,
  proposedPersonas,
  summarizeGoals,
} from "./goals-draft";
import { continueReport, useProjectPersonasAndGoals } from "./report-api";
import { countOf } from "./report-format";

export function GoalsCheckpoint(props: ReportPageProps) {
  const { report, projectId } = props;
  const [draft, setDraft] = useState(initialGoalsDraft);
  const { personas: projectPersonas, goals: projectGoals } =
    useProjectPersonasAndGoals(projectId, true);
  const proposed = useMemo(
    () => proposedPersonas(report, projectPersonas, projectGoals),
    [report, projectPersonas, projectGoals],
  );
  const summary = useMemo(
    () =>
      summarizeGoals(
        personasInPlay(proposed, draft, projectPersonas, projectGoals),
        draft,
      ),
    [proposed, draft, projectPersonas, projectGoals],
  );
  const blockers = goalsBlockers(summary, draft);
  const newGoals = summary.runnable.filter(({ goal }) => goal.draft).length;
  return (
    <ReportFrame
      {...props}
      center={
        <GoalsReview
          report={report}
          projectId={projectId}
          draft={draft}
          summary={summary}
          proposed={proposed}
          projectPersonas={projectPersonas}
          onDraft={setDraft}
        />
      }
      activity={
        <CheckpointCard
          number={2}
          title="Review personas and goals"
          todos={[
            {
              label: "Say whether the account is a test account",
              done: draft.testAccount !== undefined,
            },
            ...(summary.flagged.length > 0
              ? [
                  {
                    label: `Keep or drop ${countOf(summary.flagged.length, "drafted goal")}`,
                    done: summary.flagged.every(
                      ({ goal }) => draft.goalDecisions[goal.key] !== undefined,
                    ),
                  },
                ]
              : []),
            {
              label: "Choose the goals and clients",
              done: summary.runnable.length > 0 && draft.hostIds.length > 0,
            },
          ]}
          approveLabel="Approve and start runs"
          approvingLabel="Starting runs"
          blockedReason={blockers[0]}
          failureTitle="Couldn't approve the personas and goals. Check your choices and try again."
          onApprove={async () => {
            const testAccount = draft.testAccount;
            if (!testAccount) return;
            await continueReport(projectId, report.reportId, {
              step: "goals_review",
              action: "approve",
              goals: goalsBody(summary, { ...draft, testAccount }),
            });
          }}
        >
          <p>
            Approving{" "}
            {newGoals > 0
              ? `saves ${countOf(newGoals, "drafted goal")} to the project and `
              : ""}
            starts {countOf(summary.sessions, "session")} and a conformance run.
          </p>
          {draft.judge?.goalCompletion?.judgeModel ? (
            <p>
              The judge model is saved on each goal, so later runs of those
              goals use it too.
            </p>
          ) : null}
        </CheckpointCard>
      }
    />
  );
}
