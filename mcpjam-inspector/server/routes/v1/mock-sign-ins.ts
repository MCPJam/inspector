/**
 * Public `/api/v1` sign-ins to a mock server. Expire ends the access token of
 * the caller's own run sign-in for a mock, the one MCPJam's hosted runs use:
 * the next call refuses it, and MCPJam's client refreshes once. An agent uses
 * it to check that refresh works. The sign-in itself goes on, and the backend
 * (`mockSignIn:expireMockSignIn`, with the caller's own bearer) decides whose
 * sign-in it is. Behind `mock-servers-enabled`, which the backend answers.
 */
import { Hono } from "hono";
import { makeFunctionReference } from "convex/server";
import type { PlatformMockSignInExpired } from "@mcpjam/sdk/platform";
import { requireProjectIdArg } from "./convex-id-param.js";
import { v1Resource } from "./envelope.js";
import { bearerOf, createConvexClient, readMock } from "./mock-server-io.js";
import { translateMockWriteError } from "./mock-server-support.js";

const fn = {
  expire: makeFunctionReference<"mutation", { mockId: string }, { expired: true; signInId: string }>(
    "mockSignIn:expireMockSignIn",
  ),
};

const mockSignIns = new Hono();

// POST /v1/projects/:projectId/mock-servers/:mockId/sign-ins/mine/expire: the caller's own run sign-in.
mockSignIns.post("/projects/:projectId/mock-servers/:mockId/sign-ins/mine/expire", async (c) => {
  const projectId = c.req.param("projectId") ?? "";
  requireProjectIdArg(projectId, "v1.mock-sign-ins");
  const mockId = c.req.param("mockId") ?? "";
  // The path names a project; a mock in another one is not found here.
  await readMock(c, projectId, mockId);
  let answer: { signInId: string };
  try {
    answer = await createConvexClient(await bearerOf(c)).mutation(fn.expire, { mockId });
  } catch (error) {
    throw translateMockWriteError(error);
  }
  const expired: PlatformMockSignInExpired = { projectId, mockId, signInId: answer.signInId, expired: true };
  return v1Resource(c, expired);
});

export default mockSignIns;
