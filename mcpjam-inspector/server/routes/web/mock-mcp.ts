/**
 * The mock server's HTTP door: `/api/web/mock-mcp/:mockId`.
 *
 * A client outside MCPJam (Claude Code, Cursor, the SDK's own client) dials
 * this with its MCPJam API key or OAuth token as the bearer. The chain, in
 * order: a per-source limit, bearer auth, the refusal of anything that is not
 * a signed-in person, a per-key limit, then the handler, which asks the backend
 * about this caller on every request.
 * A grant opens nothing here (`services/mock/registry.ts` is the only door
 * for one).
 *
 * A mock with sign-in adds two ways in (`services/mock/sign-in-door.ts`),
 * each skipping bearer auth and the person check: a mock token, which only
 * the backend's token door reads, and no bearer at all on the hosted
 * Inspector, which the mock's own `auth` section decides. Anonymous callers
 * have their own limits per source and per mock.
 *
 * `/api/web/*`'s body cap and the app-wide Host and Origin checks run in front
 * of all of it; this file adds neither.
 */
import { Hono, type Context, type Next } from "hono";
import { bearerAuthMiddleware } from "../../middleware/bearer-auth.js";
import { mcpOperationRateLimit } from "../../middleware/mcp-operation-rate-limit.js";
import { mockAnonymousLimit, mockDoorSourceLimit } from "../../middleware/mock-door-source-limit.js";
import { looksLikeMockGrant, looksLikeMockToken } from "../../services/mock/grant-claims.js";
import { mockRefusalResponse, type MockRefusalKind } from "../../services/mock/refusal.js";
import { DEFAULT_MOCK_PROFILE, serveMock } from "../../services/mock/route.js";
import { resolveXaaIssuer } from "../../services/xaa-mint.js";
import { HOSTED_MODE } from "../../config.js";
import { getConvexBearerForDelegation, getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { callerContextFromHono } from "./auth.js";

/** The credential kinds that are a signed-in person acting. */
const PERSON_AUTH_METHODS: ReadonlySet<string> = new Set([
  "workos_api_key",
  "workos_agent",
  "authkit_jwt",
  "unverified_passthrough",
]);

function bearerOf(c: Context): string | undefined {
  const header = c.req.header("authorization");
  if (!header?.startsWith("Bearer ")) return undefined;
  return header.slice("Bearer ".length).trim() || undefined;
}

/**
 * Whatever the bearer chain refused with, a client of this route reads
 * JSON-RPC: a refusal in any other shape is rewritten, keeping its status.
 */
export async function mockBearerGate(c: Context, next: Next) {
  const token = bearerOf(c);
  // A local Inspector cannot ask the anonymous door (D12), so no bearer is refused as before.
  if (!token && !HOSTED_MODE) return mockRefusalResponse("unauthorized");
  // A grant copied from a log or a trace opens nothing here.
  if (token && looksLikeMockGrant(token)) return mockRefusalResponse("grant_over_http");
  if (!token || looksLikeMockToken(token)) {
    // These answer with the mock's own sign-in responses, which are not rewritten.
    c.set("mockSignInDoor", token ? "mock-token" : "anonymous");
    return next();
  }
  await next();
  const response = c.res;
  if (response.status < 400) return;
  let parsed: { jsonrpc?: unknown; message?: unknown } | undefined;
  try {
    parsed = JSON.parse(await response.clone().text()) as typeof parsed;
  } catch {
    parsed = undefined; // not JSON: the status alone decides
  }
  if (parsed?.jsonrpc === "2.0") return;
  // A 401 that carries the mock's sign-in challenge is a mock that asks for
  // sign-in, which no API key opens: say so, and keep the challenge.
  const challenged = response.headers
    .get("www-authenticate")
    ?.includes("resource_metadata=");
  const kind: MockRefusalKind =
    response.status === 401
      ? challenged
        ? "sign_in_required"
        : "unauthorized"
      : response.status === 403
        ? "forbidden"
        : response.status === 429
          ? "rate_limited"
          : "unavailable";
  const retryAfter = Number(response.headers.get("retry-after"));
  c.res = mockRefusalResponse(kind, {
    authMethod: c.get("authMethod") as string | undefined,
    ...(typeof parsed?.message === "string" && parsed.message.length <= 300
      ? { message: parsed.message }
      : {}),
    ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: retryAfter } : {}),
  });
}

/** Only a signed-in person gets past: a guest and a service credential are refused by name. */
export async function mockCallerGate(c: Context, next: Next) {
  const method = c.get("authMethod") as string | undefined;
  if (method === "guest") return mockRefusalResponse("guest");
  if (!method || !PERSON_AUTH_METHODS.has(method)) return mockRefusalResponse("forbidden");
  return next();
}

/** `middleware` for a person's own credential only; the sign-in doors skip it. */
const personOnly =
  (middleware: (c: Context, next: Next) => Promise<Response | void>) => (c: Context, next: Next) =>
    c.get("mockSignInDoor") ? next() : middleware(c, next);

/**
 * Mounted before the router, in this order, at `/mock-mcp/*`. The source limit
 * runs inside the gate (so its refusal is JSON-RPC) and before bearer auth.
 */
export const mockDoorMiddleware = [
  mockBearerGate,
  mockDoorSourceLimit,
  personOnly(bearerAuthMiddleware),
  personOnly(mockCallerGate),
] as const;

const mockMcp = new Hono();

// Per caller and per mock, after auth has said who the caller is and before the
// handler asks the backend anything. `serverId` is the name the limiter reads.
// A mock token is keyed on the token itself; anonymous callers have their own.
const perCaller = mcpOperationRateLimit("mock-mcp");
/** The gate does not rewrite the mock-token door's responses, so its 429 is made JSON-RPC here. */
async function perMockToken(c: Context, next: Next): Promise<Response | void> {
  const refused = await perCaller(c, next);
  // Within the limit, `next()` resolves to the context, not a response.
  if (!(refused instanceof Response)) return;
  const retryAfter = Number(refused.headers.get("retry-after"));
  return mockRefusalResponse(
    "rate_limited",
    Number.isFinite(retryAfter) && retryAfter > 0
      ? { retryAfterSeconds: retryAfter }
      : {},
  );
}
mockMcp.use("/:serverId", (c, next) => {
  const door = c.get("mockSignInDoor");
  if (door === "anonymous") return mockAnonymousLimit(c, next);
  return door === "mock-token" ? perMockToken(c, next) : perCaller(c, next);
});

mockMcp.all("/:mockId", (c) => {
  const profile = { ...DEFAULT_MOCK_PROFILE, xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE) };
  const door = c.get("mockSignInDoor");
  if (door === "anonymous") return serveMock(c.req.raw, c.req.param("mockId"), { kind: "anonymous", profile });
  if (door === "mock-token") {
    return serveMock(c.req.raw, c.req.param("mockId"), {
      kind: "mock-token",
      profile,
      resolveCredential: bearerOf(c) as string,
      // Never the mock token: a bearer minted for the person it names, kept in this process.
      downstreamBearer: ({ workosUserId, mcpjamOrganizationId }) =>
        getConvexBearerForDelegation(workosUserId, mcpjamOrganizationId),
    });
  }
  return serveMock(c.req.raw, c.req.param("mockId"), {
    kind: "http",
    bearerToken: bearerOf(c) as string,
    caller: callerContextFromHono(c),
    // An API key is no Convex token; the task store's functions need one minted for the person behind it.
    convexBearer: () => getConvexBearerForRequest(c),
    profile,
  });
});

export default mockMcp;
