/**
 * Rules across an evaluation report's sections, and the values drafting
 * derives from them. Every reference resolves; a session is counted or
 * excluded, never both; the coverage and revision flags match the runs; and
 * the review record agrees with the findings and exclusions. A section a
 * swarm-only draft leaves null skips its rules.
 * `evaluationReportSchema` applies `checkEvaluationReportReferences`, and
 * producers set the derived flags with the helpers here.
 */
import type { z } from "zod";
import {
  EVALUATION_REPORT_BLOCKING_DISAGREEMENTS,
  EVALUATION_REPORT_CHECKPOINTS,
  EVALUATION_REPORT_VERDICT_SAMPLE_SIZE,
} from "./evaluation-report-vocabulary.js";
import { issue } from "./evaluation-report-template.js";
import type { EvaluationReport } from "./evaluation-report.js";

/** Whether a counted session ran one of the feature's goals. */
export function evaluationReportFeatureTested(
  caseIds: readonly string[],
  runs: readonly { caseId: string }[]
): boolean {
  const cases = new Set(caseIds);
  return runs.some((run) => cases.has(run.caseId));
}

/** Whether the launch and the sessions' turns saw more than one revision. */
export function evaluationReportRevisionChanged(revisions: {
  launch: { id: string } | null;
  clients: readonly { seen: readonly { id: string }[] }[];
}): boolean {
  const ids = new Set(
    revisions.clients.flatMap((client) => client.seen.map((ref) => ref.id))
  );
  if (revisions.launch) ids.add(revisions.launch.id);
  return ids.size > 1;
}

export type EvaluationReportPublishBlocker =
  | { code: "severity_missing"; findingId: string }
  | { code: "sample_unanswered"; runId: string }
  | { code: "sample_disagreements"; disagreements: number };

/**
 * What stops checkpoint 3 from publishing this draft: findings with no
 * severity, sampled verdicts with no answer, and too many disagreements.
 * Disagreements block until a new draft passes a fresh sample. A draft with
 * no review record has no sample to answer.
 */
export function evaluationReportPublishBlockers(
  report: Pick<EvaluationReport, "findings" | "review">
): EvaluationReportPublishBlocker[] {
  const blockers: EvaluationReportPublishBlocker[] = [];
  for (const finding of report.findings) {
    if (finding.severity === null) {
      blockers.push({ code: "severity_missing", findingId: finding.id });
    }
  }
  const sample = report.review?.verdictSample ?? [];
  for (const row of sample) {
    if (row.agrees === null) {
      blockers.push({ code: "sample_unanswered", runId: row.runId });
    }
  }
  const disagreements = sample.filter((row) => row.agrees === false).length;
  if (disagreements >= EVALUATION_REPORT_BLOCKING_DISAGREEMENTS) {
    blockers.push({ code: "sample_disagreements", disagreements });
  }
  return blockers;
}

type Path = (string | number)[];

/** Collects IDs, reporting each repeat. */
function uniqueIds(
  ctx: z.RefinementCtx,
  path: Path,
  values: readonly string[]
): Set<string> {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    if (seen.has(value)) issue(ctx, [...path, index], `Duplicate ID ${value}`);
    seen.add(value);
  });
  return seen;
}

function known(
  ctx: z.RefinementCtx,
  path: Path,
  value: string,
  ids: ReadonlySet<string>,
  what: string
): void {
  if (!ids.has(value)) issue(ctx, path, `Unknown ${what} ${value}`);
}

/** The cross-section rules `evaluationReportSchema` applies. */
export function checkEvaluationReportReferences(
  report: EvaluationReport,
  ctx: z.RefinementCtx
): void {
  const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);
  const clientIds = uniqueIds(ctx, ["clients"], ids(report.clients));
  const personaIds = uniqueIds(ctx, ["personas"], ids(report.personas));
  const caseIds = uniqueIds(ctx, ["cases"], ids(report.cases));
  const runIds = uniqueIds(ctx, ["runs"], ids(report.runs));
  uniqueIds(ctx, ["findings"], ids(report.findings));
  uniqueIds(ctx, ["conformance"], ids(report.conformance));
  const excludedIds = uniqueIds(
    ctx,
    ["exclusions"],
    report.exclusions.map((row) => row.runId)
  );
  const sessionIds = new Set([...runIds, ...excludedIds]);

  report.cases.forEach((row, i) => {
    if (row.personaId === null) return;
    known(ctx, ["cases", i, "personaId"], row.personaId, personaIds, "persona");
  });
  report.runs.forEach((run, i) => {
    known(ctx, ["runs", i, "caseId"], run.caseId, caseIds, "case");
    known(ctx, ["runs", i, "clientId"], run.clientId, clientIds, "client");
    if (excludedIds.has(run.id)) {
      issue(ctx, ["runs", i, "id"], `Run ${run.id} is counted and excluded`);
    }
  });

  checkCoverage(report, ctx, caseIds);

  report.toolErrors?.groups.forEach((group, i) => {
    const at: Path = ["toolErrors", "groups", i];
    known(ctx, [...at, "clientId"], group.clientId, clientIds, "client");
    const runId = group.example.runId;
    if (runId !== null) {
      known(ctx, [...at, "example", "runId"], runId, sessionIds, "run");
    }
  });

  checkRevisions(report, ctx, clientIds);

  const seeded = report.seeding.sessions;
  uniqueIds(
    ctx,
    ["seeding", "sessions"],
    seeded.map((row) => row.runId)
  );
  seeded.forEach((row, i) =>
    known(
      ctx,
      ["seeding", "sessions", i, "runId"],
      row.runId,
      sessionIds,
      "run"
    )
  );

  checkReview(report, ctx, sessionIds);
  report.findings.forEach((finding, i) => {
    const setByReviewer = report.review?.severities.some(
      (row) => row.findingId === finding.id
    );
    if (finding.severity === "Critical" && !setByReviewer) {
      issue(ctx, ["findings", i, "severity"], "Only a reviewer sets Critical");
    }
  });

  uniqueIds(
    ctx,
    ["notes"],
    report.notes.map((note) => note.code)
  );
  report.notes.forEach((note, i) => {
    if (note.code === "drafted_at_cutoff") {
      uniqueIds(ctx, ["notes", i, "waitingFor"], note.waitingFor);
    }
  });
}

function checkCoverage(
  report: EvaluationReport,
  ctx: z.RefinementCtx,
  caseIds: ReadonlySet<string>
): void {
  if (!report.coverage) return;
  const { sources, features } = report.coverage;
  const sourceIds = uniqueIds(
    ctx,
    ["coverage", "sources"],
    sources.map((row) => row.id)
  );
  uniqueIds(
    ctx,
    ["coverage", "features"],
    features.map((row) => row.id)
  );
  features.forEach((feature, i) => {
    const at: Path = ["coverage", "features", i];
    feature.sourceIds.forEach((ref, j) =>
      known(ctx, [...at, "sourceIds", j], ref, sourceIds, "source")
    );
    feature.caseIds.forEach((ref, j) =>
      known(ctx, [...at, "caseIds", j], ref, caseIds, "case")
    );
    const tested = evaluationReportFeatureTested(feature.caseIds, report.runs);
    if (feature.tested !== tested) {
      issue(ctx, [...at, "tested"], `A counted session ran it: ${tested}`);
    }
  });
}

function checkRevisions(
  report: EvaluationReport,
  ctx: z.RefinementCtx,
  clientIds: ReadonlySet<string>
): void {
  const { revisions } = report;
  if (!revisions) return;
  uniqueIds(
    ctx,
    ["revisions", "clients"],
    revisions.clients.map((row) => row.clientId)
  );
  revisions.clients.forEach((row, i) => {
    const at = ["revisions", "clients", i, "clientId"];
    known(ctx, at, row.clientId, clientIds, "client");
  });
  const seen = new Set(
    revisions.clients.flatMap((row) => row.seen.map((ref) => ref.id))
  );
  if (revisions.end === null ? seen.size > 0 : !seen.has(revisions.end.id)) {
    issue(ctx, ["revisions", "end"], "Not a revision the sessions saw");
  }
  if (revisions.changed !== evaluationReportRevisionChanged(revisions)) {
    issue(ctx, ["revisions", "changed"], "Doesn't match the revisions seen");
  }
}

function checkReview(
  report: EvaluationReport,
  ctx: z.RefinementCtx,
  sessionIds: ReadonlySet<string>
): void {
  const { review } = report;
  if (!review) return;
  const order = review.checkpoints.map((row) => row.checkpoint);
  if (
    order.length < 2 ||
    order.some((name, i) => name !== EVALUATION_REPORT_CHECKPOINTS[i])
  ) {
    issue(ctx, ["review", "checkpoints"], "Checkpoints 1 and 2 come first");
  }

  const sample = review.verdictSample;
  if (sample.length > EVALUATION_REPORT_VERDICT_SAMPLE_SIZE) {
    issue(ctx, ["review", "verdictSample"], "Sample is too large");
  }
  const judged = new Set(
    report.runs
      .filter((run) => run.status === "pass" || run.status === "fail")
      .map((run) => run.id)
  );
  // Every judged run is sampled when there are fewer than ten, so a review
  // can't skip the verdict check by sampling nothing.
  const needed = Math.min(EVALUATION_REPORT_VERDICT_SAMPLE_SIZE, judged.size);
  if (sample.length < needed) {
    issue(
      ctx,
      ["review", "verdictSample"],
      `Sample needs ${needed} judged runs`
    );
  }
  uniqueIds(
    ctx,
    ["review", "verdictSample"],
    sample.map((row) => row.runId)
  );
  sample.forEach((row, i) => {
    const at = ["review", "verdictSample", i, "runId"];
    known(ctx, at, row.runId, judged, "judged run");
  });

  const flagged = review.flaggedSessions;
  uniqueIds(
    ctx,
    ["review", "flaggedSessions"],
    flagged.map((row) => row.runId)
  );
  flagged.forEach((row, i) => {
    const at = ["review", "flaggedSessions", i, "runId"];
    known(ctx, at, row.runId, sessionIds, "run");
  });

  uniqueIds(
    ctx,
    ["review", "exclusions"],
    review.exclusions.map((row) => row.runId)
  );
  review.exclusions.forEach((row, i) => {
    const match = report.exclusions.find((e) => e.runId === row.runId);
    if (match?.category !== row.category) {
      issue(
        ctx,
        ["review", "exclusions", i],
        `No such exclusion: ${row.runId}`
      );
    }
  });

  uniqueIds(
    ctx,
    ["review", "severities"],
    review.severities.map((row) => row.findingId)
  );
  review.severities.forEach((row, i) => {
    const finding = report.findings.find((f) => f.id === row.findingId);
    if (finding?.severity !== row.severity) {
      issue(ctx, ["review", "severities", i], "Finding has another severity");
    }
  });
}
