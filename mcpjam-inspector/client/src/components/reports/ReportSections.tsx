/**
 * A version's eleven sections in reading order, each under its numbered
 * heading. Checkpoint 3 shows a draft through this, and the reader a
 * published version; the bodies come from the section registry.
 */
import { REPORT_SECTIONS } from "@/shared/evaluation-report-outline";
import { SectionHeading, sectionAnchor } from "./report-parts";
import {
  REPORT_SECTION_BODIES,
  type ReportSectionProps,
} from "./report-section-registry";

export function ReportSections(props: ReportSectionProps) {
  return (
    <article className="space-y-10" data-testid="report-sections">
      {REPORT_SECTIONS.map(({ n, title }) => {
        const Body = REPORT_SECTION_BODIES[n];
        return (
          <section
            key={n}
            className="space-y-3"
            data-report-section={n}
            aria-labelledby={`${sectionAnchor(n)}-title`}
          >
            <SectionHeading n={n} title={title} />
            <Body {...props} />
          </section>
        );
      })}
    </article>
  );
}
