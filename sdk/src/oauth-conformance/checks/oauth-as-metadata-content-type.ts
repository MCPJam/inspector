// RFC 8414 §3.2: "A successful response MUST use the 200 OK HTTP
// status code and return a JSON object using the "application/json"
// content type that contains a set of claims as its members that are a
// subset of the metadata values defined in Section 2."
// MCP binds authorization servers to RFC 8414 from 2025-06-18
// (basic/authorization: "Authorization servers MUST provide OAuth 2.0
// Authorization Server Metadata"). From 2025-11-25 OpenID Connect Discovery
// is an alternative, and a document found only there is not graded here.
//
// Grades the content type alone, on the response discovery already
// recorded: no extra request. The content type is graded only on an
// HTTP 200 reply. Any other reply (every metadata URL 404, a 201, a 5xx,
// a timeout) means this check could not run: the status itself is the
// metadata status check's finding, so it is not graded twice.
// Parameters such as `; charset=utf-8` are allowed and the media type is
// compared case-insensitively (RFC 9110 §8.3.1).

import {
  authorizationServerMetadataUrls,
  mcpAuthorizationServerMetadataForms,
} from "../../oauth/metadata-candidates.js";
import { classifyAuthorizationServerMetadataResponse } from "../../oauth/state-machines/shared/authorization-server-discovery.js";
import type { OAuthProtocolVersion } from "../../oauth/state-machines/types.js";
import {
  CONFORMANCE_CHECK_METADATA,
  OAUTH_AS_METADATA_CONTENT_TYPE_CHECK_ID as ID,
  type StepResult,
} from "../types.js";

const NOT_REQUIRED_2025_03_26 =
  "MCP 2025-03-26 does not require authorization server metadata.";
const AUTH_NOT_REQUIRED =
  "The server does not require authorization, so there is no authorization server metadata to check.";
const NO_METADATA =
  "Every authorization server metadata URL returned HTTP 404, so there is no metadata response to check. Serve the metadata with HTTP 200 and run again.";
const OIDC_ONLY =
  "The authorization server metadata came from OpenID Connect Discovery, not RFC 8414, so this rule does not apply.";
const COULD_NOT_RUN =
  "Could not read an authorization server metadata response to check its Content-Type. Check the discovery responses and try again.";

/** The media type without parameters, lowercased; undefined when absent. */
export function metadataMediaType(
  headers: Record<string, string> | undefined
): string | undefined {
  const value = Object.entries(headers ?? {}).find(
    ([name]) => name.toLowerCase() === "content-type"
  )?.[1];
  const mediaType = value?.split(";")[0]?.trim().toLowerCase();
  return mediaType || undefined;
}

export function gradeAuthorizationServerMetadataContentType(
  steps: StepResult[],
  version: OAuthProtocolVersion,
  issuer: string | undefined,
  authNotRequired: boolean,
  httpAttempts: StepResult["httpAttempts"]
): void {
  const discoveryIndex = steps.findIndex(
    ({ step, status }) =>
      step === "received_authorization_server_metadata" ||
      (step === "request_authorization_server_metadata" && status === "failed")
  );
  const result: StepResult = {
    step: ID,
    ...CONFORMANCE_CHECK_METADATA[ID],
    status: "skipped",
    skipReason: "not-applicable",
    durationMs: 0,
    logs: [],
    httpAttempts: [],
  };
  const insert = () =>
    steps.splice(
      discoveryIndex >= 0 ? discoveryIndex + 1 : steps.length,
      0,
      result
    );

  if (version === "2025-03-26" || authNotRequired) {
    result.error = {
      message: authNotRequired ? AUTH_NOT_REQUIRED : NOT_REQUIRED_2025_03_26,
    };
    insert();
    return;
  }

  // With no recorded request, discovery did not get as far as an issuer.
  // Build the version's candidate set from the same helper as the OAuth flow.
  const candidates =
    issuer && httpAttempts.length
      ? authorizationServerMetadataUrls(
          issuer,
          mcpAuthorizationServerMetadataForms(version)
        )
      : [];
  const kindByUrl = new Map(candidates.map(({ url, kind }) => [url, kind]));
  const document = httpAttempts.find(({ request, response }) => {
    if (!kindByUrl.has(request.url) || !response) return false;
    const outcome = classifyAuthorizationServerMetadataResponse(
      request.url,
      response
    );
    return (
      outcome.kind === "document" &&
      typeof outcome.document.issuer === "string" &&
      outcome.document.issuer.trim() !== ""
    );
  });
  const allMissing =
    candidates.length > 0 &&
    candidates.every(({ url }) =>
      httpAttempts.some(
        ({ request, response }) =>
          request.url === url && response?.status === 404
      )
    );
  result.httpAttempts = httpAttempts;
  result.http = document ?? httpAttempts.at(-1);

  if (document && kindByUrl.get(document.request.url) === "oidc") {
    result.error = { message: OIDC_ONLY };
  } else if (document && document.response?.status !== 200) {
    result.skipReason = "could-not-run";
    result.error = {
      message: `The authorization server returned its metadata with HTTP ${document.response?.status}, so its Content-Type was not checked. Return HTTP 200 and run again.`,
    };
  } else if (document) {
    const mediaType = metadataMediaType(document.response?.headers);
    if (mediaType === "application/json") {
      result.status = "passed";
      delete result.skipReason;
    } else {
      result.status = "failed";
      delete result.skipReason;
      result.error = {
        message: mediaType
          ? `The authorization server returned its metadata with Content-Type "${mediaType}". Use "application/json" instead.`
          : 'The authorization server returned its metadata without a Content-Type header. Send "Content-Type: application/json".',
      };
    }
  } else if (allMissing) {
    result.skipReason = "could-not-run";
    result.error = { message: NO_METADATA };
  } else {
    result.skipReason = "could-not-run";
    result.error = { message: COULD_NOT_RUN };
  }

  insert();
}
