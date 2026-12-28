import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EvaluationReport } from "@mcpjam/sdk/contract";
import {
  acmeNotesDraft,
  acmeNotesReport,
  acmeNotesSwarmDraft,
  approvalBlockedReport,
} from "@/shared/__fixtures__/evaluation-report";
import { REPORT_SECTIONS } from "@/shared/evaluation-report-sections";
import { ReportSections } from "../ReportSections";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/app-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-navigation")>()),
  useAppNavigate: () => navigate,
}));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: async () => true }));

const PROJECT = "k17abcdefghijklmnop";

function renderDocument(document: EvaluationReport = acmeNotesReport()) {
  navigate.mockReset();
  return render(
    <ReportSections
      document={document}
      projectId={PROJECT}
      version={{ version: 1, status: "published" }}
    />,
  );
}

const section = (title: string) => screen.getByRole("region", { name: title });

const rowTexts = (table: HTMLElement) =>
  within(table)
    .getAllByRole("row")
    .map((row) =>
      within(row)
        .queryAllByRole("cell")
        .map((cell) => cell.textContent),
    )
    .filter((cells) => cells.length > 0);

describe("ReportSections", () => {
  it("shows a limited session as Didn't run alongside a 100% pass rate", async () => {
    renderDocument(approvalBlockedReport());
    const table = screen.getByRole("table", { name: "Results by client" });
    expect(rowTexts(table).at(-1)).toEqual([
      "All clients",
      "",
      "1",
      "1",
      "0",
      "1",
      "100%",
    ]);
    const details = screen
      .getByText("Session verdicts (2)")
      .closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    const verdicts = await screen.findByRole("table", {
      name: "Session verdicts",
    });
    expect(rowTexts(verdicts).map((row) => row[2])).toEqual([
      "Passed",
      "Didn't run",
    ]);
    expect(verdicts).not.toHaveTextContent("notRun");
  });

  it("keeps the verdict but hides analysis when the only session is blocked", () => {
    const report = approvalBlockedReport();
    report.runs.shift();
    renderDocument(report);
    expect(screen.getByText("Session verdicts (1)")).toBeInTheDocument();
    expect(screen.getByText(/No session was counted/)).toBeInTheDocument();
    expect(
      screen.queryByRole("table", { name: "Sessions by behavior" }),
    ).toBeNull();
  });

  it("numbers the eleven sections in reading order", () => {
    renderDocument();
    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings.map((heading) => heading.textContent)).toEqual(
      REPORT_SECTIONS.map((item) => item.title),
    );
    expect(section("Coverage")).toHaveTextContent(/^6Coverage/);
  });

  it("leads with the results and points each key finding at its section", () => {
    renderDocument();
    const keyFindings = section("Key findings");
    expect(keyFindings).toHaveTextContent(
      "1 of 4 counted sessions passed their goal: Test Client A 1 of 2, Test Client B 0 of 2.",
    );
    expect(
      within(keyFindings).getByRole("link", { name: "See section 2." }),
    ).toHaveAttribute("href", "#report-section-2");
    expect(
      within(keyFindings).getByRole("link", { name: "See finding 3.1." }),
    ).toHaveAttribute("href", "#report-finding-3.1");
  });

  it("shows not graded and judge errors as themselves, outside the pass rate", () => {
    renderDocument();
    const table = screen.getByRole("table", { name: "Results by client" });
    const heads = within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent);
    expect(heads).toEqual([
      "Client",
      "Model",
      "Counted",
      "Passed",
      "Failed",
      "Not graded",
      "Judge error",
      "Pass rate",
    ]);
    expect(rowTexts(table)).toEqual([
      ["Test Client A", "Test model", "2", "1", "0", "1", "0", "100%"],
      ["Test Client B", "Test model", "2", "0", "1", "0", "1", "0%"],
      ["All clients", "", "4", "1", "1", "1", "1", "50%"],
    ]);
  });

  it("links the individual verdicts and example tool errors to their sessions", async () => {
    renderDocument();
    const details = screen
      .getByText("Session verdicts (4)")
      .closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    const verdicts = await screen.findByRole("table", {
      name: "Session verdicts",
    });
    expect(
      within(verdicts).getByRole("link", { name: "Test Client A session 1" }),
    ).toHaveAttribute("href", `/p/${PROJECT}/sessions?session=session_run-1`);
    expect(within(verdicts).getByText("Judge error")).toBeInTheDocument();
    expect(screen.getByText("View session trace").closest("a")).toHaveAttribute(
      "href",
      `/p/${PROJECT}/sessions?session=session_run-2`,
    );
  });

  it("numbers findings by severity with their stage and sessions", () => {
    renderDocument();
    const [first, second] = screen.getAllByTestId("report-finding");
    expect(within(first).getByRole("heading", { level: 3 })).toHaveTextContent(
      "3.1Agents leave out the folder",
    );
    expect(
      within(first).getByTestId("unified-finding-classification"),
    ).toHaveTextContent("HIGHTool call1 of 4 sessions");
    expect(
      within(second).getByTestId("unified-finding-classification"),
    ).toHaveTextContent("MEDIUMUser value0 of 4 sessions");
  });

  it("puts a finding without a level last and shows no level for it", () => {
    renderDocument(acmeNotesDraft());
    const [, second] = screen.getAllByTestId("report-finding");
    expect(
      within(second).getByTestId("unified-finding-classification"),
    ).toHaveTextContent(/^User value0 of 4 sessions$/);
  });

  it("lists features, where they live and the pages read", () => {
    renderDocument();
    expect(rowTexts(screen.getByRole("table", { name: "Features" }))).toEqual([
      ["Create notes", "MCP server", "Create a meeting note"],
      ["Share notesShare a note by link.", "UI", "Not on the MCP server"],
    ]);
    const pages = screen.getByRole("table", { name: "Pages read" });
    expect(rowTexts(pages)).toEqual([
      ["Features", "Read Dec 10, 2025"],
      ["https://acme-notes.example/help/api", "Couldn't read"],
      ["Sharing notes", "Not read"],
    ]);
    expect(
      within(pages).getByRole("link", { name: "Features" }),
    ).toHaveAttribute("href", "https://acme-notes.example/features");
  });

  it("says what changed in the test data and which sessions were left out", () => {
    renderDocument();
    const testData = section("Test data and exclusions");
    expect(testData).toHaveTextContent("Record prefix: mcpjam-run-1.");
    expect(
      rowTexts(screen.getByRole("table", { name: "Records by session" })),
    ).toEqual([["Test Client A session 1", "mcpjam-run-1 Stand-up"]]);
    expect(rowTexts(screen.getByRole("table", { name: "Exclusions" }))).toEqual(
      [
        [
          "Excluded session 1",
          "The run broke",
          "The session was interrupted.The client stopped after its first turn.Open the session",
        ],
      ],
    );
  });

  it("reads a swarm-only draft and says which sections it leaves out", () => {
    renderDocument(acmeNotesSwarmDraft());
    expect(section("Results by client")).toHaveTextContent("Test Client A");
    expect(section("Coverage")).toHaveTextContent(
      "This version has no coverage map.",
    );
    expect(section("Server revision")).toHaveTextContent(
      "This version doesn't record which server revision ran.",
    );
    expect(
      within(section("Methodology")).queryByText("Reviews"),
    ).not.toBeInTheDocument();
  });

  it("states the revision, the missing data and who reviewed it", () => {
    renderDocument();
    expect(section("Server revision")).toHaveTextContent(
      "Not captured at the endTest Client B",
    );
    const methodology = section("Methodology");
    expect(methodology).toHaveTextContent(
      "This report was drafted 24 hours after the runs started, before session analysis finished.",
    );
    expect(methodology).toHaveTextContent("Judgetest-judge-model");
    expect(methodology).toHaveTextContent(
      "Checkpoint 3, draftTest Reviewer, Dec 10, 2025",
    );
  });

  it("links each item to its run, session or check in the project", () => {
    renderDocument();
    expect(
      screen.getByRole("link", { name: "Open the swarm run" }),
    ).toHaveAttribute("href", `/p/${PROJECT}/swarms/swarm_run_1`);
    expect(
      screen.getByRole("link", { name: "Open the server" }),
    ).toHaveAttribute("href", `/p/${PROJECT}/servers/server_1`);
    expect(
      screen.getByRole("link", { name: "Open the conformance run" }),
    ).toHaveAttribute(
      "href",
      `/p/${PROJECT}/conformance/runs/conformance_run_1`,
    );
    const session = screen.getByRole("link", { name: "Open the session" });
    expect(session).toHaveAttribute(
      "href",
      `/p/${PROJECT}/sessions?session=session_run-5`,
    );
    fireEvent.click(session);
    expect(navigate).toHaveBeenCalledWith(
      `/p/${PROJECT}/sessions?session=session_run-5`,
      { unscoped: true },
    );
  });

  it("shows the available evidence and missing fix on sparse findings", () => {
    const report = acmeNotesReport();
    report.findings = report.findings.map((finding, index) => ({
      ...finding,
      observed: " ",
      summary: index === 0 ? "The session never called the tool." : "",
      fix: "",
    }));
    renderDocument(report);
    const findings = screen.getAllByTestId("report-finding");
    const observations = screen.getAllByTestId("unified-finding-observed");
    expect(observations.map((observation) => observation.textContent)).toEqual([
      "The session never called the tool.",
      "This finding has no recorded observation.",
    ]);
    for (const finding of findings) {
      expect(finding).toHaveTextContent("This finding has no suggested fix.");
    }
  });

  it("opens a finding's session from its details", () => {
    renderDocument();
    const [first] = screen.getAllByTestId("report-finding");
    fireEvent.click(within(first).getByRole("button", { name: "See details" }));
    const list = screen.getByTestId("affected-iterations");
    expect(list).toHaveTextContent("Test Client B session 1");
    expect(within(list).getByText("Failed")).toBeVisible();
    fireEvent.click(within(list).getByRole("button", { name: /Open/ }));
    expect(navigate).toHaveBeenCalledWith(
      `/p/${PROJECT}/sessions?session=session_run-2`,
      { unscoped: true },
    );
  });
});
