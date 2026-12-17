import { z } from "zod";
import type { ExperimentLaunch } from "../../services/evals/recorder.js";
import { ErrorCode, WebRouteError } from "../web/errors.js";

const id = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const pin = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("preview"),
    serverId: id,
    buildId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,127}$/),
  }),
  z.strictObject({
    kind: z.literal("mock"),
    serverId: id,
    mockVersion: z.number().int().positive(),
  }),
]);

export const roundPair = z.strictObject({
  planHash: z.string().min(1),
  control: pin,
  candidate: pin,
  controlRunId: id.optional(),
});

function refuse(): never {
  throw new WebRouteError(
    409,
    ErrorCode.FEATURE_NOT_SUPPORTED,
    "Check the registered target, build and read-only tools before retrying this Experiment.",
  );
}

export function resolveRoundTarget(request: ExperimentLaunch) {
  const { pair, kind, mockServerId, mockVersion } = request;
  const active = kind === "baseline" ? pair?.control : pair?.candidate;
  if (
    pair &&
    (pair.control.kind !== pair.candidate.kind ||
      (kind === "change") !== Boolean(pair.controlRunId) ||
      active?.serverId !== mockServerId)
  )
    refuse();
  if (active?.kind === "preview") {
    if (
      mockVersion !== 0 ||
      request.liveSkillsEnabled ||
      request.removals.length ||
      pair?.control.kind !== "preview" ||
      pair.candidate.kind !== "preview" ||
      pair.control.serverId === pair.candidate.serverId ||
      pair.control.buildId === pair.candidate.buildId
    )
      refuse();
    return { serverId: active.serverId, buildId: active.buildId };
  }
  if (mockVersion < 1 || (active && active.mockVersion !== mockVersion))
    refuse();
  return { serverId: mockServerId, mockPin: { mockServerId, mockVersion } };
}

export interface TargetManager {
  getInitializationInfo(
    id: string,
  ): { serverVersion?: { version: string } } | undefined;
  listTools(
    id: string,
  ): Promise<{
    tools: {
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    }[];
    nextCursor?: string;
  }>;
}

// Completion must supply a newly authorized connection: initialization
// metadata from the execution connection cannot detect a replaced build.
export async function verifyRoundTarget(
  request: ExperimentLaunch,
  manager: TargetManager,
) {
  const { serverId, buildId } = resolveRoundTarget(request);
  if (!buildId) return;
  const { tools, nextCursor } = await manager.listTools(serverId);
  if (
    manager.getInitializationInfo(serverId)?.serverVersion?.version !==
      buildId ||
    nextCursor ||
    !tools.length ||
    tools.some(
      ({ annotations }) =>
        annotations?.readOnlyHint !== true ||
        annotations.destructiveHint === true,
    )
  )
    refuse();
  return buildId;
}
