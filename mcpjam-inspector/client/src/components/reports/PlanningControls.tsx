import { useMemo, useState } from "react";
import type { PlatformReportPlanningDraft } from "@mcpjam/sdk/platform";
import { Button } from "@mcpjam/design-system/button";
import { ErrorCard } from "@/components/ui/error-card";
import { continueReport, type ReportView } from "./report-api";
import { reportWriteFailure, type ReportWriteFailure } from "./report-errors";

type Edit<T> = { base: ReportView; revision: number; draft: T };

/** A remote edit updates an idle editor immediately. An active editor keeps its base until the reviewer reconciles it. */
export function usePlanningDraft<T>(
  report: ReportView,
  initial: (report: ReportView) => T,
) {
  const [edit, setEdit] = useState<Edit<T>>();
  const [accepted, setAccepted] = useState<ReportView>();
  const [comparing, setComparing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<ReportWriteFailure>();
  const latest =
    accepted &&
    (accepted.planningRevision ?? 0) > (report.planningRevision ?? 0)
      ? accepted
      : report;
  const revision = edit?.revision ?? latest.planningRevision ?? 0;
  const stale = Boolean(
    edit &&
    revision !== latest.planningRevision &&
    latest.planningRevision !== undefined,
  );
  const basis = !comparing && edit ? edit.base : latest;
  const draft = useMemo(
    () => (!comparing && edit ? edit.draft : initial(basis)),
    [comparing, edit, initial, basis],
  );

  function change(next: T) {
    setEdit({ base: basis, revision, draft: next });
    setFailure(undefined);
  }

  async function save(scope: PlatformReportPlanningDraft) {
    if (stale || saving || latest.planningRevision === undefined) return;
    const step = "inventory" in scope ? "inventory_review" : "goals_review";
    setSaving(true);
    setFailure(undefined);
    try {
      const view = await continueReport(report.projectId, report.reportId, {
        step,
        action: "save",
        expectedPlanningRevision: revision,
        planning: scope,
      });
      setAccepted({
        ...basis,
        ...view,
        sources: view.sources ?? basis.sources,
      });
      setEdit(undefined);
      setComparing(false);
    } catch (error) {
      setFailure(
        reportWriteFailure("Couldn't save your planning edits", error),
      );
    } finally {
      setSaving(false);
    }
  }

  return {
    basis,
    draft,
    change,
    save,
    revision,
    saving,
    failure,
    stale,
    comparing,
    dirty: Boolean(edit),
    hasSaved: Boolean(latest.planning),
    latestRevision: latest.planningRevision,
    setComparing,
    adoptSaved() {
      setEdit(undefined);
      setComparing(false);
      setFailure(undefined);
    },
    keepEdits() {
      if (edit && latest.planningRevision !== undefined)
        setEdit({ ...edit, revision: latest.planningRevision });
      setComparing(false);
      setFailure(undefined);
    },
  };
}

type PlanningControlsProps = Pick<
  ReturnType<typeof usePlanningDraft>,
  | "revision"
  | "latestRevision"
  | "dirty"
  | "hasSaved"
  | "saving"
  | "stale"
  | "comparing"
  | "setComparing"
  | "adoptSaved"
  | "keepEdits"
  | "failure"
> & {
  onSave: () => Promise<void>;
  blocked?: string;
};

export function PlanningControls(props: PlanningControlsProps) {
  const {
    latestRevision,
    revision,
    dirty,
    saving,
    stale,
    comparing,
    failure,
    blocked,
  } = props;
  if (latestRevision === undefined) return null;
  return (
    <div className="space-y-2 border-t pt-3">
      <p aria-live="polite">
        {dirty ? "Unsaved edits" : `Planning revision ${revision}`}
      </p>
      {stale ? (
        <>
          <p>
            Another reviewer saved revision {latestRevision}. Your edits are
            still here.
          </p>
          <Button
            variant="outline"
            onClick={() => props.setComparing(!comparing)}
          >
            {comparing ? "Back to my edits" : "Review the saved changes"}
          </Button>
          {comparing ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={props.adoptSaved}>
                Use saved changes
              </Button>
              <Button variant="outline" onClick={props.keepEdits}>
                Keep my edits
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <Button
          variant="outline"
          disabled={saving || Boolean(blocked) || (!dirty && props.hasSaved)}
          onClick={() => void props.onSave()}
        >
          {saving ? "Saving" : "Save planning edits"}
        </Button>
      )}
      {blocked ? <p>{blocked}</p> : null}
      {failure ? <ErrorCard error={failure.error} /> : null}
    </div>
  );
}
