/**
 * What the mock server routes share: the backend calls, a read of one mock, a
 * read of the real server as the caller, and the shape of a saved version.
 */
import type { Context } from "hono";
import { makeFunctionReference } from "convex/server";
import { z } from "zod";
import { listAllPrompts, listAllResources, listAllResourceTemplates, listAllTools } from "@mcpjam/sdk/operations";
import type { PlatformMockLoosened, PlatformMockSaved } from "@mcpjam/sdk/platform";
import { projectServerSchema, runEphemeralConnection } from "../web/auth.js";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { mockServerAddress } from "../../services/mock/address.js";
import { fillCopiedAuth } from "../../services/mock/sign-in-apply.js";
import {
  anonymousListingJson,
  captureSignIn,
  ownSignInFacts,
  type OwnSignInFacts,
  type SignInCapture,
  type StoredSignIn,
} from "../../services/mock/sign-in-capture.js";
import { createConvexClient } from "./convex-client.js";
import { translateMockReadError, validatedDefinition, type RealServerRead } from "./mock-server-support.js";
import { accountViewSchema, callAccountsBackend } from "./server-account-backend.js";

export const fn = {
  create: makeFunctionReference<"mutation">("mockServers:createMock"),
  save: makeFunctionReference<"mutation">("mockServers:saveMockVersion"),
  get: makeFunctionReference<"query">("mockServers:getMock"),
};


/** `mockServers:getMock`'s row. The definition and the saved listing cross Convex as JSON text. */
export type MockRow = {
  mockId: string;
  projectId: string;
  name: string;
  baseServerId: string | null;
  headVersion: number;
  version: number;
  contentHash: string;
  definitionJson: string;
  /** This caller's saved listing of the real server; null when none, or when it is another member's private one. */
  discovery?: { visibility: "project" | "caller"; listingJson: string } | null;
  hasDiscovery?: boolean;
  loosened?: PlatformMockLoosened[];
  createdAt?: number;
};

export async function readMock(c: Context, projectId: string, mockId: string, version?: number): Promise<MockRow> {
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  let row: MockRow;
  try {
    row = await convex.query(fn.get, { mockId, ...(version !== undefined ? { version } : {}) });
  } catch (error) {
    throw translateMockReadError(error);
  }
  // The path names a project; a mock in another one is not found here.
  if (row.projectId !== projectId) throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Mock server not found");
  return row;
}

const storedAccounts = z.object({ shared: z.boolean().optional(), accounts: z.array(accountViewSchema) });

/**
 * The caller's stored sign-in to a real server: its default account's token
 * lifetime (expiry less the last write, to the minute) and whether the
 * sign-in is the project's, which makes the caller's listing everyone's.
 */
async function readStoredSignIn(c: Context, projectId: string, serverId: string): Promise<StoredSignIn> {
  const body = { projectId, serverId, view: "api" };
  const { shared, accounts } = await callAccountsBackend(c, "/web/oauth/connections", body, storedAccounts);
  const account = accounts.find((entry) => entry.isDefault) ?? accounts[0];
  const lifetime = account?.expiresAt ? account.expiresAt - account.updatedAt : 0;
  return { shared: shared === true, ...(lifetime > 0 && { accessTokenSeconds: Math.round(lifetime / 60_000) * 60 }) };
}

/**
 * The real server as it is now, read on a connection made as the caller.
 * With `signIn`, also what it publishes about its sign-in (`sign-in-capture.ts`),
 * read with no credential once that connection has closed.
 */
export async function readRealServer(
  c: Context,
  projectId: string,
  serverId: string,
  options: { signIn?: boolean } = {},
): Promise<RealServerRead & { signIn?: SignInCapture }> {
  type Read = { read: RealServerRead; own?: OwnSignInFacts };
  const { read, own } = await runEphemeralConnection<typeof projectServerSchema, Read>(c, { projectId, serverId }, projectServerSchema, async (manager, body) => {
    const id = body.serverId;
    const { tools } = await listAllTools(manager, { serverId: id, cacheMode: "bypass" });
    const info = manager.getInitializationInfo(id);
    const capabilities = info?.serverCapabilities;
    const own = options.signIn ? ownSignInFacts(manager, id, tools.map((tool) => tool.name)) : undefined;
    // A family the real server does not declare has nothing to read.
    const read: RealServerRead = {
      tools,
      serverInfo: info?.serverVersion,
      instructions: info?.instructions,
      capabilities,
      ...(capabilities?.prompts
        ? { prompts: (await listAllPrompts(manager, { serverId: id, cacheMode: "bypass" })).prompts }
        : {}),
      ...(capabilities?.resources
        ? {
            resources: (await listAllResources(manager, { serverId: id, cacheMode: "bypass" })).resources,
            resourceTemplates: (await listAllResourceTemplates(manager, { serverId: id, cacheMode: "bypass" }))
              .resourceTemplates,
          }
        : {}),
    };
    return { read, ...(own && { own }) };
  });
  if (!own) return read;
  const signIn = await captureSignIn(serverId, own, () => readStoredSignIn(c, projectId, serverId));
  return signIn ? { ...read, signIn } : read;
}

type Checked = ReturnType<typeof validatedDefinition>;

/**
 * A new mock's definition against its real server: `auth.tools` checked
 * against the real tools, which are known only now, and the copied sign-in
 * filled in when the request left `auth` out, with the anonymous lists to
 * save beside the version. Names the request sent are checked only when the
 * listing is saved with the version, as a later save checks them; with none
 * saved (too large), each stays unchecked and says so.
 */
export function withRealServer(
  input: Record<string, unknown>,
  first: Checked,
  real: Awaited<ReturnType<typeof readRealServer>> | undefined,
  namesAuth: boolean,
  listingSaved: boolean,
): Checked & { anonymousListingJson?: string } {
  if (!real) return first;
  const listed = real.tools.map((tool) => tool.name);
  const capture = real.signIn?.asks ? real.signIn : undefined;
  const filled = capture && !namesAuth ? fillCopiedAuth(input, capture, listed) : undefined;
  const checked = filled?.auth
    ? validatedDefinition({ ...input, auth: filled.auth }, listed)
    : first.definition.auth?.tools && listingSaved
      ? validatedDefinition(input, listed)
      : first;
  const listingJson = capture?.anonymousListing ? anonymousListingJson(capture.anonymousListing) : undefined;
  return {
    definition: checked.definition,
    warnings: [...checked.warnings, ...(filled?.warnings ?? [])],
    ...(listingJson && { anonymousListingJson: listingJson }),
  };
}

export type SavedFields = Omit<PlatformMockSaved, "address" | "created" | "loosened">;

export function saved(fields: SavedFields, result: { created: boolean; loosened?: PlatformMockLoosened[] }): PlatformMockSaved {
  return { ...fields, address: mockServerAddress(fields.id), created: result.created, loosened: result.loosened ?? [] };
}

/** A save against a head that has moved on, as the backend reports it. */
export function staleHead(headVersion: number): WebRouteError {
  return new WebRouteError(
    409,
    ErrorCode.CONFLICT,
    `The mock changed since you read it: its head is version ${headVersion}. Read it again, then retry against that version.`,
    { code: "MOCK_VERSION_STALE", headVersion },
  );
}

export async function bearerOf(c: Context): Promise<string> {
  return getConvexBearerForRequest(c);
}
export { createConvexClient };
