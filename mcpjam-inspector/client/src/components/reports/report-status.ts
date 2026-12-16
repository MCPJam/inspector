/**
 * What a report's step means on screen: its status, where each numbered
 * section stands, and the steps the activity rail lists. Pure, so every state
 * can be tested without rendering.
 */
import { formatDate } from "@/lib/utils";
import type { ReportSectionNumber } from "@/shared/evaluation-report-outline";
import type { ReportBadgeTone } from "./ReportStatusBadge";
import type {
  ReportPeople,
  ReportStep,
  ReportSummary,
  ReportView,
} from "./report-api";

export const CHECKPOINT_NUMBER: Partial<Record<ReportStep, 1 | 2 | 3>> = {
  inventory_review: 1,
  goals_review: 2,
  report_review: 3,
};

/** When a time is shown: today's as a clock time, older ones with the date. */
export function formatWhen(at: number, now = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now);
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  return formatDate(date, sameDay ? "HH:mm" : "MMM d, HH:mm");
}

export type ReportStatusView = {
  label: string;
  tone: ReportBadgeTone;
  busy?: boolean;
};

/** The report's status, as the list and the report header show it. */
export function reportStatus(
  report: Pick<ReportSummary, "step" | "launchError"> & {
    launch?: ReportView["launch"];
  },
): ReportStatusView {
  switch (report.step) {
    case "coverage":
      return { label: "Searching", tone: "pending", busy: true };
    case "inventory_review":
    case "goals_review":
    case "report_review":
      return { label: "Needs review", tone: "warning" };
    case "generation":
      return { label: "Drafting goals", tone: "pending", busy: true };
    case "launching":
      return report.launch?.error || report.launchError
        ? { label: "Launch failed", tone: "danger" }
        : { label: "Starting runs", tone: "pending", busy: true };
    case "running":
      return { label: "Running", tone: "pending", busy: true };
    case "drafting":
      return { label: "Drafting", tone: "pending", busy: true };
    case "published":
      return { label: "Published", tone: "success" };
    case "failed":
      return { label: "Failed", tone: "danger" };
    case "cancelled":
      return { label: "Cancelled", tone: "neutral" };
  }
}

/** One short line under the status: which checkpoint, or what the step is doing. */
export function reportStatusDetail(
  report: Pick<ReportSummary, "step">,
): string | undefined {
  const checkpoint = CHECKPOINT_NUMBER[report.step];
  if (checkpoint) return `Checkpoint ${checkpoint} of 3`;
  if (report.step === "coverage") return "Coverage search";
  if (report.step === "generation") return "Personas and goals";
  return undefined;
}

// ── The numbered sections ───────────────────────────────────────────────

export const COVERAGE_SECTION: ReportSectionNumber = 6;
export const PERSONAS_SECTION: ReportSectionNumber = 7;

export type SectionState = {
  label: string;
  tone: "active" | "done" | "waiting";
  /** The section is on the page now, so the contents rail links to it. */
  onPage: boolean;
};

export const RESULTS_SECTION: ReportSectionNumber = 2;
export const CONFORMANCE_SECTION: ReportSectionNumber = 8;
export const REVISION_SECTION: ReportSectionNumber = 9;
/** The sections the runs view draws from the launch until the draft is ready. */
const RUN_SECTIONS: number[] = [
  RESULTS_SECTION,
  CONFORMANCE_SECTION,
  REVISION_SECTION,
];

/** Where each section stands at the report's current step. */
export function sectionState(
  step: ReportStep,
  n: number,
  reached: ReportStep = step,
): SectionState {
  const waiting: SectionState = {
    label: "Waiting",
    tone: "waiting",
    onPage: false,
  };
  const written: SectionState = {
    label: "Written",
    tone: "done",
    onPage: false,
  };
  const active = (label: string, onPage: boolean): SectionState => ({
    label,
    tone: "active",
    onPage,
  });
  switch (step) {
    case "coverage":
      return n === COVERAGE_SECTION ? active("Writing", true) : waiting;
    case "inventory_review":
      return n === COVERAGE_SECTION ? active("In review", true) : waiting;
    case "generation":
      if (n === COVERAGE_SECTION) return { ...written, onPage: true };
      return n === PERSONAS_SECTION ? active("Writing", true) : waiting;
    case "goals_review":
      if (n === COVERAGE_SECTION) return written;
      return n === PERSONAS_SECTION ? active("In review", true) : waiting;
    case "launching":
    case "running":
      if (n === COVERAGE_SECTION || n === PERSONAS_SECTION) return written;
      return RUN_SECTIONS.includes(n) ? active("Writing", true) : waiting;
    case "drafting":
      if (RUN_SECTIONS.includes(n)) return { ...written, onPage: true };
      return n === COVERAGE_SECTION || n === PERSONAS_SECTION
        ? written
        : active("Writing", false);
    // From here the whole document is on the page, under the anchors the shell draws.
    case "report_review":
      return { label: "Draft", tone: "done", onPage: true };
    case "published":
      return { label: "", tone: "done", onPage: true };
    case "failed":
    case "cancelled": {
      // What the report reached before it stopped stays written; the rest never will be.
      const before = sectionState(reached, n);
      return before.tone === "done"
        ? { ...before, onPage: false }
        : { label: "Not written", tone: "waiting", onPage: false };
    }
  }
}

// ── The steps the activity rail lists ───────────────────────────────────

export type StepState = "done" | "current" | "upcoming" | "failed" | "warning";

export type StepRow = { title: string; meta?: string; state: StepState };

const STEP_ROWS: { title: string; steps: ReportStep[] }[] = [
  { title: "Search the product's website", steps: ["coverage"] },
  { title: "Checkpoint 1: inventory", steps: ["inventory_review"] },
  { title: "Draft personas and goals", steps: ["generation"] },
  { title: "Checkpoint 2: personas and goals", steps: ["goals_review"] },
  { title: "Swarm and conformance runs", steps: ["launching", "running"] },
  { title: "Draft the report", steps: ["drafting"] },
  { title: "Checkpoint 3: draft", steps: ["report_review"] },
  { title: "Publish", steps: ["published"] },
];

/** The step a failed or cancelled report had reached. */
export function reachedStep(
  report: Pick<ReportView, "step" | "failure" | "cancellation" | "history">,
): ReportStep {
  if (report.step === "failed" && report.failure) return report.failure.step;
  if (report.step === "cancelled" && report.cancellation)
    return report.cancellation.step;
  if (report.step !== "failed" && report.step !== "cancelled")
    return report.step;
  const entered = report.history.filter(
    (entry) => entry.step !== "failed" && entry.step !== "cancelled",
  );
  return entered[entered.length - 1]?.step ?? "coverage";
}

function approvalMeta(
  report: ReportView,
  step: ReportStep,
  people: ReportPeople,
  now: number,
) {
  const approval = report.approvals.find((entry) => entry.step === step);
  if (!approval) return undefined;
  const name = people.nameOf(approval.approvedBy);
  const when = formatWhen(approval.approvedAt, now);
  return name ? `Approved by ${name}, ${when}` : `Approved ${when}`;
}

function searchMeta(report: ReportView, now: number): string | undefined {
  const sources = report.sources ?? [];
  const read = sources.filter((source) => source.status === "read").length;
  const pages = (count: number) => `${count} ${count === 1 ? "page" : "pages"}`;
  if (report.step === "coverage") {
    const started = `Started ${formatWhen(report.stepStartedAt, now)}.`;
    return sources.length > 0
      ? `${started} ${pages(read)} read so far.`
      : started;
  }
  const inventory = report.inventory;
  if (!inventory) return undefined;
  const when = formatWhen(inventory.writtenAt, now);
  switch (inventory.outcome) {
    case "by_hand":
      return `${when}. The search couldn't run.`;
    case "partial":
      return sources.length > 0
        ? `${when}. Read ${read} of ${pages(sources.length)}.`
        : `${when}. Not every page was read.`;
    case "complete":
      return sources.length > 0 ? `${when}. Read ${pages(read)}.` : `${when}.`;
  }
}

/** The activity rail's step list for a report. */
export function reportStepRows(
  report: ReportView,
  people: ReportPeople,
  now = Date.now(),
): StepRow[] {
  const reached = reachedStep(report);
  const at = STEP_ROWS.findIndex((row) => row.steps.includes(reached));
  const launchFailed =
    report.step === "launching" && Boolean(report.launch?.error);
  const waiting = (state: StepState) =>
    state === "current" ? "Waiting for your review" : undefined;
  return STEP_ROWS.map((row, index): StepRow => {
    let state: StepState =
      index < at ? "done" : index === at ? "current" : "upcoming";
    if (index === at && (launchFailed || report.step === "failed"))
      state = "failed";
    if (index === at && report.step === "cancelled") state = "upcoming";
    if (index === at && report.step === "published") state = "done";
    let meta: string | undefined;
    switch (index) {
      case 0:
        meta = searchMeta(report, now);
        if (
          state === "done" &&
          report.inventory &&
          report.inventory.outcome !== "complete"
        ) {
          state = "warning";
        }
        break;
      case 1:
        meta =
          approvalMeta(report, "inventory_review", people, now) ??
          waiting(state);
        break;
      case 3:
        meta =
          approvalMeta(report, "goals_review", people, now) ?? waiting(state);
        break;
      case 4:
        if (launchFailed) meta = "Check the launch details, then try starting the runs again.";
        break;
      case 6:
        meta =
          approvalMeta(report, "report_review", people, now) ?? waiting(state);
        break;
    }
    if (index === at && report.step === "failed")
      meta = report.failure?.reason ?? meta;
    return { title: row.title, meta, state };
  });
}
