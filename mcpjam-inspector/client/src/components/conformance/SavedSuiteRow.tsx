/** One suite of a saved conformance run, drawn the way the live panel draws it. */
import { useState, type ReactNode } from "react";
import {
  savedNotApplicableSubtitle,
  SUITE_COPY,
  SuiteRow,
  VerdictBadge,
} from "./conformance-ui";
import { CatalogList } from "./ConformanceCheckRows";
import { SuiteReportCases } from "./ConformanceSavedChecks";
import type { LoadReport, SavedReportCase } from "./use-saved-run-reports";
import { suiteCatalog } from "./conformance-catalogs";

export type SavedSuiteReport = {
  suiteKind: string;
  status: string;
  outcome: string | null;
  incompleteReason: string | null;
  score: number | null;
  applicable: number;
  passed: number;
  failed: number;
  couldNotRun: number;
  revision?: string;
  reportUrl?: string | null;
};

/** One suite of a saved run, in the same row the live panel uses. */
export function SavedSuiteRow({
  report,
  runSettled,
  cases,
  loadReport,
}: {
  report: SavedSuiteReport;
  /** The run as a whole is over, so an unsettled suite will never finish. */
  runSettled: boolean;
  /** Checks already in hand, as in a shared artifact; skips the fetch. */
  cases?: SavedReportCase[];
  /** Shares the page's fetch of this report. */
  loadReport?: LoadReport;
}) {
  return (
    <SavedSuiteRowView report={report} runSettled={runSettled}>
      {(opened) => !runSettled && !report.reportUrl && report.status === "running" ? (
        <p role="status" className="py-2 pl-7 text-sm text-muted-foreground">Waiting for the first result…</p>
      ) : (
        <SuiteReportCases
          key={report.revision}
          suiteKind={report.suiteKind}
          reportUrl={report.reportUrl}
          loadReport={loadReport}
          inlineCases={cases}
          incompleteReason={report.incompleteReason}
          load={opened}
        />
      )}
    </SavedSuiteRowView>
  );
}

/**
 * The row from a suite's saved result, around checks the caller draws.
 * `children` learns whether the row has been opened, so a caller that
 * fetches the checks can wait until someone looks.
 */
export function SavedSuiteRowView({
  report,
  runSettled,
  children,
}: {
  report: SavedSuiteReport;
  /** The run as a whole is over, so an unsettled suite will never finish. */
  runSettled: boolean;
  children: (opened: boolean) => ReactNode;
}) {
  const copy = SUITE_COPY[report.suiteKind as keyof typeof SUITE_COPY] ?? {
    title: report.suiteKind,
    description: "",
  };
  const settled = report.status === "completed" || report.status === "failed";
  // Runs saved before the not-applicable OAuth upload was fixed left that
  // suite at "running" forever; once the run is over, say so plainly.
  const noResult = !settled && report.status !== "skipped" && runSettled;
  const notApplicable =
    report.status === "skipped" ||
    (settled && report.outcome !== "incomplete" && report.score == null && report.applicable === 0);
  const absentApps =
    report.suiteKind === "apps" &&
    report.status === "completed" &&
    report.outcome === "passed" &&
    report.score == null &&
    report.applicable === 0;
  const [override, setOverride] = useState<boolean | null>(null);
  // A suite that did not apply stays shut but still opens on click, to its
  // list of checks.
  const expanded =
    !noResult &&
    (override ??
      (!notApplicable &&
        (report.outcome === "failed" || report.outcome === "incomplete")));

  const badge = noResult ? (
    <VerdictBadge label="NO RESULT" tone="neutral" />
  ) : notApplicable ? (
    <VerdictBadge label="NOT APPLICABLE" tone="neutral" />
  ) : !settled ? (
    <VerdictBadge label="RUNNING" tone="neutral" spinning />
  ) : report.outcome === "failed" ? (
    <VerdictBadge label="FAILED" tone="danger" />
  ) : report.outcome === "incomplete" ? (
    <VerdictBadge label="INCOMPLETE" tone="warning" />
  ) : (
    <VerdictBadge label="PASSED" tone="success" />
  );

  return (
    <SuiteRow
      title={copy.title}
      subtitle={
        noResult
          ? "This suite did not report a result for this run."
          : notApplicable
            ? savedNotApplicableSubtitle(report, copy.title)
            : copy.description
      }
      badge={badge}
      score={
        report.score == null
          ? null
          : {
              score: report.score,
              passed: report.passed,
              applicable: report.applicable,
            }
      }
      expanded={expanded}
      collapsible={!noResult}
      onToggle={() => setOverride(!expanded)}
    >
      {notApplicable ? (
        <CatalogList
          catalog={suiteCatalog(report.suiteKind)}
          note={
            report.status === "skipped"
              ? ". Not run."
              : absentApps
                ? "."
                : ". None apply to this server."
          }
        />
      ) : (
        children(expanded || override !== null)
      )}
    </SuiteRow>
  );
}
