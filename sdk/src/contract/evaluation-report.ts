/**
 * The evaluation report: the document one report version freezes. It ports
 * the team's report template (schema 6) for swarm runs and adds what the
 * product knows: the goal judge's status and model, tool errors by cause,
 * product links per item, the coverage inventory, server revisions, seeded
 * records, the review record and notes on missing data.
 *
 * Drafting copies every displayed value in; readers (the Reports tab, the PDF,
 * agents) render it and never read it again from live data. Pure and
 * browser-safe. The backend hand-mirrors this file, its vocabulary and its
 * rules (`convex/lib/mirrors.json`).
 */
import { z } from "zod";
import {
  EVALUATION_REPORT_CHECKPOINTS,
  EVALUATION_REPORT_CHECK_STATUSES,
  EVALUATION_REPORT_CLIENT_ICONS,
  EVALUATION_REPORT_CONTRACT_VERSION,
  EVALUATION_REPORT_COVERAGE_OUTCOMES,
  EVALUATION_REPORT_EXCLUSION_CATEGORIES,
  EVALUATION_REPORT_FEATURE_ORIGINS,
  EVALUATION_REPORT_INSTRUMENTS,
  EVALUATION_REPORT_JUDGE_STATUSES,
  EVALUATION_REPORT_LINK_KINDS,
  EVALUATION_REPORT_RUN_STATUSES,
  EVALUATION_REPORT_SEEDED_RECORD_ORIGINS,
  EVALUATION_REPORT_SEVERITIES,
  EVALUATION_REPORT_SOURCE_ORIGINS,
  EVALUATION_REPORT_SOURCE_STATUSES,
  EVALUATION_REPORT_STAGES,
  EVALUATION_REPORT_SURFACES,
  EVALUATION_REPORT_TEMPLATE_SCHEMA_VERSION,
  EVALUATION_REPORT_TEST_ACCOUNT_ANSWERS,
  EVALUATION_REPORT_TOOL_ERROR_BASES,
  EVALUATION_REPORT_TOOL_ERROR_CAUSES,
  EVALUATION_REPORT_TOOL_ERROR_STOPPED_AT,
  EVALUATION_REPORT_WAITING_FOR,
  EVALUATION_REPORT_WRITE_PREPARATIONS,
  type EvaluationReportJudgeStatus,
  type EvaluationReportRunStatus,
} from "./evaluation-report-vocabulary.js";
import { checkEvaluationReportReferences } from "./evaluation-report-rules.js";

// ── Building blocks ─────────────────────────────────────────────────────────

/** The template's item ID; report-local, often the product ID itself. */
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/);
/** A product ID, as the product stores it. */
const productId = z.string().regex(/^\S{1,200}$/);
const text = z.string().max(100_000);
const filled = text.regex(/\S/);
const count = z.number().int().nonnegative();
const unit = z.number().min(0).max(1);
/** Epoch milliseconds. */
const time = z.number().int().nonnegative();
const httpUrl = z
  .string()
  .max(2_048)
  .regex(/^https?:\/\/[^\s]+$/);
const labelValues = z.array(z.object({ label: text, value: text }).strict());

export const evaluationReportLinkSchema = z
  .object({ kind: z.enum(EVALUATION_REPORT_LINK_KINDS), id: productId })
  .strict();
/** Product links: the run, session, finding or check an item came from. */
const links = z.array(evaluationReportLinkSchema);

/** Who approved or decided, copied when they did. */
const actorSchema = z
  .object({ userId: productId, name: text.nullable() })
  .strict();

// ── Template sections ───────────────────────────────────────────────────────

const headerSchema = z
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
    workflowTypes: z
      .array(
        z
          .string()
          .max(100)
          .regex(/^\S(?:[^\r\n]*\S)?$/)
      )
      .min(1),
    /** The server, swarm, swarm run and conformance run. */
    links,
  })
  .strict();

/** A swarm target: one client with its model, from one environment. */
const clientSchema = z
  .object({
    id,
    name: text,
    icon: z.enum(EVALUATION_REPORT_CLIENT_ICONS),
    modelLabel: text,
    model: text,
    version: text,
    protocolVersion: text,
    links,
  })
  .strict();

const personaSchema = z
  .object({ id, name: text, role: text, context: text, links })
  .strict();

const caseSchema = z
  .object({
    id,
    title: text,
    personaId: id.nullable(),
    goal: text,
    prompt: text,
    expectedOutcome: text,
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

/** One swarm session: a client pursuing one goal. */
export const evaluationReportRunSchema = z
  .object({
    id,
    kind: z.literal("swarm"),
    caseId: id,
    clientId: id,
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
  });

const findingSchema = z
  .object({
    id,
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

const conformanceSchema = z
  .object({
    id,
    name: text,
    protocolVersion: text,
    checks: z.array(
      z
        .object({
          /** The product's check ID. */
          id,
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

const methodologySchema = z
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

const rerunSchema = z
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
const exclusionSchema = z
  .object({
    runId: id,
    kind: z.literal("swarm"),
    category: z.enum(EVALUATION_REPORT_EXCLUSION_CATEGORIES),
    reason: filled,
    evidence: filled,
    links,
  })
  .strict();

// ── Extensions ──────────────────────────────────────────────────────────────

const sourceSchema = z
  .object({
    id,
    url: httpUrl,
    title: text.nullable(),
    status: z.enum(EVALUATION_REPORT_SOURCE_STATUSES),
    origin: z.enum(EVALUATION_REPORT_SOURCE_ORIGINS),
    /** When the page was read; set exactly when `status` is `read`. */
    readAt: time.nullable(),
  })
  .strict()
  .superRefine((source, ctx) => {
    if ((source.status === "read") !== (source.readAt !== null)) {
      issue(
        ctx,
        ["readAt"],
        "A read date comes with status read, and only then"
      );
    }
  });

const featureSchema = z
  .object({
    id,
    name: filled,
    surface: z.enum(EVALUATION_REPORT_SURFACES),
    description: text,
    origin: z.enum(EVALUATION_REPORT_FEATURE_ORIGINS),
    /** Every feature cites a source, a hand-added one included. */
    sourceIds: z.array(id).min(1),
    /** The goals that cover it. */
    caseIds: z.array(id),
    /** Whether a counted session ran one of those goals. */
    tested: z.boolean(),
  })
  .strict();

const coverageSchema = z
  .object({
    outcome: z.enum(EVALUATION_REPORT_COVERAGE_OUTCOMES),
    /** What stopped the search or which pages failed, in a sentence. */
    note: text.nullable(),
    /** Every link the search read or tried, and every hand-added link. */
    sources: z.array(sourceSchema),
    features: z.array(featureSchema),
  })
  .strict();

/** Failed tool calls grouped by client, tool, where they stopped and cause. */
const toolErrorsSchema = z
  .object({
    groups: z.array(
      z
        .object({
          clientId: id,
          tool: text,
          stoppedAt: z.enum(EVALUATION_REPORT_TOOL_ERROR_STOPPED_AT),
          cause: z.enum(EVALUATION_REPORT_TOOL_ERROR_CAUSES),
          basis: z.enum(EVALUATION_REPORT_TOOL_ERROR_BASES),
          calls: count,
          sessions: count,
          recovered: count,
          /** Argument paths the calls got wrong. */
          argumentPaths: z.array(text),
          /** The group's first call: its session and the error it returned. */
          example: z.object({ runId: id.nullable(), error: text }).strict(),
        })
        .strict()
    ),
    groupsOmitted: count,
    /** False when counts may be lower bounds (groups were omitted). */
    countsExact: z.boolean(),
    coverage: z
      .object({
        sessionsRead: count,
        sessionsUnreadable: count,
        failedCalls: count,
        unknownToolCalls: count,
        complete: z.boolean(),
      })
      .strict(),
  })
  .strict();

const revisionRefSchema = z
  .object({
    /** The stored revision's product ID. */
    id: productId,
    revisionNumber: z.number().int().min(1),
    capturedAt: time,
  })
  .strict();

const revisionsSchema = z
  .object({
    /** Captured through the connect path at launch; null if that failed. */
    launch: revisionRefSchema.nullable(),
    /** The last revision a session turn saw; null when none recorded one. */
    end: revisionRefSchema.nullable(),
    /** True when the launch and the turns saw more than one revision. */
    changed: z.boolean(),
    /**
     * The revisions each client's turns saw, oldest first. An empty list
     * means the end revision wasn't captured for that client.
     */
    clients: z.array(
      z.object({ clientId: id, seen: z.array(revisionRefSchema) }).strict()
    ),
  })
  .strict();

const seedingSchema = z
  .object({
    testAccount: z.enum(EVALUATION_REPORT_TEST_ACCOUNT_ANSWERS),
    /** Records each session created; excluded sessions included. */
    sessions: z.array(
      z
        .object({
          runId: id,
          /** The prefix the session gave its records; null if it wrote none. */
          prefix: text.nullable(),
          records: z.array(
            z
              .object({
                /** The record's ID in the product under test. */
                id: z.string().max(1_000).regex(/\S/),
                tool: text,
                label: text.nullable(),
                origin: z.enum(EVALUATION_REPORT_SEEDED_RECORD_ORIGINS),
              })
              .strict()
          ),
        })
        .strict()
    ),
  })
  .strict();

/** Kept in the tab; the PDF names no approvers. */
const reviewSchema = z
  .object({
    checkpoints: z.array(
      z
        .object({
          checkpoint: z.enum(EVALUATION_REPORT_CHECKPOINTS),
          approvedBy: actorSchema,
          approvedAt: time,
          /** What the approver changed, a line each; empty if nothing. */
          changes: z.array(text),
        })
        .strict()
    ),
    /** Judged sessions drawn at drafting; `agrees` is null until answered. */
    verdictSample: z.array(
      z
        .object({
          runId: id,
          agrees: z.boolean().nullable(),
          note: text.nullable(),
        })
        .strict()
    ),
    /** Sessions that seem to have changed a record they didn't create. */
    flaggedSessions: z.array(z.object({ runId: id, reason: filled }).strict()),
    /** Exclusions a reviewer made; automatic ones aren't listed. */
    exclusions: z.array(
      z
        .object({
          runId: id,
          category: z.enum(EVALUATION_REPORT_EXCLUSION_CATEGORIES),
          decidedBy: actorSchema,
          decidedAt: time,
        })
        .strict()
    ),
    /** Severities a reviewer set at checkpoint 3. */
    severities: z.array(
      z
        .object({
          findingId: id,
          severity: z.enum(EVALUATION_REPORT_SEVERITIES),
          setBy: actorSchema,
          setAt: time,
        })
        .strict()
    ),
  })
  .strict();

/** Data the report is missing, and why. Readers own the wording. */
export const evaluationReportNoteSchema = z.discriminatedUnion("code", [
  z
    .object({
      /** Drafting started at the 24-hour cut-off with these still pending. */
      code: z.literal("drafted_at_cutoff"),
      waitingFor: z.array(z.enum(EVALUATION_REPORT_WAITING_FOR)).min(1),
    })
    .strict(),
  z
    .object({
      /** Findings weren't generated. */
      code: z.literal("insights_skipped"),
      /** The insights job's code, such as `auto_limit_reached`. */
      reason: z.string().regex(/^\S{1,200}$/),
      message: text.nullable(),
    })
    .strict(),
]);

// ── The document ────────────────────────────────────────────────────────────

const evaluationReportObject = z
  .object({
    schemaVersion: z.literal(EVALUATION_REPORT_TEMPLATE_SCHEMA_VERSION),
    contractVersion: z.literal(EVALUATION_REPORT_CONTRACT_VERSION),
    report: headerSchema,
    clients: z.array(clientSchema).min(1),
    /** Tool names from the launch revision; empty when none was captured. */
    tools: z.array(text),
    personas: z.array(personaSchema),
    cases: z.array(caseSchema).min(1),
    runs: z.array(evaluationReportRunSchema),
    findings: z.array(findingSchema),
    conformance: z.array(conformanceSchema),
    methodology: methodologySchema,
    rerun: rerunSchema,
    exclusions: z.array(exclusionSchema),
    coverage: coverageSchema,
    /** Null when tool errors weren't read for this report. */
    toolErrors: toolErrorsSchema.nullable(),
    revisions: revisionsSchema,
    seeding: seedingSchema,
    review: reviewSchema,
    notes: z.array(evaluationReportNoteSchema),
  })
  .strict();

/** Parse with this: it adds the rules across sections. */
export const evaluationReportSchema = evaluationReportObject.superRefine(
  checkEvaluationReportReferences
);

export type EvaluationReport = z.infer<typeof evaluationReportObject>;
export type EvaluationReportHeader = z.infer<typeof headerSchema>;
export type EvaluationReportLink = z.infer<typeof evaluationReportLinkSchema>;
export type EvaluationReportActor = z.infer<typeof actorSchema>;
export type EvaluationReportClient = z.infer<typeof clientSchema>;
export type EvaluationReportPersona = z.infer<typeof personaSchema>;
export type EvaluationReportCase = z.infer<typeof caseSchema>;
export type EvaluationReportJudge = z.infer<typeof evaluationReportJudgeSchema>;
export type EvaluationReportRun = z.infer<typeof evaluationReportRunSchema>;
export type EvaluationReportFinding = z.infer<typeof findingSchema>;
export type EvaluationReportConformance = z.infer<typeof conformanceSchema>;
export type EvaluationReportMethodology = z.infer<typeof methodologySchema>;
export type EvaluationReportRerun = z.infer<typeof rerunSchema>;
export type EvaluationReportExclusion = z.infer<typeof exclusionSchema>;
export type EvaluationReportSource = z.infer<typeof sourceSchema>;
export type EvaluationReportFeature = z.infer<typeof featureSchema>;
export type EvaluationReportCoverage = z.infer<typeof coverageSchema>;
export type EvaluationReportToolErrors = z.infer<typeof toolErrorsSchema>;
export type EvaluationReportRevisionRef = z.infer<typeof revisionRefSchema>;
export type EvaluationReportRevisions = z.infer<typeof revisionsSchema>;
export type EvaluationReportSeeding = z.infer<typeof seedingSchema>;
export type EvaluationReportReview = z.infer<typeof reviewSchema>;
export type EvaluationReportNote = z.infer<typeof evaluationReportNoteSchema>;

function issue(ctx: z.RefinementCtx, path: string[], message: string): void {
  ctx.addIssue({ code: "custom", path, message });
}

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
