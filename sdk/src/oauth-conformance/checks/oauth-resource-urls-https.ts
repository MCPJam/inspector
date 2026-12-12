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
import type { OAuthFlowState } from "../../oauth/state-machines/types.js";
import type { StepResult } from "../types.js";

type Grade = Pick<StepResult, "status" | "error">;

export interface ResourceServerUrls {
  /** The MCP server URL the run connected to. */
  serverUrl: string;
  /** The Protected Resource Metadata URL that was fetched, if any. */
  resourceMetadataUrl?: string;
  /** The final URL when the metadata request followed a redirect. */
  resourceMetadataLandingUrl?: string;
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
  if (
    [urls.resourceMetadataUrl, urls.resourceMetadataLandingUrl].some(
      (url) => url !== undefined && !isHttps(url),
    )
  ) {
    names.push("protected resource metadata URL");
  }
  if (
    typeof urls.resource === "string" &&
    urls.resource.trim() &&
    !isHttps(urls.resource.trim())
  )
    names.push("resource in protected resource metadata");
  return names;
}

/**
 * The `resource` the server advertised. Discovery can reject the metadata
 * before saving it (an http resource on an https server is another origin),
 * so fall back to the last successful metadata response the flow recorded.
 */
export function advertisedResource(
  state: Pick<OAuthFlowState, "resourceMetadata" | "httpHistory">,
): unknown {
  if (state.resourceMetadata) return state.resourceMetadata.resource;
  const response = [...(state.httpHistory ?? [])]
    .reverse()
    .find(
      (entry) =>
        entry.step === "request_resource_metadata" &&
        entry.response !== undefined &&
        entry.response.status >= 200 &&
        entry.response.status < 300,
    )?.response;
  let body: unknown = response?.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return undefined;
    }
  }
  return body && typeof body === "object"
    ? (body as { resource?: unknown }).resource
    : undefined;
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
