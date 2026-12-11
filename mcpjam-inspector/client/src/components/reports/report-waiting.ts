/**
 * What a report waits for before its draft, line by line. The draft is
 * written once the swarm run ends and its grading, findings and session
 * analysis finish, or at the cut-off with whatever exists. Pure, so every
 * state can be tested without rendering.
 */
import {
  EVALUATION_REPORT_WAITING_FOR,
  type EvaluationReportWaitingFor,
} from "@mcpjam/sdk/contract";
import type { SwarmRunView } from "@/lib/swarm-run-view";
import type { ReportView } from "./report-api";
import { formatWhen } from "./report-status";

/**
 * Hours after the runs start when drafting begins with what exists. The
 * backend's sweep owns the rule; the product spec proposes 24 hours.
 */
export const DRAFT_CUTOFF_HOURS = 24;

/**
 * `active`: still going. `waiting`: not checked until the swarm run ends.
 * `missing`: still going at the cut-off, so the draft says it's missing.
 */
export type WaitState = "done" | "active" | "waiting" | "missing";

export type WaitLine = {
  key: EvaluationReportWaitingFor | "draft";
  title: string;
  state: WaitState;
  detail: string;
};

const TITLES: Record<EvaluationReportWaitingFor, string> = {
  runs: "Swarm run",
  judge: "Goal grading",
  findings: "Findings",
  analysis: "Session analysis",
};

const ACTIVE: Record<EvaluationReportWaitingFor, string> = {
  runs: "Sessions are still running.",
  judge: "The judge is still grading sessions.",
  findings: "Findings and insights are still being written.",
  analysis: "Some sessions are still being analyzed.",
};

/**
 * What is pending: the report's own `waitingFor` when the backend sends it.
 * Without it, only whether the swarm run ended, from the swarm run itself;
 * `checked` is false while the lines after it haven't been checked.
 */
function pendingNow(
  report: ReportView,
  swarm: SwarmRunView | null | undefined,
): { pending: ReadonlySet<EvaluationReportWaitingFor>; checked: boolean } {
  if (Array.isArray(report.waitingFor)) {
    const pending = new Set(report.waitingFor);
    return { pending, checked: !pending.has("runs") };
  }
  // Drafting started, and nothing says it started at the cut-off.
  if (report.step === "drafting") return { pending: new Set(), checked: true };
  return {
    pending: new Set(swarm?.settled ? [] : ["runs"]),
    checked: false,
  };
}

/** The finished sessions, once the swarm run has any. */
function sessionsDetail(swarm: SwarmRunView | null | undefined) {
  if (!swarm || swarm.totals.sessions.total === 0) return undefined;
  const { succeeded, errored, rateLimited, total } = swarm.totals.sessions;
  return `${succeeded + errored + rateLimited} of ${total} sessions finished.`;
}

/** When drafting starts at the latest; null before the runs start. */
export function draftCutoff(report: ReportView): number | null {
  const started = report.launch?.launchedAt;
  return started ? started + DRAFT_CUTOFF_HOURS * 60 * 60 * 1000 : null;
}

/** The lines for a report in `running` or `drafting`, ending with the draft. */
export function waitLines(
  report: ReportView,
  swarm: SwarmRunView | null | undefined,
  now = Date.now(),
): WaitLine[] {
  const drafting = report.step === "drafting";
  const { pending, checked } = pendingNow(report, swarm);
  const lines = EVALUATION_REPORT_WAITING_FOR.map((key): WaitLine => {
    const title = TITLES[key];
    const done = (detail = "Finished."): WaitLine => ({
      key,
      title,
      state: "done",
      detail,
    });
    if (drafting) {
      // What was still pending when drafting started was missing at the cut-off.
      return pending.has(key)
        ? {
            key,
            title,
            state: "missing",
            detail: "Not finished at the cut-off. The draft says so.",
          }
        : done();
    }
    if (key === "runs") {
      if (pending.has("runs")) {
        return {
          key,
          title,
          state: "active",
          detail: sessionsDetail(swarm) ?? ACTIVE.runs,
        };
      }
      return done(
        report.runsSettledAt
          ? `Ended at ${formatWhen(report.runsSettledAt, now)}.`
          : "Ended.",
      );
    }
    if (!checked) {
      return {
        key,
        title,
        state: "waiting",
        detail: pending.has("runs")
          ? "Checked when the swarm run ends."
          : "Checked before drafting starts.",
      };
    }
    return pending.has(key)
      ? { key, title, state: "active", detail: ACTIVE[key] }
      : done();
  });
  return [
    ...lines,
    drafting
      ? { key: "draft", title: "Draft", state: "active", detail: "Writing." }
      : {
          key: "draft",
          title: "Draft",
          state: "waiting",
          detail: "Written when everything above is finished.",
        },
  ];
}
