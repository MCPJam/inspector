import { describe, expect, it } from "vitest";
import {
  acmeNotesReport,
  acmeNotesSwarmDraft,
  approvalBlockedReport,
} from "../__fixtures__/evaluation-report";
import {
  evaluationReportPrintFooter,
  evaluationReportPrintHtml,
} from "../evaluation-report-print";
import { REPORT_SECTIONS, sessionFlow } from "../evaluation-report-sections";
import { sessionFlowSvg } from "../session-flow-print";

const T = 1_765_360_000_000;
const OPTIONS = { version: 2, publishedAt: T, fontFaceCss: "" };

/** Every `id` and `runId` value anywhere in the report. */
function idsIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(idsIn);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) =>
    (key === "id" || key === "runId") && typeof item === "string"
      ? [item]
      : idsIn(item),
  );
}

/** The document's text, without tags. */
const text = (html: string) =>
  html
    .replace(/<style>[\s\S]*?<\/style>/, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

describe("evaluationReportPrintHtml", () => {
  it("omits the flow when the only session is blocked", () => {
    const report = approvalBlockedReport();
    report.runs.shift();
    const html = evaluationReportPrintHtml(report, OPTIONS);
    expect(text(html)).toContain("No session was counted");
    expect(html).not.toContain('<figure class="flow">');
  });

  it("has a cover, a contents page and the eleven numbered sections", () => {
    const html = evaluationReportPrintHtml(acmeNotesReport(), {
      ...OPTIONS,
      pages: new Map([
        [1, 3],
        [11, 9],
      ]),
    });
    const words = text(html);
    expect(words).toContain("Evaluation report Acme Notes MCP");
    expect(words).toContain("Version 2, published Dec 10, 2025");
    expect(words).toContain("Summary 1 of 4 counted sessions passed");
    expect(words).toContain("Key facts Server Acme Notes MCP");
    expect(words).toContain("1 Key findings 3");
    expect(words).toContain("11 Methodology 9");
    const headings = [
      ...html.matchAll(/<h2><span class="n">(\d+)<\/span> ([^<]+)<\/h2>/g),
    ];
    expect(headings.map(([, n, title]) => `${n} ${title}`)).toEqual(
      REPORT_SECTIONS.map(({ n, title }) => `${n} ${title}`),
    );
  });

  it("prints nothing to click, no internal IDs and no review record", () => {
    const report = acmeNotesReport();
    const html = evaluationReportPrintHtml(report, OPTIONS);
    expect(html).not.toMatch(/<a\b/);
    expect(html).not.toMatch(/<script\b/);
    expect(html).not.toContain("Prepared for");
    const ids = idsIn(report);
    expect(ids.length).toBeGreaterThan(20);
    for (const id of ids) {
      const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      expect(html).not.toMatch(new RegExp(`(^|[^\\w-])${escaped}([^\\w-]|$)`));
    }
    expect(text(html)).not.toMatch(/Test Reviewer|Checkpoint|Reviews/);
    // Source URLs print as text.
    expect(text(html)).toContain("https://acme-notes.example");
    expect(text(html)).toContain("See section 2.");
  });

  it("names each finding's sessions as the rest of the report does", () => {
    const html = evaluationReportPrintHtml(acmeNotesReport(), OPTIONS);
    const words = text(html);
    expect(html).toContain(
      "<p>create_note fails without a folder. Notes aren&#39;t saved on the first try.</p>",
    );
    expect(words).toContain(
      "3.1 Agents leave out the folder High, Tool call stage, 1 of 4 sessions",
    );
    expect(words).toContain("Sessions Test Client B session 1 3.2");
    expect(words).toContain(
      "What the sessions showed 2 failed calls in 1 session.",
    );
    expect(words).toContain("Fix Default the folder to the user");
  });

  it("omits empty finding sections while keeping the title and sessions", () => {
    const report = acmeNotesReport();
    const finding = report.findings[0]!;
    report.findings = [
      {
        ...finding,
        summary: finding.title,
        impact: finding.title,
        observed: " ",
        fix: "",
        verification: [],
      },
    ];
    const html = evaluationReportPrintHtml(report, OPTIONS);
    expect(text(html)).toContain("3.1 Agents leave out the folder");
    expect(text(html)).toContain("Sessions Test Client B session 1");
    expect(html).not.toMatch(/<h4>(?:What the sessions showed|Fix)<\/h4>/);
    expect(html).not.toContain("<p>Agents leave out the folder");
  });

  it("escapes report text, which comes from servers and web pages", () => {
    const report = acmeNotesReport();
    report.findings[0]!.title = '<img src="https://x.example/a.png"> Notes';
    const html = evaluationReportPrintHtml(report, OPTIONS);
    expect(html).not.toContain("<img");
    expect(html).toContain(
      "&lt;img src=&quot;https://x.example/a.png&quot;&gt;",
    );
  });

  it("prints a swarm-only draft's missing sections as missing", () => {
    const words = text(
      evaluationReportPrintHtml(acmeNotesSwarmDraft(), OPTIONS),
    );
    expect(words).toContain("This version has no coverage map.");
    expect(words).toContain(
      "This version doesn't record which server revision ran.",
    );
  });

  it("numbers pages in the footer", () => {
    expect(evaluationReportPrintFooter(acmeNotesReport(), "")).toMatch(
      /Acme Notes MCP, evaluation report[\s\S]*Page <span class="pageNumber"><\/span> of <span class="totalPages"><\/span>/,
    );
  });
});

describe("sessionFlowSvg", () => {
  it("draws every column, node and flow without links or scripts", () => {
    const report = acmeNotesReport();
    const flow = sessionFlow(report);
    const svg = sessionFlowSvg(flow);
    expect(svg.match(/<rect /g)).toHaveLength(flow.nodes.length);
    expect(svg.match(/<path /g)).toHaveLength(flow.links.length);
    for (const stage of ["Goal", "Behavior", "Outcome", "Sentiment"]) {
      expect(svg).toContain(`>${stage}</text>`);
    }
    expect(svg).not.toMatch(/<a\b|<script\b|href=/);
  });
});
