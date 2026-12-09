/**
 * Live calls for anonymous callers (D11): a public tool an editor listed in
 * `auth.anonymousLiveCalls` calls the mock's real server for a caller with no
 * token, when the backend's anonymous door says it may (B4's conditions: the
 * real server uses OAuth, saves no bearer token or headers, has an address
 * with no user info or query string, and the workspace allows forwarding).
 *
 * The call is made on a connection of its own that carries no credentials of
 * any kind: no `Authorization`, no saved header, no project secret, no cookie
 * and none of MCPJam's own headers. It is built here from the address alone,
 * never through `createAuthorizedManager`, so no person's or project's
 * credential is ever in reach. It dials through the hosted egress guard
 * (`hostedMcpBaseFetch`), and it is held to a per-mock limit on top of the
 * door's per-source and per-mock limits for anonymous callers.
 *
 * Only `tools/call` for a listed tool the backend allowed goes out. Lists,
 * reads, prompts and change feeds still answer from what is saved, with no
 * network read, exactly as without live calls.
 */
import { MCPClientManager } from "@mcpjam/sdk";
import { realUnreachableError, type MockRealServer } from "@mcpjam/sdk/mocks";
import { createFixedWindowMap } from "../../middleware/passthrough-rate-limit.js";
import { hostedMcpBaseFetch } from "../../utils/hosted-mcp-base-fetch.js";
import { logger } from "../../utils/logger.js";
import { realServerOn, type LiveRealServer } from "./real-server.js";
import type { MockDialProfile } from "./registry.js";

/** The anonymous door's answer about live calls: the tools allowed now, and where they go. */
export interface AnonymousLiveCalls {
  url: string;
  tools: ReadonlySet<string>;
}

/**
 * `liveCalls` (`{ [tool]: boolean }`) and `liveCallUrl` from the anonymous
 * door. Undefined, so no live call is made, unless some tool is allowed and
 * the address is a plain http(s) one with no user info or query string.
 */
export function readAnonymousLiveCalls(body: Record<string, unknown>): AnonymousLiveCalls | undefined {
  const liveCalls = body.liveCalls;
  if (typeof liveCalls !== "object" || liveCalls === null || typeof body.liveCallUrl !== "string") return undefined;
  const tools = new Set(Object.entries(liveCalls).flatMap(([tool, allowed]) => (allowed === true ? [tool] : [])));
  let url: URL;
  try {
    url = new URL(body.liveCallUrl);
  } catch {
    return undefined;
  }
  const plain = (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && !url.search;
  return tools.size > 0 && plain ? { url: url.toString(), tools } : undefined;
}

/** Headers that can carry a credential, or MCPJam's own context; none leaves on an anonymous live call. */
const NEVER_SENT = ["authorization", "proxy-authorization", "cookie", "x-api-key", "x-inspector-service-token"];
const isNeverSent = (name: string) => NEVER_SENT.includes(name) || name.startsWith("x-mcpjam");

/** `fetch` with every credential header removed, whatever layer above added it. */
export function withoutCredentials(fetchFn: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : undefined;
    if (request?.body && init?.body === undefined) {
      throw new Error("An anonymous live call passes its body through init, never a Request.");
    }
    const headers = new Headers(request?.headers);
    new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
    const names: string[] = [];
    headers.forEach((_value, name) => names.push(name));
    for (const name of names) if (isNeverSent(name)) headers.delete(name);
    return fetchFn(request ? request.url : input, {
      ...(request && { method: request.method, signal: request.signal }),
      ...init,
      headers,
      credentials: "omit",
    });
  }) as typeof fetch;
}

const LIVE_CALLS_PER_MOCK_PER_MINUTE = 60;
const liveCallWindows = createFixedWindowMap(LIVE_CALLS_PER_MOCK_PER_MINUTE, 60_000);
export const ANONYMOUS_LIVE_CALL_LIMIT = LIVE_CALLS_PER_MOCK_PER_MINUTE;
export function resetAnonymousLiveCallLimitForTests(): void {
  liveCallWindows.clear();
}

const REAL_ID = "anonymous-real";

/** Closes the connection; a failure to close is logged, never raised. */
async function closeQuietly(manager: MCPClientManager): Promise<void> {
  try {
    await manager.disconnectAllServers();
  } catch (error) {
    logger.debug("[mock-route] closing an anonymous live call's connection failed", {
      error: error instanceof Error ? error.name : typeof error,
    });
  }
}

/** A connection to `url` with no credentials, through the egress guard. */
async function openWithoutCredentials(url: string, profile: MockDialProfile, signal: AbortSignal) {
  const manager = new MCPClientManager(
    {},
    { lazyConnect: true, defaultTimeout: profile.timeoutMs, baseFetch: hostedMcpBaseFetch() },
  );
  try {
    // The server's own fetch wins over the manager's: the same guard, with the credential headers stripped first.
    await manager.connectToServer(REAL_ID, { url, baseFetch: withoutCredentials(hostedMcpBaseFetch()) }, { signal });
  } catch (error) {
    await closeQuietly(manager);
    throw error;
  }
  return { manager, live: realServerOn(manager, REAL_ID) };
}

/**
 * `base` (the mock's saved-only real server for an anonymous caller) with
 * tool calls the backend allowed sent on a credential-free connection.
 */
export function anonymousLiveReal(input: {
  mockId: string;
  base: MockRealServer;
  liveCalls: AnonymousLiveCalls;
  profile: MockDialProfile;
  signal: AbortSignal;
}): { real: MockRealServer; close(): Promise<void> } {
  const { mockId, base, liveCalls } = input;
  // The real tools a listed tool was allowed to call in this request, after any rename.
  const allowedRealTools = new Set<string>();
  let opened: Promise<{ manager: MCPClientManager; live: LiveRealServer }> | undefined;
  const live = async () => {
    try {
      return (await (opened ??= openWithoutCredentials(liveCalls.url, input.profile, input.signal))).live;
    } catch (error) {
      logger.warn("[mock-route] an anonymous live call could not open the real server", {
        mockId,
        error: error instanceof Error ? error.name : typeof error,
      });
      throw realUnreachableError(new Error("the real server could not be opened"));
    }
  };
  const real: MockRealServer = {
    ...base,
    authorizeForward: async (request, options) => {
      if (request.kind !== "tool" || !liveCalls.tools.has(request.tool)) return base.authorizeForward(request, options);
      allowedRealTools.add(request.realTool);
      return { allowed: true };
    },
    callTool: async (call) => {
      if (!allowedRealTools.has(call.name)) return base.callTool(call);
      const waitMs = liveCallWindows.charge(mockId);
      if (waitMs !== null) {
        const seconds = Math.max(1, Math.ceil(waitMs / 1000));
        const text = `This mock reached its limit of live calls for callers who aren't signed in this minute. Try again in ${seconds} seconds, or sign in.`;
        return { isError: true, content: [{ type: "text", text }] };
      }
      return (await live()).callTool(call);
    },
  };
  return {
    real,
    close: async () => {
      let connection: Awaited<NonNullable<typeof opened>> | undefined;
      try {
        connection = await opened;
      } catch {
        return; // opening failed, was logged by `live()`, and left nothing to close
      }
      if (connection) await closeQuietly(connection.manager);
    },
  };
}
