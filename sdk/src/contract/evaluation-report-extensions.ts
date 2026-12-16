/**
 * The evaluation report's sections beyond the template: the coverage
 * inventory, tool errors by cause, server revisions, seeded records, the
 * review record and notes on missing data. Each says what a swarm-only draft
 * may leave empty. The document that holds them is `evaluation-report.ts`.
 */
import { z } from "zod";
import {
  EVALUATION_REPORT_CHECKPOINTS,
  EVALUATION_REPORT_COVERAGE_OUTCOMES,
  EVALUATION_REPORT_EXCLUSION_CATEGORIES,
  EVALUATION_REPORT_FEATURE_ORIGINS,
  EVALUATION_REPORT_SEEDED_RECORD_ORIGINS,
  EVALUATION_REPORT_SEVERITIES,
  EVALUATION_REPORT_SOURCE_ORIGINS,
  EVALUATION_REPORT_SOURCE_STATUSES,
  EVALUATION_REPORT_SURFACES,
  EVALUATION_REPORT_TEST_ACCOUNT_ANSWERS,
  EVALUATION_REPORT_TOOL_ERROR_BASES,
  EVALUATION_REPORT_TOOL_ERROR_CAUSES,
  EVALUATION_REPORT_TOOL_ERROR_STOPPED_AT,
  EVALUATION_REPORT_WAITING_FOR,
} from "./evaluation-report-vocabulary.js";
import {
  count,
  evaluationReportActorSchema as actor,
  filled,
  httpUrl,
  issue,
  itemId,
  productId,
  text,
  time,
} from "./evaluation-report-template.js";

export const evaluationReportSourceSchema = z
  .object({
    id: itemId,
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

export const evaluationReportFeatureSchema = z
  .object({
    id: itemId,
    name: filled,
    surface: z.enum(EVALUATION_REPORT_SURFACES),
    description: text,
    origin: z.enum(EVALUATION_REPORT_FEATURE_ORIGINS),
    /** Every feature cites a source, a hand-added one included. */
    sourceIds: z.array(itemId).min(1),
    /** The goals that cover it. */
    caseIds: z.array(itemId),
    /** Whether a counted session ran one of those goals. */
    tested: z.boolean(),
  })
  .strict();

/** The approved inventory, with the features the swarm tested marked. */
export const evaluationReportCoverageSchema = z
  .object({
    outcome: z.enum(EVALUATION_REPORT_COVERAGE_OUTCOMES),
    /** What stopped the search or which pages failed, in a sentence. */
    note: text.nullable(),
    /** Every link the search read or tried, and every hand-added link. */
    sources: z.array(evaluationReportSourceSchema),
    features: z.array(evaluationReportFeatureSchema),
  })
  .strict();

/** Failed tool calls grouped by client, tool, where they stopped and cause. */
export const evaluationReportToolErrorsSchema = z
  .object({
    groups: z.array(
      z
        .object({
          clientId: itemId,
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
          example: z.object({ runId: itemId.nullable(), error: text }).strict(),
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

export const evaluationReportRevisionRefSchema = z
  .object({
    /** The stored revision's product ID. */
    id: productId,
    revisionNumber: z.number().int().min(1),
    capturedAt: time,
  })
  .strict();

export const evaluationReportRevisionsSchema = z
  .object({
    /** Captured through the connect path at launch; null if that failed. */
    launch: evaluationReportRevisionRefSchema.nullable(),
    /** The last revision a session turn saw; null when none recorded one. */
    end: evaluationReportRevisionRefSchema.nullable(),
    /** True when the launch and the turns saw more than one revision. */
    changed: z.boolean(),
    /**
     * The revisions each client's turns saw, oldest first. An empty list
     * means the end revision wasn't captured for that client.
     */
    clients: z.array(
      z
        .object({
          clientId: itemId,
          seen: z.array(evaluationReportRevisionRefSchema),
        })
        .strict()
    ),
  })
  .strict();

/**
 * The test-account answer from checkpoint 2, and the records each session
 * created. A swarm-only draft may leave `sessions` empty.
 */
export const evaluationReportSeedingSchema = z
  .object({
    testAccount: z.enum(EVALUATION_REPORT_TEST_ACCOUNT_ANSWERS),
    /** Records each session created; excluded sessions included. */
    sessions: z.array(
      z
        .object({
          runId: itemId,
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
export const evaluationReportReviewSchema = z
  .object({
    checkpoints: z.array(
      z
        .object({
          checkpoint: z.enum(EVALUATION_REPORT_CHECKPOINTS),
          approvedBy: actor,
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
          runId: itemId,
          agrees: z.boolean().nullable(),
          note: text.nullable(),
        })
        .strict()
    ),
    /** Sessions that seem to have changed a record they didn't create. */
    flaggedSessions: z.array(
      z.object({ runId: itemId, reason: filled }).strict()
    ),
    /** Exclusions a reviewer made; automatic ones aren't listed. */
    exclusions: z.array(
      z
        .object({
          runId: itemId,
          category: z.enum(EVALUATION_REPORT_EXCLUSION_CATEGORIES),
          decidedBy: actor,
          decidedAt: time,
        })
        .strict()
    ),
    /** Severities a reviewer set at checkpoint 3. */
    severities: z.array(
      z
        .object({
          findingId: itemId,
          severity: z.enum(EVALUATION_REPORT_SEVERITIES),
          setBy: actor,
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
