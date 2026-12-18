import { z } from "zod";
import { reviewedJourneyCapabilitySchema } from "./eval-journeys.js";

const id = z.string().trim().min(1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const pin = z.strictObject({
  testCaseId: id,
  evalScenarioRevisionId: id.optional(),
});

const preview = z.strictObject({
  kind: z.literal("preview"),
  serverId: id,
  buildId: id.max(128),
  catalogHash: digest,
});

const uri = z.string().min(1).max(2048);
const skillScope = z.strictObject({
  version: z.literal(1),
  environmentId: id,
  serverId: id,
  accountRef: id,
  discovery: z.literal("complete"),
  excludedUris: z.array(uri).max(1024),
  skills: z
    .array(
      z.strictObject({
        uri,
        metadataDigest: digest,
        manifestDigest: digest,
        files: z
          .array(
            z.strictObject({
              uri,
              digest,
              size: z.number().int().nonnegative().optional(),
            })
          )
          .min(1)
          .max(1024),
      })
    )
    .max(128),
});

const selection = z.strictObject({
  skillScope: skillScope.optional(),
  approvedPreview: z
    .strictObject({
      climbId: id,
      control: preview,
      candidate: preview,
      readOnly: z.literal(true),
    })
    .optional(),
  suiteId: id,
  caseIds: z.array(id).min(1).max(64).optional(),
  environmentIds: z.array(id).min(1).max(64).optional(),
  repetitions: z.number().int().min(1).max(64),
});

export const planEvalBenchmarkSchema = selection.extend({
  discoverSkills: z.boolean().optional(),
  excludedSkillUris: z.array(uri).max(1024).optional(),
});

export const runEvalBenchmarkSchema = selection.extend({
  planHash: digest,
  inputHash: digest,
  pins: z.array(pin).min(1).max(64),
  requestKey: id.max(128),
  allowanceId: id,
  confirmSpend: z.literal(true),
  verification: z.literal(true).optional(),
  approveNarrowing: z.literal(true).optional(),
});

export const pinEvalBenchmarkJourneySchema = z.strictObject({
  suiteId: id,
  revisionId: id,
  target: z
    .strictObject({
      testCaseId: id,
      previous: id.nullable(),
      expectedCaseRevisionNumber: z.number().int().nonnegative(),
    })
    .optional(),
});

export type PlanEvalBenchmarkBody = z.infer<typeof planEvalBenchmarkSchema>;
export type RunEvalBenchmarkBody = z.infer<typeof runEvalBenchmarkSchema>;
export type PinEvalBenchmarkJourneyBody = z.infer<
  typeof pinEvalBenchmarkJourneySchema
>;

export interface PlatformBenchmarkPlan {
  skillScope?: z.infer<typeof skillScope>;
  planHash: string;
  inputHash: string;
  selectionHash: string;
  comparisonHash: string;
  caseIds: string[];
  environmentIds: string[];
  repetitions: number;
  blocked?: string;
  requiresNarrowing: boolean;
  cases: Array<{
    pin: z.infer<typeof pin>;
    title: string;
    caseRevision: number;
    journeyRevision?: number;
    grade?: { role: "required" | "advisory"; threshold: number };
    judgeEnabled: boolean;
    simulation?: {
      personaModel: string;
      maxTurns: number;
      prefixLength: number;
    };
  }>;
  environments: Array<{
    environmentId: string;
    revision?: number;
    model?: string;
    serverIds?: string[];
    reason?: string;
  }>;
  suiteRevision: number;
  policy: string;
  pins: RunEvalBenchmarkBody["pins"];
  cells: Array<
    z.infer<typeof pin> & {
      cellIndex: number;
      environmentId: string;
      repetition: number;
      reason?: string;
      maximumMicros: number | null;
      preview?: z.infer<typeof preview>;
      mock?: { mockId: string; version: number };
      estimate?: {
        lowerBoundCredits: number;
        credits: number | null;
        usd: number | null;
        coverage: "full" | "partial" | "none";
        journeyCapability?: z.infer<typeof reviewedJourneyCapabilitySchema>;
      };
    }
  >;
}
export interface PlatformBenchmarkRun {
  planHash: string;
  inputHash: string;
  requestKey: string;
  complete: boolean;
  runs: Array<{ cellIndex: number; runId: string; status: string }>;
  excluded: number[];
}
