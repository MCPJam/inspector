import { describe, expect, it } from "vitest";
import { evaluationReportSchema } from "@mcpjam/sdk/contract";
import {
  acmeNotesDraft,
  acmeNotesReport,
  acmeNotesSwarmDraft,
  approvalBlockedReport,
} from "../__fixtures__/evaluation-report";
import {
  FLOW_AXES,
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
  personasProse,
  recordsBySession,
  refText,
  resultsByClient,
  resultsByGoal,
  resultsProse,
  revisionFacts,
  revisionProse,
  sessionFlow,
  sessionNames,
  sourceReadLabel,
  stageLabel,
  testDataProse,
  toolErrorsByCause,
  toolErrorsProse,
} from "../evaluation-report-sections";

/** A section the fixture fills; a swarm-only draft can leave it out. */
function filled<T>(section: T | null): T {
  if (section === null) throw new Error("The fixture fills this section.");
  return section;
}

describe("evaluation report sections", () => {
  it("reads fixtures the contract accepts", () => {
    for (const fixture of [
      acmeNotesReport(),
      acmeNotesDraft(),
      acmeNotesSwarmDraft(),
    ]) {
      expect(evaluationReportSchema.safeParse(fixture).error).toBeUndefined();
    }
  });

  it("reads a swarm-only draft without the sections drafting adds", () => {
    const draft = acmeNotesSwarmDraft();
    expect(keyFacts(draft)).toEqual([
      ["Goals passed", "1 of 4"],
      ["Findings", "0"],
      ["Conformance", "Not run"],
      ["Tool errors", "Not read"],
    ]);
    expect(keyFindings(draft).map((item) => item.ref.section)).not.toContain(9);
    expect(methodologyGroups(draft).map((group) => group.title)).not.toContain(
      "Running it again",
    );
    expect(findingsProse(draft)).toBe(
      "Session analysis found nothing to report.",
    );
  });

  it("keeps not graded and judge errors out of the pass rate", () => {
    const { rows, total } = resultsByClient(acmeNotesReport());
    expect(rows.map((row) => [row.name, row.passed, row.counted])).toEqual([
      ["Test Client A", 1, 2],
      ["Test Client B", 0, 2],
    ]);
    // Client A: 1 pass and 1 not graded, so 1 of 1 decided.
    expect(percent(rows[0]!.passRate)).toBe("100%");
    // Client B: 1 fail and 1 judge error.
    expect(percent(rows[1]!.passRate)).toBe("0%");
    expect(total).toMatchObject({
      name: "All clients",
      counted: 4,
      notGraded: 1,
      judgeErrors: 1,
      passRate: 0.5,
    });
    expect(percent(null)).toBe("Not graded");
  });

  it("counts each goal by client", () => {
    expect(resultsByGoal(acmeNotesReport())).toEqual([
      {
        caseId: "case-create",
        title: "Create a meeting note",
        persona: "Team writer",
        cells: [
          { clientId: "client-a", passed: 1, counted: 1 },
          { clientId: "client-b", passed: 0, counted: 1 },
        ],
      },
      {
        caseId: "case-search",
        title: "Find last week's notes",
        persona: null,
        cells: [
          { clientId: "client-a", passed: 0, counted: 1 },
          { clientId: "client-b", passed: 0, counted: 1 },
        ],
      },
    ]);
  });

  it("says how many ran, how many count and who judged", () => {
    expect(resultsProse(acmeNotesReport())).toBe(
      "5 sessions ran: 2 goals on 2 clients. 4 are counted; section 10 lists the 1 session left out. test-judge-model graded each session's goal. 1 session got a judge error and isn't graded.",
    );
  });

  it("numbers findings in severity order, an unset severity last", () => {
    const report = acmeNotesDraft();
    report.findings.reverse();
    const numbered = numberedFindings(report);
    expect(numbered.map((item) => [item.number, item.finding.id])).toEqual([
      ["3.1", "finding-1"],
      ["3.2", "finding-2"],
    ]);
    expect(numbered[0]!.sessionIds).toEqual(["session_run-2"]);
    expect(stageLabel("value")).toBe("User value");
    expect(stageLabel("call")).toBe("Tool call");
  });

  it("says why a report has no findings", () => {
    const report = acmeNotesReport();
    report.findings = [];
    report.notes = [
      { code: "insights_skipped", reason: "auto_limit_reached", message: null },
    ];
    expect(findingsProse(report)).toBe(
      "Findings weren't generated for this report: auto_limit_reached.",
    );
  });

  it("groups tool errors by cause", () => {
    const report = acmeNotesReport();
    expect(toolErrorsByCause(report)).toEqual([
      {
        cause: "agent_arguments",
        label: "Arguments the client sent",
        calls: 2,
        tools: ["create_note"],
      },
    ]);
    expect(toolErrorsProse(report)).toBe(
      "2 of 4 tool calls returned an error. The largest group, 2, is arguments the client sent.",
    );
    report.toolErrors = null;
    expect(toolErrorsProse(report)).toBe(
      "Tool errors weren't read for this report.",
    );
  });

  it("counts a missing label as Other / unclassified, listed last", () => {
    const report = acmeNotesReport();
    report.runs[0]!.analysis.sentiment = "Satisfied";
    expect(labelCounts(report, "sentiment")).toEqual([
      { label: "Satisfied", count: 1 },
      { label: "Other / unclassified", count: 3 },
    ]);
  });

  it("excludes a blocked session from totals, flow and label counts", () => {
    const report = approvalBlockedReport();
    const counted = { ...report, runs: report.runs.slice(0, 1) };
    expect(resultsByClient(report).total).toMatchObject({
      counted: 1,
      notRun: 1,
      passRate: 1,
    });
    expect(sessionFlow(report)).toEqual(sessionFlow(counted));
    expect(sessionFlow(report, "recorded").nodes).toContainEqual(
      expect.objectContaining({ id: "behavior:Direct", count: 2 }),
    );
    for (const axis of FLOW_AXES) {
      expect(labelCounts(report, axis)).toEqual(labelCounts(counted, axis));
    }
  });

  it("draws the flow from the labels the version froze", () => {
    const flow = sessionFlow(acmeNotesReport());
    expect(flow.stages.map((stage) => stage.label)).toEqual([
      "Goal",
      "Behavior",
      "Outcome",
      "Sentiment",
    ]);
    expect(flow.nodes).toContainEqual(
      expect.objectContaining({
        id: "behavior:Direct",
        count: 4,
        clickable: false,
      }),
    );
    expect(flow.links).toContainEqual({
      source: "goal:Create a meeting note",
      target: "behavior:Direct",
      count: 2,
    });
  });

  it.each([
    [
      "The features couldn’t be listed from the pages read.",
      "Write the inventory by hand, with a source link for each feature.",
    ],
    [
      "Some searches failed or pages couldn’t be read.",
      "Add any missing features by hand, with a source link for each.",
    ],
  ])("keeps the recorded coverage result: %s", (reason, prompt) => {
    const coverage = filled(acmeNotesReport().coverage);
    coverage.note = `${reason} ${prompt}`;
    const prose = coverageProse(coverage);
    expect(prose).toContain(reason);
    expect(prose).not.toContain(prompt);
    expect(prose).toContain("The inventory lists 2 features");
    expect(coverage.note).toBe(`${reason} ${prompt}`);
  });

  it("reports a hand-written inventory and the recorded reason for it", () => {
    const coverage = filled(acmeNotesReport().coverage);
    coverage.outcome = "by_hand";
    coverage.note = "The search didn’t read any pages.";
    expect(coverageProse(coverage)).toContain(
      "A reviewer wrote the inventory by hand. The search didn’t read any pages.",
    );
  });

  it("describes coverage, conformance, the revision and the test data", () => {
    const report = acmeNotesReport();
    expect(coverageProse(filled(report.coverage))).toBe(
      "The coverage search read 1 of 3 pages. One page couldn't be read. The inventory lists 2 features, 1 on the MCP server; the swarm tested 1 of those.",
    );
    expect(conformanceProse(report)).toBe(
      "The conformance run checked protocol revision 2025-11-25. 1 of 1 applicable check passed.",
    );
    expect(revisionFacts(report, filled(report.revisions))).toEqual([
      ["At launch", "Revision 3, Dec 10, 2025"],
      ["At the end", "Revision 3, Dec 10, 2025"],
      ["Not captured at the end", "Test Client B"],
    ]);
    expect(testDataProse(report)).toBe(
      "The sessions ran against a test account. The run created 1 record. Record prefix: mcpjam-run-1.",
    );
  });

  it("counts a setup record shared by a client's sessions once", () => {
    const report = acmeNotesReport();
    const first = report.seeding.sessions[0]!;
    report.seeding.sessions.push({ ...first, runId: "run-2" });
    expect(testDataProse(report)).toContain("The run created 1 record.");
  });

  it("requires both revisions before comparing them", () => {
    const report = acmeNotesReport();
    const revisions = filled(report.revisions);
    expect(revisionProse({ ...revisions, end: null })).toMatch(
      /Too few revisions/,
    );
  });

  it("says which goals tested each feature and how each page was read", () => {
    const report = acmeNotesReport();
    const { features, sources } = filled(report.coverage);
    const [create, share] = features;
    expect(featureTestedBy(report, create!)).toBe("Create a meeting note");
    expect(featureTestedBy(report, share!)).toBe("Not on the MCP server");
    expect(featureTestedBy(report, { ...create!, tested: false })).toBe(
      "Not tested",
    );
    expect(sources.map(sourceReadLabel)).toEqual([
      "Read Dec 10, 2025",
      "Couldn't read",
      "Not read",
    ]);
    expect(personasProse(report)).toBe(
      "1 persona with 2 goals. 1 goal has no persona.",
    );
    expect(recordsBySession(report)).toEqual([
      {
        runId: "run-1",
        name: "Test Client A session 1",
        records: "mcpjam-run-1 Stand-up",
      },
    ]);
  });

  it("groups the methodology and says what the draft is missing", () => {
    const report = acmeNotesReport();
    expect(methodologyGroups(report)).toEqual([
      {
        title: "How the server was measured",
        rows: [
          ["Measured", "10 December 2026"],
          ["With", "Inspector"],
          ["Workflows", "Note taking"],
          ["Client mode", "Hosted clients"],
          ["Judge", "test-judge-model"],
        ],
      },
      { title: "Server authentication", rows: [["Method", "OAuth"]] },
      { title: "Execution", rows: [["Sessions per goal", "1"]] },
      {
        title: "Evaluation settings",
        rows: [["Judge model", "test-judge-model"]],
      },
      {
        title: "Running it again",
        rows: [
          ["Environment", "MCPJam hosted"],
          ["Test data", "Each session writes its own records"],
        ],
      },
    ]);
    expect(notesProse(report)).toEqual([
      "This report was drafted 24 hours after the runs started, before session analysis finished.",
    ]);
    report.notes = [
      { code: "drafted_at_cutoff", waitingFor: ["runs", "judge", "analysis"] },
    ];
    expect(notesProse(report)).toEqual([
      "This report was drafted 24 hours after the runs started, before the runs, the judge's grades and session analysis finished.",
    ]);
  });

  it("names sessions without their IDs", () => {
    expect([...sessionNames(acmeNotesReport()).values()]).toEqual([
      "Test Client A session 1",
      "Test Client A session 2",
      "Test Client B session 1",
      "Test Client B session 2",
      "Excluded session 1",
    ]);
  });

  it("leads with results and cross-references each key finding", () => {
    const report = acmeNotesReport();
    filled(report.revisions).changed = true;
    const items = keyFindings(report);
    expect(items.map((item) => refText(item.ref))).toEqual([
      "See section 2.",
      "See finding 3.1.",
      "See section 4.",
      "See section 8.",
      "See section 9.",
    ]);
    expect(items[0]!.text).toBe(
      "1 of 4 counted sessions passed their goal: Test Client A 1 of 2, Test Client B 0 of 2.",
    );
    expect(items[1]!.text).toBe("Agents leave out the folder. Severity high.");
    expect(keyFacts(report)).toEqual([
      ["Goals passed", "1 of 4"],
      ["Findings", "2"],
      ["Conformance", "1 of 1 checks"],
      ["Tool errors", "2 of 4 calls"],
    ]);
  });
});
