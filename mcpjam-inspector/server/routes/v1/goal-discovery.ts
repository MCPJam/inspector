import { Hono } from "hono";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import {
  exploreEvalGoalsSchema,
  reviewEvalGoalsSchema,
  decideEvalGoalSchema,
  goalReviewSchema,
} from "@mcpjam/sdk/platform";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { parseWithSchema } from "../web/errors.js";
import { readJsonObjectBody } from "./adapter.js";
import { createConvexClient } from "./convex-client.js";
import { requireConvexIdShape } from "./convex-id-param.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { v1Resource } from "./envelope.js";
const goals = new Hono();

goals.post("/projects/:projectId/eval-goals/explore", async (c) => {
  const projectId = requireConvexIdShape(
    c.req.param("projectId"),
    "projectId",
    { scope: "v1.eval-goals", notFoundMessage: "Project not found." },
  );
  const body = parseWithSchema(
    exploreEvalGoalsSchema,
    await readJsonObjectBody(c),
  );
  const client = createConvexClient(await getConvexBearerForRequest(c));
  const args = { projectId, ...body };
  const ref = makeFunctionReference<"action", typeof args, unknown>(
    "journeys:exploreGoals",
  );
  try {
    return v1Resource(
      c,
      reviewEvalGoalsSchema.parse(await client.action(ref, args)),
    );
  } catch (error) {
    throw translateConvexWriteError(error, {
      resource: "Goal",
      notFoundMessage: "Goal not found.",
    });
  }
});

goals.post("/projects/:projectId/eval-goals/review", async (c) => {
  const projectId = requireConvexIdShape(
    c.req.param("projectId"),
    "projectId",
    { scope: "v1.eval-goals", notFoundMessage: "Project not found." },
  );
  const body = parseWithSchema(
    reviewEvalGoalsSchema,
    await readJsonObjectBody(c),
  );
  const client = createConvexClient(await getConvexBearerForRequest(c));
  const args = { projectId, ...body };
  const ref = makeFunctionReference<"query", typeof args, unknown>(
    "journeys:reviewGoalDiscovery",
  );
  try {
    return v1Resource(c, goalReviewSchema.parse(await client.query(ref, args)));
  } catch (error) {
    throw translateConvexWriteError(error, {
      resource: "Goal",
      notFoundMessage: "Goal not found.",
    });
  }
});

goals.post("/projects/:projectId/eval-goals/decide", async (c) => {
  const projectId = requireConvexIdShape(
    c.req.param("projectId"),
    "projectId",
    { scope: "v1.eval-goals", notFoundMessage: "Project not found." },
  );
  const body = parseWithSchema(
    decideEvalGoalSchema,
    await readJsonObjectBody(c),
  );
  const client = createConvexClient(await getConvexBearerForRequest(c));
  const args = { projectId, ...body };
  const ref = makeFunctionReference<"mutation", typeof args, unknown>(
    "journeys:decideGoalDiscovery",
  );
  try {
    return v1Resource(
      c,
      z
        .object({ goalId: z.string().optional() })
        .parse(await client.mutation(ref, args)),
    );
  } catch (error) {
    throw translateConvexWriteError(error, {
      resource: "Goal",
      notFoundMessage: "Goal not found.",
    });
  }
});
export default goals;
