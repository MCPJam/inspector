/**
 * The backend functions behind climbs: the one place the Inspector names them.
 * Each is called with the caller's own bearer.
 */
import type { Context } from "hono";
import type { RoundSkillEvidence } from "@mcpjam/sdk/mocks/definition";
import { makeFunctionReference } from "convex/server";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { createConvexClient } from "./convex-client.js";
import type { JourneyReferencePin } from "../../services/evals/journey-reference-server.js";

const fn = {
  start: makeFunctionReference<"mutation">("climbs:start"),
  get: makeFunctionReference<"query">("climbs:get"),
  evidence: makeFunctionReference<"query">("climbs:roundSkillEvidence"),
  list: makeFunctionReference<"query">("climbs:listForProject"),
  stop: makeFunctionReference<"mutation">("climbs:stop"),
  submit: makeFunctionReference<"mutation">("climbRounds:submit"),
  servers: makeFunctionReference<"query">("servers:getProjectServers"),
};

type Row = Record<string, unknown>;

/**
 * `climbs:get`: the climb, the baseline run's numbers for each target, the
 * rounds in order, and the mock asked for or the latest round's, with its
 * sign-in (null before any round).
 */
export type ClimbRow = {
  experimentLaunchVersion?: number;
  journeyReference?: JourneyReferencePin;
  climb: Row;
  baseline: unknown;
  rounds: Row[];
  mock?: Row | null;
};

const client = async (c: Context) =>
  createConvexClient(await getConvexBearerForRequest(c));

export const startClimb = async (
  c: Context,
  args: {
    baselineRunId: string;
    projectId: string;
    serverId: string;
    objective?: "pass_rate" | "tokens";
    findingId?: string;
    targets?: { kind: string; findingId?: string }[];
  },
): Promise<string> => (await client(c)).mutation(fn.start, args);

/** `mockId` names the mock whose sign-in the read shows; the backend refuses one not of the climb's server. */
export const readClimb = async (
  c: Context,
  climbId: string,
  mockId?: string,
  referenceProjectId?: string,
): Promise<ClimbRow> => {
  const convex = await client(c);
  const args = { climbId, ...(mockId && { mockId }) };
  if (!referenceProjectId) return convex.query(fn.get, args);
  try {
    return await convex.query(fn.get, { ...args, referenceProjectId });
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !/ArgumentValidationError:[^\n]*extra field .?referenceProjectId.? that is not in the validator/.test(error.message)
    ) throw error;
    return convex.query(fn.get, args);
  }
};

export const readRoundSkillEvidence = async (
  c: Context,
  climbId: string,
  number: number,
): Promise<RoundSkillEvidence | null> =>
  (await client(c)).query(fn.evidence, { climbId, number });

export const listClimbs = async (
  c: Context,
  projectId: string,
) => {
  const convex = await client(c);
  const climbs: Row[] = await convex.query(fn.list, { projectId });
  let previewTargets: Row[];
  try {
    previewTargets = await convex.query(
      makeFunctionReference<"query">("climbs:discoverPreviewTargets"),
      { projectId },
    );
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !/Could not find public function[^\n]*climbs:discoverPreviewTargets\b/.test(error.message)
    ) throw error;
    previewTargets = [];
  }
  return { climbs, previewTargets };
};

export const stopClimb = async (c: Context, climbId: string) =>
  (await client(c)).mutation(fn.stop, { climbId });

export const cancelUnregistered = async (
  c: Context, args: { climbId: string; runId: string },
): Promise<{ status: "registered" | "cancelled" }> =>
  (await client(c)).mutation(makeFunctionReference<"mutation">("climbRounds:cancelUnregistered"), args);

export const submitRound = async (
  c: Context,
  args: {
    climbId: string;
    mockServerId: string;
    mockVersion: number;
    runId: string;
    kind: "baseline" | "change";
    aimKey?: string;
    summary: string;
    executorId?: string;
  },
): Promise<{ roundId?: string; number: number; ownsExecution?: boolean }> =>
  (await client(c)).mutation(fn.submit, args);

/** A project server's name, for a hand-over that names the real server. */
export async function readServerName(
  c: Context,
  projectId: string,
  serverId: string,
): Promise<string | undefined> {
  const servers: { _id: string; name?: string }[] = await (
    await client(c)
  ).query(fn.servers, { projectId });
  return servers.find((s) => String(s._id) === serverId)?.name;
}

export async function confirmRoundBuild(
  bearer: string,
  args: { climbId: string; runId: string; executorId: string; buildId: string },
) {
  await createConvexClient(bearer).mutation(
    makeFunctionReference<"mutation">("climbRounds:verifyTarget"),
    args,
  );
}

export async function readReviewedTarget(
  c: Context,
  projectId: string,
  experiment: import("../../services/evals/recorder.js").ExperimentLaunch,
): Promise<{ name: string; registrationHash?: string; hostConfig: Record<string, unknown>; caseIds: string[]; repetitions: number }> {
  return (await client(c)).query(
    makeFunctionReference<"query">("climbRounds:reviewedTarget"),
    { projectId, experiment },
  );
}

export async function preflightRoundCell(
  bearer: string,
  args: { climbId: string; executorId: string; runId: string; iterationId: string },
): Promise<import("../../services/evals/experiment-journey.js").ExperimentCellReceipt> {
  return createConvexClient(bearer).query(
    makeFunctionReference<"query">("climbRounds:preflightCell"),
    args,
  );
}
