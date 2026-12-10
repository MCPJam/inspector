/**
 * A report version's eleven numbered sections, in reading order. Each body
 * takes the frozen document and nothing else, so the report page can place
 * any of them on its own and the draft review can add notes around them.
 */
import type { ComponentType, ReactNode } from "react";
import {
  REPORT_SECTIONS,
  type ReportSectionNumber,
} from "@/shared/evaluation-report-sections";
import {
  ConformanceSection,
  CoverageSection,
  MethodologySection,
  PersonasSection,
  RevisionSection,
  TestDataSection,
} from "./report-context-sections";
import {
  FindingsSection,
  KeyFindingsSection,
  ResultsSection,
  SessionAnalysisSection,
  ToolErrorsSection,
} from "./report-results-sections";
import {
  SectionHeading,
  reportSectionAnchor,
  type ReportSectionBodyProps,
} from "./section-parts";

/** Each numbered section's body. */
export const REPORT_SECTION_BODIES: Record<
  ReportSectionNumber,
  ComponentType<ReportSectionBodyProps>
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

export function ReportDocument({
  document,
  projectId,
  notes,
}: ReportSectionBodyProps & {
  /** Shown under a section's heading, such as a reviewer's note on a draft. */
  notes?: Partial<Record<ReportSectionNumber, ReactNode>>;
}) {
  return (
    <article className="space-y-14 pb-10" data-testid="report-document">
      {REPORT_SECTIONS.map(({ n, title }) => {
        const Body = REPORT_SECTION_BODIES[n];
        return (
          <section key={n} aria-labelledby={`${reportSectionAnchor(n)}-title`}>
            <SectionHeading n={n} title={title} />
            {notes?.[n]}
            <Body document={document} projectId={projectId} />
          </section>
        );
      })}
    </article>
  );
}
