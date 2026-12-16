/**
 * The door's two ways in for a mock with sign-in, hosted only (D12).
 *
 * - A mock token goes to the backend's token door and nowhere else. The person
 *   it names is served with a delegated bearer (D13), and the caller comes from
 *   the backend's answer, so tasks stay theirs across a token refresh.
 * - No bearer: an `on-connect` mock answers with a challenge (or the revision
 *   error, for a client too old for sign-in discovery); a `when-needed` mock
 *   serves its definition with no person behind it.
 */import {
  decideMockAuth,
  mockAuthResponse,
  mockChallengeMetadataUrl,
  readMockRequestBody,
  unauthorizedChallenge,
  type MockAuthHost,
  type MockAuthSettings,
} from "@mcpjam/sdk/mocks";
import { HOSTED_MODE, MCPJAM_HOSTED_ORIGIN } from "../../config.js";
import type { ManagerCallerContext } from "../../routes/web/auth.js";
import { mockRouteAddress } from "../../../shared/mock-address.js";
import type { AnonymousLiveCalls } from "./anonymous-forward.js";
import { resolveMockToken } from "./auth-backend.js";
import type { ResolvedMock } from "./backend.js";
import { MockRefusal, mockRefusalResponse, type MockRefusalKind } from "./refusal.js";
import { anonymousSignIn, descriptorSettings, mockSignInUrls } from "./sign-in-descriptor.js";

/** The caller's auth method once a mock token admitted them; never an org-bound credential. */
export const MOCK_TOKEN_AUTH_METHOD = "mock_token";

/** Who the route serves, once a door let the request in. */
export interface AdmittedCaller {
  resolved: ResolvedMock;
  caller: ManagerCallerContext;
  /** The bearer the backend's functions take for this caller; empty for an anonymous one. */
  bearerToken: string;
  auth?: MockAuthHost;
  /** An anonymous caller only: the tools the backend allows to call the real server, and where. */
  liveCalls?: AnonymousLiveCalls;
}

export interface MockTokenDoor {
  /** The mock token; sent only to the token door. */
  resolveCredential: string;
  /** A bearer for the person the token names (D13). */
  downstreamBearer: (caller: Required<Pick<ManagerCallerContext, "workosUserId" | "mcpjamOrganizationId">>) => Promise<string>;
}

const urlsOrRefuse = (mockId: string) => {
  const urls = mockSignInUrls(mockId);
  // A hosted deployment with no public URL has no address to bind a token to.
  if (!urls) throw new MockRefusal("unavailable");
  return urls;
};

export async function admitMockToken(
  mockId: string,
  door: MockTokenDoor,
  resolve: typeof resolveMockToken = resolveMockToken,
  pinnedVersion?: number,
): Promise<AdmittedCaller> {
  if (!HOSTED_MODE) throw new MockRefusal("sign_in_hosted_only");
  const urls = urlsOrRefuse(mockId);
  // A refreshed credential still serves this round's version, even if the mock was edited.
  const { resolved, signIn } = await resolve({
    token: door.resolveCredential,
    resource: urls.resource,
    ...(pinnedVersion !== undefined ? { version: pinnedVersion } : {}),
  });
  if (pinnedVersion !== undefined && (resolved.mockId !== mockId || resolved.version !== pinnedVersion)) {
    throw new MockRefusal("forbidden");
  }
  const person = { workosUserId: signIn.userId, mcpjamOrganizationId: signIn.orgId };
  return {
    resolved,
    caller: { authMethod: MOCK_TOKEN_AUTH_METHOD, ...person },
    bearerToken: await door.downstreamBearer(person),
    auth: {
      caller: {
        scopes: signIn.scopes,
        subject: signIn.subject,
        ...(signIn.email !== undefined && { email: signIn.email }),
        ...(signIn.name !== undefined && { name: signIn.name }),
      },
      resourceMetadata: urls.resourceMetadata,
    },
  };
}

/** The anonymous caller, or the response that refuses them before anything is served. */
export async function admitAnonymous(
  request: Request,
  mockId: string,
  answerFor: typeof anonymousSignIn = anonymousSignIn,
): Promise<AdmittedCaller | Response> {
  const { descriptor, resolved, liveCalls } = await answerFor(mockId);
  // No sign-in to ask for: the mock wants a person's own key, as before.
  if (!descriptor.signIn) throw new MockRefusal("unauthorized");
  const { resourceMetadata } = urlsOrRefuse(mockId);
  if (resolved) {
    // A listed tool calls the real server only when the backend allowed it (I9).
    const anonymousLiveCallAllowed = (tool: string) => liveCalls?.tools.has(tool) === true;
    const auth = { caller: undefined, resourceMetadata, anonymousLiveCallAllowed };
    return { resolved, caller: {}, bearerToken: "", auth, ...(liveCalls && { liveCalls }) };
  }
  // `on-connect`: the body is read first, so a client older than sign-in
  // discovery gets the revision error rather than a challenge it cannot follow.
  const settings = descriptorSettings(descriptor);
  const decision = decideMockAuth({
    settings,
    body: await readMockRequestBody(request),
    caller: undefined,
    resourceMetadata,
  });
  return mockAuthResponse(
    decision.kind === "http" || decision.kind === "revision"
      ? decision
      : { kind: "http", challenge: doorChallenge(settings, resourceMetadata) },
  );
}

/** The 401 challenge the door sends itself, shaped by the mock's challenge faults as the gate's are. */
function doorChallenge(settings: MockAuthSettings, resourceMetadata: string, invalidToken = false) {
  const oneAtATime = settings.faults?.includes("one-scope-at-a-time") ?? false;
  return unauthorizedChallenge({
    resourceMetadata: mockChallengeMetadataUrl(settings, resourceMetadata),
    scopes: oneAtATime ? settings.baseScopes.slice(0, 1) : settings.baseScopes,
    faults: settings.faults,
    ...(invalidToken && { invalidToken: true, description: INVALID_TOKEN }),
  });
}

// The token door's refusal does not tell a token for another mock from an
// expired or ended one, so this holds for each.
const INVALID_TOKEN = "This mock didn't accept your sign-in. Sign in again.";

/** A refusal a client outside MCPJam can act on: a challenge when hosted, the hosted address when local. */
export async function signInRefusal(mockId: string, kind: MockRefusalKind): Promise<Response> {
  if (!HOSTED_MODE) {
    const address = mockRouteAddress(MCPJAM_HOSTED_ORIGIN, mockId);
    return mockRefusalResponse("sign_in_hosted_only", {
      message: `This mock asks for sign-in, which only MCPJam's hosted app serves. Connect to ${address} instead.`,
    });
  }
  const urls = mockSignInUrls(mockId);
  let answer: Awaited<ReturnType<typeof anonymousSignIn>> | undefined;
  try {
    answer = urls && (await anonymousSignIn(mockId));
  } catch {
    answer = undefined; // the refusal below still says what to do, without the challenge
  }
  if (!urls || !answer?.descriptor.signIn) return mockRefusalResponse(kind);
  const settings = descriptorSettings(answer.descriptor);
  const challenge = doorChallenge(settings, urls.resourceMetadata, kind === "sign_in_invalid");
  return mockAuthResponse({ kind: "http", challenge });
}

export const SIGN_IN_REFUSALS: ReadonlySet<MockRefusalKind> = new Set([
  "sign_in_required",
  "sign_in_invalid",
  "sign_in_hosted_only",
]);
