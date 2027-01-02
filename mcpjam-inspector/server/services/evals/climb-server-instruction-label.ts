import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import { logger } from "../../utils/logger";

export type ClimbServerInstructionLabel = {
  serverId: string;
  label: string;
};

const getFrozenRun = makeFunctionReference<"query", { runId: string }>(
  "testSuites:getTestSuiteRun",
);

const frozenBindings = z.object({
  configSnapshot: z.object({
    environment: z.object({
      serverBindings: z.array(
        z.object({
          serverName: z.string(),
          projectServerId: z.string().optional(),
          workspaceServerId: z.string().optional(),
        }),
      ),
    }),
  }),
});

/** Use only the writer-confirmed Climb mapping and the baseline's frozen name. */
export async function readClimbServerInstructionLabel(
  client: ConvexHttpClient,
  mapping: { baselineRunId: string; serverId: string; mockServerId: string },
): Promise<ClimbServerInstructionLabel | undefined> {
  const { baselineRunId, serverId, mockServerId } = mapping;
  // The details query can fill missing snapshot bindings from the live suite.
  // The run query authorizes run.view and returns the stored environment.
  let run: unknown;
  try {
    run = await client.query(getFrozenRun, { runId: baselineRunId });
  } catch {
    logger.warn("[evals] Climb baseline run unavailable for server instructions", {
      baselineRunId,
    });
    return undefined;
  }

  const parsed = frozenBindings.safeParse(run);
  const matches = parsed.success
    ? parsed.data.configSnapshot.environment.serverBindings.filter(
        (binding) =>
          (binding.projectServerId ?? binding.workspaceServerId) === serverId,
      )
    : [];
  const label = matches.length === 1 ? matches[0]?.serverName : undefined;
  if (
    !label?.trim() ||
    !parsed.success ||
    parsed.data.configSnapshot.environment.serverBindings.some(
      (binding) =>
        binding !== matches[0] &&
        binding.serverName.trim().toLowerCase() === label.trim().toLowerCase(),
    )
  ) {
    logger.warn("[evals] Climb baseline has no frozen server instruction label", {
      baselineRunId,
      serverId,
    });
    return undefined;
  }
  return { serverId: mockServerId, label };
}
