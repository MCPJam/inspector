// 2025-03-26: "All authorization endpoints MUST be served over HTTPS"
// 2025-06-18, 2025-11-25, 2026-07-28:
// "All authorization server endpoints MUST be served over HTTPS."
import { classifyAuthorizationServerMetadataResponse } from "../../oauth/state-machines/shared/authorization-server-discovery.js";
import type { HttpHistoryEntry } from "../../oauth/state-machines/types.js";
import type { StepResult } from "../types.js";

type Grade = Pick<StepResult, "status" | "skipReason" | "error">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isHttps(value: unknown): boolean {
  return (
    typeof value === "string" &&
    URL.canParse(value) &&
    new URL(value).protocol === "https:"
  );
}

function nonHttpsEndpoints(
  metadata: Record<string, unknown>,
  prefix = ""
): string[] {
  return Object.entries(metadata)
    .filter(
      ([name, value]) =>
        (name.endsWith("_endpoint") ||
          name === "jwks_uri" ||
          name === "check_session_iframe") &&
        typeof value === "string" &&
        value.trim().length > 0 &&
        !isHttps(value)
    )
    .map(([name]) => prefix + name);
}

export function gradeAuthorizationServerEndpoints(
  attempts: readonly HttpHistoryEntry[],
  landingUrls?: ReadonlyMap<string, string>,
  fallbackMetadata?: Record<string, unknown>
): Grade {
  for (const { request, response } of attempts) {
    if (!response) continue;
    const outcome = classifyAuthorizationServerMetadataResponse(
      request.url,
      response
    );
    if (outcome.kind !== "document") continue;
    const metadata: unknown = outcome.document;
    if (!isRecord(metadata)) continue;
    // A JSON error response is not an authorization server description.
    if (!(
      "authorization_endpoint" in metadata || "token_endpoint" in metadata
    )) {
      break;
    }

    return gradeMetadata(metadata, [
      request.url,
      landingUrls?.get(request.url) ?? request.url,
    ]);
  }
  if (fallbackMetadata) {
    const grade = gradeMetadata(fallbackMetadata);
    if (grade.status === "failed") return grade;
  }
  return {
    status: "skipped",
    skipReason: "could-not-run",
    error: {
      message:
        "Could not verify HTTPS because no authorization server metadata document was obtained.",
    },
  };
}

/**
 * Names of the authorization server's URLs that do not use https: every
 * advertised endpoint, its mTLS aliases, and the metadata URLs (the one asked
 * for and the one landed on). A URL that does not parse counts too.
 */
export function nonHttpsAuthorizationServerUrls(
  metadata: Record<string, unknown>,
  metadataUrls: readonly string[] = []
): string[] {
  const nonHttps = nonHttpsEndpoints(metadata);
  if (isRecord(metadata.mtls_endpoint_aliases)) {
    nonHttps.push(
      ...nonHttpsEndpoints(metadata.mtls_endpoint_aliases, "mtls_endpoint_aliases.")
    );
  }
  if (metadataUrls.some((url) => !isHttps(url))) {
    nonHttps.unshift("authorization server metadata URL");
  }
  return nonHttps;
}

function gradeMetadata(
  metadata: Record<string, unknown>,
  metadataUrls: readonly string[] = []
): Grade {
  const nonHttps = nonHttpsAuthorizationServerUrls(metadata, metadataUrls);
  return nonHttps.length
    ? {
        status: "failed",
        error: {
          message: `These authorization server URLs must use HTTPS: ${nonHttps.join(", ")}.`,
        },
      }
    : { status: "passed" };
}
