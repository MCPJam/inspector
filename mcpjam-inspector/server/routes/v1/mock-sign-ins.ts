/**
 * Public `/api/v1` sign-ins to a mock server. List shows the sign-ins the
 * caller can see: their own, or everyone's for an editor of the mock. End ends
 * one, so its client has to sign in again. Expire ends only an access token:
 * the next call refuses it and the client refreshes, which is how an agent
 * checks that refresh works. Expire takes a sign-in id, or `mine` for the
 * caller's own run sign-in, the one MCPJam's hosted runs use. The backend
 * (`mockSignIn:*`, with the caller's own bearer) decides whose sign-in it is
 * and answers `mock-servers-enabled`. Nothing here signs anyone in: consent
 * stays with the person (D10).
 */
import { Hono, type Context } from "hono";
import { makeFunctionReference } from "convex/server";
import type {
  PlatformMockSignIn,
  PlatformMockSignInEnded,
  PlatformMockSignInExpired,
  PlatformMockSignIns,
} from "@mcpjam/sdk/platform";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { requireProjectIdArg } from "./convex-id-param.js";
import { v1Resource } from "./envelope.js";
import { bearerOf, createConvexClient, readMock } from "./mock-server-io.js";
import { translateMockReadError, translateMockWriteError } from "./mock-server-support.js";

type Listed = { canEndOthers: boolean; signIns: PlatformMockSignIn[] };
type Target = { mockId: string } | { signInId: string };

const fn = {
  list: makeFunctionReference<"query", { mockId: string }, Listed>("mockSignIn:listMockSignIns"),
  end: makeFunctionReference<"mutation", { signInId: string }, { ended: true; signInId: string }>(
    "mockSignIn:endMockSignIn",
  ),
  expire: makeFunctionReference<"mutation", Target, { expired: true; signInId: string }>(
    "mockSignIn:expireMockSignIn",
  ),
};

const MINE = "mine";
const BASE = "/projects/:projectId/mock-servers/:mockId/sign-ins";

const notFound = () =>
  new WebRouteError(404, ErrorCode.NOT_FOUND, "No sign-in with that ID on this mock. List the mock's sign-ins for their IDs.", {
    code: "MOCK_SIGN_IN_NOT_FOUND",
  });

/** The path's project and mock, after checking the mock is in that project. */
async function mockOf(c: Context) {
  const projectId = c.req.param("projectId") ?? "";
  requireProjectIdArg(projectId, "v1.mock-sign-ins");
  const mockId = c.req.param("mockId") ?? "";
  await readMock(c, projectId, mockId);
  return { projectId, mockId, convex: createConvexClient(await bearerOf(c)) };
}

async function list(convex: ReturnType<typeof createConvexClient>, mockId: string): Promise<Listed> {
  try {
    return await convex.query(fn.list, { mockId });
  } catch (error) {
    throw translateMockReadError(error);
  }
}

/**
 * The sign-in the path names, from the caller's own list of this mock's: an id
 * on another mock, or one the caller cannot see, is not found here.
 */
async function signInOf(c: Context) {
  const scope = await mockOf(c);
  const signInId = c.req.param("signInId") ?? "";
  const { signIns } = await list(scope.convex, scope.mockId);
  if (!signIns.some((signIn) => signIn.id === signInId)) throw notFound();
  return { ...scope, signInId };
}

const mockSignIns = new Hono();

// GET /v1/projects/:projectId/mock-servers/:mockId/sign-ins
mockSignIns.get(BASE, async (c) => {
  const { projectId, mockId, convex } = await mockOf(c);
  const { canEndOthers, signIns } = await list(convex, mockId);
  const listed: PlatformMockSignIns = { projectId, mockId, canEndOthers, signIns };
  return v1Resource(c, listed);
});

// POST .../sign-ins/:signInId/expire; `mine` is the caller's own run sign-in.
mockSignIns.post(`${BASE}/:signInId/expire`, async (c) => {
  const mine = c.req.param("signInId") === MINE;
  const { projectId, mockId, convex, signInId } = mine
    ? { ...(await mockOf(c)), signInId: undefined }
    : await signInOf(c);
  let answer: { signInId: string };
  try {
    answer = await convex.mutation(fn.expire, signInId === undefined ? { mockId } : { signInId });
  } catch (error) {
    throw translateMockWriteError(error);
  }
  const expired: PlatformMockSignInExpired = { projectId, mockId, signInId: answer.signInId, expired: true };
  return v1Resource(c, expired);
});

// POST .../sign-ins/:signInId/end
mockSignIns.post(`${BASE}/:signInId/end`, async (c) => {
  const { projectId, mockId, convex, signInId } = await signInOf(c);
  try {
    await convex.mutation(fn.end, { signInId });
  } catch (error) {
    throw translateMockWriteError(error);
  }
  const ended: PlatformMockSignInEnded = { projectId, mockId, signInId, ended: true };
  return v1Resource(c, ended);
});

export default mockSignIns;
