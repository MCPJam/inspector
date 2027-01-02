/**
 * What the two ends of the shared sign-in proxy agree on: a local Inspector
 * (`server/utils/shared-sign-in-proxy.ts`) sends MCP requests to the hosted
 * one (`server/routes/web/shared-sign-in-proxy.ts`), which adds the token.
 */
export const SHARED_SIGN_IN_PROXY_PATH = "/api/web/shared-mcp";

/**
 * Set on an answer that came from the MCP server. An answer without it came
 * from MCPJam or its edge, so its status says nothing about the server.
 */
export const SHARED_SIGN_IN_PROXY_HEADER = "x-mcpjam-shared-proxy";

/** How the backend answers for an account whose token stays in MCPJam. */
export const HOSTED_PROXY_DELIVERY = "hosted_proxy";

export function sharedSignInProxyPath(target: {
  projectId: string;
  serverId: string;
  connectionId: string;
}): string {
  return [
    SHARED_SIGN_IN_PROXY_PATH,
    ...[target.projectId, target.serverId, target.connectionId].map(
      encodeURIComponent,
    ),
  ].join("/");
}
