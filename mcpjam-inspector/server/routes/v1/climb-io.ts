/**
 * The backend functions behind climbs: the one place the Inspector names them.
 * Each is called with the caller's own bearer.
 */
import type { Context } from "hono";
import { makeFunctionReference } from "convex/server";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { createConvexClient } from "./convex-client.js";

const fn = {
  start: makeFunctionReference<"mutation">("climbs:start"),
  get: makeFunctionReference<"query">("climbs:get"),
  list: makeFunctionReference<"query">("climbs:listForProject"),
  stop: makeFunctionReference<"mutation">("climbs:stop"),
  submit: makeFunctionReference<"mutation">("climbRounds:submit"),
};

type Row = Record<string, unknown>;

/** `climbs:get`: the climb, the baseline run's numbers for each target, and the rounds in order. */
export type ClimbRow = { climb: Row; baseline: unknown; rounds: Row[] };

const client = async (c: Context) =>
  createConvexClient(await getConvexBearerForRequest(c));

export const startClimb = async (
  c: Context,
  args: {
    baselineRunId: string;
    projectId: string;
    serverId: string;
    targets?: { kind: string; findingId?: string }[];
  },
): Promise<string> => (await client(c)).mutation(fn.start, args);

export const readClimb = async (
  c: Context,
  climbId: string,
): Promise<ClimbRow> => (await client(c)).query(fn.get, { climbId });

export const listClimbs = async (
  c: Context,
  projectId: string,
): Promise<Row[]> => (await client(c)).query(fn.list, { projectId });

export const stopClimb = async (c: Context, climbId: string) =>
  (await client(c)).mutation(fn.stop, { climbId });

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
  },
): Promise<{ roundId?: string; number: number }> =>
  (await client(c)).mutation(fn.submit, args);
