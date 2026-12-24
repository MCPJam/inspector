/**
 * The local end of the shared sign-in proxy. A sign-in shared with a project
 * never reaches a teammate's machine: their local app sends its MCP requests to
 * the hosted app (`routes/web/shared-sign-in-proxy.ts`) with their own MCPJam
 * access token, and the hosted app adds the shared one.
 */
import type { HttpServerConfig } from "@mcpjam/sdk";
import type { AuthorizedOAuthConnection } from "../../shared/oauth-connections.js";
import {
  HOSTED_PROXY_DELIVERY,
  SHARED_SIGN_IN_PROXY_HEADER,
  sharedSignInProxyPath,
} from "../../shared/shared-sign-in-proxy.js";
import { HOSTED_MODE } from "../config.js";
import {
  ErrorCode,
  WebRouteError,
  hostedOnlyRouteError,
} from "../routes/web/errors.js";
import { resolveHostedApiOrigin } from "../services/api-keys-relay.js";
import { bindCredentialHeaders } from "./credential-header-binding.js";
import { hostedMcpBaseFetch } from "./hosted-mcp-base-fetch.js";
import { latestLocalBearer } from "./latest-local-bearer.js";
import { bearerAt, type BearerSource } from "./run-bearer.js";

/** `credentialRefusal` on every error this connection raises itself. */
const REFUSAL = "shared_sign_in_proxy";

type ProxiedServer = {
  projectId: string;
  serverId: string;
  serverName: string;
  /** The shared account to connect with. */
  connectionId: string | undefined;
};

/** Whether the backend kept this account's token and wants the proxy used. */
export function isHostedProxied(delivery: string | undefined): boolean {
  return !HOSTED_MODE && delivery === HOSTED_PROXY_DELIVERY;
}

/**
 * Whether the server also has an account this app connects with directly. One
 * server can hold a person's own sign-in next to a teammate's shared one, so
 * its saved headers are still needed when the default account is the shared one.
 */
export function hasDirectAccount(authorized: {
  oauthConnections?: readonly AuthorizedOAuthConnection[];
}): boolean {
  return !!authorized.oauthConnections?.some(
    (account) => account.accessToken && !account.needsReauth,
  );
}

/** Each proxy address this process dials, and the MCP server behind it. */
const serverAddresses = new Map<string, string>();

type WithUrl = { url?: string | URL } | undefined;

/** Whether a connection goes through the proxy. */
export function isSharedProxyConnection(config: WithUrl): boolean {
  return !!config?.url && serverAddresses.has(String(config.url));
}

/** The MCP server's own address, also when the connection goes through the proxy. */
export function serverAddressOf(config: WithUrl): string | undefined {
  if (!config?.url) return undefined;
  const url = String(config.url);
  return serverAddresses.get(url) ?? url;
}

/**
 * Conformance, readiness and doctor checks grade the exact bytes on the wire.
 * The proxy rewrites some headers and drops others, so a check through it
 * would grade MCPJam and not the server.
 */
export function sharedProxyCheckRefusal(): WebRouteError {
  return hostedOnlyRouteError("Checking a server that uses a shared sign-in");
}

/** Refuses a check of a server whose authorize answer keeps its token in MCPJam. */
export function assertCheckable(authorized: { oauthDelivery?: string }): void {
  if (isHostedProxied(authorized.oauthDelivery)) throw sharedProxyCheckRefusal();
}

/** A proxy failure anywhere in an error's causes, as the SDK wraps connect errors. */
export function sharedProxyFailure(error: unknown): WebRouteError | undefined {
  const seen = new Set<unknown>();
  while (error instanceof Error && !seen.has(error)) {
    if (
      error instanceof WebRouteError &&
      error.details?.credentialRefusal === REFUSAL
    )
      return error;
    seen.add(error);
    error = error.cause;
  }
  return undefined;
}

function messageOf(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const message: unknown = Reflect.get(body, "message");
  return typeof message === "string" && message.trim() ? message : undefined;
}

/**
 * An answer that did not come from the MCP server. It is raised, never handed
 * to the MCP client: a `401` there would start a sign-in to the server.
 */
async function notForwarded(
  response: Response,
  server: ProxiedServer,
): Promise<WebRouteError> {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // An edge or proxy error page. The status says enough.
    body = undefined;
  }
  const message =
    response.status === 401
      ? `Your MCPJam sign-in expired, so "${server.serverName}" couldn't use its shared sign-in. Reload the page, then try again.`
      : (messageOf(body) ??
        `MCPJam couldn't reach "${server.serverName}" through its shared sign-in (HTTP ${response.status}). Try again in a few minutes.`);
  return new WebRouteError(
    424,
    response.status >= 500
      ? ErrorCode.SERVER_UNREACHABLE
      : ErrorCode.FORBIDDEN,
    message,
    {
      credentialRefusal: REFUSAL,
      serverId: server.serverId,
      serverName: server.serverName,
    },
  );
}

/**
 * `config` pointed at the hosted proxy. Nothing saved for the MCP server goes
 * with it: the hosted app adds the token and the server's stored headers.
 */
export function pointAtSharedProxy(
  config: HttpServerConfig,
  server: ProxiedServer,
  bearer: BearerSource,
): HttpServerConfig {
  const { projectId, serverId, serverName, connectionId } = server;
  if (!connectionId) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      `MCPJam couldn't tell which shared account "${serverName}" uses. Try connecting again.`,
      { serverId, serverName },
    );
  }
  const origin = resolveHostedApiOrigin();
  const url = new URL(
    sharedSignInProxyPath({ projectId, serverId, connectionId }),
    origin,
  ).toString();
  const address = serverAddressOf(config);
  if (address) serverAddresses.set(url, address);
  const send = bindCredentialHeaders(hostedMcpBaseFetch(), {
    headerNames: ["authorization"],
    boundOrigins: [origin],
  });
  const baseFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    const token = latestLocalBearer(await bearerAt(bearer));
    headers.set("authorization", `Bearer ${token}`);
    const response = await send(input, { ...init, headers });
    if (response.headers.has(SHARED_SIGN_IN_PROXY_HEADER)) return response;
    throw await notForwarded(response, server);
  };
  return {
    ...config,
    url,
    requestInit: { ...config.requestInit, headers: {} },
    baseFetch,
    // Keeps the connection out of replay configs and tunnels.
    credentialSource: "mcpjam-backend",
    credentialHeaderNames: undefined,
    // The hosted app refreshes the shared token. This one never holds it.
    onUnauthorized: undefined,
    // The proxy speaks Streamable HTTP only.
    preferSSE: false,
    disableSseFallback: true,
  };
}
