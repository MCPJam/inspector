import { createMcpHandler, type AuthInfo } from "@modelcontextprotocol/server";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/server/validators/cf-worker";
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import { createReportsConnection } from "@mcpjam/sdk/internal/report-plugin";
import type { McpCaller } from "../analytics.js";
import { platformPrivacyOptions } from "../platformPrivacy.js";
import { REPORT_APP_HTML } from "../generated/ReportAppHtml.bundled.js";

const REPORTS_ORIGINS = new Set([
  "https://reports.mcpjam.com", "https://reports-staging.mcpjam.com", "http://localhost:8789",
]);

/** A missing deployment binding must never turn a Reports hostname into a general MCP server. */
export function reportHost(origin: string, configured: string | undefined): "reports" | "disabled" | "general" {
  if (configured && origin === configured) return "reports";
  return REPORTS_ORIGINS.has(origin) ? "disabled" : "general";
}

export async function handleHostedReports(request: Request, env: Env, auth: AuthInfo, caller: McpCaller) {
  const baseUrl = env.PLATFORM_API_URL;
  if (!baseUrl) return new Response("Reports service is missing its platform endpoint.", { status: 503 });
  const token = auth.token;
  const handler = createMcpHandler(() => createReportsConnection({
    version: "0.2.0",
    jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
    confirmationKey: env.REPORTS_CONFIRMATION_KEY,
    webhookCacheScope: { baseUrl, token },
    viewHtml: () => REPORT_APP_HTML,
    resolveClient: name => new PlatformApiClient({
      baseUrl,
      ...platformPrivacyOptions(caller.telemetryOptedOut),
      getAuth: () => token,
      launcher: { kind: "mcp", ...(name || caller.clientName ? { client: name || caller.clientName } : {}) },
    }),
  }), { legacy: "stateless" });
  return handler.fetch(request, { authInfo: auth });
}
