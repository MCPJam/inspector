/** The coverage search while it runs: time used, and links as they are read. */
import { Progress } from "@mcpjam/design-system/progress";
import { useSwarmClock } from "@/components/swarms/use-swarm-clock";
import {
  COVERAGE_PAGE_LIMIT,
  COVERAGE_SECONDS,
  type ReportView,
} from "./report-api";
import { linkLabel } from "./report-format";
import {
  Prose,
  SectionHeading,
  SourcesTable,
  SubHeading,
} from "./report-parts";
import { COVERAGE_SECTION } from "./report-status";

export function SearchProgress({ report }: { report: ReportView }) {
  // Ticks once a second until the search's time limit has passed.
  const now = useSwarmClock(
    report.stepStartedAt + (COVERAGE_SECONDS + 1) * 1000,
  );
  const elapsed = Math.max(0, Math.floor((now - report.stepStartedAt) / 1000));
  const shown = Math.min(elapsed, COVERAGE_SECONDS);
  const sources = report.sources ?? [];
  const read = sources.filter((source) => source.status === "read").length;
  return (
    <section className="space-y-4" data-testid="search-progress">
      <SectionHeading n={COVERAGE_SECTION} title="Coverage" status="Writing" />
      <Prose>
        MCPJam is searching for {report.productName} and reading{" "}
        {linkLabel(report.website)}, then maps each feature to the UI, the API
        and the MCP server. The search reads at most {COVERAGE_PAGE_LIMIT} pages
        and stops at {COVERAGE_SECONDS} seconds.
      </Prose>
      <div className="flex items-center gap-3">
        <Progress
          value={(shown / COVERAGE_SECONDS) * 100}
          className="h-1.5 flex-1"
          aria-label="Search time used"
        />
        <span
          className="shrink-0 text-xs tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          {elapsed >= COVERAGE_SECONDS
            ? "Finishing the search"
            : `${shown} s of ${COVERAGE_SECONDS} s`}
        </span>
      </div>
      <SubHeading>
        Links
        {sources.length > 0 ? (
          <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">
            {read} of {sources.length} read
          </span>
        ) : null}
      </SubHeading>
      {sources.length > 0 ? (
        <SourcesTable sources={sources} />
      ) : (
        <p className="text-sm text-muted-foreground">
          No links yet. They appear here as they're read.
        </p>
      )}
    </section>
  );
}
