/**
 * Sign-in capture: what a real server publishes about its sign-in, read when
 * a mock is made from it or refreshed. `readRealServer` calls this after its
 * connection as the caller closes.
 *
 * Every request here carries no credential: the probe and the metadata it
 * follows go through `probeThroughEgressGuard`, and the anonymous lists through
 * a manager on the hosted MCP transport, with no token and no saved header.
 * Nothing calls a tool. The person's own sign-in is read only for its token
 * lifetime, and their own listing only for per-tool schemes, and only when it
 * is not private to them (a project-shared sign-in).
 */
import { MCPClientManager, type ToolSecuritySchemeResolution } from "@mcpjam/sdk";
import { listAllPrompts, listAllResources, listAllTools } from "@mcpjam/sdk/operations";
import { DISCOVERY_TIMEOUT_MS, probeThroughEgressGuard } from "../server-connection-discovery.js";
import { hostedMcpBaseFetch } from "../../utils/hosted-mcp-base-fetch.js";
import { serverAddressOf } from "../../utils/shared-sign-in-proxy.js";
import { logger } from "../../utils/logger.js";
import { asksForSignIn, copySignIn, type CopiedSignIn, type SignInFacts } from "./sign-in-copy.js";

type Obj = Record<string, unknown>;
type Schemes = Record<string, ToolSecuritySchemeResolution>;

/** The real server's lists as anyone sees them, saved on the version (B4). */
export type AnonymousListing = { tools: Obj[]; prompts: Obj[]; resources: Obj[]; capturedAt: number };

/** What the connection as the caller saw, read before it closes. */
export type OwnSignInFacts = { serverUrl: string; toolSchemes: Schemes };

/** The person's stored sign-in to the real server, as far as capture uses it. */
export type StoredSignIn = { accessTokenSeconds?: number; shared: boolean };

export type SignInCapture =
  | { asks: false }
  | {
      asks: true;
      /** Undefined when the real server publishes no scope, so no section can be copied. */
      copied?: CopiedSignIn;
      facts: SignInFacts;
      /** Null when the real server asks for sign-in before `initialize`. */
      anonymousListing: AnonymousListing | null;
    };

export type CaptureDependencies = {
  probe?: typeof probeThroughEgressGuard;
  listAnonymously?: (serverUrl: string) => Promise<{ listing: Omit<AnonymousListing, "capturedAt">; schemes: Schemes }>;
  now?: () => number;
};

/** The same bound B1 puts on a saved listing. */
const MAX_LISTING_BYTES = 256 * 1024;
const ANONYMOUS = "anonymous";

/** The URL and per-tool schemes of an authorized connection, or undefined for one that is not HTTP. */
export function ownSignInFacts(manager: Pick<MCPClientManager, "getServerConfig" | "getToolSecuritySchemes">, serverId: string, toolNames: string[]): OwnSignInFacts | undefined {
  const config = manager.getServerConfig(serverId);
  const serverUrl = config && "url" in config ? serverAddressOf(config) : undefined;
  if (!serverUrl) return undefined;
  const toolSchemes = Object.fromEntries(toolNames.map((name) => [name, manager.getToolSecuritySchemes(serverId, name)]));
  return { serverUrl, toolSchemes };
}

/** `tools/list`, `prompts/list` and `resources/list` as a stranger: no token, no saved header. */
async function listAnonymously(serverUrl: string) {
  const manager = new MCPClientManager({}, { defaultTimeout: DISCOVERY_TIMEOUT_MS, baseFetch: hostedMcpBaseFetch() });
  try {
    await manager.connectToServer(ANONYMOUS, { url: serverUrl });
    const params = { serverId: ANONYMOUS, cacheMode: "bypass" as const };
    const { tools } = await listAllTools(manager, params);
    const capabilities = manager.getInitializationInfo(ANONYMOUS)?.serverCapabilities;
    const prompts = capabilities?.prompts ? (await listAllPrompts(manager, params)).prompts : [];
    const resources = capabilities?.resources ? (await listAllResources(manager, params)).resources : [];
    const schemes = Object.fromEntries(tools.map((tool) => [tool.name, manager.getToolSecuritySchemes(ANONYMOUS, tool.name)]));
    return { listing: { tools, prompts, resources } as Omit<AnonymousListing, "capturedAt">, schemes };
  } finally {
    await manager.disconnectAllServers();
  }
}

/**
 * What the real server publishes about its sign-in, or undefined when it
 * could not be read (refused by the egress guard, unreachable, not MCP).
 * `storedSignIn` is asked only once the server is known to ask for sign-in.
 */
export async function captureSignIn(
  serverId: string,
  own: OwnSignInFacts,
  storedSignIn: () => Promise<StoredSignIn>,
  deps: CaptureDependencies = {},
): Promise<SignInCapture | undefined> {
  const capturedAt = (deps.now ?? Date.now)();
  const guarded = await (deps.probe ?? probeThroughEgressGuard)({ serverUrl: own.serverUrl });
  if (guarded.kind !== "probed" || (guarded.probe.status !== "ready" && guarded.probe.status !== "oauth_required")) {
    logger.warn("[mock-capture] the real server's sign-in could not be read", {
      serverId,
      outcome: guarded.kind === "probed" ? guarded.probe.status : guarded.kind,
    });
    return undefined;
  }
  const { probe } = guarded;
  const answersWithoutToken = probe.status === "ready";
  let anonymous: Awaited<ReturnType<typeof listAnonymously>> | undefined;
  if (answersWithoutToken) {
    try {
      anonymous = await (deps.listAnonymously ?? listAnonymously)(own.serverUrl);
    } catch (error) {
      logger.warn("[mock-capture] listing the real server anonymously failed", {
        serverId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const facts: SignInFacts = {
    serverId,
    capturedAt,
    answersWithoutToken,
    ...(probe.oauth.wwwAuthenticate !== undefined && { wwwAuthenticate: probe.oauth.wwwAuthenticate }),
    ...(probe.oauth.resourceMetadata && { resourceMetadata: probe.oauth.resourceMetadata }),
    ...(probe.oauth.authorizationServerMetadata && { authorizationServerMetadata: probe.oauth.authorizationServerMetadata }),
    toolSchemes: anonymous?.schemes ?? {},
  };
  if (!asksForSignIn(facts)) return { asks: false };
  const stored = await storedSignIn().catch((error: unknown): StoredSignIn => {
    logger.warn("[mock-capture] reading the stored sign-in failed", {
      serverId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { shared: false };
  });
  // The person's own listing is private to them unless the sign-in is the project's.
  if (!anonymous && stored.shared) facts.toolSchemes = own.toolSchemes;
  if (stored.accessTokenSeconds !== undefined) facts.accessTokenSeconds = stored.accessTokenSeconds;
  const copied = copySignIn(facts);
  return {
    asks: true,
    ...(copied && { copied }),
    facts,
    anonymousListing: anonymous ? { ...anonymous.listing, capturedAt } : null,
  };
}

/**
 * The anonymous lists as the text the version save takes, or undefined when
 * even the tools alone are over the saved-listing bound. `null` text clears
 * the version's lists.
 */
export function anonymousListingJson(listing: AnonymousListing | null): string | undefined {
  if (!listing) return "null";
  const full = JSON.stringify(listing);
  if (Buffer.byteLength(full) <= MAX_LISTING_BYTES) return full;
  const toolsOnly = JSON.stringify({ ...listing, prompts: [], resources: [] });
  return Buffer.byteLength(toolsOnly) <= MAX_LISTING_BYTES ? toolsOnly : undefined;
}
