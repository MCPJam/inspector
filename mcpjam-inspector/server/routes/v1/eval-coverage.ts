import { Hono } from "hono";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import {
  evalCoverageQuerySchema,
  evalCoverageRowSchema,
} from "@mcpjam/sdk/platform";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { parseWithSchema } from "../web/errors.js";
import { createConvexClient } from "./convex-client.js";
import { requireConvexIdShape } from "./convex-id-param.js";
import { translateConvexReadError } from "./convex-read-errors.js";
import { v1PageJson } from "./envelope.js";

const evalCoverage = new Hono();
const scope = "v1.eval-coverage";
const getProjectCoverage = makeFunctionReference<
  "query",
  {
    projectId: string;
    benchmarkIds: string[];
    paginationOpts: { numItems: number; cursor: string | null };
  },
  unknown
>("journeys:getProjectCoverage");

const coveragePage = z.object({
  page: z.array(evalCoverageRowSchema),
  isDone: z.boolean(),
  continueCursor: z.string(),
});

evalCoverage.get("/projects/:projectId/eval-coverage", async (c) => {
  const projectId = requireConvexIdShape(
    c.req.param("projectId"),
    "projectId",
    {
      scope,
      notFoundMessage: "Project not found.",
    },
  );
  const query = c.req.query();
  const {
    benchmarkIds = [],
    cursor,
    limit = 25,
  } = parseWithSchema(evalCoverageQuerySchema, {
    ...query,
    benchmarkIds: c.req.queries("benchmarkIds")?.flatMap((ids) => ids.split(",")),
    limit: query.limit === undefined ? undefined : Number(query.limit),
  });
  for (const id of benchmarkIds) {
    requireConvexIdShape(id, "benchmarkIds", {
      scope,
      notFoundMessage: "Benchmark not found.",
    });
  }
  const client = createConvexClient(await getConvexBearerForRequest(c));
  try {
    const result = await client.query(getProjectCoverage, {
      projectId,
      benchmarkIds,
      paginationOpts: { numItems: limit, cursor: cursor ?? null },
    });
    const { page, isDone, continueCursor } = coveragePage.parse(result);
    return v1PageJson(c, page, isDone ? undefined : continueCursor);
  } catch (error) {
    throw translateConvexReadError(error, { scope });
  }
});

export default evalCoverage;
