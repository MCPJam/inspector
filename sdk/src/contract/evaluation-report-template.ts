/**
 * The evaluation report's template sections: schema 6 of the team's report
 * template, ported for swarm runs, and the building blocks every contract
 * file shares. Each section says what a swarm-only draft may leave empty
 * until drafting fills it. The document that holds them is
 * `evaluation-report.ts`.
 */
import { z } from "zod";
import {
  EVALUATION_REPORT_CHECK_STATUSES,
  EVALUATION_REPORT_CLIENT_ICONS,
  EVALUATION_REPORT_EXCLUSION_CATEGORIES,
  EVALUATION_REPORT_INSTRUMENTS,
  EVALUATION_REPORT_JUDGE_STATUSES,
  EVALUATION_REPORT_LINK_KINDS,
  EVALUATION_REPORT_RUN_STATUSES,
  EVALUATION_REPORT_SEVERITIES,
  EVALUATION_REPORT_STAGES,
  EVALUATION_REPORT_WRITE_PREPARATIONS,
  type EvaluationReportJudgeStatus,
  type EvaluationReportRunStatus,
} from "./evaluation-report-vocabulary.js";

// ── Building blocks ─────────────────────────────────────────────────────────

/** The template's item ID; report-local, often the product ID itself. */
export const itemId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/);
/** A product ID, as the product stores it. */
export const productId = z.string().regex(/^\S{1,200}$/);
export const text = z.string().max(100_000);
export const filled = text.regex(/\S/);
export const count = z.number().int().nonnegative();
const unit = z.number().min(0).max(1);
/** Epoch milliseconds. */
export const time = z.number().int().nonnegative();
export const httpUrl = z
  .string()
  .max(2_048)
  .regex(/^https?:\/\/[^\s]+$/);
const labelValues = z.array(z.object({ label: text, value: text }).strict());

export const evaluationReportLinkSchema = z
  .object({ kind: z.enum(EVALUATION_REPORT_LINK_KINDS), id: productId })
  .strict();
/** Product links: the run, session, finding or check an item came from. */
export const links = z.array(evaluationReportLinkSchema);

/** Who approved or decided, copied when they did. */
export const evaluationReportActorSchema = z
  .object({ userId: productId, name: text.nullable() })
  .strict();

export function issue(
  ctx: z.RefinementCtx,
  path: (string | number)[],
  message: string
): void {
  ctx.addIssue({ code: "custom", path, message });
}

// ── Template sections ───────────────────────────────────────────────────────

/** The report's header. A swarm-only draft may leave `workflowTypes` empty. */
export const evaluationReportHeaderSchema = z
  .object({
    /** The product under test, as named when the report was created. */
    organization: text,
    serverName: text,
    serverUrl: z.string().regex(/^https?:\/\/[^\s]+$/),
    /** The product's website, as given when the report was created. */
    website: httpUrl,
    measured: text,
    /** The template's one-line coverage statement; the inventory is `coverage`. */
    coverage: text,
    instruments: z.array(
      z
        .object({
          name: z.enum(EVALUATION_REPORT_INSTRUMENTS),
          version: z.string().max(80).regex(/^\S+$/).nullable(),
        })
        .strict()
    ),
    workflowTypes: z.array(
      z
        .string()
        .max(100)
        .regex(/^\S(?:[^\r\n]*\S)?$/)
    ),
    /** The server, swarm, swarm run and conformance run. */
    links,
  })
  .strict();

/**
 * A swarm target: one client with its model, from one environment. `version`
 * and `protocolVersion` are null when the sessions didn't record them.
 */
export const evaluationReportClientSchema = z
  .object({
    id: itemId,
    name: text,
    icon: z.enum(EVALUATION_REPORT_CLIENT_ICONS),
    modelLabel: text,
    model: text,
    version: text.nullable(),
    protocolVersion: text.nullable(),
    links,
  })
  .strict();

export const evaluationReportPersonaSchema = z
  .object({ id: itemId, name: text, role: text, context: text, links })
  .strict();

/**
 * A goal the swarm ran, in the template's case shape. A swarm goal has no
 * fixed prompt, so `prompt` is null, and `forbiddenTools` is empty.
 */
export const evaluationReportCaseSchema = z
  .object({
    id: itemId,
    title: text,
    personaId: itemId.nullable(),
    goal: text,
    prompt: text.nullable(),
    /** What the judge looks for; null when the goal states nothing. */
    expectedOutcome: text.nullable(),
    forbiddenTools: z.array(text),
    requiresWrite: z.boolean(),
    links,
  })
  .strict();

/**
 * The template's judge fields plus the goal judge's own result. `status` is
 * the judge's; the run's `status` maps it (see `evaluationReportRunStatus`).
 */
export const evaluationReportJudgeSchema = z
  .object({
    score: unit.nullable(),
    threshold: unit.nullable(),
    /** The judge's explanation, or empty when it gave none. */
    assessment: text,
    /** Who graded, as the reader shows it. */
    source: text,
    status: z.enum(EVALUATION_REPORT_JUDGE_STATUSES),
    /** The judge model; null when nothing was graded or none was saved. */
    model: text.nullable(),
    /** The judge's reason for not scoring, as stored (`not_completed`, `case_opted_out`, `regrade`). */
    reason: text.nullable(),
    /** The judge's error code; set exactly when `status` is `error`. */
    errorCode: text.nullable(),
    gradedAt: time.nullable(),
  })
  .strict()
  .superRefine((judge, ctx) => {
    if ((judge.status === "scored") !== (judge.score !== null)) {
      issue(ctx, ["score"], "A score comes with status scored, and only then");
    }
    if ((judge.status === "error") !== (judge.errorCode !== null)) {
      issue(
        ctx,
        ["errorCode"],
        "An error code comes with status error, and only then"
      );
    }
    if (
      (judge.status === "not_applicable" || judge.status === "skipped") &&
      judge.reason === null
    ) {
      issue(ctx, ["reason"], `Status ${judge.status} needs the judge's reason`);
    }
  });

/**
 * One swarm session: a client pursuing one goal. A swarm-only draft may leave
 * `tools` empty and the `analysis` labels null.
 */
export const evaluationReportRunSchema = z
  .object({
    id: itemId,
    kind: z.literal("swarm"),
    caseId: itemId,
    clientId: itemId,
    status: z.enum(EVALUATION_REPORT_RUN_STATUSES),
    tools: z.array(
      z.object({ name: text, calls: count, errors: z.array(text) }).strict()
    ),
    usageAvailable: z.boolean(),
    latencySeconds: z.number().min(0).nullable(),
    inputTokens: count.nullable(),
    outputTokens: count.nullable(),
    judge: evaluationReportJudgeSchema,
    /** Session analysis labels copied at drafting; null reads as unclassified. */
    analysis: z
      .object({
        behavior: text.nullable(),
        outcome: text.nullable(),
        sentiment: text.nullable(),
      })
      .strict(),
    /** The session and its goal run. */
    links,
  })
  .strict()
  .superRefine((run, ctx) => {
    if (!judgeAllows(run.status, run.judge.status)) {
      issue(
        ctx,
        ["status"],
        `Run status ${run.status} contradicts judge status ${run.judge.status}`
      );
    }
    // The judge passes a run only at or above its threshold. A run at or above
    // it can still fail: the swarm judge fails a run that broke its tool-call
    // count, whatever the score.
    const { score, threshold } = run.judge;
    if (
      run.status === "pass" &&
      score !== null &&
      threshold !== null &&
      score < threshold
    ) {
      issue(ctx, ["status"], "A passing run scores below its threshold");
    }
  });

export const evaluationReportFindingSchema = z
  .object({
    id: itemId,
    stage: z.enum(EVALUATION_REPORT_STAGES),
    title: text,
    /** Null until a reviewer sets one; only a reviewer sets Critical. */
    severity: z.enum(EVALUATION_REPORT_SEVERITIES).nullable(),
    summary: text,
    impact: text,
    observed: text,
    fix: text,
    verification: z.array(text),
    attribution: filled,
    /** The finding and the sessions that show it. */
    links,
  })
  .strict();

export const evaluationReportConformanceSchema = z
  .object({
    id: itemId,
    name: text,
    protocolVersion: text,
    checks: z.array(
      z
        .object({
          /** The product's check ID. */
          id: itemId,
          title: text,
          status: z.enum(EVALUATION_REPORT_CHECK_STATUSES),
          description: text,
          result: text,
        })
        .strict()
    ),
    availableCheckIds: z.array(z.string().regex(/^[A-Za-z0-9_.-]+$/)).min(1),
    /** The conformance run; a check is read through it. */
    links,
  })
  .strict();

/**
 * How the report was made, as label and value rows. A swarm-only report
 * leaves `evaluationSettings` empty, and a draft may leave any row list empty.
 */
export const evaluationReportMethodologySchema = z
  .object({
    serverAuthentication: labelValues,
    environment: labelValues,
    workflow: labelValues,
    execution: labelValues,
    clientMode: text,
    swarmSettings: labelValues,
    evaluationSettings: labelValues,
    limitations: labelValues,
    /** The judge model chosen at checkpoint 2; null when the judge was off. */
    judgeModel: text.nullable(),
  })
  .strict();

/** The template's instructions for re-running from an evidence bundle. */
export const evaluationReportRerunSchema = z
  .object({
    suitePath: z
      .string()
      .regex(/^evidence\/[A-Za-z0-9_./-]+\.json$/)
      .nullable(),
    setupPrompt: text,
    environment: text,
    exportContents: text,
    companionContents: text,
    writePreparation: z.enum(EVALUATION_REPORT_WRITE_PREPARATIONS),
  })
  .strict();

/** An excluded session leaves `runs`, so every count uses one population. */
export const evaluationReportExclusionSchema = z
  .object({
    runId: itemId,
    kind: z.literal("swarm"),
    category: z.enum(EVALUATION_REPORT_EXCLUSION_CATEGORIES),
    reason: filled,
    evidence: filled,
    links,
  })
  .strict();

function judgeAllows(
  status: EvaluationReportRunStatus,
  judge: EvaluationReportJudgeStatus
): boolean {
  switch (status) {
    case "error":
      return true;
    case "pass":
    case "fail":
      return judge === "scored";
    case "judge_error":
      return judge === "error";
    case "not_graded":
      return judge !== "scored" && judge !== "error";
  }
}
