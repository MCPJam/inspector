/**
 * Public v1 regrade of a swarm run's sessions.
 *
 *   POST /projects/:projectId/swarm-runs/:swarmRunId/judge
 *     `swarmRegrade:requestSwarmRunJudge`: queue a grade for each session
 *     without a verdict (no grade, or a failed one), or only for the named
 *     `sessionIds`, optionally on another judge. 202 once the grades are
 *     queued; a run-wide request leaves sessions with a verdict as they are,
 *     and a named request lists the ones it left under `skipped`.
 *
 * The backend refuses before queueing anything: the kill switch, a guest, an
 * ineligible judge, a run with no launcher or a suspended one, and the
 * organization's spend limits. Guest-DENIED by default: no
 * GUEST_ALLOWED_V1_RULES entry matches it.
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { PlatformSwarmRunJudgeRequested } from "@mcpjam/sdk/platform";
import { createConvexClient } from "./convex-client.js";
import { translateAddressedConvexWriteError } from "./convex-errors.js";
import { requireProjectIdArg } from "./convex-id-param.js";
import { v1Resource } from "./envelope.js";
import { judgeModelIdInputSchema, judgeRunOverride } from "./judge-model-id.js";
import { modelSelectionSchema } from "./model-selection-schema.js";
import { ErrorCode, WebRouteError, parseWithSchema } from "../web/errors.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";

const SCOPE = "v1.swarm-runs";
const NOT_FOUND =
  "This swarm run, or a session you named, was not found in this project. Check the ids and try again.";

const judgeRequestSchema = z.strictObject({
  /** At most 200 of the swarm run's session ids; omitted grades them all. */
  sessionIds: z.array(z.string().trim().min(1)).min(1).max(200).optional(),
  /** Judge model for these grades only, normalized by `judgeRunOverride`. */
  model: judgeModelIdInputSchema.optional(),
  /** The judge's full selection; must name `model` when both are sent. */
  modelSelection: modelSelectionSchema.optional(),
});

/** The body, where a POST with none asks for every session. */
async function readBody(c: Context): Promise<unknown> {
  const raw = await c.req.text();
  if (raw.length === 0) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Request body must be valid JSON.",
    );
  }
}

const swarmRunJudge = new Hono();

// POST /v1/projects/:projectId/swarm-runs/:swarmRunId/judge
swarmRunJudge.post(
  "/projects/:projectId/swarm-runs/:swarmRunId/judge",
  async (c) => {
    const projectId = requireProjectIdArg(c.req.param("projectId"), SCOPE);
    const swarmRunId = c.req.param("swarmRunId");
    if (!swarmRunId || swarmRunId.length > 64) {
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "swarmRunId must be 1 to 64 characters.",
      );
    }
    const body = parseWithSchema(judgeRequestSchema, await readBody(c));
    const { judgeModel, judgeSelection } = judgeRunOverride(
      body.model ?? body.modelSelection?.modelId,
      body.modelSelection,
    );
    const client = createConvexClient(await getConvexBearerForRequest(c));
    let answer: { swarmRunId: string; skipped?: unknown[] };
    try {
      answer = (await client.mutation(
        "swarmRegrade:requestSwarmRunJudge" as never,
        {
          projectId,
          swarmRunId,
          ...(body.sessionIds ? { sessionIds: body.sessionIds } : {}),
          ...(judgeModel ? { judgeModel } : {}),
          ...(judgeSelection ? { judgeSelection } : {}),
        } as never,
      )) as typeof answer;
    } catch (error) {
      // A non-member's refusal reaches us masked; answer it as the read does.
      throw await translateAddressedConvexWriteError(
        error,
        {
          resource: "Swarm run judge",
          notFoundMessage: NOT_FOUND,
          fallbackMessage:
            "MCPJam could not queue these grades. Ask for them again.",
        },
        async () =>
          (await client.query(
            "swarmRuns:getSwarmRun" as never,
            { projectId, swarmRunId } as never,
          )) !== null,
      );
    }
    const requested: PlatformSwarmRunJudgeRequested = {
      swarmRunId: answer.swarmRunId,
      projectId,
      status: "pending",
      ...(answer.skipped
        ? {
            skipped:
              answer.skipped as PlatformSwarmRunJudgeRequested["skipped"],
          }
        : {}),
    };
    return v1Resource(c, requested, 202);
  },
);

export default swarmRunJudge;
