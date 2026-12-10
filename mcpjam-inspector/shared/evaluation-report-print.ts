/**
 * The evaluation report as a static print document: the HTML the Inspector
 * server prints to PDF. It shows the reader's eleven numbered sections from
 * the same models, with a cover and a contents page, and nothing to click:
 * no links (source URLs print as text), no internal IDs, no review record and
 * no "Prepared for".
 *
 * Every value from the report is escaped: report text comes from servers,
 * tools and web pages, and the page that prints it must only ever show it.
 */
import type { EvaluationReport } from "@mcpjam/sdk/contract";
import {
  EXCLUSION_LABELS,
  REPORT_SECTIONS,
  SURFACE_LABELS,
  type ReportSectionNumber,
  conformanceProse,
  coverageProse,
  featureTestedBy,
  findingsProse,
  keyFacts,
  keyFindings,
  labelCounts,
  methodologyGroups,
  notesProse,
  numberedFindings,
  percent,
  personaGoals,
  personasProse,
  plural,
  recordsBySession,
  recordsByTool,
  refText,
  reportDate,
  resultsByClient,
  resultsByGoal,
  resultsProse,
  revisionFacts,
  revisionProse,
  sessionFlow,
  sessionNames,
  sessionRun,
  sourceReadLabel,
  stageLabel,
  testDataProse,
  toolErrorsByCause,
  toolErrorsProse,
} from "./evaluation-report-sections";
import { Html, element, markup, type HtmlPart as Part } from "./print-html";
import { sessionFlowSvg } from "./session-flow-print";

const prose = (text: string) => (text ? markup`<p>${text}</p>` : null);

function table(
  head: string[],
  rows: Part[][],
  options: { numeric?: number[]; foot?: Part[] } = {},
): Html {
  const cell = (tag: "td" | "th", value: Part, i: number) =>
    element(tag, value, options.numeric?.includes(i) ? "num" : undefined);
  return markup`<table>
    <thead><tr>${head.map((value, i) => cell("th", value, i))}</tr></thead>
    <tbody>${rows.map((row) => markup`<tr>${row.map((value, i) => cell("td", value, i))}</tr>`)}</tbody>
    ${options.foot ? markup`<tfoot><tr>${options.foot.map((value, i) => cell("td", value, i))}</tr></tfoot>` : null}
  </table>`;
}

const facts = (rows: [string, string][]) =>
  markup`<table class="facts"><tbody>${rows.map(
    ([label, value]) => markup`<tr><th>${label}</th><td>${value}</td></tr>`,
  )}</tbody></table>`;

// ── Sections ────────────────────────────────────────────────────────────────

function keyFindingsBody(report: EvaluationReport): Html {
  return markup`<ul class="key-findings">${keyFindings(report).map(
    (item) =>
      markup`<li>${item.text} <span class="ref">${refText(item.ref)}</span></li>`,
  )}</ul>`;
}

function resultsBody(report: EvaluationReport): Html {
  const { rows, total } = resultsByClient(report);
  const extra = (
    [
      ["Errored", "errored"],
      ["Not graded", "notGraded"],
      ["Judge errors", "judgeErrors"],
    ] as const
  ).filter(([, key]) => total[key] > 0);
  const line = (row: typeof total): Part[] => [
    row.name,
    row.model,
    row.passed,
    row.counted,
    ...extra.map(([, key]) => row[key]),
    percent(row.passRate),
  ];
  const numeric = [2, 3, ...extra.map((_, i) => 4 + i), 4 + extra.length];
  return markup`${prose(resultsProse(report))}
    ${table(
      [
        "Client",
        "Model",
        "Passed",
        "Counted",
        ...extra.map(([label]) => label),
        "Pass rate",
      ],
      rows.map(line),
      { numeric, foot: line(total) },
    )}
    <h3>Goals by client</h3>
    ${table(
      ["Goal", "Persona", ...report.clients.map((client) => client.name)],
      resultsByGoal(report).map((goal) => [
        goal.title,
        goal.persona ?? "None",
        ...goal.cells.map((cell) => `${cell.passed} of ${cell.counted}`),
      ]),
    )}`;
}

function findingsBody(report: EvaluationReport): Html {
  const names = sessionNames(report);
  return markup`${prose(findingsProse(report))}
    ${numberedFindings(report).map(({ number, finding, sessionIds }) => {
      const description = new Set([
        finding.summary.trim(),
        finding.impact.trim(),
      ]);
      description.delete(finding.title.trim());
      const sessions = sessionIds.flatMap((id) => {
        const name = names.get(sessionRun(report, id)?.id ?? "");
        return name ? [name] : [];
      });
      return markup`<article class="finding">
        <h3><span class="n">${number}</span> ${finding.title}</h3>
        <p class="meta">${[
          finding.severity ?? "No level",
          `${stageLabel(finding.stage)} stage`,
          `${sessionIds.length} of ${plural(report.runs.length, "session")}`,
        ].join(", ")}</p>
        ${prose([...description].join(" ").trim())}
        ${finding.observed.trim() ? markup`<h4>What the sessions showed</h4><p>${finding.observed}</p>` : null}
        ${finding.fix.trim() ? markup`<h4>Fix</h4><p>${finding.fix}</p>` : null}
        ${finding.verification.length > 0 ? markup`<h4>How to check the fix</h4><ul>${finding.verification.map((step) => markup`<li>${step}</li>`)}</ul>` : null}
        ${sessions.length > 0 ? markup`<h4>Sessions</h4><p>${sessions.join(", ")}</p>` : null}
      </article>`;
    })}`;
}

function toolErrorsBody(report: EvaluationReport): Html {
  const rows = toolErrorsByCause(report);
  return markup`${prose(toolErrorsProse(report))}
    ${
      rows.length > 0
        ? table(
            ["Cause", "Errors", "Tools"],
            rows.map((row) => [
              row.label,
              row.calls,
              markup`<span class="mono">${row.tools.join(", ")}</span>`,
            ]),
            { numeric: [1] },
          )
        : null
    }`;
}

const AXIS_TITLES = {
  behavior: "Behavior",
  outcome: "Outcome",
  sentiment: "Sentiment",
} as const;

function sessionAnalysisBody(report: EvaluationReport): Html {
  if (report.runs.length === 0) {
    return markup`<p>No session was counted, so there is no flow to show.</p>`;
  }
  return markup`<figure class="flow">${new Html(sessionFlowSvg(sessionFlow(report)))}</figure>
    ${(["behavior", "outcome", "sentiment"] as const).map(
      (axis) =>
        markup`<h3>${AXIS_TITLES[axis]}</h3>${table(
          ["Label", "Sessions"],
          labelCounts(report, axis).map((row) => [row.label, row.count]),
          { numeric: [1] },
        )}`,
    )}`;
}

function coverageBody(report: EvaluationReport): Html {
  const { coverage } = report;
  if (coverage === null)
    return markup`<p>This version has no coverage map.</p>`;
  return markup`${prose(coverageProse(coverage))}
    ${
      coverage.features.length > 0
        ? table(
            ["Feature", "Where", "Tested by the swarm"],
            coverage.features.map((feature) => [
              feature.name,
              SURFACE_LABELS[feature.surface],
              featureTestedBy(report, feature),
            ]),
          )
        : null
    }
    ${
      coverage.sources.length > 0
        ? markup`<h3>Pages read</h3>${table(
            ["Page", "Address", "Read"],
            coverage.sources.map((source) => [
              source.title ?? "Untitled page",
              markup`<span class="mono url">${source.url}</span>`,
              sourceReadLabel(source),
            ]),
          )}`
        : null
    }`;
}

function personasBody(report: EvaluationReport): Html {
  const { groups, loose } = personaGoals(report);
  const goals = (list: EvaluationReport["cases"]) =>
    markup`<ul>${list.map((goal) => markup`<li><strong>${goal.title}.</strong> ${goal.goal}</li>`)}</ul>`;
  return markup`${prose(personasProse(report))}
    ${groups.map(({ persona, goals: mine }) => markup`<h3>${persona.name}</h3><p class="meta">${persona.role}</p><p>${persona.context}</p>${goals(mine)}`)}
    ${loose.length > 0 ? markup`<h3>Goals without a persona</h3>${goals(loose)}` : null}`;
}

const CHECK_STATUS = {
  pass: "Passed",
  fail: "Failed",
  not_applicable: "Not applicable",
  unassessed: "Not assessed",
} as const;

function conformanceBody(report: EvaluationReport): Html {
  return markup`${prose(conformanceProse(report))}
    ${report.conformance.map(
      (
        suite,
      ) => markup`<h3>${suite.name}, protocol revision ${suite.protocolVersion}</h3>
        ${table(
          ["Check", "Result"],
          suite.checks.map((check) => [
            markup`${check.title}${check.status === "fail" ? markup`<div class="note">${check.result}</div>` : null}`,
            CHECK_STATUS[check.status],
          ]),
        )}`,
    )}`;
}

function revisionBody(report: EvaluationReport): Html {
  const { revisions } = report;
  return revisions
    ? markup`${prose(revisionProse(revisions))}${facts(revisionFacts(report, revisions))}`
    : markup`<p>This version doesn't record which server revision ran.</p>`;
}

function testDataBody(report: EvaluationReport): Html {
  const tools = recordsByTool(report);
  const sessions = recordsBySession(report);
  const names = sessionNames(report);
  return markup`${prose(testDataProse(report))}
    ${
      tools.length > 0
        ? markup`<h3>Records by tool</h3>${table(
            ["Tool", "Records"],
            tools.map((row) => [
              markup`<span class="mono">${row.tool}</span>`,
              row.count,
            ]),
            { numeric: [1] },
          )}`
        : null
    }
    ${
      sessions.length > 0
        ? markup`<h3>Records by session</h3>${table(
            ["Session", "Records"],
            sessions.map((row) => [row.name, row.records]),
          )}`
        : null
    }
    <h3>Exclusions</h3>
    ${
      report.exclusions.length > 0
        ? table(
            ["Session", "Why", "Reason"],
            report.exclusions.map((row) => [
              names.get(row.runId) ?? "Session",
              EXCLUSION_LABELS[row.category],
              row.reason,
            ]),
          )
        : markup`<p>No session was excluded.</p>`
    }`;
}

function methodologyBody(report: EvaluationReport): Html {
  return markup`${notesProse(report).map((note) => markup`<p>${note}</p>`)}
    ${methodologyGroups(report).map((group) => markup`<h3>${group.title}</h3>${facts(group.rows)}`)}`;
}

const BODIES: Record<ReportSectionNumber, (report: EvaluationReport) => Html> =
  {
    1: keyFindingsBody,
    2: resultsBody,
    3: findingsBody,
    4: toolErrorsBody,
    5: sessionAnalysisBody,
    6: coverageBody,
    7: personasBody,
    8: conformanceBody,
    9: revisionBody,
    10: testDataBody,
    11: methodologyBody,
  };

// ── The document ────────────────────────────────────────────────────────────

/** A section's heading as the PDF's outline names it. */
export const printSectionTitle = (n: number, title: string) => `${n} ${title}`;

export type PrintOptions = {
  version: number;
  /** A draft displayed in the App has never been published. */
  publishedAt: number | null;
  /** `@font-face` rules with each font inlined: the page loads nothing. */
  fontFaceCss: string;
  /** The page each section starts on, once a first printing has found it. */
  pages?: ReadonlyMap<number, number>;
};

function cover(report: EvaluationReport, options: PrintOptions): Html {
  const { report: header } = report;
  const { total } = resultsByClient(report);
  const ran = report.runs.length + report.exclusions.length;
  return markup`<section class="cover">
    <p class="brand">MCPJam</p>
    <p class="eyebrow">Evaluation report</p>
    <h1>${header.serverName}</h1>
    <p class="mono">${header.serverUrl}</p>
    <p>Version ${options.version}, ${options.publishedAt === null ? "draft" : `published ${reportDate(options.publishedAt)}`}</p>
    <h2>Summary</h2>
    <p class="summary">${keyFindings(report)
      .map((item) => item.text)
      .join(" ")}</p>
    <h2>Key facts</h2>
    ${facts([
      ["Server", header.serverName],
      [
        "Clients",
        report.clients
          .map((client) => `${client.name} (${client.modelLabel})`)
          .join(", "),
      ],
      ["Sessions", `${ran} run, ${total.counted} counted`],
      ...keyFacts(report),
    ])}
  </section>`;
}

function contents(options: PrintOptions): Html {
  return markup`<section class="contents">
    <h2>Contents</h2>
    <ol>${REPORT_SECTIONS.map(
      ({ n, title }) =>
        markup`<li><span class="n">${n}</span><span class="title">${title}</span><span class="page">${options.pages?.get(n) ?? ""}</span></li>`,
    )}</ol>
  </section>`;
}

export function evaluationReportPrintHtml(
  report: EvaluationReport,
  options: PrintOptions,
): string {
  return markup`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${report.report.serverName}: evaluation report, version ${options.version}</title>
<style>${new Html(options.fontFaceCss)}${new Html(PRINT_CSS)}</style>
</head>
<body>
${cover(report, options)}
${contents(options)}
${REPORT_SECTIONS.map(
  ({ n, title }) => markup`<section class="section">
    <h2><span class="n">${n}</span> ${title}</h2>
    ${BODIES[n](report)}
  </section>`,
)}
</body>
</html>`.text;
}

/** Chromium's page footer: the report and the page number. */
export function evaluationReportPrintFooter(
  report: EvaluationReport,
  fontFaceCss: string,
): string {
  // Chromium draws the footer as its own document, which sees none of the
  // page's styles: it gets the fonts again, or prints in a system font.
  return markup`<style>${new Html(fontFaceCss)}</style><div style="font-size:7.5px;width:100%;padding:0 16mm;display:flex;justify-content:space-between;color:#6b6b6b;font-family:'Instrument Sans',sans-serif">
    <span>${report.report.serverName}, evaluation report</span>
    <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
  </div>`.text;
}

const PRINT_CSS = `
@page { size: A4; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; color: #1a1a1a; background: #fff; font: 400 10px/1.55 "Instrument Sans", sans-serif; }
h1, h2, h3, h4 { font-weight: 600; break-after: avoid; }
h1 { font-size: 28px; line-height: 1.2; margin: 6px 0 4px; }
h2 { font-size: 15px; margin: 0 0 8px; }
h3 { font-size: 11.5px; margin: 16px 0 6px; }
h4 { font-size: 10px; margin: 10px 0 2px; }
p { margin: 0 0 8px; max-width: 68ch; }
ul { margin: 0 0 8px; padding-left: 16px; }
.mono { font-family: "JetBrains Mono", monospace; font-size: 9px; }
.url { word-break: break-all; }
.meta, .note, .ref, .eyebrow { color: #5c5c5c; }
.n { color: #5c5c5c; font-variant-numeric: tabular-nums; margin-right: 6px; }
.cover { break-after: page; padding-top: 40px; }
.cover .brand { font-weight: 600; font-size: 12px; margin-bottom: 120px; }
.cover h2 { margin-top: 28px; font-size: 12px; }
.cover .summary { font-size: 11px; line-height: 1.6; }
.contents { break-after: page; }
.contents ol { list-style: none; margin: 0; padding: 0; max-width: 120mm; }
.contents li { display: flex; gap: 8px; padding: 5px 0; border-bottom: 1px solid #e6e6e6; font-size: 11px; }
.contents .title { flex: 1; }
.contents .page { font-variant-numeric: tabular-nums; }
.section { margin-bottom: 26px; }
.section > h2 { padding-top: 4px; border-top: 1px solid #1a1a1a; }
.finding { break-inside: avoid-page; border-top: 1px solid #e6e6e6; margin-top: 12px; }
table { width: 100%; border-collapse: collapse; margin: 6px 0 12px; font-size: 9.5px; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th, td { text-align: left; vertical-align: top; padding: 4px 6px 4px 0; border-bottom: 1px solid #e6e6e6; }
th { font-weight: 600; }
tfoot td { font-weight: 600; border-top: 1px solid #1a1a1a; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
.facts th { width: 34%; font-weight: 400; color: #5c5c5c; }
.flow { margin: 8px 0 12px; break-inside: avoid; }
.flow svg { width: 100%; height: auto; }
`;
