/**
 * Which component draws each numbered section's body from a version's
 * document. `ReportSections` draws the headings and the anchors the contents
 * rail links to; a section registers by adding one entry below.
 */
import type { ComponentType } from "react";
import type { EvaluationReport } from "@mcpjam/sdk/contract";
import type { ReportSectionNumber } from "@/shared/evaluation-report-outline";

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

/** Section bodies by number. A number without one shows a placeholder line. */
export const REPORT_SECTION_BODIES: Partial<
  Record<ReportSectionNumber, ComponentType<ReportSectionProps>>
> = {};
