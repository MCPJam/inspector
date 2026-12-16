import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Badge } from "@mcpjam/design-system/badge";
import type { EvaluationReport } from "@mcpjam/sdk/contract";
import { conformanceSuites, coverageProse, methodologyGroups, notesProse, numberedFindings, personaGoals, plural, recordsBySession, resultsByClient, revisionProse, sessionDidNotRun, sessionFlow, sessionRun, stageLabel, testDataProse, toolErrorsProse } from "../../../../mcpjam-inspector/shared/evaluation-report-sections";
import { sessionFlowSvg } from "../../../../mcpjam-inspector/shared/session-flow-print";
import "./report08.css";

type Doc=EvaluationReport;
const jumps=[["summary","Key findings"],["results","Results"],["chain","Findings by stage"],["methodology","Methodology"]] as const;
const label=(f:number)=>`F-${String(f+1).padStart(2,"0")}`;
function affectedPeople(doc:Doc, sessions:string[]) {
  const ids=new Set(sessions.map(id=>sessionRun(doc,id)?.caseId));
  const affected=new Set(doc.cases.filter(c=>ids.has(c.id)).map(c=>c.personaId));
  return doc.personas.filter(p=>affected.has(p.id)).map(p=>p.name);
}
function SwarmResults({doc}:{doc:Doc}) {
  const [client,setClient]=useState("");
  const runs = useMemo(
    () => client ? doc.runs.filter((run) => run.clientId === client) : doc.runs,
    [client, doc.runs],
  );
  const counted = runs.filter((run) => !sessionDidNotRun(run));
  const flow = useMemo(() => {
    const data = sessionFlow({ ...doc, runs });
    return data.nodes.length ? sessionFlowSvg(data) : null;
  }, [doc, runs]);
  const people=personaGoals(doc), rows=resultsByClient(doc).rows;
  const showGoals = (goals: Doc["cases"]) => goals.map((goal) => {
    const samples = runs.filter((run) => run.caseId === goal.id);
    const assessed = counted.filter((run) => run.caseId === goal.id);
    return (
      <li key={goal.id}>
        <strong>{goal.title}</strong><p>{goal.goal}</p>
        {assessed.length
          ? `${assessed.filter((run) => run.status === "pass").length} of ${assessed.length} passed`
          : samples.length ? "Unassessed" : "Unassessed · no recorded session"}
        {samples.length > 0 && (
          <details>
            <summary>Recorded sessions</summary>
            {samples.map((run) => (
              <p key={run.id}>
                <strong>{run.id} · {sessionDidNotRun(run) ? "Didn't run" : run.status}</strong>
                <br />
                {sessionDidNotRun(run) ? "No assessment" : run.judge.assessment || run.judge.reason || "No judge explanation recorded."}
              </p>
            ))}
          </details>
        )}
      </li>
    );
  });
  return <section id="swarm-block"><h3>Swarm (Agentic User Testing)</h3>
    <p>{plural(doc.runs.length,"recorded session")} across {plural(doc.personas.length,"persona")} and {plural(doc.cases.length,"goal")}. Filter by client to inspect its results.</p>
    <div className="r08-filters"><button aria-pressed={!client} onClick={()=>setClient("")}>All · {doc.runs.length}</button>{rows.map(r=><button key={r.clientId??r.name} aria-pressed={r.clientId===client} onClick={()=>setClient(r.clientId??"")}>{r.name} · {doc.runs.filter(s=>s.clientId===r.clientId).length}</button>)}</div>
    {flow && (
      <figure>
        <img alt="Session flow by goal, behavior, outcome and sentiment" src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(flow)} />
        <figcaption>{plural(counted.length, "counted session")} in this selection</figcaption>
      </figure>
    )}
    <h4>Results by persona</h4>{people.groups.map(({persona,goals})=>{const ids=new Set(goals.map(g=>g.id));const matched=counted.filter(r=>ids.has(r.caseId));return <details key={persona.id}><summary>{persona.name} <small>{matched.length?`${matched.filter(r=>r.status==="pass").length} of ${matched.length} passed`:"Unassessed"}</small></summary><p>{persona.role} · {persona.context}</p><ul>{showGoals(goals)}</ul></details>;})}
    {people.loose.length>0&&<details><summary>Goals without an assigned persona</summary><ul>{showGoals(people.loose)}</ul></details>}
  </section>;
}
function Methods({doc}:{doc:Doc}) {
  return <section id="methodology"><h2>Methodology</h2><p>{plural(doc.cases.length,"goal")} across {plural(doc.personas.length,"persona")} and {plural(doc.clients.length,"client profile")}.</p>
    {methodologyGroups(doc).map(g=><details key={g.title}><summary>{g.title}</summary><dl>{g.rows.map(([k,v],i)=><div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></details>)}
    <details><summary>Tools and coverage</summary><p>{doc.tools.join(", ")||"No tool list was captured."}</p><p>{doc.coverage?coverageProse(doc.coverage):"Coverage was not recorded."}</p>{doc.coverage?.features.map(f=><p key={f.id}><strong>{f.name}</strong> · {f.tested?"Tested":"Unassessed"} · {f.description}</p>)}{doc.coverage?.sources.map(s=><p key={s.id}>{s.title||s.url} · {s.status}</p>)}</details>
    <details><summary>Tool errors and server revisions</summary><p>{toolErrorsProse(doc)}</p>{doc.toolErrors?.groups.map((e,i)=><p key={i}>{e.tool} · {e.cause} · {e.calls} calls · {e.example.error}</p>)}<p>{doc.revisions?revisionProse(doc.revisions):"No server revision was captured."}</p></details>
    <details><summary>Test data and exclusions</summary><p>{testDataProse(doc)}</p>{recordsBySession(doc).map((r,i)=><p key={i}>{r.name} · {r.records}</p>)}{doc.exclusions.map(e=><p key={e.runId}>{e.category.replaceAll("_"," ")} · {e.reason} · {e.evidence}</p>)}{notesProse(doc).map((note,i)=><p key={i}>{note}</p>)}</details>
  </section>;
}
export function Report08({doc,product,version,selected,onSelect,attachment}:{doc:Doc;product:string;version:number;selected:string;onSelect:(id:string)=>void;attachment?:ReactNode}) {
  const [stage,setStage]=useState(""); const ranked=numberedFindings(doc),current=doc.findings.find(f=>f.id===selected);
  const filtered=ranked.filter(({finding})=>!stage || finding.stage===stage);
  useEffect(()=>{if(current){setStage(current.stage);document.getElementById("chain")?.scrollIntoView?.({block:"start"});}},[current?.id]);
  const suites=conformanceSuites(doc), checks=suites.reduce((n,s)=>n+s.applicable+s.notApplicable+s.unassessed,0);
  const methods=["Swarm",...(suites.length?["Conformance"]:[])];
  const facts=[["Measured",doc.report.measured||"Not recorded",doc.report.instruments.map(i=>[i.name,i.version].filter(Boolean).join(" ")).join(", ")],
    ["AI clients",String(doc.clients.length),doc.clients.map(c=>c.name).join(" · ")],["Test cases",String(doc.cases.length),`${plural(doc.personas.length,"persona")} · ${plural(doc.tools.length,"tool")}`],["Methods",String(methods.length),methods.join(" · ")]];

  return <article className="report08" aria-label={`Evaluation report for ${product}`}>
    <div className="r08-brand"><strong>MCP<span>Jam</span></strong><small>Prepared for {product} · Version {version}</small></div>
    <h1>MCPJam Evaluation Report · <span>{product}</span></h1><p className="r08-lead">Results and key findings from {plural(doc.cases.length,"goal")} tested across {doc.clients.map(c=>c.name).join(", ")}.</p>
    <dl className="r08-facts"><div><dt>MCP server</dt><dd>{doc.report.serverName}</dd><small>{doc.report.serverUrl}</small></div>{facts.map(([k,v,hint])=><div key={k}><dt>{k}</dt><dd>{v}</dd><small>{hint}</small></div>)}</dl>
    <nav aria-label="Report sections">{jumps.map(([id,name])=><a key={id} href={"#"+id}>{name}</a>)}</nav>
    <section id="summary"><h2>Key findings</h2><p>Findings link to the personas whose recorded sessions showed the issue.</p><div className="r08-cards">
      {ranked.slice(0,5).map(({finding:f,sessionIds},i)=><button key={f.id} onClick={()=>onSelect(f.id)}><span className="r08-meta">{label(i)} · {stageLabel(f.stage)} <Badge variant="outline">{f.severity??"Not yet rated"}</Badge></span><strong>{f.title}</strong><p>{f.summary}</p><small>Impacts · {affectedPeople(doc,sessionIds).join(", ")||"No persona linked to this finding"}</small></button>)}</div>{!ranked.length&&<p>No findings were recorded for this version.</p>}
    </section>
    <section id="results"><h2>Results</h2><SwarmResults doc={doc}/>
      <section id="evaluations-summary"><h3>Evaluations (Single-Turn Benchmark)</h3><p>This report version contains no single-turn benchmark results. Swarm sessions are counted separately.</p></section>
      <section id="conformance-summary-title"><h3>Conformance</h3><p>{plural(checks,"check")} recorded in {plural(suites.length,"suite")}.</p>{suites.map((s,i)=><details key={s.id}><summary>{s.name} <small>{s.passed} passed · {s.failed} failed · {s.notApplicable+s.unassessed} unassessed or inapplicable</small></summary>{doc.conformance[i].checks.map(c=><p key={c.id}><strong>{c.title}</strong> · {c.status}<br/>{c.result||c.description}</p>)}</details>)}</section>
    </section>
    <section id="chain"><h2>Findings</h2><p>Each issue is tied to its stage, observed evidence, recommended fix and verification steps.</p>
      <div className="r08-filters"><button aria-pressed={!stage} onClick={()=>{onSelect("");setStage("");}}>All stages</button>{[...new Set(doc.findings.map(f=>f.stage))].map(s=><button key={s} aria-pressed={stage===s} onClick={()=>{onSelect("");setStage(s);}}>{stageLabel(s)}</button>)}</div>
      {filtered.map(({finding:f,sessionIds})=><div className="r08-evidence" key={f.id}><button aria-expanded={selected===f.id} onClick={()=>onSelect(f.id)}><strong>{f.title}</strong> <Badge variant="outline">{f.severity??"Not yet rated"}</Badge></button>
        {selected===f.id&&<><dl>{[["User impact",f.impact],["Observed",f.observed],["Recommended fix",f.fix]].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v||"Not recorded"}</dd></div>)}</dl><h4>How to verify</h4><ul>{f.verification.map((v,i)=><li key={i}>{v}</li>)}</ul><p>Linked sessions · {sessionIds.join(", ")||"None recorded"}</p>{attachment}</>}</div>)}
    </section><Methods doc={doc}/>
  </article>;
}
