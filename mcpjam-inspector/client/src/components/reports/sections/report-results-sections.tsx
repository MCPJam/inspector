/**
 * Sections 1 to 5 of a report version: what happened, by client and goal,
 * the findings, tool errors and session analysis.
 */
import type { EvaluationReport } from "@mcpjam/sdk/contract";
import { TrendMetric } from "@/components/evals/metric-strip";
import { FindingSummary } from "@/components/shared/actionable-insights/finding-summary";
import type { AffectedIterationRow } from "@/components/shared/actionable-insights/affected-iterations-list";
import { SessionFlowView } from "@/components/shared/usage-insights/SessionFlowSankey";
import type { ActionableFinding } from "@/lib/insights-envelope-api";
import {
  FLOW_AXES,
  findingsProse,
  keyFacts,
  keyFindings,
  labelCounts,
  numberedFindings,
  percent,
  refText,
  resultsByClient,
  resultsByGoal,
  resultsProse,
  sessionFlow,
  sessionDidNotRun,
  sessionNames,
  sessionRun,
  toolErrorsByCause,
  toolErrorsProse,
  type NumberedFinding,
} from "@/shared/evaluation-report-sections";
import {
  EvidenceLink,
  Prose,
  ReportTable,
  SubHeading,
  reportSectionAnchor,
  type ReportSectionBodyProps,
} from "./section-parts";
import { SessionVerdicts } from "./SessionVerdicts";
import { useReportLinkResolver } from "../report-links";

export function KeyFindingsSection({
  document: report,
}: ReportSectionBodyProps) {
  return (
    <>
      <div className="mt-4 grid grid-cols-2 overflow-hidden rounded-lg border border-border sm:grid-cols-4">
        {keyFacts(report).map(([label, value], i) => (
          <TrendMetric
            key={label}
            label={label}
            value={value}
            divider={i > 0}
          />
        ))}
      </div>
      <ul className="mt-5 max-w-[68ch] list-disc space-y-2 pl-5 text-sm leading-6">
        {keyFindings(report).map((item) => (
          <li key={refText(item.ref)}>
            {item.text}{" "}
            <a
              href={
                "finding" in item.ref
                  ? `#report-finding-${item.ref.finding}`
                  : `#${reportSectionAnchor(item.ref.section)}`
              }
              className="text-muted-foreground underline-offset-4 hover:underline"
            >
              {refText(item.ref)}
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

export function ResultsSection({
  document: report,
  projectId,
}: ReportSectionBodyProps) {
  const { rows, total } = resultsByClient(report);
  const optional = [
    { head: "Errored", key: "errored" },
    { head: "Didn't run", key: "notRun" },
    { head: "Not graded", key: "notGraded" },
    { head: "Judge error", key: "judgeErrors" },
  ] as const;
  const shown = optional.filter((column) => total[column.key] > 0);
  const cells = (row: typeof total) => [
    row.clientId ? <span className="font-medium">{row.name}</span> : row.name,
    row.model,
    row.counted,
    row.passed,
    row.failed,
    ...shown.map((column) => row[column.key]),
    percent(row.passRate),
  ];
  return (
    <>
      <Prose>{resultsProse(report)}</Prose>
      <div className="mt-4">
        <ReportTable
          label="Results by client"
          columns={[
            { head: "Client" },
            { head: "Model" },
            { head: "Counted", numeric: true },
            { head: "Passed", numeric: true },
            { head: "Failed", numeric: true },
            ...shown.map((column) => ({ head: column.head, numeric: true })),
            { head: "Pass rate", numeric: true },
          ]}
          rows={rows.map((row) => ({ key: row.name, cells: cells(row) }))}
          footer={cells(total)}
        />
      </div>
      <SubHeading>Goals by client</SubHeading>
      <ReportTable
        label="Goals by client"
        columns={[
          { head: "Goal" },
          ...report.clients.map((client) => ({
            head: client.name,
            numeric: true,
          })),
        ]}
        rows={resultsByGoal(report).map((goal) => ({
          key: goal.caseId,
          cells: [
            <>
              <div className="font-medium">{goal.title}</div>
              {goal.persona ? (
                <div className="text-xs text-muted-foreground">
                  {goal.persona}
                </div>
              ) : null}
            </>,
            ...goal.cells.map((cell) => `${cell.passed} of ${cell.counted}`),
          ],
        }))}
      />
      <SessionVerdicts document={report} projectId={projectId} />
      <p className="mt-3">
        <EvidenceLink
          projectId={projectId}
          links={report.report.links}
          kind="swarm_run"
        >
          Open the swarm run
        </EvidenceLink>
      </p>
    </>
  );
}

const SEVERITY = {
  Critical: "critical",
  High: "high",
  Medium: "medium",
  Low: "low",
  Info: "info",
} as const;

/** A report finding in the shape `FindingSummary` draws. */
export function asActionableFinding(
  item: NumberedFinding,
  counted: number,
): ActionableFinding {
  const { finding } = item;
  return {
    id: finding.id,
    signalFingerprint: finding.id,
    title: finding.title,
    category: "unknown",
    attribution: "unknown",
    actionTarget: "investigate",
    actionability: "investigate",
    severity: finding.severity ? SEVERITY[finding.severity] : null,
    confidence: "medium",
    observed:
      finding.observed.trim() ||
      finding.summary.trim() ||
      "This finding has no recorded observation.",
    recommendation: finding.fix.trim() || "This finding has no suggested fix.",
    acceptanceCriteria: finding.verification,
    affected: {
      count: item.sessionIds.length,
      total: counted,
      unit: "sessions",
    },
    stage: finding.stage === "value" ? "userValue" : finding.stage,
    evidence: item.sessionIds.map((sessionId) => ({
      sessionId,
      iterationId: sessionId,
      kind: "transcript",
      excerpt: "",
    })),
  };
}

const RUN_RESULT = {
  pass: ["passed", "Passed"],
  fail: ["failed", "Failed"],
  error: ["failed", "Errored"],
  not_graded: ["unknown", "Not graded"],
  judge_error: ["unknown", "Judge error"],
} as const;

/** The finding's sessions, named as the report names them. */
function sessionRows(
  report: EvaluationReport,
  sessionIds: readonly string[],
): Record<string, AffectedIterationRow> {
  const names = sessionNames(report);
  const goals = new Map(report.cases.map((goal) => [goal.id, goal.title]));
  const rows: Record<string, AffectedIterationRow> = {};
  for (const sessionId of sessionIds) {
    const run = sessionRun(report, sessionId);
    if (!run) continue;
    const [result, resultLabel] = RUN_RESULT[run.status];
    rows[sessionId] = {
      iterationId: sessionId,
      caseTitle: goals.get(run.caseId) ?? run.caseId,
      iterationNumber: null,
      client: names.get(run.id) ?? null,
      model: null,
      result,
      resultLabel: sessionDidNotRun(run) ? "Didn't run" : resultLabel,
      canOpen: true,
    };
  }
  return rows;
}

export function FindingsSection({
  document: report,
  projectId,
}: ReportSectionBodyProps) {
  const findings = numberedFindings(report);
  const resolve = useReportLinkResolver(projectId);
  return (
    <>
      <Prose>{findingsProse(report)}</Prose>
      <div className="mt-6 space-y-8">
        {findings.map((item) => (
          <article
            key={item.finding.id}
            id={`report-finding-${item.number}`}
            className="border-t border-border/60 pt-5"
            data-testid="report-finding"
          >
            <h3 className="flex items-baseline gap-3 text-base font-semibold">
              <span className="text-sm font-normal tabular-nums text-muted-foreground">
                {item.number}
              </span>
              {item.finding.title}
            </h3>
            <Prose className="mb-4">
              {item.finding.summary} {item.finding.impact}
            </Prose>
            <FindingSummary
              finding={asActionableFinding(item, report.runs.length)}
              provenance={null}
              view="deterministic"
              showCopy={false}
              iterationRows={sessionRows(report, item.sessionIds)}
              onOpenEvidence={(locator) =>
                resolve({ kind: "session", id: locator.id })?.open()
              }
            />
          </article>
        ))}
      </div>
    </>
  );
}

export function ToolErrorsSection({
  document: report,
  projectId,
}: ReportSectionBodyProps) {
  const rows = toolErrorsByCause(report);
  const cases = new Map(report.runs.map((run) => [run.id, run]));
  const examples = (report.toolErrors?.groups ?? []).flatMap((group) => {
    const run = group.example.runId && cases.get(group.example.runId);
    return run ? [{ group, run }] : [];
  });
  return (
    <>
      <Prose>{toolErrorsProse(report)}</Prose>
      {rows.length > 0 ? (
        <div className="mt-4">
          <ReportTable
            label="Tool errors by cause"
            columns={[
              { head: "Cause" },
              { head: "Errors", numeric: true },
              { head: "Tools" },
            ]}
            rows={rows.map((row) => ({
              key: row.cause,
              cells: [
                <span className="font-medium">{row.label}</span>,
                row.calls,
                <span className="font-mono text-xs text-muted-foreground">
                  {row.tools.join(", ")}
                </span>,
              ],
            }))}
          />
        </div>
      ) : null}
      {examples.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-medium">
            Example errors
          </summary>
          <ul className="mt-2 space-y-2">
            {examples.map(({ group, run }, i) => (
              <li key={i}>
                <span className="font-mono">{group.tool}</span> ·{" "}
                {group.example.error}{" "}
                <EvidenceLink
                  projectId={projectId}
                  links={run.links}
                  kind="session"
                >
                  View session trace
                </EvidenceLink>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

const AXIS_TITLES = {
  behavior: "Behavior",
  outcome: "Outcome",
  sentiment: "Sentiment",
} as const;

export function SessionAnalysisSection({
  document: report,
}: ReportSectionBodyProps) {
  const flow = sessionFlow(report);
  if (flow.nodes.length === 0) {
    return <Prose>No session was counted, so there is no flow to show.</Prose>;
  }
  return (
    <>
      <Prose>
        Sessions with no matching label appear under Other / unclassified.
      </Prose>
      <div className="mt-4 overflow-hidden rounded-lg border border-border px-3 py-2">
        <SessionFlowView sankey={flow} scrollLayout="content" />
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        {FLOW_AXES.map((axis) => (
          <ReportTable
            key={axis}
            label={`Sessions by ${axis}`}
            columns={[
              { head: AXIS_TITLES[axis] },
              { head: "Sessions", numeric: true },
            ]}
            rows={labelCounts(report, axis).map((row) => ({
              key: row.label,
              cells: [row.label, row.count],
            }))}
          />
        ))}
      </div>
    </>
  );
}
