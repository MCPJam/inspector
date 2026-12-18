import { z } from "zod";
import { stepsSchema } from "../contract/steps.js";
import { inputAnswersSchema } from "../contract/input-answers.js";
import { toolApprovalsSchema } from "../contract/tool-approvals.js";

const id = z.string().trim().min(1);
const revisionNumber = z.number().int().nonnegative();

const goalCompletionSchema = z.strictObject({
  role: z.enum(["required", "advisory"]),
  threshold: z.number().min(0).max(1).optional(),
});

export const saveEvalJourneySchema = z.strictObject({
  scenarioId: id.optional().describe("Saved Evals Journey ID when editing."),
  journeyId: id.describe(
    "Goal ID from list_goals. This is the stored Swarms journeyId."
  ),
  expectedHeadRevision: revisionNumber.describe(
    "Current Journey revision number, or 0 when creating."
  ),
  idempotencyKey: z
    .string()
    .min(1)
    .max(200)
    .refine((key) => key.trim().length > 0)
    .describe("Use the same key only to retry the identical save."),
  caseDefinition: z.strictObject({
    title: id,
    intent: z.string().optional(),
    steps: stepsSchema.min(1),
    inputAnswers: inputAnswersSchema.optional(),
    toolApprovals: toolApprovalsSchema.optional(),
    isNegativeTest: z.boolean().optional(),
    scenario: z.string().optional(),
  }),
  goalCompletion: goalCompletionSchema.optional(),
});

// The CLI still consumes the scripted-only schema above.
export const hostedSaveEvalJourneySchema = saveEvalJourneySchema
  .extend({
    caseDefinition: saveEvalJourneySchema.shape.caseDefinition.extend({
      steps: stepsSchema,
    }),
    simulation: z
      .strictObject({
        userPlan: z
          .string()
          .max(8000)
          .describe("Use an empty string for the saved goal alone."),
        personaModel: id.describe("Hosted model for the simulated user."),
        maxTurns: z
          .number()
          .int()
          .min(1)
          .max(20)
          .describe("Maximum generated turns after the fixed prompts."),
      })
      .optional(),
  })
  .refine(
    ({ caseDefinition: { steps }, simulation }) =>
      simulation
        ? steps.every(
            (step) => step.kind === "prompt" && !step.recordedToolCalls?.length
          )
        : steps.length > 0,
    {
      path: ["caseDefinition", "steps"],
      message:
        "Provide scripted steps or use simulation with zero or more fixed text prompts.",
    }
  );

export const adoptEvalJourneySchema = z.strictObject({
  revisionId: id.describe("Exact saved Journey revision ID to pin."),
  previous: id
    .nullable()
    .describe(
      "Current pin from get_eval_journey_pin, or null for the first adoption."
    ),
  expectedCaseRevisionNumber: revisionNumber.describe(
    "Current case revision number from get_eval_journey_pin."
  ),
});

export type SaveEvalJourneyBody = z.infer<typeof hostedSaveEvalJourneySchema>;
export type AdoptEvalJourneyBody = z.infer<typeof adoptEvalJourneySchema>;

export interface PlatformSavedEvalJourney {
  scenarioId: string;
  revisionId: string;
  revision: number;
}

export interface PlatformEvalJourneyHead extends PlatformSavedEvalJourney {
  journeyId: string;
  title: string;
}

export interface PlatformEvalJourneyRevision extends PlatformSavedEvalJourney {
  journeyId: string;
  createdAt: number;
  createdByUserId: string;
  goal: { name?: string; goal: string };
  persona: {
    personaRefId: string;
    personaId: string;
    name: string;
    role: string;
  };
  goalCompletion?: SaveEvalJourneyBody["goalCompletion"];
  simulation?: SaveEvalJourneyBody["simulation"];
  caseDefinition?: SaveEvalJourneyBody["caseDefinition"];
}

export interface PlatformEvalJourneyPin {
  caseId: string;
  revisionId: string | null;
  caseRevisionNumber: number;
}

const reviewedGrading = {
  available: z.literal(true),
  goalCompletion: z.strictObject({
    role: z.enum(["required", "advisory"]),
    threshold: z.number().min(0).max(1),
  }),
};

export const reviewedJourneyCapabilitySchema = z.union([
  z.strictObject({
    ...reviewedGrading,
    mockId: z.string().min(1),
    mockVersion: z.number().int().positive(),
  }),
  z.strictObject({
    ...reviewedGrading,
    reference: z.strictObject({
      serverId: z.string().min(1),
      version: z.string().min(1),
    }),
  }),
]);

export const estimateEvalJourneySchema = z.strictObject({
  testAccount: z
    .literal(true)
    .optional()
    .describe(
      "Review a disposable test account in Agents. Requires a separate spending approval."
    ),
  suiteId: id,
  caseId: id,
  revisionId: id,
  environmentId: id,
  runRole: z.literal("advisory").optional(),
});
const reviewedSelection = {
  selection: estimateEvalJourneySchema.extend({ projectId: id }),
};
export const runEvalJourneySchema = estimateEvalJourneySchema.extend({
  allowanceId: id.optional().describe("Member-approved allowance for a disposable test account."),
  reviewedCapability: z.union([
    reviewedJourneyCapabilitySchema.options[0].extend(reviewedSelection),
    reviewedJourneyCapabilitySchema.options[1].extend(reviewedSelection),
    z.strictObject({
      ...reviewedSelection,
      available: z.literal(true),
      testAccount: id,
      maximumMicros: z.number().int().nonnegative(),
      planHash: z.string().regex(/^[a-f0-9]{64}$/),
      inputHash: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  ]),
  idempotencyKey: id.max(256),
  confirmSpend: z.literal(true),
});
export type EstimateEvalJourneyBody = z.infer<typeof estimateEvalJourneySchema>;
export type RunEvalJourneyBody = z.infer<typeof runEvalJourneySchema>;
export interface PlatformEvalJourneyEstimate {
  credits: number | null;
  lowerBoundCredits: number;
  coverage: "full" | "partial" | "none";
  journeyCapability: RunEvalJourneyBody["reviewedCapability"];
}
export interface PlatformEvalJourneyRun {
  suiteId: string;
  runId: string;
  status: string;
}
