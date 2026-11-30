import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import "./style.css";

const cases = [
  { id: "10", title: "Build a Paper brief", status: "failed", score: "0/1", p50: "68s" },
  { id: "11", title: "Review a Paper table", status: "failed", score: "0/1", p50: "48s" },
  { id: "09", title: "Collect uploads", status: "passed", score: "1/1", p50: "47s" },
  { id: "12", title: "Prepare a signature draft", status: "passed", score: "1/1" },
  { id: "13", title: "Inspect signature records", status: "passed", score: "1/1" },
  { id: "14", title: "Triage a pending signature", status: "passed", score: "1/1" },
  { id: "24", title: "Assess Sign administration", status: "passed", score: "1/1" },
];

const options = [
  { name: "Failures first", summary: "Put the two failing cases and the run-level finding above the full results." },
  { name: "Case navigator", summary: "Keep case selection beside a persistent, inspectable detail pane." },
  { name: "Outcome map", summary: "Make the seven outcomes scannable as one selectable field." },
  { name: "Run memo", summary: "Read the outcome as a short incident brief, then scan the cases." },
  { name: "Evidence desk", summary: "Separate what was observed, what it affected, and what to do next." },
  { name: "Scorecard", summary: "Pair the run score with a switchable results and metrics table." },
  { name: "Triage board", summary: "Group failed and passed work into two task-focused lanes." },
  { name: "Progressive reveal", summary: "Start with failures; keep the five clean cases one click away." },
  { name: "Pinned finding", summary: "Keep the finding in a right rail while the case list stays central." },
  { name: "Run ledger", summary: "Use a compact audit table with the diagnostic attached to the run." },
];

const observedError =
  'paper_create_document returned an error in 1 of 2 iterations: "[INVALID_ARGUMENT] gRPC call failed: rpc error: code = InvalidArgument desc = Invalid directory path"';
const suggestedNextStep =
  "Read the error paper_create_document returned on the failing iterations and decide whether the handler or the tool's contract needs to change.";
const promptText = `Investigate this eval finding: ${observedError}\n\n${suggestedNextStep}`;

function Status({ status }) {
  return (
    <Badge
      variant={status === "failed" ? "destructive" : "outline"}
      className={`status-badge status-badge--${status}`}
    >
      <span aria-hidden="true">{status === "failed" ? "!" : "✓"}</span>
      {status === "failed" ? "Failed" : "Passed"}
    </Badge>
  );
}

function Metric({ label, value, tone = "" }) {
  return (
    <div className={`metric ${tone}`}>
      <span className="metric-label">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function RunStats({ compact = false }) {
  return (
    <section className={`run-stats ${compact ? "run-stats--compact" : ""}`} aria-label="Run metrics">
      <div className="run-model">
        <span className="model-mark" aria-hidden="true">◉</span>
        <span><strong>ChatGPT</strong><small>gpt-6-luna</small></span>
      </div>
      <div className="score-rate"><strong>71%</strong><span>pass rate</span></div>
      <Metric label="Passed" value="5" tone="tone-success" />
      <Metric label="Failed" value="2" tone="tone-danger" />
      <Metric label="P50" value="47s" />
      <Metric label="P95" value="65s" />
      <Metric label="Tokens" value="1465k" />
      <Metric label="Calls" value="24" />
    </section>
  );
}

function CaseButton({ item, onOpen, selected = false, compact = false }) {
  return (
    <Button
      type="button"
      variant="ghost"
      className={`case-button ${compact ? "case-button--compact" : ""} ${selected ? "case-button--selected" : ""}`}
      onClick={() => onOpen(item)}
      aria-label={`Open ${item.title}, ${item.status}`}
    >
      <span className={`case-mark case-mark--${item.status}`} aria-hidden="true">{item.status === "failed" ? "!" : "✓"}</span>
      <span className="case-id">{item.id}</span>
      <span className="case-title">{item.title}</span>
      <span className="case-score">{item.score}</span>
    </Button>
  );
}

function CaseList({ items = cases, onOpen, selectedId, compact = false }) {
  return (
    <div className={`case-list ${compact ? "case-list--compact" : ""}`}>
      {items.map((item) => (
        <CaseButton key={item.id} item={item} onOpen={onOpen} selected={item.id === selectedId} compact={compact} />
      ))}
    </div>
  );
}

function FindingCard({ onOpen, onCopy, quiet = false }) {
  return (
    <section className={`finding-card ${quiet ? "finding-card--quiet" : ""}`}>
      <div className="finding-head">
        <div>
          <div className="finding-kicker">Finding 3 of 3</div>
          <h3>Paper creation rejected the directory path</h3>
        </div>
        <Badge variant="outline" className="finding-type">Run evidence</Badge>
      </div>
      <p className="analysis-note">AI analysis was not run for this run.</p>
      <div className="finding-columns">
        <div>
          <h4>What broke</h4>
          <p className="error-copy"><code>paper_create_document</code> returned an error in 1 of 2 iterations: <code>[INVALID_ARGUMENT]</code> gRPC call failed: rpc error: code = InvalidArgument desc = Invalid directory path</p>
        </div>
        <div>
          <h4>How to fix</h4>
          <p>{suggestedNextStep}</p>
        </div>
      </div>
      <p className="run-level-note">The reference shows this as run-level evidence; it does not identify which failing case produced it.</p>
      <div className="finding-actions">
        <Button type="button" variant="outline" size="sm" onClick={onOpen}>See evidence</Button>
        <Button type="button" variant="secondary" size="sm" onClick={onCopy}>Copy fix prompt</Button>
      </div>
    </section>
  );
}

function FailureCallout({ onOpen, onCopy }) {
  return (
    <div className="failure-callout">
      <div className="failure-callout-title"><span className="callout-symbol">!</span><span>2 cases need attention</span></div>
      <p>Both failures are visible here; the run-level finding is shown separately because the screenshot does not map it to one case.</p>
      <div className="failure-cases">
        {cases.filter((item) => item.status === "failed").map((item) => (
          <CaseButton key={item.id} item={item} onOpen={onOpen} compact />
        ))}
      </div>
      <FindingCard onOpen={onOpen} onCopy={onCopy} quiet />
    </div>
  );
}

function ResultsHeader({ compact = false }) {
  return (
    <div className={`results-heading ${compact ? "results-heading--compact" : ""}`}>
      <div><h3>Test cases</h3><p>7 cases · 7 iterations</p></div>
      <span className="result-legend"><i className="legend-dot legend-dot--fail" />2 failed <i className="legend-dot legend-dot--pass" />5 passed</span>
    </div>
  );
}

function FailuresFirst({ onOpen, onCopy, selectedId }) {
  return (
    <div className="layout layout--failures-first">
      <RunStats />
      <div className="failures-first-grid">
        <section className="failure-focus">
          <ResultsHeader compact />
          <div className="failure-focus-list">
            {cases.filter((item) => item.status === "failed").map((item) => (
              <CaseButton key={item.id} item={item} onOpen={onOpen} selected={item.id === selectedId} />
            ))}
          </div>
          <p className="hint-line">Open a case to inspect a simulated trace state.</p>
        </section>
        <FindingCard onOpen={onOpen} onCopy={onCopy} />
      </div>
      <section className="all-cases-section"><ResultsHeader compact /><CaseList onOpen={onOpen} selectedId={selectedId} compact /></section>
    </div>
  );
}

function CaseNavigator({ onOpen, selectedId, onCopy }) {
  const selected = cases.find((item) => item.id === selectedId) || cases[0];
  return (
    <div className="layout layout--navigator">
      <RunStats compact />
      <div className="navigator-grid">
        <nav className="navigator-list" aria-label="Cases in this run">
          <ResultsHeader compact />
          <CaseList onOpen={onOpen} selectedId={selectedId} />
        </nav>
        <section className="navigator-detail">
          <div className="detail-header"><div><span className="section-overline">Selected case</span><h3>{selected.id} {selected.title}</h3></div><Status status={selected.status} /></div>
          <p className="detail-copy">This screenshot shows the result count for this case, but not its iteration trace.</p>
          <div className="iteration-result"><span>Iteration result</span><strong>{selected.score}</strong><small>Trace behavior is simulated in this preview.</small></div>
          <div className="detail-actions"><Button type="button" size="sm" onClick={() => onOpen(selected)}>Open trace</Button><Button type="button" variant="outline" size="sm" onClick={onCopy}>Copy fix prompt</Button></div>
          <FindingCard onOpen={() => onOpen(selected)} onCopy={onCopy} quiet />
        </section>
      </div>
    </div>
  );
}

function OutcomeMap({ onOpen, onCopy, selectedId }) {
  const selected = cases.find((item) => item.id === selectedId) || cases[0];
  return (
    <div className="layout layout--outcome-map">
      <div className="map-heading"><div><span className="section-overline">Seven outcomes</span><h3>Where did this run break?</h3></div><RunStats compact /></div>
      <div className="outcome-grid">
        {cases.map((item, index) => (
          <button key={item.id} type="button" className={`outcome-tile outcome-tile--${item.status} ${selectedId === item.id ? "outcome-tile--selected" : ""}`} onClick={() => onOpen(item)} aria-label={`Inspect ${item.title}`}>
            <span className="tile-order">{index + 1}</span><Status status={item.status} /><strong>{item.id} {item.title}</strong><span className="tile-score">{item.score}</span>
          </button>
        ))}
      </div>
      <div className="map-detail"><div><span className="section-overline">Selected outcome</span><h3>{selected.title}</h3><p>{selected.status === "failed" ? "Open a simulated trace to inspect the available run-level error." : "The screenshot confirms this case passed; iteration-level detail is not visible."}</p></div><Button type="button" variant="outline" size="sm" onClick={() => onOpen(selected)}>Inspect outcome</Button></div>
      <FindingCard onOpen={() => onOpen(selected)} onCopy={onCopy} quiet />
    </div>
  );
}

function RunMemo({ onOpen, onCopy }) {
  return (
    <div className="layout layout--memo">
      <div className="memo-top"><div><span className="section-overline">Run #1 · Dropbox Finch QA</span><h3>Five cases cleared.<br />Two need a closer look.</h3><p>ChatGPT · gpt-6-luna · seeded workflows</p></div><RunStats compact /></div>
      <div className="memo-body">
        <article className="memo-finding"><span className="memo-label">Observed in the run</span><h4>Paper creation rejected a directory path.</h4><p className="error-copy"><code>paper_create_document</code> returned <code>INVALID_ARGUMENT</code>: Invalid directory path.</p><p className="run-level-note">The reference does not connect this error to a specific case.</p><Button type="button" variant="outline" size="sm" onClick={() => onOpen(cases[0])}>Inspect evidence</Button></article>
        <article className="memo-next"><span className="memo-label">Suggested next step</span><p>{suggestedNextStep}</p><Button type="button" variant="secondary" size="sm" onClick={onCopy}>Copy fix prompt</Button></article>
      </div>
      <div className="memo-cases"><ResultsHeader compact /><CaseList onOpen={onOpen} compact /></div>
    </div>
  );
}

function EvidenceDesk({ onOpen, onCopy }) {
  const [tab, setTab] = useState("evidence");
  return (
    <div className="layout layout--evidence-desk">
      <RunStats compact />
      <div className="desk-heading"><div><span className="section-overline">Investigation desk</span><h3>One run-level finding, three questions</h3></div><span className="desk-state">No AI analysis</span></div>
      <div className="desk-columns">
        <article className="desk-column desk-observed"><span className="desk-number">A</span><h4>What was observed</h4><p><code>paper_create_document</code> returned <code>INVALID_ARGUMENT</code> with “Invalid directory path” in 1 of 2 iterations.</p><Button type="button" variant="outline" size="sm" onClick={() => onOpen(cases[0])}>See evidence</Button></article>
        <article className="desk-column desk-scope"><span className="desk-number">B</span><h4>What is in scope</h4><p>Two cases failed and five passed. The screenshot does not identify which case produced this run-level error.</p><div className="scope-pills"><Status status="failed" /><Status status="passed" /></div></article>
        <article className="desk-column desk-next"><span className="desk-number">C</span><h4>Suggested next step</h4><div className="desk-tabs" role="tablist" aria-label="Next step detail"><Button type="button" size="sm" variant={tab === "evidence" ? "secondary" : "ghost"} role="tab" aria-selected={tab === "evidence"} onClick={() => setTab("evidence")}>Evidence</Button><Button type="button" size="sm" variant={tab === "action" ? "secondary" : "ghost"} role="tab" aria-selected={tab === "action"} onClick={() => setTab("action")}>Suggested action</Button></div><p>{tab === "evidence" ? "The diagnostic is run-level in the supplied screenshot; no case-to-finding link is shown." : suggestedNextStep}</p><Button type="button" size="sm" onClick={onCopy}>Copy fix prompt</Button></article>
      </div>
      <section className="desk-case-strip"><ResultsHeader compact /><CaseList onOpen={onOpen} compact /></section>
    </div>
  );
}

function Scorecard({ onOpen, onCopy }) {
  const [view, setView] = useState("results");
  const rows = view === "results" ? cases : cases.slice(0, 3);
  return (
    <div className="layout layout--scorecard">
      <div className="scorecard-heading"><div className="score-large"><strong>71%</strong><span>5 of 7 cases passed</span></div><div className="score-counts"><Metric label="Passed" value="5" tone="tone-success" /><Metric label="Failed" value="2" tone="tone-danger" /></div><div className="score-measurements"><Metric label="P50" value="47s" /><Metric label="P95" value="65s" /><Metric label="Tokens" value="1465k" /><Metric label="Calls" value="24" /></div></div>
      <section className="scorecard-table"><div className="table-toolbar"><ResultsHeader compact /><div className="segmented"><Button type="button" size="sm" variant={view === "results" ? "secondary" : "ghost"} onClick={() => setView("results")}>Results</Button><Button type="button" size="sm" variant={view === "metrics" ? "secondary" : "ghost"} onClick={() => setView("metrics")}>Metrics</Button></div></div>
        {view === "results" ? <CaseList onOpen={onOpen} compact /> : <div className="metric-table">{rows.map(item => <button type="button" key={item.id} className="metric-row" onClick={() => onOpen(item)}><span>{item.id} {item.title}</span><Status status={item.status} /><span>P50 <strong>{item.p50}</strong></span></button>)}<p className="run-level-note">Per-case metrics beyond the first three rows are not visible in the supplied screenshot.</p></div>}
      </section>
      <FindingCard onOpen={() => onOpen(cases[0])} onCopy={onCopy} quiet />
    </div>
  );
}

function TriageBoard({ onOpen, onCopy }) {
  const [lane, setLane] = useState("cases");
  return (
    <div className="layout layout--triage-board">
      <RunStats compact />
      <div className="triage-toolbar"><div><span className="section-overline">Run review</span><h3>Separate what failed from what worked</h3></div><div className="segmented"><Button type="button" size="sm" variant={lane === "cases" ? "secondary" : "ghost"} onClick={() => setLane("cases")}>Case lanes</Button><Button type="button" size="sm" variant={lane === "finding" ? "secondary" : "ghost"} onClick={() => setLane("finding")}>Finding</Button></div></div>
      {lane === "cases" ? <div className="triage-lanes"><section className="triage-lane triage-lane--fail"><header><span>Needs attention</span><strong>2</strong></header><CaseList items={cases.filter(item => item.status === "failed")} onOpen={onOpen} /></section><section className="triage-lane triage-lane--pass"><header><span>Passed</span><strong>5</strong></header><CaseList items={cases.filter(item => item.status === "passed")} onOpen={onOpen} /></section></div> : <FindingCard onOpen={() => onOpen(cases[0])} onCopy={onCopy} />}
      <p className="run-level-note">Finding-to-case attribution is not visible in the reference.</p>
    </div>
  );
}

function ProgressiveReveal({ onOpen, onCopy }) {
  const [showPassed, setShowPassed] = useState(false);
  return (
    <div className="layout layout--progressive">
      <RunStats />
      <div className="progressive-grid"><section className="progressive-failures"><ResultsHeader compact /><h3>Start with the two failures</h3><CaseList items={cases.filter(item => item.status === "failed")} onOpen={onOpen} /><Button type="button" variant="outline" size="sm" onClick={() => setShowPassed(!showPassed)}>{showPassed ? "Hide 5 passed cases" : "Show 5 passed cases"}</Button>{showPassed ? <div className="passed-reveal"><CaseList items={cases.filter(item => item.status === "passed")} onOpen={onOpen} compact /></div> : null}</section><FindingCard onOpen={onOpen} onCopy={onCopy} /></div>
      <p className="hint-line">The clean cases stay reachable without competing with the failures.</p>
    </div>
  );
}

function PinnedFinding({ onOpen, onCopy, selectedId }) {
  return (
    <div className="layout layout--pinned">
      <RunStats compact />
      <div className="pinned-grid"><section className="pinned-results"><ResultsHeader /><CaseList onOpen={onOpen} selectedId={selectedId} /></section><aside className="pinned-rail"><div className="rail-label">Pinned finding</div><FindingCard onOpen={onOpen} onCopy={onCopy} quiet /></aside></div>
    </div>
  );
}

function RunLedger({ onOpen, onCopy }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="layout layout--ledger">
      <div className="ledger-top"><div><span className="section-overline">Run #1 · 7 cases</span><h3>Execution ledger</h3></div><RunStats compact /></div>
      <section className="ledger-table"><div className="ledger-row ledger-head"><span>Case</span><span>Result</span><span>Score</span><span>Visible P50</span><span /></div>{cases.map(item => <button type="button" className="ledger-row" key={item.id} onClick={() => onOpen(item)}><span><b>{item.id}</b>{item.title}</span><Status status={item.status} /><span>{item.score}</span><span>{item.p50 || "Not shown"}</span><span className="row-arrow">Open</span></button>)}</section>
      <section className="ledger-finding"><button type="button" className="ledger-finding-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><span><strong>Run-level finding</strong><small>paper_create_document · INVALID_ARGUMENT · Finding 3 of 3</small></span><span>{expanded ? "Hide" : "Show"}</span></button>{expanded ? <FindingCard onOpen={() => onOpen(cases[0])} onCopy={onCopy} quiet /> : null}</section>
    </div>
  );
}

const layouts = [FailuresFirst, CaseNavigator, OutcomeMap, RunMemo, EvidenceDesk, Scorecard, TriageBoard, ProgressiveReveal, PinnedFinding, RunLedger];

function EmptyRun({ onSimulate }) {
  return (
    <section className="empty-run">
      <span className="empty-mark">○</span>
      <h2>No run results yet</h2>
      <p>Run the suite to see case outcomes, measurements, and findings here.</p>
      <Button type="button" onClick={onSimulate}>Run suite</Button>
      <small>Simulation only · no eval will start</small>
    </section>
  );
}

function App() {
  const [variant, setVariant] = useState(0);
  const [theme, setTheme] = useState("dark");
  const [empty, setEmpty] = useState(false);
  const [selectedId, setSelectedId] = useState("10");
  const [traceOpen, setTraceOpen] = useState(false);
  const [toast, setToast] = useState("");
  const selected = cases.find(item => item.id === selectedId) || cases[0];
  const Layout = layouts[variant];

  const openTrace = (item = selected) => {
    setSelectedId(item.id);
    setTraceOpen(true);
  };
  const notify = (message) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 2600);
  };
  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(promptText);
      notify("Sample fix prompt copied from this preview");
    } catch {
      notify("Clipboard unavailable — no product action was taken");
    }
  };
  const runAgain = () => notify("Preview only — no eval was launched");
  const move = (delta) => setVariant(current => (current + delta + options.length) % options.length);

  React.useEffect(() => {
    const onKey = (event) => {
      if (event.target instanceof HTMLElement && ["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName)) return;
      if (event.key === "ArrowLeft") move(-1);
      if (event.key === "ArrowRight") move(1);
      if (event.key === "Escape") setTraceOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="exploration-app">
      <header className="exploration-bar">
        <div className="brand-lockup"><span className="brand-mark">M</span><span>MCPJam <b>/</b> Evaluations</span></div>
        <div className="bar-meta"><span className="preview-tag">Design exploration</span><span>Run overview</span></div>
      </header>
      <main className="exploration-main">
        <section className="exploration-heading">
          <div><p className="eyebrow">Ten directions · one run</p><h1>Find the next useful click.</h1><p className="intro-copy">Explore how a run summary can move from outcome to evidence without blurring what the run showed and what the UI suggests.</p></div>
          <div className="direction-count"><strong>{String(variant + 1).padStart(2, "0")}</strong><span>of 10</span></div>
        </section>
        <section className="variant-toolbar" aria-label="Preview controls">
          <div className="variant-select-row"><Button type="button" size="icon" variant="outline" onClick={() => move(-1)} aria-label="Previous design">‹</Button><label className="variant-select-wrap"><span>Design option</span><select value={variant} onChange={event => setVariant(Number(event.target.value))} aria-label="Design option">{options.map((item, index) => <option value={index} key={item.name}>{String(index + 1).padStart(2, "0")} · {item.name}</option>)}</select><span className="select-caret">⌄</span></label><Button type="button" size="icon" variant="outline" onClick={() => move(1)} aria-label="Next design">›</Button></div>
          <p className="variant-summary">{options[variant].summary}</p>
          <div className="state-controls"><div className="state-toggle" aria-label="Run state"><Button type="button" size="sm" variant={!empty ? "secondary" : "ghost"} onClick={() => setEmpty(false)}>Sample run</Button><Button type="button" size="sm" variant={empty ? "secondary" : "ghost"} onClick={() => setEmpty(true)}>Empty state</Button></div><Button type="button" size="sm" variant="outline" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? "Light theme" : "Dark theme"}</Button></div>
        </section>
        <section className="option-caption"><div><span className="caption-number">{String(variant + 1).padStart(2, "0")}</span><h2>{options[variant].name}</h2></div><p>Arrow keys also switch options</p></section>
        <section className={`product-frame ${theme === "dark" ? "dark" : ""}`} aria-label={`${options[variant].name} preview`}>
          <div className="product-breadcrumb"><span>Evaluate</span><span>/</span><span>Dropbox Finch QA</span><span>/</span><strong>Run #1</strong><span className="simulated-flag">Simulated · no evals run</span></div>
          <header className="run-header">
            <div><h2>Run #1 of Dropbox Finch QA · ChatGPT · seeded workflows</h2><p>7 cases · 7 iterations · 1 client-model combo</p></div>
            <div className="run-header-actions"><Button type="button" size="sm" variant="outline" onClick={() => notify("Comparison is simulated in this preview")}>Compare runs</Button><Button type="button" size="sm" onClick={runAgain}>Run again</Button></div>
          </header>
          <div className="run-content">
            {empty ? <EmptyRun onSimulate={runAgain} /> : <Layout onOpen={openTrace} onCopy={copyPrompt} selectedId={selectedId} />}
          </div>
        </section>
        <footer className="exploration-footer"><span>Fixture: the two supplied screenshots · same seven cases across every option</span><span>Actions are simulated; the copy button copies sample text only.</span></footer>
      </main>
      {traceOpen ? <div className="drawer-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setTraceOpen(false); }}><section className="trace-drawer" role="dialog" aria-modal="true" aria-labelledby="trace-title"><header><div><span className="section-overline">Simulated evidence panel</span><h2 id="trace-title">{selected.id} {selected.title}</h2></div><Button type="button" size="icon" variant="ghost" onClick={() => setTraceOpen(false)} aria-label="Close evidence panel">×</Button></header><div className="drawer-result"><Status status={selected.status} /><strong>{selected.score}</strong><span>case result in supplied screenshot</span></div>{selected.status === "failed" ? <><p className="drawer-label">Observed run-level finding</p><pre className="drawer-error">{observedError}</pre><p className="run-level-note">The screenshot does not link this finding to this case, so this panel keeps that relationship unassigned.</p></> : <><p className="drawer-label">Available evidence</p><p>The supplied screenshot confirms this case passed, but does not show its iteration-level trace.</p></>}<p className="simulated-note">This is a local interaction prototype, not a live Inspector trace.</p><div className="drawer-actions"><Button type="button" variant="outline" size="sm" onClick={() => setTraceOpen(false)}>Close</Button><Button type="button" size="sm" onClick={copyPrompt}>Copy sample fix prompt</Button></div></section></div> : null}
      {toast ? <div className="toast" role="status" aria-live="polite">{toast}</div> : null}
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
