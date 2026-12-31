import type { Context } from "hono";
import { telemetryOptedOut } from "../../shared/sentry-identity.js";
import { isAnalyticsDisabled } from "./analytics.js";
import { hostedMcpBaseFetch } from "./hosted-mcp-base-fetch.js";
import { hostedPlatformMcpEndpoint } from "./platform-mcp-url.js";
import { requestOptsOutOfAnalytics } from "./request-analytics.js";

// The manager also talks to public docs servers. Keep the decision on the
// platform connection, including reconnects, without retaining the request.
export function platformMcpPrivacyFetch(
  c: Context,
  url: string,
): typeof fetch | undefined {
  const endpoint = hostedPlatformMcpEndpoint(url);
  if (!endpoint) return undefined;
  const optedOut =
    requestOptsOutOfAnalytics(c) ||
    isAnalyticsDisabled() ||
    telemetryOptedOut(process.env.MCPJAM_TELEMETRY_DISABLED);
  if (!optedOut) return undefined;

  const send = hostedMcpBaseFetch();
  return async (input, init) => {
    // A transport can discover a different send endpoint. Neither it nor a
    // redirect should receive this connection's bearer or privacy signal.
    const request = input instanceof Request ? input : undefined;
    const target = request?.url ?? String(input);
    if (hostedPlatformMcpEndpoint(target) !== endpoint) {
      throw new Error("Unexpected platform MCP endpoint");
    }
    const headers = new Headers(init?.headers ?? request?.headers);
    headers.set("DNT", "1");
    return send(input, { ...init, headers, redirect: "error" });
  };
}
