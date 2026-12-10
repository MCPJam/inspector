/** The section registry: every numbered heading, and the bodies registered under them. */
import { render, screen } from "@testing-library/react";
import type { EvaluationReport } from "@mcpjam/sdk/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REPORT_SECTIONS } from "@/shared/evaluation-report-outline";
import { ReportSections } from "../ReportSections";
import {
  REPORT_SECTION_BODIES,
  type ReportSectionProps,
} from "../report-section-registry";

// The shell hands the document to each body untouched, so its contents don't matter here.
const reportDocument = {} as EvaluationReport;
const props: ReportSectionProps = {
  document: reportDocument,
  version: { version: 2, status: "published" },
  projectId: "proj_1",
};

afterEach(() => {
  delete REPORT_SECTION_BODIES[1];
});

describe("ReportSections", () => {
  it("draws every numbered section in reading order, under its anchor", () => {
    render(<ReportSections {...props} />);
    const sections = screen.getAllByRole("heading", { level: 2 });
    expect(sections.map((heading) => heading.textContent)).toEqual(
      REPORT_SECTIONS.map((section) => section.title),
    );
    expect(sections[5].parentElement).toHaveAttribute("id", "report-section-6");
    expect(
      screen.getAllByText("This section isn't shown here yet."),
    ).toHaveLength(11);
  });

  it("renders a registered body with the version it shows", () => {
    const Body = vi.fn(({ version }: ReportSectionProps) => (
      <p>
        Version {version.version}, {version.status}
      </p>
    ));
    REPORT_SECTION_BODIES[1] = Body;
    render(<ReportSections {...props} />);
    expect(
      screen.getByText("Version 2, published").closest("section"),
    ).toHaveAttribute("data-report-section", "1");
    expect(Body.mock.calls[0][0]).toEqual(props);
    expect(Body.mock.calls[0][0].document).toBe(reportDocument);
    expect(
      screen.getAllByText("This section isn't shown here yet."),
    ).toHaveLength(10);
  });
});
