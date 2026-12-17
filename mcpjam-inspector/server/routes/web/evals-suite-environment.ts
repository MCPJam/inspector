import type { Context } from "hono";
import { createConvexClient } from "../../services/evals/route-helpers.js";
import { missingJourneyIsolation } from "../../services/evals/scripted-journey-launch.js";
import {
  environmentServerIds,
  environmentServerNames,
  EVAL_LAUNCH_SERVER_SOURCE,
  resolveEnvironmentForLaunch,
  translateEnvironmentResolveError,
  type ResolvedEnvironmentForLaunch,
} from "../../services/environments/resolve.js";
import { anyUnattendedLocalHarness } from "../../utils/harness/local/run-resources.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";

export async function resolveHostedSuiteEnvironment(
  c: Context,
  body: Record<string, unknown>,
  options: { suiteServerSkills: boolean; journeyServerId?: string },
): Promise<ResolvedEnvironmentForLaunch | undefined> {
  const { projectId, environmentId } = body;
  if (
    typeof projectId !== "string" ||
    !projectId ||
    typeof environmentId !== "string" ||
    !environmentId
  )
    return;

  // Use the same authoritative resolution for the connection and the run's
  // drift checks. An API key must be exchanged before it can query Convex.
  const bearer = await getConvexBearerForRequest(c);
  let environment: ResolvedEnvironmentForLaunch;
  try {
    const local =
      !options.journeyServerId &&
      (await anyUnattendedLocalHarness(
        c.req.header("authorization"),
        projectId,
      ));
    environment = await resolveEnvironmentForLaunch(
      createConvexClient(bearer),
      {
        serverSource: EVAL_LAUNCH_SERVER_SOURCE,
        suiteServerSkills: options.suiteServerSkills,
        ...(local && { runtimeVenue: "local" as const }),
        projectId,
        environmentId,
      },
    );
  } catch (error) {
    throw translateEnvironmentResolveError(error);
  }

  const serverIds = environmentServerIds(environment);
  if (
    options.journeyServerId &&
    (serverIds.length !== 1 || serverIds[0] !== options.journeyServerId)
  ) {
    throw missingJourneyIsolation();
  }
  body.serverIds = serverIds;
  const names = environmentServerNames(environment);
  if (names.length) body.serverNames = names;
  return environment;
}
