/**
 * Checkpoint 2: personas, goals, launch settings and the test-account answer
 * in the centre. A saved scope is shared across reviewers. Approving it
 * with a fresh test-account answer starts the runs.
 */
import { useMemo, useState } from "react";
import { PlanningControls, usePlanningDraft } from "./PlanningControls";
import { CheckpointCard } from "./CheckpointCard";
import { GoalsReview } from "./GoalsReview";
import { ReportFrame, type ReportPageProps } from "./ReportFrame";
import {
  goalsBlockers,
  goalsBody,
  initialGoalsDraft,
  planningGoalsBody,
  reportClientCount,
  sessionsPerGoalCount,
  type TestAccountAnswer,
  personasInPlay,
  proposedPersonas,
  summarizeGoals,
} from "./goals-draft";
import { continueReport, useProjectPersonasAndGoals } from "./report-api";
import { countOf } from "./report-format";

export function GoalsCheckpoint(props: ReportPageProps) {
  const { report, projectId } = props;
  const editor = usePlanningDraft(report, initialGoalsDraft);
  const [answer, setAnswer] = useState<{
    revision: number;
    value?: TestAccountAnswer;
  }>();
  const testAccount =
    !editor.stale && answer?.revision === editor.revision
      ? answer.value
      : undefined;
  const scopeDraft = editor.draft;
  const draft = useMemo(
    () => ({ ...scopeDraft, testAccount }),
    [scopeDraft, testAccount],
  );
  const { personas: projectPersonas, goals: projectGoals } =
    useProjectPersonasAndGoals(projectId, true);
  const proposed = useMemo(
    () => proposedPersonas(editor.basis, projectPersonas, projectGoals),
    [editor.basis, projectPersonas, projectGoals],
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
        <fieldset disabled={editor.saving || editor.comparing}>
          <GoalsReview
            report={editor.basis}
            projectId={projectId}
            draft={draft}
            summary={summary}
            proposed={proposed}
            projectPersonas={projectPersonas}
            onDraft={(next) =>
              editor.change({ ...next, testAccount: undefined })
            }
            onTestAccount={(value) =>
              setAnswer({ revision: editor.revision, value })
            }
          />
        </fieldset>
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
              done: summary.runnable.length > 0 && reportClientCount(draft) > 0,
            },
          ]}
          approveLabel="Approve and start runs"
          approvingLabel="Starting runs"
          blockedReason={
            editor.saving ||
            editor.stale ||
            (editor.dirty && report.planningRevision !== undefined)
              ? "Save and review your changes before approving."
              : blockers[0]
          }
          failureTitle="Couldn't approve the personas and goals. Check your choices and try again."
          onApprove={async () => {
            const testAccount = draft.testAccount;
            if (!testAccount) return;
            await continueReport(projectId, report.reportId, {
              step: "goals_review",
              action: "approve",
              ...(editor.basis.planning
                ? {
                    expectedPlanningRevision: editor.revision,
                    testAccount: testAccount === "yes",
                  }
                : { goals: goalsBody(summary, { ...draft, testAccount }) }),
            });
          }}
        >
          <PlanningControls
            {...editor}
            blocked={
              !projectGoals || !projectPersonas
                ? "Loading project personas and goals."
                : sessionsPerGoalCount(draft) === undefined
                  ? "Enter the number of sessions per goal."
                  : summary.flagged.some(
                        ({ goal }) => !draft.goalDecisions[goal.key],
                      )
                    ? "Keep or drop each flagged goal before saving."
                    : undefined
            }
            onSave={() =>
              editor.save({ goals: planningGoalsBody(summary, draft) })
            }
          />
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
