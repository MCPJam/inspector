/**
 * Where one eval iteration or chat session stands with the goal judge, as the
 * backend decides it. One object per status, so a score can't arrive without
 * `scored`, or an error code without `error`. Readers render it and never
 * derive it again. Pure, browser-safe contract; the backend mirrors its enums.
 */
import { z } from "zod";

export const GOAL_JUDGE_NOT_APPLICABLE_REASONS = [
  "quick_run",
  "judge_off",
  "not_completed",
  "no_anchor",
  "run_not_completed",
  "session_type_not_graded",
] as const;

/** Eval iterations only: whether the verdict reached User value. */
export const GOAL_JUDGE_STAGE_DELIVERIES = [
  "pending",
  "applied",
  "abandoned",
] as const;

export const goalJudgeVerdictSchema = z.object({
  score: z.number(),
  passed: z.boolean(),
  /** Null only on an older swarm record that saved none. */
  threshold: z.number().nullable(),
  model: z.string().nullable(),
  /** The judge's own sentence. */
  explanation: z.string().nullable(),
  /** Epoch milliseconds; null on a record that saved no time. */
  gradedAt: z.number().nullable(),
});

const stageDelivery = z.enum(GOAL_JUDGE_STAGE_DELIVERIES).nullable().optional();

export const goalJudgeResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("scored"),
    verdict: goalJudgeVerdictSchema,
    stageDelivery,
  }),
  z.object({
    status: z.literal("error"),
    errorCode: z.string(),
    stageDelivery,
  }),
  z.object({
    status: z.literal("running"),
    reason: z.literal("regrade").nullable(),
  }),
  z.object({ status: z.literal("queued") }),
  z.object({ status: z.literal("not_requested") }),
  z.object({
    status: z.literal("skipped"),
    reason: z.literal("case_opted_out"),
  }),
  z.object({
    status: z.literal("not_applicable"),
    reason: z.enum(GOAL_JUDGE_NOT_APPLICABLE_REASONS),
  }),
]);

export type GoalJudgeResult = z.infer<typeof goalJudgeResultSchema>;
export type GoalJudgeVerdict = z.infer<typeof goalJudgeVerdictSchema>;
