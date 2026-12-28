import { useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import type { EvaluationReport } from "@mcpjam/sdk/contract";
import {
  sessionDidNotRun,
  sessionNames,
} from "@/shared/evaluation-report-sections";
import {
  EvidenceLink,
  ReportTable,
  type ReportSectionBodyProps,
} from "./section-parts";

const VERDICT = {
  pass: "Passed",
  fail: "Failed",
  error: "Errored",
  not_graded: "Not graded",
  judge_error: "Judge error",
} satisfies Record<EvaluationReport["runs"][number]["status"], string>;

const PAGE_SIZE = 25;

/** The individual verdicts behind the aggregates. Only render rows while open. */
export function SessionVerdicts({
  document: report,
  projectId,
}: ReportSectionBodyProps) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  if (!report.runs.length) return null;
  const start = page * PAGE_SIZE;
  const goals = new Map(report.cases.map((goal) => [goal.id, goal.title]));
  const names = sessionNames(report);
  return (
    <details
      className="mt-4"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-sm font-medium">
        Session verdicts ({report.runs.length})
      </summary>
      {open && (
        <div className="mt-2 space-y-2">
          <ReportTable
            label="Session verdicts"
            columns={[
              { head: "Session" },
              { head: "Goal" },
              { head: "Verdict" },
              { head: "Judge assessment" },
            ]}
            rows={report.runs.slice(start, start + PAGE_SIZE).map((run) => ({
              key: run.id,
              cells: [
                <EvidenceLink
                  projectId={projectId}
                  links={run.links}
                  kind="session"
                >
                  {names.get(run.id) ?? "Open session"}
                </EvidenceLink>,
                goals.get(run.caseId),
                sessionDidNotRun(run) ? "Didn't run" : VERDICT[run.status],
                sessionDidNotRun(run)
                  ? "No assessment"
                  : run.judge.assessment || run.judge.reason || "No assessment",
              ],
            }))}
          />
          {report.runs.length > PAGE_SIZE && (
            <nav
              aria-label="Session verdict pages"
              className="flex items-center gap-3"
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page === 0}
                onClick={() => setPage(page - 1)}
              >
                Previous
              </Button>
              <span className="text-xs">
                {start + 1}–{Math.min(start + PAGE_SIZE, report.runs.length)} of{" "}
                {report.runs.length}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={start + PAGE_SIZE >= report.runs.length}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </nav>
          )}
        </div>
      )}
    </details>
  );
}
