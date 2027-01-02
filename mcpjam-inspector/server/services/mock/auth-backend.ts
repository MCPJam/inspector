/**
 * Every backend call a mock's sign-in makes, so the shapes change here alone.
 *
 * - The issuer endpoints, `POST /web/mock-auth/<endpoint>`: JSON with the
 *   mock's id in, JSON with OAuth error codes out, no credential (the consent
 *   pair also takes the person's bearer).
 * - The two `resolve` doors only the hosted Inspector may use (D14), sent with
 *   `INSPECTOR_SERVICE_TOKEN`: the token door `{ token, resource }` and the
 *   anonymous door `{ mockId, anonymous: true }`.
 *
 * Nothing here logs a body: they carry codes, verifiers, secrets and tokens.
 */
import { MOCK_AUTH_ASK, MOCK_AUTH_CHALLENGES } from "@mcpjam/sdk/mocks";
import { logger } from "../../utils/logger.js";
import { serviceCredentialHeaders } from "../service-credential.js";
import { readAnonymousLiveCalls, type AnonymousLiveCalls } from "./anonymous-forward.js";
import { asResolved, postResolve, type MockRealAccount, type PinnedDiscovery, type ResolvedMock } from "./backend.js";
import { MockRefusal } from "./refusal.js";

const ISSUER_TIMEOUT_MS = 10_000;

// prettier-ignore
export type MockAuthEndpoint = "descriptor" | "register" | "authorize" | "consent/read" | "consent/decide" | "token" | "revoke";

/** How a mock asks for sign-in, as far as the door and the discovery documents need; never definition content. */
export type MockSignInDescriptor =
  | { mockId: string; signIn: false }
  | {
      mockId: string;
      signIn: true;
      ask: (typeof MOCK_AUTH_ASK)[number];
      challenge: (typeof MOCK_AUTH_CHALLENGES)[number];
      scopes: string[];
      baseScopes: string[];
      registration: { dynamic: boolean; clientIdMetadataDocuments: boolean };
      refreshTokens: boolean;
      /** The mock's `auth.faults`; the SDK builders read only the faults they play. */
      faults: string[];
    };

/** The person a mock token names. `userId` is the WorkOS user id, `orgId` the MCPJam organization id. */
export interface MockSignIn {
  userId: string;
  orgId: string;
  subject: string;
  email?: string;
  name?: string;
  scopes: string[];
}

export interface MockAuthAnswer {
  status: number;
  body: unknown;
  headers: Headers;
}

/** One issuer call. Throws only when the backend could not be reached or answered no JSON. */
export async function callMockAuth(
  endpoint: MockAuthEndpoint,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<MockAuthAnswer> {
  try {
    const convexUrl = process.env.CONVEX_HTTP_URL;
    if (!convexUrl) throw new Error("CONVEX_HTTP_URL is not set.");
    const response = await fetch(`${convexUrl}/web/mock-auth/${endpoint}`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ISSUER_TIMEOUT_MS),
    });
    return { status: response.status, body: await response.json(), headers: response.headers };
  } catch (error) {
    logger.warn("[mock-auth] a sign-in call to the backend failed", {
      endpoint,
      error: error instanceof Error ? error.name : typeof error,
    });
    throw error;
  }
}

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj => (typeof value === "object" && value !== null ? (value as Obj) : {});
const oneOf = <T extends string>(values: readonly T[], value: unknown) => values.find((item) => item === value);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);

/** The descriptor in an answer, or undefined when this build cannot read it. */
export function readDescriptor(raw: unknown, mockId: string): MockSignInDescriptor | undefined {
  const d = obj(raw);
  if (d.signIn === false) return { mockId, signIn: false };
  const ask = oneOf(MOCK_AUTH_ASK, d.ask);
  const challenge = oneOf(MOCK_AUTH_CHALLENGES, d.challenge);
  if (d.signIn !== true || !ask || !challenge) return undefined;
  const registration = obj(d.registration);
  return {
    mockId,
    signIn: true,
    ask,
    challenge,
    scopes: strings(d.scopes),
    baseScopes: strings(d.baseScopes),
    registration: {
      dynamic: registration.dynamic !== false,
      clientIdMetadataDocuments: registration.clientIdMetadataDocuments !== false,
    },
    refreshTokens: obj(d.tokens).refreshTokens !== false,
    faults: strings(d.faults),
  };
}

/** The unauthenticated descriptor, for the discovery documents; undefined for no such mock. */
export async function fetchSignInDescriptor(mockId: string): Promise<MockSignInDescriptor | undefined> {
  const answer = await callMockAuth("descriptor", { mockId });
  if (answer.status === 404) return undefined;
  const descriptor = answer.status === 200 ? readDescriptor(answer.body, mockId) : undefined;
  if (!descriptor) throw new Error(`The sign-in descriptor read answered ${answer.status}.`);
  return descriptor;
}

async function resolveAsService(body: Obj): Promise<Obj> {
  const headers = serviceCredentialHeaders();
  // Neither door answers without the credential: an outage, not the caller's fault.
  if (Object.keys(headers).length === 0) throw new MockRefusal("unavailable");
  return obj(await postResolve({ ...headers, "Content-Type": "application/json" }, body));
}

/**
 * The real server's lists as anyone sees them, saved on the version (D9), as
 * the listing an anonymous caller is served from with no network read. Each
 * non-empty family is declared, so its methods reach the mock.
 */
export function anonymousDiscovery(raw: unknown): PinnedDiscovery | undefined {
  const lists = obj(raw);
  const family = (name: string) => (Array.isArray(lists[name]) ? (lists[name] as Obj[]) : []);
  const [tools, prompts, resources] = [family("tools"), family("prompts"), family("resources")];
  if (tools.length + prompts.length + resources.length === 0) return undefined;
  const capabilities = {
    ...(tools.length > 0 && { tools: {} }),
    ...(prompts.length > 0 && { prompts: {} }),
    ...(resources.length > 0 && { resources: {} }),
  };
  return { capabilities, tools: tools as PinnedDiscovery["tools"], prompts, resources };
}

/**
 * The anonymous door: the descriptor always; for `when-needed` the version to
 * serve, and the tools the backend allows to make live calls, if any (I9).
 */
export async function resolveAnonymous(
  mockId: string,
): Promise<{ descriptor: MockSignInDescriptor; resolved?: ResolvedMock; liveCalls?: AnonymousLiveCalls }> {
  const body = await resolveAsService({ mockId, anonymous: true });
  const descriptor = readDescriptor(body.descriptor, mockId);
  if (!descriptor) throw new MockRefusal("invalid_definition");
  const servable = descriptor.signIn && descriptor.ask === "when-needed" && body.definition !== undefined;
  if (!servable) return { descriptor };
  const liveCalls = readAnonymousLiveCalls(body);
  const discovery = anonymousDiscovery(body.anonymousLists);
  const resolved = { ...asResolved(body), ...(discovery && { discovery }) };
  return { descriptor, resolved, ...(liveCalls && { liveCalls }) };
}

export interface TokenAnswer {
  resolved: ResolvedMock;
  signIn: MockSignIn;
}

function readRealAccount(raw: unknown): { realAccount?: MockRealAccount } {
  const { connectionId, name, state, serverName } = obj(raw);
  const known = oneOf(["ok", "removed", "needs-reconnect"] as const, state);
  if (typeof connectionId !== "string" || typeof name !== "string" || !known) return {};
  return { realAccount: { connectionId, name, state: known, ...(typeof serverName === "string" && { serverName }) } };
}

/** The token door. `resource` is this door's address; the backend checks the token's audience against it. */
export async function resolveMockToken(input: { token: string; resource: string; version?: number }): Promise<TokenAnswer> {
  const body = await resolveAsService(input);
  const { userId, orgId, subject, email, name, scopes, realAccount } = obj(body.signIn);
  if (typeof userId !== "string" || typeof orgId !== "string" || typeof subject !== "string") {
    throw new MockRefusal("invalid_definition");
  }
  return {
    resolved: { ...asResolved(body), ...readRealAccount(realAccount) },
    signIn: {
      userId,
      orgId,
      subject,
      ...(typeof email === "string" && { email }),
      ...(typeof name === "string" && { name }),
      scopes: strings(scopes),
    },
  };
}
