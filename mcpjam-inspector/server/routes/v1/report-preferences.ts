import { Hono } from "hono";
import { z } from "zod";
import { makeFunctionReference } from "convex/server";
import type { PlatformReportPreferences } from "@mcpjam/sdk/platform";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { parseWithSchema } from "../web/errors.js";
import { readJsonObjectBody } from "./adapter.js";
import { createConvexClient } from "./convex-client.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { looksLikeConvexId } from "./convex-id-param.js";
import { translateConvexReadError } from "./convex-read-errors.js";
import { v1Resource } from "./envelope.js";

const read = makeFunctionReference<
  "query",
  Record<string, never>,
  PlatformReportPreferences
>("reportPreferences:get");
const update = makeFunctionReference<
  "mutation",
  { patch: Partial<PlatformReportPreferences> },
  PlatformReportPreferences
>("reportPreferences:update");

const id = z
  .string()
  .refine(looksLikeConvexId, "Choose a valid project or client.");
const patch = z.strictObject({
  projectId: id.nullable().optional(),
  hostIds: z.array(id).optional(),
  sessionsPerGoal: z.int().min(1).max(5).nullable().optional(),
  judgeModel: z.string().max(200).nullable().optional(),
});
const reportPreferences = new Hono();

reportPreferences.get("/report-preferences", async (c) => {
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  try {
    return v1Resource(c, await convex.query(read, {}));
  } catch (error) {
    throw translateConvexReadError(error, { scope: "v1.report-preferences" });
  }
});

reportPreferences.patch("/report-preferences", async (c) => {
  // An actor can supply defaults only. The backend checks project membership
  // and client ownership under its own authenticated user in the transaction.
  const body = parseWithSchema(patch, await readJsonObjectBody(c));
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  try {
    return v1Resource(c, await convex.mutation(update, { patch: body }));
  } catch (error) {
    throw translateConvexWriteError(error, { resource: "Report preferences" });
  }
});

export default reportPreferences;
