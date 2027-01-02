/**
 * Public `/api/v1` session review: the review queue of an eval run, notes on
 * sessions, and findings. The backend holds the flag, the membership checks and
 * the rule that only a member in the app accepts or dismisses a finding; what
 * an agent writes here is marked with the channel it came through.
 */
import { Hono, type Context } from "hono";
import { planEvalBenchmarkSchema } from "@mcpjam/sdk/platform";
import { benchmarkAccess, planBenchmark } from "./benchmark-plan.js";
import { z } from "zod";
import { NEW_EXPERIMENT_REQUIRED } from "@/shared/benchmark-approval";
import { convexErrorData } from "./convex-errors.js";
import { ErrorCode, WebRouteError, parseWithSchema } from "../web/errors.js";
import { resolveAgentSurface } from "../../utils/agent-attribution.js";
import { readJsonObjectBody } from "./adapter.js";
import { requireProjectIdArg } from "./convex-id-param.js";
import { v1Resource } from "./envelope.js";
import {
  gatedReadError,
  gatedWriteError,
  publicDoc,
} from "./gated-feature-errors.js";
import {
  deleteNote,
  editNote,
  readAcceptedFindings,
  requestBenchmarkApproval,
  reviewBenchmarkApproval,
  readApprovalStatus,
  readNotes,
  readQueue,
  readReviewEvidence,
  readReviewStatus,
  readRunFindings,
  readEvaluatorDraft,
  readFindingResolution,
  writeFindings,
  writeNote,
} from "./review-io.js";

const review = new Hono();

const text = z.string().trim().min(1);
const index = z.number().int().min(0);
const noteBody = z.strictObject({
  sessionId: text,
  kind: z.enum(["note", "nothing_to_note"]).optional(),
  anchor: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("session") }),
    z.strictObject({
      kind: z.literal("turn"),
      turnId: text.optional(),
      promptIndex: index,
    }),
    z.strictObject({
      kind: z.literal("tool"),
      toolCallId: text.optional(),
      toolName: text,
      promptIndex: index.optional(),
    }),
    z.strictObject({
      kind: z.literal("missing"),
      promptIndex: index.optional(),
      expected: text,
    }),
  ]),
  body: z.string().max(2000),
});
const noteEditBody = z.strictObject({ body: z.string().max(2000) });
const proposeBody = z.strictObject({
  suiteId: text.optional(),
  findings: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(200),
        definition: z.string().max(1000).optional(),
        noteIds: z.array(text).optional(),
        sessionIds: z.array(text).optional(),
      }),
    )
    .min(1)
    .max(20),
});
const notesQuery = z.object({ session: text.optional(), run: text.optional() });
const findingsQuery = z.object({
  run: text.optional(),
  status: z.literal("accepted").optional(),
});

function projectIdOf(c: Context): string {
  const projectId = c.req.param("projectId") ?? "";
  requireProjectIdArg(projectId, "v1.review");
  return projectId;
}

function exactlyOne(a: unknown, b: unknown, message: string): void {
  if ((a === undefined) === (b === undefined)) {
    throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, message);
  }
}

/** Rows of another project are not this project's, whatever the path asked. */
const inProject = (projectId: string) => (row: Record<string, unknown>) =>
  row.projectId === undefined || row.projectId === projectId;

// GET /v1/projects/:projectId/eval-runs/:runId/review-queue
review.get("/projects/:projectId/eval-runs/:runId/review-queue", async (c) => {
  const projectId = projectIdOf(c);
  try {
    return v1Resource(
      c,
      await readQueue(c, c.req.param("runId") ?? "", projectId),
    );
  } catch (error) {
    throw gatedReadError(error, "Eval run", "v1.review");
  }
});

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const approvalMockPin = z.strictObject({
  kind: z.literal("mock"),
  serverId: text,
  mockVersion: z.number().int().positive(),
});
const approvalPin = z.strictObject({
  kind: z.literal("preview"),
  serverId: text,
  buildId: text,
  catalogHash: digest,
});
const approvalFields = z.strictObject({
  skillScope: planEvalBenchmarkSchema.shape.skillScope,
  limitMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  verificationOf: text.optional(),
  approvedMock: z.strictObject({
    climbId: text,
    control: approvalMockPin,
    candidate: approvalMockPin,
  }).optional(),
  approvedPreview: z.strictObject({
    climbId: text,
    control: approvalPin,
    candidate: approvalPin,
    readOnly: z.literal(true),
  }).optional(),
  suiteId: text,
  caseIds: z.array(text).min(1).max(64).optional(),
  environmentIds: z.array(text).min(1).max(64).optional(),
  repetitions: z.number().int().min(1).max(64),
  planHash: digest,
  inputHash: digest,
});
const resumeFields = z.strictObject({
  selection: approvalFields.pick({ suiteId: true, approvedPreview: true, skillScope: true, caseIds: true, environmentIds: true, repetitions: true })
    .required({ caseIds: true, environmentIds: true }),
  pins: z.array(z.strictObject({ testCaseId: text, evalScenarioRevisionId: text.optional() })).min(1).max(64),
  approvedMock: approvalFields.shape.approvedMock,
  verificationOf: approvalFields.shape.verificationOf,
});
const approvalRequest = approvalFields.refine(
  (plan) => plan.limitMicros === undefined ||
    !(plan.approvedMock || plan.approvedPreview || plan.verificationOf),
  { message: "Set the spending limit only on the original Benchmark request.", path: ["limitMicros"] },
);

review.post("/projects/:projectId/benchmark-approvals", async (c) => {
  const projectId = projectIdOf(c);
  const { planHash, inputHash, verificationOf, limitMicros, ...selection } = parseWithSchema(approvalRequest, await readJsonObjectBody(c));
  try {
    if (selection.skillScope) {
      if (selection.approvedMock || selection.approvedPreview || verificationOf)
        throw new WebRouteError(409, ErrorCode.CONFLICT, "Review skills on the original Journey.");
      const current = await planBenchmark(c, await benchmarkAccess(c), selection);
      if (current.inputHash !== inputHash || current.planHash !== planHash)
        throw new WebRouteError(409, ErrorCode.CONFLICT, "Request a new Benchmark plan before approval.");
      selection.skillScope = current.skillScope;
    }
    return v1Resource(c, await requestBenchmarkApproval(c, {
      request: { ...selection, projectId }, planHash, inputHash, ...(verificationOf && { verificationOf }),
      ...(limitMicros !== undefined && { limitMicros }),
    }));
  } catch (error) {
    if (error instanceof WebRouteError) throw error;
    const code = convexErrorData(error)?.code;
    if (code === "EVAL_PAIR_NEW_EXPERIMENT") {
      throw new WebRouteError(409, ErrorCode.CONFLICT, NEW_EXPERIMENT_REQUIRED, { code });
    }
    throw gatedWriteError(error, "Benchmark approval");
  }
});

review.get("/projects/:projectId/benchmark-approvals/:requestId", async (c) => {
  const projectId = projectIdOf(c);
  try {
    const { requestId, suiteId, planHash, inputHash, expiresAt, limitMicros, remainingMicros, requiredMicros,
      coveredCosts, allowedVariants, requiresNarrowing, status, allowanceId, selection, pins, approvedMock, verificationOf } =
      await reviewBenchmarkApproval(c, { projectId, requestId: c.req.param("requestId") });
    const resume = (status === "pending" || status === "active") && selection
      ? resumeFields.parse({ selection, pins, approvedMock, verificationOf })
      : {};
    return v1Resource(c, { ...resume, projectId, requestId, suiteId, planHash, inputHash, expiresAt, limitMicros, remainingMicros, requiredMicros,
      coveredCosts, allowedVariants, requiresNarrowing, status, ...(status === "active" && { allowanceId }) });
  } catch (error) {
    throw gatedReadError(error, "Benchmark approval", "v1.review");
  }
});

const evidenceQuery = z.strictObject({ suiteId: text, sessionId: text });
const approvalQuery = z.strictObject({ planHash: text, allowanceId: text });

review.get("/projects/:projectId/eval-approval-status", async (c) => {
  const projectId = projectIdOf(c);
  const query = parseWithSchema(approvalQuery, c.req.query());
  try {
    return v1Resource(c, await readApprovalStatus(c, { projectId, ...query }));
  } catch (error) {
    throw gatedReadError(error, "Spending approval", "v1.review");
  }
});

const decisionQuery = z.strictObject({
  suiteId: text,
  findingId: text,
  decidedAt: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int()).optional(),
});

review.get("/projects/:projectId/eval-runs/:runId/review-evidence", async (c) => {
  const projectId = projectIdOf(c);
  const query = parseWithSchema(evidenceQuery, c.req.query());
  try {
    return v1Resource(c, await readReviewEvidence(c, {
      projectId, runId: c.req.param("runId"), ...query,
    }));
  } catch (error) {
    throw gatedReadError(error, "Review evidence", "v1.review");
  }
});

review.get("/projects/:projectId/eval-runs/:runId/review-status", async (c) => {
  const projectId = projectIdOf(c);
  const query = parseWithSchema(decisionQuery, c.req.query());
  try {
    return v1Resource(c, await readReviewStatus(c, {
      projectId, runId: c.req.param("runId"), ...query,
    }));
  } catch (error) {
    throw gatedReadError(error, "Review decision", "v1.review");
  }
});

// GET /v1/projects/:projectId/session-notes?session= or ?run=
review.get("/projects/:projectId/session-notes", async (c) => {
  const projectId = projectIdOf(c);
  const query = parseWithSchema(notesQuery, c.req.query());
  exactlyOne(
    query.session,
    query.run,
    "Give exactly one of `session` and `run`.",
  );
  try {
    const rows = await readNotes(
      c,
      query.session !== undefined
        ? { sessionId: query.session }
        : { runId: query.run! },
      projectId,
    );
    return v1Resource(c, {
      notes: rows.filter(inProject(projectId)).map(publicDoc),
    });
  } catch (error) {
    throw gatedReadError(error, "Session", "v1.review");
  }
});

// POST /v1/projects/:projectId/session-notes
review.post("/projects/:projectId/session-notes", async (c) => {
  const projectId = projectIdOf(c);
  const body = parseWithSchema(noteBody, await readJsonObjectBody(c));
  try {
    const written = await writeNote(c, {
      ...body,
      viaClient: resolveAgentSurface(c),
      projectId,
    });
    return v1Resource(c, { id: String(written) }, 201);
  } catch (error) {
    throw gatedWriteError(error, "Session note");
  }
});

// PATCH /v1/projects/:projectId/session-notes/:noteId
review.patch("/projects/:projectId/session-notes/:noteId", async (c) => {
  const projectId = projectIdOf(c);
  const body = parseWithSchema(noteEditBody, await readJsonObjectBody(c));
  const noteId = c.req.param("noteId") ?? "";
  try {
    await editNote(c, {
      noteId,
      body: body.body,
      viaClient: resolveAgentSurface(c),
      projectId,
    });
    return v1Resource(c, { id: noteId, updated: true });
  } catch (error) {
    throw gatedWriteError(error, "Session note");
  }
});

// DELETE /v1/projects/:projectId/session-notes/:noteId
review.delete("/projects/:projectId/session-notes/:noteId", async (c) => {
  const projectId = projectIdOf(c);
  const noteId = c.req.param("noteId") ?? "";
  try {
    await deleteNote(c, {
      noteId,
      viaClient: resolveAgentSurface(c),
      projectId,
    });
    return v1Resource(c, { id: noteId, removed: true });
  } catch (error) {
    throw gatedWriteError(error, "Session note");
  }
});

// POST /v1/projects/:projectId/eval-runs/:runId/review-findings
review.post(
  "/projects/:projectId/eval-runs/:runId/review-findings",
  async (c) => {
    const projectId = projectIdOf(c);
    const body = parseWithSchema(proposeBody, await readJsonObjectBody(c));
    try {
      const ids = await writeFindings(c, {
        runId: c.req.param("runId") ?? "",
        findings: body.findings,
        ...(body.suiteId ? { suiteId: body.suiteId } : {}),
        viaClient: resolveAgentSurface(c),
        projectId,
      });
      return v1Resource(c, { findingIds: ids }, 201);
    } catch (error) {
      throw gatedWriteError(error, "Review finding");
    }
  },
);

// GET /v1/projects/:projectId/review-findings?run= or ?status=accepted
review.get("/projects/:projectId/review-findings", async (c) => {
  const projectId = projectIdOf(c);
  const query = parseWithSchema(findingsQuery, c.req.query());
  exactlyOne(
    query.run,
    query.status,
    "Give exactly one of `run` and `status=accepted`.",
  );
  try {
    if (query.run !== undefined) {
      const { suggestions, findings } = await readRunFindings(
        c,
        query.run,
        projectId,
      );
      return v1Resource(c, {
        suggestions,
        findings: findings.filter(inProject(projectId)).map(publicDoc),
      });
    }
    const findings = await readAcceptedFindings(c, projectId);
    return v1Resource(c, { findings: findings.map(publicDoc) });
  } catch (error) {
    throw gatedReadError(error, "Review finding", "v1.review");
  }
});

const evaluatorDraft = z.strictObject({
  runId: text,
  suiteId: text,
  findingId: text,
  decidedAt: z.number().int().positive(),
  toolName: text,
});

review.post("/projects/:projectId/review-findings/evaluator-draft", async (c) => {
  const projectId = projectIdOf(c);
  const { runId, decidedAt, ...scope } = parseWithSchema(
    evaluatorDraft,
    await readJsonObjectBody(c),
  );
  try {
    c.header("Cache-Control", "no-store");
    const draft = await readEvaluatorDraft(c, {
      projectId,
      ...scope,
      sourceRunId: runId,
      acceptedAt: decidedAt,
    });
    return v1Resource(c, draft);
  } catch (error) {
    throw gatedReadError(error, "Review finding", "v1.review");
  }
});

const acceptanceQuery = evaluatorDraft.omit({ toolName: true }).extend({
  decidedAt: z.coerce.number().int().positive(),
  outcomeRunId: text.optional(),
});

review.get("/projects/:projectId/review-findings/resolution", async (c) => {
  const projectId = projectIdOf(c);
  const { runId, decidedAt, ...scope } = parseWithSchema(acceptanceQuery, c.req.query());
  try {
    c.header("Cache-Control", "no-store");
    const summary = await readFindingResolution(c, {
      projectId,
      ...scope,
      sourceRunId: runId,
      acceptedAt: decidedAt,
    });
    return v1Resource(c, summary);
  } catch (error) {
    throw gatedReadError(error, "Review finding", "v1.review");
  }
});

export default review;
