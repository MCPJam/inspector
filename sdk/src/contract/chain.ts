/**
 * The Wave-0 vocabulary for the user-value chain.
 *
 * This module is browser-safe and intentionally has no node-only deps.
 *
 * These are ENUMS ONLY — the words every downstream surface agrees to use.
 * Deriving a stage's state from a run, or the row shape that derivation
 * produces, is deliberately NOT here: pinning the vocabulary is Wave 0's job,
 * pinning the derivation output belongs to whoever writes the derivation. What
 * matters now is that the mirroring Convex validators, the reporting surfaces
 * and the importers all spell these the same way.
 *
 * Each list is a `const` array plus a derived type plus a zod enum, the same
 * pattern `TEST_STEP_KINDS` uses, so a new member cannot be added in one place
 * and forgotten in another.
 */

import { z } from "zod";

/**
 * The user-value chain, in CHAIN ORDER.
 *
 * **The array order is normative and must never be reordered or sorted.** A run
 * walks these stages in sequence, and "not reached" is derived from POSITION:
 * later stages without their own measurement were never reached. User value
 * may still be measured after any earlier failure: it grades the final outcome.
 * Sorting this array
 * alphabetically — or inserting a stage in the wrong slot — silently changes
 * which stages a failure is reported to have blocked.
 *
 *   - `connection`  — the server was reachable and the session initialized.
 *   - `discovery`   — its tools/resources were listed and readable.
 *   - `selection`   — the model chose the right tool for the request.
 *   - `call`        — the call was made with usable arguments.
 *   - `response`    — the server returned data the model could use.
 *   - `userValue`   — the user's actual request was satisfied.
 */
export const USER_VALUE_STAGES = [
  "connection",
  "discovery",
  "selection",
  "call",
  "response",
  "userValue",
] as const;
export type UserValueStage = (typeof USER_VALUE_STAGES)[number];
export const userValueStageSchema = z.enum(USER_VALUE_STAGES);

/**
 * What a stage did, for one run.
 *
 * These are STRINGS on the wire and in storage. No numeric encoding is exported
 * from here, and none should be introduced: an ordinal encoding invites
 * comparison (`state > 0`), and `notMeasured` vs `notApplicable` vs `notReached`
 * are not points on a scale — they are three different reasons there is no
 * verdict, and collapsing them is how "we never checked" gets rendered as
 * "it passed".
 *
 *   - `passed`        — measured, and it worked.
 *   - `failed`        — measured, and it did not.
 *   - `notReached`    — an earlier stage failed, so this one never ran.
 *   - `notMeasured`   — this run captured nothing that could decide it.
 *   - `notApplicable` — the stage does not apply to this case at all.
 */
export const STAGE_STATES = [
  "passed",
  "failed",
  "notReached",
  "notMeasured",
  "notApplicable",
] as const;
export type StageState = (typeof STAGE_STATES)[number];
export const stageStateSchema = z.enum(STAGE_STATES);

/**
 * Where the blame for a failure sits — the coarse bucket a failing run is
 * grouped under when someone asks "what is actually broken?".
 *
 *   - `setup`       — the harness/environment never got to the test.
 *   - `metadata`    — tool names, descriptions or schemas misled the model.
 *   - `selection`   — the model picked the wrong tool (or none).
 *   - `arguments`   — the right tool, called wrongly.
 *   - `serverData`  — the server answered, but with unusable data.
 *   - `userValue`   — everything mechanical worked; the user still wasn't served.
 *   - `evaluator`   — the grader itself failed, so the run says nothing about
 *     the server. Never folded into the others: a broken judge is not a
 *     server defect, and counting it as one poisons every rate derived from it.
 */
export const FAILURE_CATEGORIES = [
  "setup",
  "metadata",
  "selection",
  "arguments",
  "serverData",
  "userValue",
  "evaluator",
] as const;
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];
export const failureCategorySchema = z.enum(FAILURE_CATEGORIES);

/**
 * The lifecycle of one iteration.
 *
 * The first six mirror the persisted union in `mcpjam-backend`
 * (`convex/schema.ts`, `evalIterations.status`) EXACTLY, in that order.
 * `setup_failed` and `skipped` are the additions this contract pins:
 *
 *   - `setup_failed` — the iteration never began because its environment could
 *     not be prepared. A `failed` iteration says something about the server;
 *     this one says something about us, and merging the two inflates every
 *     failure rate with harness noise.
 *   - `skipped` — deliberately not run (a disabled case, a filtered selection).
 *     Distinct from `cancelled`, which is a run that was stopped mid-flight.
 *
 * Mirroring this list into the backend union is a separate change: extending
 * the stored union is the backend's to make, and this file is the source it
 * mirrors from.
 */
export const ITERATION_STATUSES = [
  "pending",
  "running",
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "setup_failed",
  "skipped",
  // Like `setup_failed`, kept out of failure rates: the iteration failed after
  // the run met a question or approval its recorded script didn't cover, so
  // the journey changed and the failure isn't comparable (KES-1125).
  "left_recording",
] as const;
export type IterationStatus = (typeof ITERATION_STATUSES)[number];
export const iterationStatusSchema = z.enum(ITERATION_STATUSES);

/**
 * How much a person's side of one iteration took: the questions answered,
 * tool calls decided and app clicks, and the time spent on them. The number a
 * journey that improves should lower.
 */
export const iterationEffortSchema = z
  .object({
    questions: z.number().int().nonnegative(),
    approvals: z.number().int().nonnegative(),
    clicks: z.number().int().nonnegative(),
    decisionMs: z.number().nonnegative(),
  })
  .strict();
export type IterationEffort = z.infer<typeof iterationEffortSchema>;

/**
 * How faithfully an imported case reproduces its source.
 *
 * Recorded per case so an imported suite can be audited rather than trusted:
 *
 *   - `exact`        — the source construct maps onto ours by a cited
 *     structural rule, with nothing dropped or invented.
 *   - `approximated` — it runs, but the mapping lost or guessed something.
 *     **This is the pessimistic default at every write boundary**: `exact` is a
 *     claim that must be earned by a rule, and "I could not find a rule" is
 *     `approximated`, never `exact`.
 *   - `unsupported`  — the source construct has no counterpart here. Preserved
 *     in the mapping report, never smuggled into the executable suite as a
 *     weakened assertion.
 *   - `unresolved`   — something the case references (a tool name, a server, a
 *     fixture) did not resolve against live discovery. **This one is decided by
 *     CODE, not by the caller**: the validator re-resolves every reference
 *     itself, so a converter can neither claim it nor claim its way out of it.
 *
 * `unsupported` and `unresolved` are also the two that cannot be accepted into
 * eligibility. An `approximated` case can run once a human accepts the
 * documented semantic difference; these two must be repaired and revalidated
 * first, because there is nothing coherent to accept.
 */
export const IMPORT_MAPPING_STATUSES = [
  "exact",
  "approximated",
  "unsupported",
  "unresolved",
] as const;
export type ImportMappingStatus = (typeof IMPORT_MAPPING_STATUSES)[number];
export const importMappingStatusSchema = z.enum(IMPORT_MAPPING_STATUSES);

/**
 * Where one eval iteration stands with the goal-completion judge. The backend
 * decides it when the iteration is read, from the same rule the judge's job
 * uses, so every reader shows that answer instead of re-deriving it from the
 * run's fields.
 *
 *   - `not_applicable` — the judge has no business with this iteration; the
 *     answer's `reason` says why (`quick_run`, `judge_off`, `case_opted_out`,
 *     `iteration_not_completed`, `no_anchor`, `run_not_completed`).
 *   - `not_requested`  — a manual judge nobody has asked for yet.
 *   - `queued`         — the judge runs by itself once the run finishes.
 *   - `pending`        — a grading job is working on it.
 *   - `scored`         — the judge answered with a score.
 *   - `error`          — the judge has no score for it; `errorCode` says why.
 */
export const ITERATION_GOAL_JUDGE_STATUSES = [
  "not_applicable",
  "not_requested",
  "queued",
  "pending",
  "scored",
  "error",
] as const;
export type IterationGoalJudgeStatus =
  (typeof ITERATION_GOAL_JUDGE_STATUSES)[number];
export const iterationGoalJudgeStatusSchema = z.enum(
  ITERATION_GOAL_JUDGE_STATUSES
);

/**
 * Whether a judge answer has reached the iteration's User value stage:
 * waiting for delivery, delivered, or given up on. Not a verdict: an
 * `abandoned` delivery says nothing about the user value itself.
 */
export const ITERATION_GOAL_JUDGE_STAGE_DELIVERIES = [
  "pending",
  "applied",
  "abandoned",
] as const;
export type IterationGoalJudgeStageDelivery =
  (typeof ITERATION_GOAL_JUDGE_STAGE_DELIVERIES)[number];
export const iterationGoalJudgeStageDeliverySchema = z.enum(
  ITERATION_GOAL_JUDGE_STAGE_DELIVERIES
);

/** One iteration's goal-judge answer, as `judges.goalCompletion` carries it. */
export const iterationGoalJudgeAnswerSchema = z.object({
  status: iterationGoalJudgeStatusSchema,
  /** Why a `not_applicable`, `queued` or `pending` status holds. */
  reason: z.string().nullable(),
  /** Set only with `error`. */
  errorCode: z.string().nullable(),
  /** Set only with `scored` or `error`. */
  stageDelivery: iterationGoalJudgeStageDeliverySchema.nullable(),
});
export type IterationGoalJudgeAnswer = z.infer<
  typeof iterationGoalJudgeAnswerSchema
>;
