/**
 * Checkpoint 3's answers, kept on the page until they're sent: the reviewer's
 * call on each sampled verdict, what happens to each flagged session, and a
 * severity for each finding the draft left without one. The contract's
 * publish rules decide what still blocks publishing.
 */
import {
  EVALUATION_REPORT_BLOCKING_DISAGREEMENTS,
  EVALUATION_REPORT_VERDICT_SAMPLE_SIZE,
  evaluationReportPublishBlockers,
  type EvaluationReport,
  type EvaluationReportFinding,
  type EvaluationReportLink,
  type EvaluationReportPublishBlocker,
  type EvaluationReportRun,
  type EvaluationReportSeverity,
} from "@mcpjam/sdk/contract";
import type { ReviewBody } from "./report-api";
import { countOf } from "./report-format";

export type VerdictAnswer = { agrees: boolean; note: string };
export type FlagDecision = "exclude" | "keep";

export type ReviewAnswers = {
  verdicts: Readonly<Record<string, VerdictAnswer>>;
  flags: Readonly<Record<string, FlagDecision>>;
  severities: Readonly<Record<string, EvaluationReportSeverity>>;
};

export const NO_ANSWERS: ReviewAnswers = {
  verdicts: {},
  flags: {},
  severities: {},
};

/** A sampled or flagged session, named as the page shows it. */
export type ReviewSession = {
  runId: string;
  run: EvaluationReportRun | undefined;
  goal: string;
  client: string;
  persona: string | null;
  session: EvaluationReportLink | undefined;
};

export type ReviewSummary = {
  sample: (ReviewSession & { answer: VerdictAnswer | undefined })[];
  flagged: (ReviewSession & {
    reason: string;
    decision: FlagDecision | undefined;
  })[];
  /** Findings the draft left without a severity. */
  unrated: (EvaluationReportFinding & {
    chosen: EvaluationReportSeverity | undefined;
  })[];
  disagreements: number;
  /** Too many disagreements: this draft can't be published. */
  blocked: boolean;
  /** Items still waiting for an answer. */
  pending: number;
};

/** The longest note or reason `continue_report` takes. */
const NOTE_LIMIT = 1000;

function sessionOf(document: EvaluationReport, runId: string): ReviewSession {
  const run = document.runs.find((row) => row.id === runId);
  const testCase = document.cases.find((row) => row.id === run?.caseId);
  const client = document.clients.find((row) => row.id === run?.clientId);
  const persona = document.personas.find(
    (row) => row.id === testCase?.personaId,
  );
  return {
    runId,
    run,
    // The contract checks that every reference resolves; IDs are a fallback.
    goal: testCase?.title ?? run?.caseId ?? runId,
    client: client?.name ?? run?.clientId ?? runId,
    persona: persona?.name ?? null,
    session: run?.links.find((link) => link.kind === "session"),
  };
}

export function summarizeReview(
  document: EvaluationReport,
  answers: ReviewAnswers,
): ReviewSummary {
  const review = document.review;
  const sample = (review?.verdictSample ?? []).map((row) => ({
    ...sessionOf(document, row.runId),
    answer: answers.verdicts[row.runId],
  }));
  const flagged = (review?.flaggedSessions ?? []).map((row) => ({
    ...sessionOf(document, row.runId),
    reason: row.reason,
    decision: answers.flags[row.runId],
  }));
  const unrated = document.findings
    .filter((finding) => finding.severity === null)
    .map((finding) => ({ ...finding, chosen: answers.severities[finding.id] }));
  const disagreements = sample.filter(
    ({ answer }) => answer?.agrees === false,
  ).length;
  return {
    sample,
    flagged,
    unrated,
    disagreements,
    blocked: disagreements >= EVALUATION_REPORT_BLOCKING_DISAGREEMENTS,
    pending:
      sample.filter(({ answer }) => !answer).length +
      flagged.filter(({ decision }) => !decision).length +
      unrated.filter(({ chosen }) => !chosen).length,
  };
}

/**
 * Why the draft can't be published yet, first reason first. The contract's
 * rules apply to the draft with these answers in it; a flagged session also
 * needs a decision, so none is counted or left out without one.
 */
export function reviewBlockers(
  document: EvaluationReport,
  summary: ReviewSummary,
): string[] {
  const chosen = new Map(summary.unrated.map((row) => [row.id, row.chosen]));
  const answered = evaluationReportPublishBlockers({
    findings: document.findings.map((finding) => ({
      ...finding,
      severity: finding.severity ?? chosen.get(finding.id) ?? null,
    })),
    review: document.review && {
      ...document.review,
      verdictSample: summary.sample.map(({ runId, answer }) => ({
        runId,
        agrees: answer?.agrees ?? null,
        note: null,
      })),
    },
  });
  const count = (code: EvaluationReportPublishBlocker["code"]) =>
    answered.filter((blocker) => blocker.code === code).length;
  const blockers: string[] = [];
  if (count("sample_disagreements") > 0) {
    blockers.push(
      `With ${EVALUATION_REPORT_BLOCKING_DISAGREEMENTS} or more disagreements, this draft can't be published. Re-draft it instead.`,
    );
  }
  const excluded = new Set(
    summary.flagged
      .filter((row) => row.decision === "exclude")
      .map((row) => row.runId),
  );
  if (excluded.size) {
    const judged = document.runs.filter(
      (run) =>
        !excluded.has(run.id) &&
        (run.status === "pass" || run.status === "fail"),
    );
    const remaining = summary.sample.filter((row) => !excluded.has(row.runId));
    if (
      remaining.length <
      Math.min(EVALUATION_REPORT_VERDICT_SAMPLE_SIZE, judged.length)
    ) {
      blockers.push(
        "Re-draft to review a replacement for the excluded verdict.",
      );
    }
  }
  const unanswered = count("sample_unanswered");
  if (unanswered > 0) {
    blockers.push(`Answer ${countOf(unanswered, "sampled verdict")}.`);
  }
  const undecided = summary.flagged.filter(({ decision }) => !decision).length;
  if (undecided > 0) {
    blockers.push(`Keep or exclude ${countOf(undecided, "flagged session")}.`);
  }
  const unrated = count("severity_missing");
  if (unrated > 0) {
    blockers.push(`Set a severity for ${countOf(unrated, "finding")}.`);
  }
  return blockers;
}

function clip(text: string): string {
  return text.trim().slice(0, NOTE_LIMIT);
}

/**
 * The `review` edit `continue_report` takes. Approving sends every answer; a
 * re-draft keeps the exclusions and severities, and its new draft has a new
 * sample to answer. Undefined when there is nothing to send.
 */
export function reviewBody(
  summary: ReviewSummary,
  action: "approve" | "redraft",
): ReviewBody | undefined {
  const verdicts =
    action === "approve"
      ? summary.sample.flatMap(({ runId, answer }) => {
          if (!answer) return [];
          const note = clip(answer.note);
          return [{ runId, agrees: answer.agrees, ...(note ? { note } : {}) }];
        })
      : [];
  const exclusions = summary.flagged.flatMap(({ runId, reason, decision }) =>
    decision === "exclude"
      ? [{ runId, category: "test_setup" as const, reason: clip(reason) }]
      : [],
  );
  const severities = summary.unrated.flatMap(({ id, chosen }) =>
    chosen ? [{ findingId: id, severity: chosen }] : [],
  );
  const body: ReviewBody = {
    ...(verdicts.length > 0 ? { verdicts } : {}),
    ...(exclusions.length > 0 ? { exclusions } : {}),
    ...(severities.length > 0 ? { severities } : {}),
  };
  return Object.keys(body).length > 0 ? body : undefined;
}
