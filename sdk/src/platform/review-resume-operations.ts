import { z } from "zod";
import type { PlatformOperation } from "./operations.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
} from "./operation-support.js";
import {
  derivePermalinks,
  isPlatformResourceType,
  noPermalink,
} from "./permalinks.js";
import type {
  ApprovalStatus,
  ReviewDecision,
  ReviewEvidence,
} from "./review-client.js";

const id = z.string().trim().min(1);
const scope = {
  project: id.describe(PROJECT_SELECTOR_DESCRIPTION),
  suiteId: id.describe("Benchmark ID."),
  runId: id.describe("Completed Benchmark run ID."),
};
const search = z.strictObject({ ...scope, sessionId: id });
const approval = z.strictObject({
  project: scope.project,
  planHash: id,
  allowanceId: id,
});

export const getApprovalStatusOperation: PlatformOperation<
  z.infer<typeof approval>,
  ApprovalStatus
> = {
  name: "get_approval_status",
  title: "Check spending approval",
  description:
    "Read the signed-in member's allowance in USD micros. Use the original approval’s planHash and allowanceId even after verification re-review, not the changed run planHash. Stop if inactive. An active allowance still requires a plan and cost check before launch. This does not approve or spend.",
  readOnly: true,
  inputSchema: approval,
  permalink: noPermalink(
    "no-addressable-resource",
    "Allowance status has no standalone page."
  ),
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const { planHash, allowanceId } = input;
    return context.client.getApprovalStatus(
      { projectId: project.id, planHash, allowanceId },
      { signal: context.signal }
    );
  },
};

const round = z.strictObject({
  project: scope.project,
  suiteId: scope.suiteId,
  climbId: id,
  runId: id.describe("The exact Experiment round run ID."),
});
const roundEvidence = z.object({
  measurement: z.object({
    assessment: z.enum(["regression", "insufficient_evidence", "descriptive"]),
  }),
});

type RoundDecision =
  | { status: "stale"; nextAction: "refresh_experiment" }
  | {
      projectId: string;
      suiteId: string;
      climbId: string;
      runId: string;
      status: "running" | "settled" | "failed";
      measurement?: z.infer<typeof roundEvidence>["measurement"];
      verdict?: "kept" | "reverted" | "not_decided";
      decidedBy?: "member" | "rule";
      decidedAt?: number;
      nextAction:
        | "wait"
        | "inspect_control"
        | "stop"
        | "await_member_decision"
        | "check_verification_eligibility";
    };

export const getExperimentDecisionOperation: PlatformOperation<
  z.infer<typeof round>,
  RoundDecision
> = {
  name: "get_experiment_decision",
  title: "Check Keep or Revert",
  description:
    "Resume an exact Experiment round, including a direct objective without a finding. Inspect the settled control. Only changes need Keep or Revert. When present, measurement.assessment describes evidence, not a verdict. Use get_climb for supporting reasons and next checks. A rule verdict is not member approval. Never Keep, Revert or start verification automatically.",
  readOnly: true,
  inputSchema: round,
  permalink: derivePermalinks((result) => {
    if (result.status === "stale") return [];
    const type = "preview_climb";
    const run = { ...reviewRef(result), label: "View round run" };
    return isPlatformResourceType(type)
      ? [run, { type, projectId: result.projectId, id: result.climbId }]
      : [run];
  }),
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const { climbId, runId, suiteId } = input;
    const projectId = project.id;
    const { climb, rounds } = await context.client.getClimb(
      { projectId, climbId },
      { signal: context.signal }
    );
    const match = rounds.find((r) => r.runId === runId);
    if (
      !match ||
      climb.id !== climbId ||
      climb.projectId !== projectId ||
      climb.suiteId !== suiteId
    ) {
      return { status: "stale", nextAction: "refresh_experiment" };
    }
    const { status, verdict, decidedBy, decidedAt } = match;
    const evidence = roundEvidence.safeParse(match);
    const result = {
      projectId,
      suiteId,
      climbId,
      runId,
      status,
      ...(evidence.success ? evidence.data : {}),
      verdict,
      decidedBy,
      decidedAt,
    };
    if (status === "running") return { ...result, nextAction: "wait" };
    if (status === "failed") return { ...result, nextAction: "stop" };
    if (match.kind === "baseline")
      return { ...result, nextAction: "inspect_control" };
    if (decidedBy !== "member" || !verdict || verdict === "not_decided") {
      return { ...result, nextAction: "await_member_decision" };
    }
    return {
      ...result,
      nextAction:
        verdict === "kept" ? "check_verification_eligibility" : "stop",
    };
  },
};
const decision = z.strictObject({
  ...scope,
  findingId: id,
  decidedAt: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Pass the saved acceptance time when resuming an accepted finding."
    ),
});
const proposal = z.strictObject({
  ...scope,
  title: z.string().trim().min(1).max(200),
  definition: z.string().max(1000).optional(),
  sessionIds: z.array(id).min(1).max(50),
});

type Run = { projectId: string; suiteId: string; runId: string };
type Proposed = Run & {
  findingId: string;
  nextAction: "await_member_decision";
};
function reviewRef(
  { projectId, suiteId, runId }: Run,
  findingId?: string,
  decidedAt?: number
) {
  return {
    type: "eval_run" as const,
    id: runId,
    projectId,
    parent: { type: "eval_suite" as const, id: suiteId },
    ...(findingId ? { review: { findingId, decidedAt } } : {}),
    label: "Open Review",
  };
}

export const searchReviewEvidenceOperation: PlatformOperation<
  z.infer<typeof search>,
  ReviewEvidence
> = {
  name: "search_review_evidence",
  title: "Compare Benchmark sessions",
  description:
    "Compare recorded calls and cases for a session from get_review_queue, including passes without generated findings. Previous runs are context only. A partial search cannot establish absence.",
  readOnly: true,
  inputSchema: search,
  permalink: derivePermalinks((result) => [
    { ...reviewRef(result), review: {} },
  ]),
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const { suiteId, runId, sessionId } = input;
    return context.client.searchReviewEvidence(
      { projectId: project.id, suiteId, runId, sessionId },
      { signal: context.signal }
    );
  },
};

export const proposeReviewEvidenceOperation: PlatformOperation<
  z.infer<typeof proposal>,
  Proposed
> = {
  name: "propose_review_evidence",
  title: "Propose a finding from Benchmark sessions",
  description:
    "Propose one finding from recorded sessions on this run. Do not include private notes or judgments. Save the finding ID and wait for a member in Review.",
  readOnly: false,
  risk: "none",
  inputSchema: proposal,
  permalink: derivePermalinks((result) => [
    reviewRef(result, result.findingId),
  ]),
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const { suiteId, runId, title, definition, sessionIds } = input;
    const ref = { projectId: project.id, suiteId, runId };
    const { findingIds } = await context.client.proposeReviewFindings(
      { ...ref, findings: [{ title, definition, sessionIds }] },
      { signal: context.signal }
    );
    return {
      ...ref,
      findingId: findingIds[0],
      nextAction: "await_member_decision",
    };
  },
};

export const getReviewStatusOperation: PlatformOperation<
  z.infer<typeof decision>,
  ReviewDecision
> = {
  name: "get_review_status",
  title: "Check a member’s Review decision",
  description:
    "Resume one finding. Save decidedAt on acceptance and pass it on every later read. A stale acceptance requires a fresh review. Acceptance never approves spending or saving an evaluator.",
  readOnly: true,
  inputSchema: decision,
  permalink: derivePermalinks((result) =>
    result.status === "stale"
      ? []
      : [
          reviewRef(
            result,
            result.findingId,
            result.status === "accepted" ? result.decidedAt : undefined
          ),
        ]
  ),
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const { suiteId, runId, findingId, decidedAt } = input;
    return context.client.getReviewStatus(
      { projectId: project.id, suiteId, runId, findingId, decidedAt },
      { signal: context.signal }
    );
  },
};
