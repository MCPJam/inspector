import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import { z } from "zod";
import type { ExperimentLaunch } from "../../services/evals/recorder.js";
import { journeyReferenceSchema } from "../../services/evals/scripted-journey-launch.js";
import { ErrorCode, WebRouteError, parseWithSchema } from "../web/errors.js";
import { readJsonObjectBody } from "./adapter.js";
import { cancelUnregistered, readClimb, submitRound } from "./climb-io.js";
import { gatedReadError, gatedWriteError } from "./gated-feature-errors.js";

const text = z.string().trim().min(1);
const launchBody = z.strictObject({
  experiment: z.strictObject({
    liveSkillsEnabled: z.literal(true).optional(),
    version: z.literal(1),
    requestKey: text.max(200),
    baselineRunId: text,
    parentRunId: text,
    mockServerId: text,
    mockVersion: z.number().int().positive(),
    kind: z.enum(["baseline", "change"]),
    aimKey: text.optional(),
    summary: text.max(500),
    removals: z.array(
      z.strictObject({ kind: z.enum(["tool", "skill"]), name: text }),
    ),
  }),
  // The normal eval schema validates these values. No authoring, refresh,
  // group, CI or replay fields can enter through the round endpoint.
  launch: z.strictObject({
    suiteId: text,
    serverIds: z.array(text).min(1).optional(),
    serverNames: z.array(text).min(1).optional(),
    environmentId: text.optional(),
    ephemeralEnvironment: z.literal(true).optional(),
    accounts: z
      .array(z.strictObject({ serverId: text, accountId: text }))
      .optional(),
    caseIds: z.array(text).optional(),
    iterationOverride: z.number().int().positive().optional(),
  }),
});

export type { ExperimentLaunch };

export async function readRoundLaunch(
  c: Context,
  projectId: string,
  climbId: string,
) {
  const { experiment, launch } = parseWithSchema(
    launchBody,
    await readJsonObjectBody(c),
  );
  if (!experiment.liveSkillsEnabled && experiment.removals.some(item => item.kind === "skill")) {
    throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, "Enable live skills on the baseline and every change to test skill removal.");
  }
  const read = await readClimb(c, climbId, experiment.mockServerId).catch(
    (error: unknown) => {
      throw gatedReadError(error, "Climb", "v1.climbs");
    },
  );
  if (read.climb.projectId !== projectId) {
    throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Climb not found");
  }
  if (read.experimentLaunchVersion !== 1) {
    throw new WebRouteError(
      422,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      "This project cannot launch rounds yet. Ask an admin to enable the experiment preview.",
    );
  }
  if (
    typeof read.climb.serverId !== "string" ||
    read.climb.suiteId !== launch.suiteId ||
    read.climb.baselineRunId !== experiment.baselineRunId ||
    Boolean(launch.environmentId) === Boolean(launch.serverIds) ||
    (launch.serverIds && launch.serverIds.length !== launch.serverNames?.length)
  ) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Use the climb's baseline, suite and one matching target.",
    );
  }
  const journeyReference = read.journeyReference === undefined
    ? undefined
    : journeyReferenceSchema.safeParse(read.journeyReference);
  if (journeyReference && (!journeyReference.success || journeyReference.data.serverId !== read.climb.serverId)) {
    throw new WebRouteError(409, ErrorCode.FEATURE_NOT_SUPPORTED, "The Journey reference server identity changed.");
  }
  return {
    experiment: { ...experiment, climbId }, launch, serverId: read.climb.serverId,
    journeyReference: journeyReference?.data,
  };
}

export async function registerRound(
  c: Context,
  experiment: ExperimentLaunch,
  runId: string,
) {
  const { climbId, mockServerId, mockVersion, kind, aimKey, summary } =
    experiment;
  // Each inbound request competes for execution. A lost registration
  // response must retry with the same claimant inside this request only.
  const executorId = randomUUID();
  const submit = () =>
    submitRound(c, {
      climbId,
      executorId,
      runId,
      mockServerId,
      mockVersion,
      kind,
      aimKey,
      summary,
    });
  try {
    return await submit();
  } catch (error) {
    // A lost response is not a refusal. Only the writer can atomically
    // decide whether a registration won the race with cancellation.
    const result = await cancelUnregistered(c, { climbId, runId });
    if (result.status === "registered") return submit();
    throw gatedWriteError(error, "Climb");
  }
}
