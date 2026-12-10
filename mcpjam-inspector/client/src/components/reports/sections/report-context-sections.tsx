/**
 * Sections 6 to 11 of a report version: what was tested and how, the
 * conformance run, the server revision, test data and the methodology.
 */
import type {
  EvaluationReport,
  EvaluationReportConformance,
} from "@mcpjam/sdk/contract";
import {
  OverallScoreCard,
  SUITE_COPY,
} from "@/components/conformance/conformance-ui";
import { CheckRow } from "@/components/conformance/ConformanceCheckRows";
import { SuiteList } from "@/components/conformance/conformance-source-version";
import {
  SavedSuiteRowView,
  type SavedSuiteReport,
} from "@/components/conformance/SavedSuiteRow";
import { PersonaPixelAvatar } from "@/components/swarms/persona-pixel-avatar";
import {
  EXCLUSION_LABELS,
  SURFACE_LABELS,
  conformanceProse,
  conformanceSuites,
  coverageProse,
  featureTestedBy,
  methodologyGroups,
  notesProse,
  personaGoals,
  personasProse,
  recordsBySession,
  recordsByTool,
  reportDate,
  revisionFacts,
  revisionProse,
  sessionNames,
  sourceReadLabel,
  suiteSummary,
  testDataProse,
  type SuiteSummary,
} from "@/shared/evaluation-report-sections";
import {
  EvidenceLink,
  FactList,
  Prose,
  ReportTable,
  SubHeading,
  type ReportSectionBodyProps,
} from "./section-parts";

export function CoverageSection({ document: report }: ReportSectionBodyProps) {
  const { coverage } = report;
  if (coverage === null) {
    return <Prose>This version has no coverage map.</Prose>;
  }
  const { features, sources } = coverage;
  return (
    <>
      <Prose>{coverageProse(coverage)}</Prose>
      {features.length > 0 ? (
        <div className="mt-4">
          <ReportTable
            label="Features"
            columns={[
              { head: "Feature" },
              { head: "Where" },
              { head: "Tested by the swarm" },
            ]}
            rows={features.map((feature) => ({
              key: feature.id,
              cells: [
                <>
                  <div className="font-medium">{feature.name}</div>
                  {feature.description ? (
                    <div className="text-xs text-muted-foreground">
                      {feature.description}
                    </div>
                  ) : null}
                </>,
                SURFACE_LABELS[feature.surface],
                featureTestedBy(report, feature),
              ],
            }))}
          />
        </div>
      ) : null}
      {sources.length > 0 ? (
        <>
          <SubHeading>Pages read</SubHeading>
          <ReportTable
            label="Pages read"
            columns={[{ head: "Page" }, { head: "Read" }]}
            rows={sources.map((source) => ({
              key: source.id,
              cells: [
                <a
                  href={source.url}
                  target="_blank"
                  rel="noreferrer"
                  className="break-all underline-offset-4 hover:underline"
                >
                  {source.title ?? source.url}
                </a>,
                <span className="text-muted-foreground">
                  {sourceReadLabel(source)}
                </span>,
              ],
            }))}
          />
        </>
      ) : null}
    </>
  );
}

export function PersonasSection({ document: report }: ReportSectionBodyProps) {
  const { groups, loose } = personaGoals(report);
  return (
    <>
      <Prose>{personasProse(report)}</Prose>
      <ul className="mt-4 grid gap-x-8 gap-y-5 md:grid-cols-2">
        {groups.map(({ persona, goals }) => (
          <li key={persona.id} className="flex gap-3">
            <PersonaPixelAvatar seed={persona.id} size="md" />
            <div className="min-w-0">
              <p className="font-medium">{persona.name}</p>
              <p className="text-sm text-muted-foreground">{persona.role}</p>
              <GoalList goals={goals} />
            </div>
          </li>
        ))}
        {loose.length > 0 ? (
          <li>
            <p className="font-medium">Goals without a persona</p>
            <GoalList goals={loose} />
          </li>
        ) : null}
      </ul>
    </>
  );
}

function GoalList({ goals }: { goals: EvaluationReport["cases"] }) {
  return (
    <ul className="mt-1 list-disc pl-4 text-sm">
      {goals.map((goal) => (
        <li key={goal.id}>{goal.title}</li>
      ))}
    </ul>
  );
}

const CHECK_ROW_STATUS = {
  pass: { status: "passed" },
  fail: { status: "failed" },
  not_applicable: { status: "skipped" },
  unassessed: { status: "skipped", skipReason: "could-not-run" },
} as const;

/** A frozen suite in the shape the conformance panel's saved row reads. */
function savedSuite(summary: SuiteSummary): SavedSuiteReport {
  const kind = summary.name.toLowerCase();
  return {
    suiteKind: kind in SUITE_COPY ? kind : summary.name,
    status: "completed",
    outcome:
      summary.failed > 0
        ? "failed"
        : summary.unassessed > 0
          ? "incomplete"
          : "passed",
    incompleteReason: null,
    score:
      summary.applicable > 0
        ? Math.round((100 * summary.passed) / summary.applicable)
        : null,
    applicable: summary.applicable,
    passed: summary.passed,
    failed: summary.failed,
    couldNotRun: summary.unassessed,
  };
}

function SuiteChecks({ suite }: { suite: EvaluationReportConformance }) {
  return (
    <div className="border-t border-border/60">
      {suite.checks.map((check) => (
        <CheckRow
          key={check.id}
          check={{
            id: check.id,
            title: check.title,
            ...CHECK_ROW_STATUS[check.status],
            description: check.description,
            ...(check.status === "fail" && check.result.trim()
              ? { error: { message: check.result } }
              : {}),
          }}
        />
      ))}
    </div>
  );
}

export function ConformanceSection({
  document: report,
  projectId,
}: ReportSectionBodyProps) {
  const summaries = conformanceSuites(report);
  const first = report.conformance[0];
  const sum = (key: "passed" | "failed" | "applicable" | "unassessed") =>
    summaries.reduce((n, suite) => n + suite[key], 0);
  const applicable = sum("applicable");
  return (
    <>
      <Prose>{conformanceProse(report)}</Prose>
      {first ? (
        <div className="mt-4 space-y-3">
          <OverallScoreCard
            score={{
              score:
                applicable > 0
                  ? Math.round((100 * sum("passed")) / applicable)
                  : null,
              outcome:
                sum("failed") > 0
                  ? "failed"
                  : sum("unassessed") > 0
                    ? "incomplete"
                    : "passed",
              applicable,
              passed: sum("passed"),
              failed: sum("failed"),
              couldNotRun: sum("unassessed"),
            }}
            serverName={report.report.serverName}
            version={first.protocolVersion}
            action={
              <EvidenceLink
                projectId={projectId}
                links={first.links}
                kind="conformance_run"
              >
                Open the conformance run
              </EvidenceLink>
            }
          />
          <SuiteList version={first.protocolVersion}>
            {report.conformance.map((suite) => (
              <SavedSuiteRowView
                key={suite.id}
                report={savedSuite(suiteSummary(suite))}
                runSettled
              >
                {() => <SuiteChecks suite={suite} />}
              </SavedSuiteRowView>
            ))}
          </SuiteList>
        </div>
      ) : null}
    </>
  );
}

export function RevisionSection({
  document: report,
  projectId,
}: ReportSectionBodyProps) {
  const { revisions } = report;
  return (
    <>
      {revisions ? (
        <>
          <Prose>{revisionProse(revisions)}</Prose>
          <div className="mt-4">
            <FactList rows={revisionFacts(report, revisions)} />
          </div>
        </>
      ) : (
        <Prose>This version doesn't record which server revision ran.</Prose>
      )}
      <p className="mt-3">
        <EvidenceLink
          projectId={projectId}
          links={report.report.links}
          kind="server"
        >
          Open the server
        </EvidenceLink>
      </p>
    </>
  );
}

/** Sessions listed with their records before the rest are left to the run. */
const RECORD_ROWS = 10;

export function TestDataSection({
  document: report,
  projectId,
}: ReportSectionBodyProps) {
  const byTool = recordsByTool(report);
  const bySession = recordsBySession(report);
  const names = sessionNames(report);
  return (
    <>
      <Prose>{testDataProse(report)}</Prose>
      {byTool.length > 0 ? (
        <div className="mt-4 grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
          <ReportTable
            label="Records by tool"
            columns={[{ head: "Tool" }, { head: "Created", numeric: true }]}
            rows={byTool.map((row) => ({
              key: row.tool,
              cells: [
                <span className="font-mono text-xs">{row.tool}</span>,
                row.count,
              ],
            }))}
          />
          <ReportTable
            label="Records by session"
            columns={[{ head: "Session" }, { head: "Records it created" }]}
            rows={bySession.slice(0, RECORD_ROWS).map((row) => ({
              key: row.runId,
              cells: [
                row.name,
                <span className="text-muted-foreground">{row.records}</span>,
              ],
            }))}
          />
        </div>
      ) : null}
      {bySession.length > RECORD_ROWS ? (
        <p className="mt-2 text-sm text-muted-foreground">
          {RECORD_ROWS} of {bySession.length} sessions shown. The swarm run
          lists the rest.
        </p>
      ) : null}
      <SubHeading>Exclusions</SubHeading>
      {report.exclusions.length === 0 ? (
        <Prose className="mt-0">No session was excluded.</Prose>
      ) : (
        <ReportTable
          label="Exclusions"
          columns={[
            { head: "Session" },
            { head: "Reason" },
            { head: "What happened" },
          ]}
          rows={report.exclusions.map((row) => ({
            key: row.runId,
            cells: [
              <span className="font-medium">{names.get(row.runId)}</span>,
              EXCLUSION_LABELS[row.category],
              <>
                <div>{row.reason}</div>
                <div className="text-xs text-muted-foreground">
                  {row.evidence}
                </div>
                <EvidenceLink
                  projectId={projectId}
                  links={row.links}
                  kind="session"
                >
                  Open the session
                </EvidenceLink>
              </>,
            ],
          }))}
        />
      )}
    </>
  );
}

const CHECKPOINT_LABELS = {
  inventory_review: "Checkpoint 1, inventory",
  goals_review: "Checkpoint 2, personas and goals",
  report_review: "Checkpoint 3, draft",
} as const;

/**
 * The methodology, with the review record under it. Only the tab shows the
 * reviews; the PDF names no approvers.
 */
export function MethodologySection({
  document: report,
}: ReportSectionBodyProps) {
  const notes = notesProse(report);
  return (
    <>
      {notes.map((note) => (
        <Prose key={note}>{note}</Prose>
      ))}
      {methodologyGroups(report).map((group) => (
        <div key={group.title}>
          <SubHeading>{group.title}</SubHeading>
          <FactList rows={group.rows} />
        </div>
      ))}
      {report.review && report.review.checkpoints.length > 0 ? (
        <>
          <SubHeading>Reviews</SubHeading>
          {report.review.verdictSample.some((row) => row.agrees !== null) && (
            <Prose>
              The reviewer agreed with{" "}
              {
                report.review.verdictSample.filter((row) => row.agrees === true)
                  .length
              }{" "}
              of {report.review.verdictSample.length} sampled verdicts.
            </Prose>
          )}
          <FactList
            rows={report.review.checkpoints.map((row) => [
              CHECKPOINT_LABELS[row.checkpoint],
              `${row.approvedBy.name ?? "A project member"}, ${reportDate(row.approvedAt)}`,
            ])}
          />
        </>
      ) : null}
    </>
  );
}
