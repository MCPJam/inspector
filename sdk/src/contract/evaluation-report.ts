/**
 * The evaluation report: the document one report version freezes. It ports
 * the team's report template (schema 6) for swarm runs and adds what the
 * product knows: the goal judge's status and model, tool errors by cause,
 * product links per item, the coverage inventory, server revisions, seeded
 * records, the review record and notes on missing data.
 *
 * Drafting copies every displayed value in; readers (the Reports tab, the PDF,
 * agents) render it and never read it again from live data. Pure and
 * browser-safe. The backend hand-mirrors this file, the two section files,
 * the vocabulary and the rules (`convex/lib/mirrors.json`).
 *
 * A swarm-only draft must fill `report`, `clients`, `personas`, `cases`,
 * `runs`, `methodology` and `seeding.testAccount`. It may leave the lists
 * marked below empty and the sections marked below null until drafting
 * copies them.
 */
import { z } from "zod";
import {
  EVALUATION_REPORT_CONTRACT_VERSION,
  EVALUATION_REPORT_TEMPLATE_SCHEMA_VERSION,
} from "./evaluation-report-vocabulary.js";
import {
  evaluationReportActorSchema,
  evaluationReportCaseSchema,
  evaluationReportClientSchema,
  evaluationReportConformanceSchema,
  evaluationReportExclusionSchema,
  evaluationReportFindingSchema,
  evaluationReportHeaderSchema,
  evaluationReportJudgeSchema,
  evaluationReportLinkSchema,
  evaluationReportMethodologySchema,
  evaluationReportPersonaSchema,
  evaluationReportRerunSchema,
  evaluationReportRunSchema,
  text,
} from "./evaluation-report-template.js";
import {
  evaluationReportCoverageSchema,
  evaluationReportFeatureSchema,
  evaluationReportNoteSchema,
  evaluationReportReviewSchema,
  evaluationReportRevisionRefSchema,
  evaluationReportRevisionsSchema,
  evaluationReportSeedingSchema,
  evaluationReportSourceSchema,
  evaluationReportToolErrorsSchema,
} from "./evaluation-report-extensions.js";
import { checkEvaluationReportReferences } from "./evaluation-report-rules.js";

export {
  evaluationReportJudgeSchema,
  evaluationReportLinkSchema,
  evaluationReportNoteSchema,
  evaluationReportRunSchema,
};

const evaluationReportObject = z
  .object({
    schemaVersion: z.literal(EVALUATION_REPORT_TEMPLATE_SCHEMA_VERSION),
    contractVersion: z.literal(EVALUATION_REPORT_CONTRACT_VERSION),
    report: evaluationReportHeaderSchema,
    clients: z.array(evaluationReportClientSchema).min(1),
    /** Tool names from the launch revision; empty when none was captured. */
    tools: z.array(text),
    personas: z.array(evaluationReportPersonaSchema),
    /** The goals the swarm ran, one case each. */
    cases: z.array(evaluationReportCaseSchema).min(1),
    runs: z.array(evaluationReportRunSchema),
    /** Empty in a swarm-only draft until journey findings are mapped. */
    findings: z.array(evaluationReportFindingSchema),
    /** Empty in a swarm-only draft until conformance results are copied. */
    conformance: z.array(evaluationReportConformanceSchema),
    methodology: evaluationReportMethodologySchema,
    /** Null: the product keeps no evidence bundle to re-run from. */
    rerun: evaluationReportRerunSchema.nullable(),
    /** Empty in a swarm-only draft until excluded sessions are moved here. */
    exclusions: z.array(evaluationReportExclusionSchema),
    /** Null in a swarm-only draft until the approved inventory is copied. */
    coverage: evaluationReportCoverageSchema.nullable(),
    /** Null when tool errors weren't read for this report. */
    toolErrors: evaluationReportToolErrorsSchema.nullable(),
    /** Null in a swarm-only draft until the revisions are read. */
    revisions: evaluationReportRevisionsSchema.nullable(),
    seeding: evaluationReportSeedingSchema,
    /** Null in a swarm-only draft until the verdict sample is drawn. */
    review: evaluationReportReviewSchema.nullable(),
    /** Empty in a swarm-only draft until missing data is noted. */
    notes: z.array(evaluationReportNoteSchema),
  })
  .strict();

/** Parse with this: it adds the rules across sections. */
export const evaluationReportSchema = evaluationReportObject.superRefine(
  checkEvaluationReportReferences
);

type Of<T extends z.ZodType> = z.infer<T>;
export type EvaluationReport = Of<typeof evaluationReportObject>;
export type EvaluationReportHeader = Of<typeof evaluationReportHeaderSchema>;
export type EvaluationReportLink = Of<typeof evaluationReportLinkSchema>;
export type EvaluationReportActor = Of<typeof evaluationReportActorSchema>;
export type EvaluationReportClient = Of<typeof evaluationReportClientSchema>;
export type EvaluationReportPersona = Of<typeof evaluationReportPersonaSchema>;
export type EvaluationReportCase = Of<typeof evaluationReportCaseSchema>;
export type EvaluationReportJudge = Of<typeof evaluationReportJudgeSchema>;
export type EvaluationReportRun = Of<typeof evaluationReportRunSchema>;
export type EvaluationReportFinding = Of<typeof evaluationReportFindingSchema>;
export type EvaluationReportConformance = Of<
  typeof evaluationReportConformanceSchema
>;
export type EvaluationReportMethodology = Of<
  typeof evaluationReportMethodologySchema
>;
export type EvaluationReportRerun = Of<typeof evaluationReportRerunSchema>;
export type EvaluationReportExclusion = Of<
  typeof evaluationReportExclusionSchema
>;
export type EvaluationReportSource = Of<typeof evaluationReportSourceSchema>;
export type EvaluationReportFeature = Of<typeof evaluationReportFeatureSchema>;
export type EvaluationReportCoverage = Of<
  typeof evaluationReportCoverageSchema
>;
export type EvaluationReportToolErrors = Of<
  typeof evaluationReportToolErrorsSchema
>;
export type EvaluationReportRevisionRef = Of<
  typeof evaluationReportRevisionRefSchema
>;
export type EvaluationReportRevisions = Of<
  typeof evaluationReportRevisionsSchema
>;
export type EvaluationReportSeeding = Of<typeof evaluationReportSeedingSchema>;
export type EvaluationReportReview = Of<typeof evaluationReportReviewSchema>;
export type EvaluationReportNote = Of<typeof evaluationReportNoteSchema>;
