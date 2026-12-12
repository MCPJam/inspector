// 2025-06-18, 2025-11-25, 2026-07-28: "Implementations MUST follow OAuth 2.1
// Section 1.5". OAuth 2.1 draft-13 §1.5: "All the OAuth protocol URLs (URLs
// exposed by the AS, RS and Client) MUST use the https scheme except for
// loopback interface redirect URIs".
// 2025-03-26: "MCP auth implementations MUST implement OAuth 2.1", and the
// draft it links (draft-12 §1.5): "OAuth URLs MUST use the https scheme except
// for loopback interface redirect URIs".
//
// The MCP server is the resource server (RS). The authorization server's own
// URLs are graded by `oauth_as_endpoints_https`.
import type { StepResult } from "../types.js";

type Grade = Pick<StepResult, "status" | "error">;

export interface ResourceServerUrls {
  /** The MCP server URL the run connected to. */
  serverUrl: string;
  /** The Protected Resource Metadata URL that was fetched, if any. */
  resourceMetadataUrl?: string;
  /** The `resource` the Protected Resource Metadata advertised, if any. */
  resource?: unknown;
}

function isHttps(value: string): boolean {
  return URL.canParse(value) && new URL(value).protocol === "https:";
}

/**
 * Names of the MCP server's OAuth URLs that do not use https. A URL that does
 * not parse counts too, as it does for the authorization server's URLs.
 */
export function nonHttpsResourceServerUrls(urls: ResourceServerUrls): string[] {
  const names: string[] = [];
  if (!isHttps(urls.serverUrl)) names.push("MCP server URL");
  if (urls.resourceMetadataUrl !== undefined && !isHttps(urls.resourceMetadataUrl))
    names.push("protected resource metadata URL");
  if (
    typeof urls.resource === "string" &&
    urls.resource.trim() &&
    !isHttps(urls.resource.trim())
  )
    names.push("resource in protected resource metadata");
  return names;
}

/** Read only from the URLs, so it grades even when sign-in never finished. */
export function gradeResourceServerUrls(urls: ResourceServerUrls): Grade {
  const names = nonHttpsResourceServerUrls(urls);
  return names.length
    ? {
        status: "failed",
        error: {
          message: `These MCP server URLs must use HTTPS: ${names.join(", ")}.`,
        },
      }
    : { status: "passed" };
}
