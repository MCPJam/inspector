/**
 * The evaluation report's eleven sections, worked out from one frozen
 * version. The reader (`client/src/components/reports/sections`) and the
 * print document on the server both draw from these, so a section says the
 * same numbers and the same sentences on screen and in the PDF.
 *
 * Pure and browser-safe. Nothing here builds a URL or names an internal ID:
 * product links stay on the items, for the reader to turn into links.
 */
import {
  EVALUATION_REPORT_SEVERITIES,
  EVALUATION_REPORT_UNCLASSIFIED_LABEL,
  USER_VALUE_STAGE_LABELS,
  type EvaluationReport,
  type EvaluationReportFeature,
  type EvaluationReportFinding,
  type EvaluationReportRun,
  type EvaluationReportSource,
  type EvaluationReportStage,
  type EvaluationReportWaitingFor,
} from "@mcpjam/sdk/contract";

import type { ReportSectionNumber } from "./evaluation-report-outline";
export {
  REPORT_SECTIONS,
  type ReportSectionNumber,
} from "./evaluation-report-outline";

/** A written cross-reference: to a section, or to one numbered finding. */
export type ReportRef =
  | { section: ReportSectionNumber }
  | { finding: string; section: 3 };

export function refText(ref: ReportRef): string {
  return "finding" in ref
    ? `See finding ${ref.finding}.`
    : `See section ${ref.section}.`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

const DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** A date as the report prints it, in UTC so the PDF and the tab agree. */
export function reportDate(ms: number): string {
  return DATE.format(ms);
}

export function stageLabel(stage: EvaluationReportStage): string {
  return USER_VALUE_STAGE_LABELS[stage === "value" ? "userValue" : stage];
}

// ── 2. Results by client ────────────────────────────────────────────────────

export type ResultRow = {
  /** Null on the "All clients" row. */
  clientId: string | null;
  name: string;
  model: string;
  counted: number;
  passed: number;
  failed: number;
  errored: number;
  notRun: number;
  notGraded: number;
  judgeErrors: number;
  /**
   * Passed out of the sessions that passed, failed or errored. "Not graded"
   * and judge errors are neither, so they stay out of the rate.
   */
  passRate: number | null;
};

export function sessionDidNotRun(run: EvaluationReportRun): boolean {
  return run.status === "not_graded" && run.judge.reason === "notRun";
}

function tally(
  runs: readonly EvaluationReportRun[],
): Omit<ResultRow, "clientId" | "name" | "model"> {
  const count = (status: EvaluationReportRun["status"]) =>
    runs.filter((run) => run.status === status).length;
  const passed = count("pass");
  const notRun = runs.filter(sessionDidNotRun).length;
  const decided = passed + count("fail") + count("error");
  return {
    counted: runs.length - notRun,
    passed,
    failed: count("fail"),
    errored: count("error"),
    notRun,
    notGraded: count("not_graded") - notRun,
    judgeErrors: count("judge_error"),
    passRate: decided === 0 ? null : passed / decided,
  };
}

export function resultsByClient(report: EvaluationReport): {
  rows: ResultRow[];
  total: ResultRow;
} {
  return {
    rows: report.clients.map((client) => ({
      clientId: client.id,
      name: client.name,
      model: client.modelLabel,
      ...tally(report.runs.filter((run) => run.clientId === client.id)),
    })),
    total: {
      clientId: null,
      name: "All clients",
      model: "",
      ...tally(report.runs),
    },
  };
}

export function percent(rate: number | null): string {
  return rate === null ? "Not graded" : `${Math.round(rate * 100)}%`;
}

export type GoalRow = {
  caseId: string;
  title: string;
  persona: string | null;
  cells: { clientId: string; passed: number; counted: number }[];
};

export function resultsByGoal(report: EvaluationReport): GoalRow[] {
  return report.cases.map((goal) => {
    const runs = report.runs.filter((run) => run.caseId === goal.id);
    return {
      caseId: goal.id,
      title: goal.title,
      persona:
        report.personas.find((persona) => persona.id === goal.personaId)
          ?.name ?? null,
      cells: report.clients.map((client) => {
        const mine = runs.filter((run) => run.clientId === client.id);
        return {
          clientId: client.id,
          passed: mine.filter((run) => run.status === "pass").length,
          counted: mine.filter((run) => !sessionDidNotRun(run)).length,
        };
      }),
    };
  });
}

export function resultsProse(report: EvaluationReport): string {
  const { total } = resultsByClient(report);
  const left = report.exclusions.length;
  const ran = total.counted + left;
  const judge = report.methodology.judgeModel;
  return [
    `${plural(ran, "session")} ran: ${plural(report.cases.length, "goal")} on ${plural(report.clients.length, "client")}.`,
    total.notRun
      ? `The pass rate excludes ${plural(total.notRun, "session")} that didn't run.`
      : "",
    left > 0
      ? `${total.counted} are counted; section 10 lists the ${plural(left, "session")} left out.`
      : total.notRun
        ? ""
        : "All of them are counted.",
    judge
      ? total.notRun
        ? `Goal judge: ${judge}.`
        : `${judge} graded each session's goal.`
      : "No judge graded the goals.",
    total.judgeErrors > 0
      ? `${plural(total.judgeErrors, "session")} got a judge error and ${total.judgeErrors === 1 ? "isn't" : "aren't"} graded.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

// ── 3. Findings ─────────────────────────────────────────────────────────────

export type NumberedFinding = {
  /** "3.1", "3.2", in severity order. */
  number: string;
  finding: EvaluationReportFinding;
  /** The product IDs of the sessions that show it. */
  sessionIds: string[];
};

export function numberedFindings(report: EvaluationReport): NumberedFinding[] {
  const rank = (finding: EvaluationReportFinding) =>
    finding.severity === null
      ? EVALUATION_REPORT_SEVERITIES.length
      : EVALUATION_REPORT_SEVERITIES.indexOf(finding.severity);
  return [...report.findings]
    .sort((a, b) => rank(a) - rank(b))
    .map((finding, index) => ({
      number: `3.${index + 1}`,
      finding,
      sessionIds: finding.links
        .filter((link) => link.kind === "session")
        .map((link) => link.id),
    }));
}

export function findingsProse(report: EvaluationReport): string {
  const skipped = report.notes.find((note) => note.code === "insights_skipped");
  if (report.findings.length === 0) {
    return skipped
      ? `Findings weren't generated for this report: ${skipped.message?.trim() || skipped.reason}.`
      : "Session analysis found nothing to report.";
  }
  return `${plural(report.findings.length, "finding")}, ordered by severity. Each names the User Value Chain stage where sessions went wrong.`;
}

// ── 4. Tool errors by cause ─────────────────────────────────────────────────

export const TOOL_ERROR_CAUSE_LABELS: Record<
  NonNullable<EvaluationReport["toolErrors"]>["groups"][number]["cause"],
  string
> = {
  agent_arguments: "Arguments the client sent",
  rate_limit: "Rate limit",
  validation: "Validation",
  auth: "Authorization",
  state: "Data the server didn't have",
  runtime: "Server error",
  unknown: EVALUATION_REPORT_UNCLASSIFIED_LABEL,
};

export type CauseRow = {
  cause: keyof typeof TOOL_ERROR_CAUSE_LABELS;
  label: string;
  calls: number;
  tools: string[];
};

export function toolErrorsByCause(report: EvaluationReport): CauseRow[] {
  const rows = new Map<CauseRow["cause"], CauseRow>();
  for (const group of report.toolErrors?.groups ?? []) {
    const row = rows.get(group.cause) ?? {
      cause: group.cause,
      label: TOOL_ERROR_CAUSE_LABELS[group.cause],
      calls: 0,
      tools: [],
    };
    row.calls += group.calls;
    if (!row.tools.includes(group.tool)) row.tools.push(group.tool);
    rows.set(group.cause, row);
  }
  return [...rows.values()].sort((a, b) => b.calls - a.calls);
}

export function toolCallCount(report: EvaluationReport): number {
  return report.runs.reduce(
    (sum, run) => sum + run.tools.reduce((n, tool) => n + tool.calls, 0),
    0,
  );
}

export function toolErrorsProse(report: EvaluationReport): string {
  const errors = report.toolErrors;
  if (!errors) return "Tool errors weren't read for this report.";
  const failed = errors.coverage.failedCalls;
  if (failed === 0) return "No tool call returned an error.";
  const top = toolErrorsByCause(report)[0];
  return [
    `${failed} of ${plural(toolCallCount(report), "tool call")} returned an error.`,
    top
      ? `The largest group, ${top.calls}, is ${top.label.toLowerCase()}.`
      : "",
    errors.countsExact
      ? ""
      : `${plural(errors.groupsOmitted, "smaller group")} ${errors.groupsOmitted === 1 ? "isn't" : "aren't"} listed, so counts may be low.`,
  ]
    .filter(Boolean)
    .join(" ");
}

// ── 5. Session analysis ─────────────────────────────────────────────────────

export const FLOW_AXES = ["behavior", "outcome", "sentiment"] as const;
export type FlowAxis = (typeof FLOW_AXES)[number];
export type FlowStage = "goal" | FlowAxis;

export function labelCounts(
  report: EvaluationReport,
  axis: FlowAxis,
): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const run of report.runs) {
    if (sessionDidNotRun(run)) continue;
    const label = run.analysis[axis] ?? EVALUATION_REPORT_UNCLASSIFIED_LABEL;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const last = (label: string) =>
    label === EVALUATION_REPORT_UNCLASSIFIED_LABEL ? 1 : 0;
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => last(a.label) - last(b.label) || b.count - a.count);
}

/**
 * Counted sessions as a flow from goal through behavior and outcome to
 * sentiment, in the sankey shape the session flow diagram draws. Built from
 * the labels the version froze, so it never reads live clusters.
 */
export type ReportFlow = {
  stages: { id: FlowStage; label: string }[];
  nodes: {
    id: string;
    stage: FlowStage;
    key: string;
    label: string;
    count: number;
    clickable: false;
  }[];
  links: { source: string; target: string; count: number }[];
  foldedGoalCount: 0;
};

export function sessionFlow(
  report: EvaluationReport,
  scope: "counted" | "recorded" = "counted",
): ReportFlow {
  const stages: FlowStage[] = ["goal", ...FLOW_AXES];
  const nodes = new Map<string, ReportFlow["nodes"][number]>();
  const links = new Map<string, ReportFlow["links"][number]>();
  const titles = new Map(report.cases.map((goal) => [goal.id, goal.title]));
  for (const run of report.runs) {
    if (scope === "counted" && sessionDidNotRun(run)) continue;
    const path = stages.map((stage) => {
      const label =
        stage === "goal"
          ? (titles.get(run.caseId) ?? "Unknown goal")
          : (run.analysis[stage] ?? EVALUATION_REPORT_UNCLASSIFIED_LABEL);
      const id = `${stage}:${label}`;
      const node = nodes.get(id) ?? {
        id,
        stage,
        key: label,
        label,
        count: 0,
        clickable: false as const,
      };
      node.count += 1;
      nodes.set(id, node);
      return id;
    });
    path.slice(1).forEach((target, i) => {
      const key = `${path[i]}->${target}`;
      const link = links.get(key) ?? { source: path[i]!, target, count: 0 };
      link.count += 1;
      links.set(key, link);
    });
  }
  return {
    stages: stages.map((id) => ({
      id,
      label: id[0]!.toUpperCase() + id.slice(1),
    })),
    nodes: [...nodes.values()],
    links: [...links.values()],
    foldedGoalCount: 0,
  };
}

// ── 6. Coverage ─────────────────────────────────────────────────────────────

type Coverage = NonNullable<EvaluationReport["coverage"]>;

// Existing snapshots can include the inventory editor's next step after the search result.
const INVENTORY_REVIEW_PROMPTS = [
  "Write the inventory by hand, with a source link for each feature.",
  "Add any missing features by hand, with a source link for each.",
];

export function coverageProse(coverage: Coverage): string {
  const read = coverage.sources.filter((s) => s.status === "read").length;
  const mcp = coverage.features.filter((f) => f.surface === "mcp");
  const tested = mcp.filter((f) => f.tested).length;
  const note = coverage.note?.trim() ?? "";
  const prompt = INVENTORY_REVIEW_PROMPTS.find(
    (value) => note === value || note.endsWith(` ${value}`),
  );
  return [
    coverage.outcome === "by_hand"
      ? "A reviewer wrote the inventory by hand."
      : `The coverage search read ${read} of ${plural(coverage.sources.length, "page")}.`,
    prompt ? note.slice(0, -prompt.length).trimEnd() : note,
    `The inventory lists ${plural(coverage.features.length, "feature")}, ${mcp.length} on the MCP server; the swarm tested ${tested} of those.`,
  ]
    .filter(Boolean)
    .join(" ");
}

export const SURFACE_LABELS: Record<
  EvaluationReportFeature["surface"],
  string
> = { ui: "UI", api: "API", mcp: "MCP server" };

/** Which goals tested a feature, or why none did. */
export function featureTestedBy(
  report: EvaluationReport,
  feature: EvaluationReportFeature,
): string {
  if (feature.surface !== "mcp") return "Not on the MCP server";
  if (!feature.tested) return "Not tested";
  const titles = new Map(report.cases.map((goal) => [goal.id, goal.title]));
  return feature.caseIds
    .map((id) => titles.get(id) ?? "Unknown goal")
    .join(", ");
}

/** When a page was read, or why it wasn't. */
export function sourceReadLabel(source: EvaluationReportSource): string {
  if (source.status === "read" && source.readAt !== null) {
    return `Read ${reportDate(source.readAt)}`;
  }
  return source.status === "unreadable" ? "Couldn't read" : "Not read";
}

// ── 7. Personas and goals ───────────────────────────────────────────────────

export function personasProse(report: EvaluationReport): string {
  const { loose } = personaGoals(report);
  return [
    `${plural(report.personas.length, "persona")} with ${plural(report.cases.length, "goal")}.`,
    loose.length > 0
      ? `${plural(loose.length, "goal")} ${loose.length === 1 ? "has" : "have"} no persona.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function personaGoals(report: EvaluationReport) {
  const groups = report.personas.map((persona) => ({
    persona,
    goals: report.cases.filter((goal) => goal.personaId === persona.id),
  }));
  const loose = report.cases.filter((goal) => goal.personaId === null);
  return { groups, loose };
}

// ── 8. Protocol conformance ─────────────────────────────────────────────────

export type SuiteSummary = {
  id: string;
  name: string;
  protocolVersion: string;
  passed: number;
  failed: number;
  /** Checks that passed or failed. */
  applicable: number;
  notApplicable: number;
  unassessed: number;
};

export function suiteSummary(
  suite: EvaluationReport["conformance"][number],
): SuiteSummary {
  const count = (status: (typeof suite.checks)[number]["status"]) =>
    suite.checks.filter((check) => check.status === status).length;
  return {
    id: suite.id,
    name: suite.name,
    protocolVersion: suite.protocolVersion,
    passed: count("pass"),
    failed: count("fail"),
    applicable: count("pass") + count("fail"),
    notApplicable: count("not_applicable"),
    unassessed: count("unassessed"),
  };
}

export function conformanceSuites(report: EvaluationReport): SuiteSummary[] {
  return report.conformance.map(suiteSummary);
}

export function conformanceProse(report: EvaluationReport): string {
  const suites = conformanceSuites(report);
  if (suites.length === 0) return "No conformance run is part of this report.";
  const sum = (key: "passed" | "applicable" | "notApplicable") =>
    suites.reduce((n, suite) => n + suite[key], 0);
  const versions = [...new Set(suites.map((suite) => suite.protocolVersion))];
  return [
    `The conformance run checked protocol revision ${versions.join(" and ")}.`,
    `${sum("passed")} of ${plural(sum("applicable"), "applicable check")} passed.`,
    sum("notApplicable") > 0
      ? `${plural(sum("notApplicable"), "check")} didn't apply to this server.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

// ── 9. Server revision ──────────────────────────────────────────────────────

type Revisions = NonNullable<EvaluationReport["revisions"]>;

export function revisionFacts(
  report: EvaluationReport,
  revisions: Revisions,
): [string, string][] {
  const describe = (ref: Revisions["launch"]) =>
    ref
      ? `Revision ${ref.revisionNumber}, ${reportDate(ref.capturedAt)}`
      : "Not captured";
  const missing = revisions.clients
    .filter((row) => row.seen.length === 0)
    .map(
      (row) =>
        report.clients.find((client) => client.id === row.clientId)?.name ??
        "Unknown client",
    );
  const rows: [string, string][] = [
    ["At launch", describe(revisions.launch)],
    ["At the end", describe(revisions.end)],
  ];
  if (missing.length > 0) {
    rows.push(["Not captured at the end", missing.join(", ")]);
  }
  return rows;
}

export function revisionProse(revisions: Revisions): string {
  if (revisions.changed)
    return "The server changed during the run. Sessions may have used different revisions.";
  if (!revisions.launch || !revisions.end)
    return "Too few revisions were captured to compare the start and end of the run.";
  return "The recorded revisions match the revision at launch.";
}

// ── 10. Test data and exclusions ────────────────────────────────────────────

/**
 * Each session's name in the report: the client and its place among that
 * client's counted sessions. An excluded session's client isn't kept, so it
 * is named by its place among the exclusions.
 */
export function sessionNames(report: EvaluationReport): Map<string, string> {
  const names = new Map<string, string>();
  for (const client of report.clients) {
    report.runs
      .filter((run) => run.clientId === client.id)
      .forEach((run, i) =>
        names.set(run.id, `${client.name} session ${i + 1}`),
      );
  }
  report.exclusions.forEach((row, i) =>
    names.set(row.runId, `Excluded session ${i + 1}`),
  );
  return names;
}

/** The counted run a session link names, as a finding links its sessions. */
export function sessionRun(
  report: EvaluationReport,
  sessionId: string,
): EvaluationReportRun | undefined {
  return report.runs.find((run) =>
    run.links.some((link) => link.kind === "session" && link.id === sessionId),
  );
}

export function recordsByTool(
  report: EvaluationReport,
): { tool: string; count: number }[] {
  const records = new Map<string, Set<string>>();
  for (const session of report.seeding.sessions) {
    for (const record of session.records) {
      const ids = records.get(record.tool) ?? new Set<string>();
      ids.add(record.id);
      records.set(record.tool, ids);
    }
  }
  return [...records]
    .map(([tool, ids]) => ({ tool, count: ids.size }))
    .sort((a, b) => b.count - a.count);
}

export function testDataProse(report: EvaluationReport): string {
  // Multiple sessions on a client can share the same setup records.
  const records = recordsByTool(report).reduce((n, row) => n + row.count, 0);
  const prefixes = [
    ...new Set(
      report.seeding.sessions.flatMap((session) =>
        session.prefix ? [session.prefix] : [],
      ),
    ),
  ];
  return [
    report.seeding.testAccount === "yes"
      ? "The sessions ran against a test account."
      : "The reviewer said the connected account isn't a test account.",
    records === 0
      ? "No session created a record."
      : `The run created ${plural(records, "record")}.`,
    records > 0 && prefixes.length === 1
      ? `Record prefix: ${prefixes[0]}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** The records each session created, by the session's report name. */
export function recordsBySession(
  report: EvaluationReport,
): { runId: string; name: string; records: string }[] {
  const names = sessionNames(report);
  return report.seeding.sessions
    .filter((session) => session.records.length > 0)
    .map((session) => ({
      runId: session.runId,
      name: names.get(session.runId) ?? "Session",
      records: session.records
        .map((record) => record.label ?? record.id)
        .join(", "),
    }));
}

export const EXCLUSION_LABELS: Record<
  EvaluationReport["exclusions"][number]["category"],
  string
> = {
  execution_infrastructure: "The run broke",
  test_setup: "Test setup",
  unattributed: "Cause unknown",
};

// ── 11. Methodology ─────────────────────────────────────────────────────────

const WRITE_PREPARATION_LABELS: Record<
  NonNullable<EvaluationReport["rerun"]>["writePreparation"],
  string
> = {
  reset: "Reset before each run",
  isolate: "Each session writes its own records",
  read_only: "No session writes",
};

const WAITING_FOR_LABELS: Record<EvaluationReportWaitingFor, string> = {
  runs: "the runs",
  judge: "the judge's grades",
  findings: "the findings",
  analysis: "session analysis",
};

/** The template's label and value groups, each under its own heading. */
export function methodologyGroups(
  report: EvaluationReport,
): { title: string; rows: [string, string][] }[] {
  const { methodology: m, report: header, rerun } = report;
  const pairs = (rows: { label: string; value: string }[]) =>
    rows.map((row): [string, string] => [row.label, row.value]);
  const filled = (rows: [string, string][]) =>
    rows.filter(([, value]) => value.trim() !== "");
  const groups = [
    {
      title: "How the server was measured",
      rows: filled([
        ["Measured", header.measured],
        [
          "With",
          header.instruments
            .map((tool) =>
              tool.version ? `${tool.name} ${tool.version}` : tool.name,
            )
            .join(", "),
        ],
        ["Workflows", header.workflowTypes.join(", ")],
        ["Client mode", m.clientMode],
        ["Judge", m.judgeModel ?? "No judge graded the goals"],
      ]),
    },
    { title: "Server authentication", rows: pairs(m.serverAuthentication) },
    { title: "Environment", rows: pairs(m.environment) },
    { title: "Workflow", rows: pairs(m.workflow) },
    { title: "Execution", rows: pairs(m.execution) },
    { title: "Swarm settings", rows: pairs(m.swarmSettings) },
    { title: "Evaluation settings", rows: pairs(m.evaluationSettings) },
    {
      title: "Running it again",
      rows: rerun
        ? filled([
            ["Setup prompt", rerun.setupPrompt],
            ["Environment", rerun.environment],
            ["Test data", WRITE_PREPARATION_LABELS[rerun.writePreparation]],
          ])
        : [],
    },
    { title: "Limitations", rows: pairs(m.limitations) },
  ];
  return groups.filter((group) => group.rows.length > 0);
}

/** What the report is missing, in sentences; findings say their own note. */
export function notesProse(report: EvaluationReport): string[] {
  return report.notes.flatMap((note) =>
    note.code === "drafted_at_cutoff"
      ? [
          `This report was drafted 24 hours after the runs started, before ${listText(
            note.waitingFor.map((item) => WAITING_FOR_LABELS[item]),
          )} finished.`,
        ]
      : [],
  );
}

function listText(items: string[]): string {
  return items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

// ── 1. Key findings ─────────────────────────────────────────────────────────

/** Headline numbers for the tiles at the top and the PDF cover. */
export function keyFacts(report: EvaluationReport): [string, string][] {
  const { total } = resultsByClient(report);
  const suites = conformanceSuites(report);
  const passed = suites.reduce((n, suite) => n + suite.passed, 0);
  const applicable = suites.reduce((n, suite) => n + suite.applicable, 0);
  return [
    ["Goals passed", `${total.passed} of ${total.counted}`],
    ["Findings", String(report.findings.length)],
    [
      "Conformance",
      suites.length === 0 ? "Not run" : `${passed} of ${applicable} checks`,
    ],
    [
      "Tool errors",
      report.toolErrors
        ? `${report.toolErrors.coverage.failedCalls} of ${toolCallCount(report)} calls`
        : "Not read",
    ],
  ];
}

export function keyFindings(
  report: EvaluationReport,
): { text: string; ref: ReportRef }[] {
  const { rows, total } = resultsByClient(report);
  const items: { text: string; ref: ReportRef }[] = [
    {
      text: `${total.passed} of ${plural(total.counted, "counted session")} passed their goal: ${rows
        .map((row) => `${row.name} ${row.passed} of ${row.counted}`)
        .join(", ")}.`,
      ref: { section: 2 },
    },
  ];
  const top = numberedFindings(report)[0];
  if (top) {
    items.push({
      text: `${top.finding.title}${/[.!?]$/.test(top.finding.title) ? "" : "."}${
        top.finding.severity
          ? ` Severity ${top.finding.severity.toLowerCase()}.`
          : ""
      }`,
      ref: { finding: top.number, section: 3 },
    });
  }
  const cause = toolErrorsByCause(report)[0];
  if (cause) {
    items.push({
      text: `Most tool errors were ${cause.label.toLowerCase()}: ${cause.calls} of ${report.toolErrors?.coverage.failedCalls ?? cause.calls}.`,
      ref: { section: 4 },
    });
  }
  const suites = conformanceSuites(report);
  const failed = suites.reduce((n, suite) => n + suite.failed, 0);
  const assessed = suites.reduce((n, suite) => n + suite.applicable, 0);
  if (suites.length > 0) {
    items.push({
      text:
        assessed === 0
          ? "No protocol conformance check recorded a pass or fail."
          : failed === 0
            ? "Every assessed protocol conformance check passed."
            : `${plural(failed, "protocol conformance check")} failed.`,
      ref: { section: 8 },
    });
  }
  if (report.revisions?.changed) {
    items.push({
      text: "The server changed during the run.",
      ref: { section: 9 },
    });
  }
  return items;
}
