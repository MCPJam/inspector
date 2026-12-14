/**
 * Which component draws each numbered section's body from a version's
 * document. `ReportSections` draws the headings and the anchors the contents
 * rail links to; a section registers by adding one entry below.
 */
import type { ComponentType } from "react";
import type { EvaluationReport } from "@mcpjam/sdk/contract";
import type { ReportSectionNumber } from "@/shared/evaluation-report-outline";

import {
  ConformanceSection,
  CoverageSection,
  MethodologySection,
  PersonasSection,
  RevisionSection,
  TestDataSection,
} from "./sections/report-context-sections";
import {
  FindingsSection,
  KeyFindingsSection,
  ResultsSection,
  SessionAnalysisSection,
  ToolErrorsSection,
} from "./sections/report-results-sections";

export type ReportVersionInfo = {
  version: number;
  status: "draft" | "published";
};

/** What every section body gets. */
export type ReportSectionProps = {
  /** The version being shown. */
  document: EvaluationReport;
  /** A draft at checkpoint 3, or a published version. */
  version: ReportVersionInfo;
  /** The report's project, for product links. */
  projectId: string;
};

/** Every section is rendered for both drafts and published versions. */
export const REPORT_SECTION_BODIES: Record<
  ReportSectionNumber,
  ComponentType<ReportSectionProps>
> = {
  1: KeyFindingsSection,
  2: ResultsSection,
  3: FindingsSection,
  4: ToolErrorsSection,
  5: SessionAnalysisSection,
  6: CoverageSection,
  7: PersonasSection,
  8: ConformanceSection,
  9: RevisionSection,
  10: TestDataSection,
  11: MethodologySection,
};
