/**
 * The backend functions behind session review: the one place the Inspector
 * names them. Each is called with the caller's own bearer.
 */
import type { Context } from "hono";
import { makeFunctionReference } from "convex/server";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { createConvexClient } from "./convex-client.js";

const fn = {
  requestApproval: makeFunctionReference<"mutation">("evalRunStarts:requestBenchmarkApproval"),
  reviewApproval: makeFunctionReference<"mutation">("evalRunStarts:resumeBenchmarkApproval"),
  approval: makeFunctionReference<"query">("evalRunStarts:approvalStatus"),
  evidence: makeFunctionReference<"mutation">("reviewQueue:searchEvidence"),
  status: makeFunctionReference<"mutation">("reviewQueue:decisionStatus"),
  queue: makeFunctionReference<"query">("reviewQueue:getForRun"),
  addNote: makeFunctionReference<"mutation">("sessionNotes:add"),
  updateNote: makeFunctionReference<"mutation">("sessionNotes:update"),
  removeNote: makeFunctionReference<"mutation">("sessionNotes:remove"),
  notesForSession: makeFunctionReference<"query">(
    "sessionNotes:listForSession",
  ),
  notesForRun: makeFunctionReference<"query">("sessionNotes:listForRun"),
  resolution: makeFunctionReference<"mutation">("reviewFindings:getFindingResolution"),
  evaluatorDraft: makeFunctionReference<"mutation">(
    "reviewFindings:proposeHostedFindingEvaluator",
  ),
  propose: makeFunctionReference<"mutation">("reviewFindings:propose"),
  findingsForRun: makeFunctionReference<"query">("reviewFindings:listForRun"),
  acceptedForProject: makeFunctionReference<"query">(
    "reviewFindings:listAcceptedForProject",
  ),
};

type Row = Record<string, unknown>;

const client = async (c: Context) =>
  createConvexClient(await getConvexBearerForRequest(c));

type Acceptance = {
  projectId: string;
  suiteId: string;
  sourceRunId: string;
  findingId: string;
  acceptedAt: number;
};

export const readFindingResolution = async (
  c: Context,
  args: Acceptance & { outcomeRunId?: string },
) =>
  (await client(c)).mutation(fn.resolution, args);

export const readEvaluatorDraft = async (
  c: Context,
  args: Acceptance & { toolName: string },
) => (await client(c)).mutation(fn.evaluatorDraft, args);

export const readQueue = async (c: Context, runId: string, projectId: string) =>
  (await client(c)).query(fn.queue, { runId, projectId });

export const requestBenchmarkApproval = async (c: Context, args: Row) =>
  (await client(c)).mutation(fn.requestApproval, args);

export const reviewBenchmarkApproval = async (c: Context, args: { projectId: string; requestId: string }) =>
  (await client(c)).mutation(fn.reviewApproval, args);

export const readApprovalStatus = async (
  c: Context,
  args: { projectId: string; planHash: string; allowanceId: string },
) => (await client(c)).query(fn.approval, args);

export const readReviewEvidence = async (
  c: Context,
  args: { projectId: string; suiteId: string; runId: string; sessionId: string },
) => (await client(c)).mutation(fn.evidence, args);

export const readReviewStatus = async (
  c: Context,
  args: {
    projectId: string;
    suiteId: string;
    runId: string;
    findingId: string;
    decidedAt?: number;
  },
) => (await client(c)).mutation(fn.status, args);

export const readNotes = async (
  c: Context,
  scope: { sessionId: string } | { runId: string },
  projectId: string,
): Promise<Row[]> =>
  "sessionId" in scope
    ? (await client(c)).query(fn.notesForSession, {
        sessionId: scope.sessionId,
      })
    : (await client(c)).query(fn.notesForRun, {
        runKind: "eval",
        runId: scope.runId,
        projectId,
      });

export const writeNote = async (
  c: Context,
  args: {
    sessionId: string;
    kind?: string;
    anchor: unknown;
    body: string;
    viaClient: string;
    projectId: string;
  },
) => (await client(c)).mutation(fn.addNote, args);

export const editNote = async (
  c: Context,
  args: { noteId: string; body: string; viaClient: string; projectId: string },
) => (await client(c)).mutation(fn.updateNote, args);

export const deleteNote = async (
  c: Context,
  args: { noteId: string; viaClient: string; projectId: string },
) => (await client(c)).mutation(fn.removeNote, args);

export const writeFindings = async (
  c: Context,
  args: {
    runId: string;
    findings: unknown[];
    suiteId?: string;
    viaClient: string;
    projectId: string;
  },
) => (await client(c)).mutation(fn.propose, { runKind: "eval", ...args });

export const readRunFindings = async (
  c: Context,
  runId: string,
  projectId: string,
): Promise<{ suggestions: unknown[]; findings: Row[] }> =>
  (await client(c)).query(fn.findingsForRun, {
    runKind: "eval",
    runId,
    projectId,
  });

export const readAcceptedFindings = async (
  c: Context,
  projectId: string,
): Promise<Row[]> =>
  (await client(c)).query(fn.acceptedForProject, { projectId });
