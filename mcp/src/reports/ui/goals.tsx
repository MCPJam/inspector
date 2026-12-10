import { useEffect, useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import type { PlatformReport, PlatformReportPlanningGoals, PlatformReportPreferences } from "@mcpjam/sdk/platform";
import { Button } from "@mcpjam/design-system/button";
import { callReport } from "./bridge";
import { approveReportAction } from "./actions";
import { initialScope, scopeWorkload, emptyChoices, type Choices } from "./goals-model";
import { GoalsEditor } from "./goals-editor";
import { LaunchSettings } from "./launch-settings";
export function Goals({
  app,
  report,
  onRefresh,
}: {
  app: App;
  report: PlatformReport;
  onRefresh: () => void;
}) {
  const [choices, setChoices] = useState<Choices>(emptyChoices),
    [draft, setDraft] = useState<PlatformReportPlanningGoals | null>(null),
    [settings, setSettings] = useState(false),
    [busy, setBusy] = useState(false),
    [account, setAccount] = useState(""),
    [notice, setNotice] = useState("");
  const [defaults,setDefaults]=useState<PlatformReportPreferences>();
  useEffect(()=>{let active=true; void callReport<{defaults:PlatformReportPreferences}>(app,"load_report_defaults",{}).then(r=>{if(active)setDefaults(r.defaults);}).catch(()=>{if(active)setNotice("Report defaults are unavailable. Choose the plan settings here.");}); return()=>{active=false;};},[app,report.projectId,report.reportId]);
  const revision = report.planningRevision ?? 0,
    [base, setBase] = useState(revision),
    scope = draft ?? initialScope(report,defaults,choices);
  const conflict = draft !== null && base !== revision,
    work = scopeWorkload(scope);
  useEffect(() => {
    let alive = true;
    callReport<Choices>(app, "load_report_planning_choices", {
      projectId: report.projectId,
      reportId: report.reportId,
    })
      .then((c) => {
        if (alive) setChoices(c);
      })
      .catch((e: Error) => {
        if (alive) setNotice(e.message);
      });
    return () => {
      alive = false;
    };
  }, [app, report.projectId, report.reportId]);
  useEffect(() => {
    setAccount("");
  }, [revision]);
  function change(p: PlatformReportPlanningGoals) {
    if (draft === null) setBase(revision);
    setDraft(p);
    setAccount("");
    setNotice("");
  }
  async function save(advance: boolean) {
    setBusy(true);
    setNotice("");
    try {
      await callReport(app, "update_draft", {
        projectId: report.projectId,
        reportId: report.reportId,
        step: "goals_review",
        expectedPlanningRevision: draft ? base : revision,
        planning: { goals: scope },
      });
      setDraft(null);
      setSettings(advance || settings);
      setAccount("");
      setNotice("Planning changes saved.");
      onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Couldn't save the scope. Refresh the plan and try again.");
      onRefresh();
    } finally {
      setBusy(false);
    }
  }
  async function launch() {
    setBusy(true);
    setNotice("");
    try {
      const r = await approveReportAction(app, "approve_and_run", {
        projectId: report.projectId,
        reportId: report.reportId,
        expectedPlanningRevision: revision,
        testAccount: account === "yes",
      });
      setNotice(r.message ?? (r.committed ? "Run authorized." : "The run was not approved."));
      setAccount("");
      onRefresh();
    } catch (e) {
      setNotice(
        e instanceof Error ? e.message : "Couldn't verify the launch. Refresh the report before retrying.",
      );
      onRefresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="report-section">
      <h2>{settings ? "Approve the run" : "Who and what should we test?"}</h2>
      <p className="report-muted">{draft ? "Unsaved changes" : `Planning revision ${revision}`}</p>
      {settings ? (
        <LaunchSettings
          plan={scope}
          data={choices}
          onChange={change}
          account={account}
          setAccount={setAccount}
        />
      ) : (
        <GoalsEditor report={report} scope={scope} choices={choices} onChange={change} />
      )}
      {conflict && (
        <p role="alert">
          Another reviewer saved an updated scope. Your edits are still here.{" "}
          <Button
            variant="outline"
            onClick={() => {
              setDraft(null);
              setBase(revision);
              setAccount("");
            }}
          >
            Load saved scope
          </Button>
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <div className="report-buttons">
        {settings ? (
          <>
            <Button variant="outline" disabled={busy} onClick={() => setSettings(false)}>
              Review personas and goals
            </Button>
            {draft && (
              <Button variant="outline" disabled={busy || conflict} onClick={() => void save(false)}>
                Save settings
              </Button>
            )}
            <Button
              disabled={
                busy ||
                draft !== null ||
                report.planning?.step !== "goals_review" ||
                !account ||
                !work.goals ||
                !work.clients
              }
              onClick={() => void launch()}
            >
              Approve &amp; run
            </Button>
          </>
        ) : (
          <Button disabled={busy || conflict} onClick={() => void save(true)}>
            Use these personas and goals
          </Button>
        )}
      </div>
    </section>
  );
}
