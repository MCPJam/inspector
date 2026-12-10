import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import { ReportDocument } from "./report-document";
import { ReportRecovery } from "./recovery";
import { Goals } from "./goals";
import { Inventory } from "./inventory";
import { ResearchForm, type ResearchRequest } from "./research-form";
import { createRoot } from "react-dom/client";
import { useApp, useDocumentTheme } from "@modelcontextprotocol/ext-apps/react";
import type { PlatformReport } from "@mcpjam/sdk/platform";
import { callReport, publishFindingTools } from "./bridge.js";
import "@mcpjam/design-system/tokens.css";
import "./style.css";

type Row = Pick<PlatformReport, "projectId" | "reportId" | "productName" | "step" | "latestVersion">;
type Location = { view?: "status" | "workspace" | "library" | "start"; start?: ResearchRequest; report?: Row; version?: number | null; pinnedVersion?: number | null; workload?: {goals:number;clients:number;sessions:number}; planningRevision?:number;
  projects?: { id: string; name: string }[]; projectId?: string; reports?: Row[] };
const info = { name: "MCPJam Reports", version: "1.0.0" };
const capabilities = { experimental: {}, availableDisplayModes: ["inline", "fullscreen"] as ("inline" | "fullscreen")[] };
export function ReportsApp() {
  const [location, setLocation] = useState<Location>({});
  const [report, setReport] = useState<PlatformReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [webError, setWebError] = useState("");
  const [findingId, setFindingId] = useState("");
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const { app, error: connectionError } = useApp({ appInfo: info, capabilities, onAppCreated(created) {
    created.ontoolresult = async result => {
      generation.current++; setReport(null); setError(""); setBusy(false);
      if (result.isError) {
        const first = result.content?.find(block => block.type === "text");
        setError(first?.type === "text" ? first.text : "Refresh the report to try again.");
      } else { const next = (result.structuredContent ?? {}) as Location; setLocation({ ...next, version: next.pinnedVersion }); }
    };
  } });
  const theme = useDocumentTheme();
  useEffect(() => { document.documentElement.classList.toggle("dark", theme === "dark"); }, [theme]);
  const pick = useCallback((id: string) => setFindingId(id), []);
  const row = location.report;
  useEffect(() => {
    if (!app || location.view !== "workspace" || !row) return;
    let alive = true;
    setBusy(true); setError("");
    setReport(old => old?.projectId === row.projectId && old.reportId === row.reportId ? old : null);
    void callReport<{ report: PlatformReport }>(app, "load_report", {
      projectId: row.projectId, reportId: row.reportId, ...(location.version ? { version: location.version } : {}),
    }).then(data => { if (alive) setReport(data.report); })
      .catch((e: Error) => { if (alive) {setReport(null); setError(e.message);} })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [app, location.view, row, location.version, refresh]);
  useEffect(() => { setWebError(""); return report ? publishFindingTools(report, pick, e => setWebError(e.message)) : undefined; }, [report, pick]);
  useEffect(() => {
    if (!row || location.view !== "workspace" || location.version) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    function watch() {
      if (timer !== undefined) clearInterval(timer);
      if (document.visibilityState !== "hidden") timer = setInterval(() => setRefresh(n => n + 1), 15000);
    }
    watch(); document.addEventListener("visibilitychange", watch);
    return () => { if (timer !== undefined) clearInterval(timer); document.removeEventListener("visibilitychange", watch); };
  }, [row, location.view, location.version]);
  useEffect(()=>{
    if(!app || location.view!=="status" || !row)return;
    let alive=true;
    const poll=()=>{if(document.visibilityState!=="hidden") void callReport<Location>(app,"get_report_summary",{
      projectId:row.projectId,reportId:row.reportId,...(location.version?{version:location.version}:{})}).then(next=>{
        if(alive)setLocation(old=>({...old,...next,version:old.version}));
      }).catch(()=>{if(alive)setError("Couldn’t refresh report progress. Reopen the report to reconnect.");});};
    const timer=setInterval(poll,15000);document.addEventListener("visibilitychange",poll);
    return()=>{alive=false;clearInterval(timer);document.removeEventListener("visibilitychange",poll);};
  },[app,location.view,row?.projectId,row?.reportId,location.version]);
  async function openProject(projectId: string) {
    if (!app) return;
    const id = ++generation.current;
    setError(""); setBusy(true);
    try {
      const result = await callReport<{ reports: Row[] }>(app, "search_reports", { projectId });
      if (id === generation.current) setLocation({ view: "library", projectId, reports: result.reports });
    } catch (e) { if (id === generation.current) setError(e instanceof Error ? e.message : "Try opening the project again."); }
    finally { if (id === generation.current) setBusy(false); }
  }
  async function expand() {
    if (!app || !row) return;
    try {
      if (app.getHostContext()?.availableDisplayModes?.includes("fullscreen")) await app.requestDisplayMode({ mode: "fullscreen" });
      setLocation({ ...location, view: "workspace" });
    } catch (e) { setError(e instanceof Error ? e.message : "Could not open the report."); }
  }
  const showVersion = (version?:number) => { setFindingId(""); setLocation(loc => ({...loc,version})); };
  return <main aria-busy={busy}>
    <div className="eyebrow">MCPJam Reports</div>
    {!(location.view==="workspace" && report?.document) && <h1>{row?.productName ?? "Evaluation reports"}</h1>}
    {(error || connectionError) && <p role="alert">{error || connectionError?.message}</p>}
    {busy && <p role="status">Loading report…</p>}
    {location.view === "status" && row && <><p>{row.step.replaceAll("_", " ")}</p>{location.workload&&<p>{location.workload.goals} goals across {location.workload.clients} clients. {location.workload.sessions} planned swarm sessions plus one conformance run.</p>}<button onClick={expand}>Open full report</button></>}
    {app && location.view === "start" && (location.start?.projectId || location.projectId) && <ResearchForm
      key={location.start?.idempotencyKey ?? location.projectId} app={app} projectId={location.start?.projectId ?? location.projectId ?? ""}
      initial={location.start} onStarted={r => setLocation({view:"workspace",report:r})}
      onClose={() => { const id = location.start?.projectId ?? location.projectId; if (id) void openProject(id); }}/>}
    {app && location.view === "library" && location.projectId && <Button onClick={() => setLocation({view:"start",projectId:location.projectId})}>New report</Button>}
    {location.projects?.map(p => <button key={p.id} onClick={() => openProject(p.id)}>{p.name}</button>)}
    {location.projects?.length === 0 && <p>You don’t have access to a project yet.</p>}
    {location.reports?.map(r => <button key={r.reportId} onClick={() => setLocation({ view: "workspace", report: r })}>
      {r.productName} <small>{r.step.replaceAll("_", " ")}</small></button>)}
    {location.reports?.length === 0 && <p>No reports in this project yet.</p>}
    {location.view === "workspace" && <button onClick={() => setRefresh(n => n + 1)}>Refresh report</button>}
    {report && <><p>{report.step.replaceAll("_", " ")}{report.documentVersion && ` · Version ${report.documentVersion}`}</p>
      {app && report.step === "inventory_review" && <Inventory key={report.reportId} app={app} report={report} onRefresh={()=>setRefresh(n=>n+1)}/>}
      {app && report.step === "goals_review" && <Goals key={report.reportId} app={app} report={report} onRefresh={()=>setRefresh(n=>n+1)}/>}
      {report.step === "coverage" && <p>Research is underway. The sourced features will appear here for review.</p>}
      {report.step === "generation" && <p>The inventory was approved. Personas and goals are being prepared for review.</p>}
      {app && report.document && <ReportDocument key={report.reportId+":"+report.documentVersion} app={app} report={report} dark={theme==="dark"} findingId={findingId} onSelect={pick} onVersion={showVersion} onRefresh={()=>setRefresh(n=>n+1)}/>}
      {app && !location.version && <ReportRecovery key={report.reportId+report.step} app={app} report={report} onRefresh={()=>setRefresh(n=>n+1)}/>}</>}
    {webError && <small role="status">{webError} You can still select findings here.</small>}
  </main>;
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<ReportsApp />);
