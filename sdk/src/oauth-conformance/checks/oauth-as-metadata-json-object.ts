// RFC 8414 §3.2: "A successful response MUST use the 200 OK HTTP
// status code and return a JSON object using the "application/json"
// content type that contains a set of claims as its members that are a
// subset of the metadata values defined in Section 2."
// MCP binds authorization servers to RFC 8414 from 2025-06-18
// (basic/authorization: "Authorization servers MUST provide OAuth 2.0
// Authorization Server Metadata"). From 2025-11-25 OpenID Connect Discovery
// is an alternative, and an answer found only there is not graded here.
//
// Grades the body alone, on the responses discovery already recorded: no
// extra request. Every RFC 8414 well-known URL that answered HTTP 200 is a
// successful metadata response, so each one must be a JSON object. Discovery
// treats a 200 that is not a JSON object as "no document" and tries the next
// URL; that answer still fails here even when a later URL (RFC 8414 root or
// OpenID Connect) served the document, because the server answered the
// RFC 8414 URL with success and a body clients cannot use. The status (S098),
// the Content-Type (S099) and the members are other checks' findings, so a
// JSON object passes whatever its media type or claims. A missing document
// (every metadata URL 404) is the metadata status check's finding.

import {
  authorizationServerMetadataUrls,
  mcpAuthorizationServerMetadataForms,
} from "../../oauth/metadata-candidates.js";
import type { OAuthProtocolVersion } from "../../oauth/state-machines/types.js";
import {
  CONFORMANCE_CHECK_METADATA,
  OAUTH_AS_METADATA_JSON_OBJECT_CHECK_ID as ID,
  type StepResult,
} from "../types.js";

const NOT_REQUIRED_2025_03_26 =
  "MCP 2025-03-26 does not require authorization server metadata.";
const AUTH_NOT_REQUIRED =
  "The server does not require authorization, so there is no authorization server metadata to check.";
const NO_METADATA =
  "Every authorization server metadata URL returned HTTP 404, so there is no metadata response to check.";
const OIDC_ONLY =
  "Only OpenID Connect Discovery answered with HTTP 200, not RFC 8414, so this rule does not apply.";
const COULD_NOT_RUN =
  "Could not read an HTTP 200 authorization server metadata response to check its body. Check the discovery responses and try again.";

function isJsonObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * What a recorded 200 body is, when it is not a JSON object; undefined when
 * it is one. The runner parses JSON bodies, and keeps text it could not parse
 * (or did not try to, for a non-JSON Content-Type) as a string.
 */
export function describeNonObjectMetadataBody(
  body: unknown
): string | undefined {
  if (isJsonObject(body)) return undefined;
  if (body === undefined) return "empty";
  if (typeof body === "string") {
    if (body.trim() === "") return "empty";
    // A JSON object the runner kept as text (leading whitespace under a
    // non-JSON Content-Type) is still a JSON object. A JSON string body also
    // arrives as a string, already unquoted, so "text" claims no more than
    // the recorded body shows.
    try {
      return isJsonObject(JSON.parse(body)) ? undefined : "text";
    } catch {
      return "text";
    }
  }
  if (Array.isArray(body)) return "a JSON array";
  if (body === null) return "JSON null";
  return `a JSON ${typeof body}`;
}

export function gradeAuthorizationServerMetadataJsonObject(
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
  const answered200 = httpAttempts.filter(
    ({ request, response }) =>
      kindByUrl.has(request.url) && response?.status === 200
  );
  const rfc8414 = answered200.filter(
    ({ request }) => kindByUrl.get(request.url) === "oauth"
  );
  const allMissing =
    candidates.length > 0 &&
    candidates.every(({ url }) =>
      httpAttempts.some(
        ({ request, response }) =>
          request.url === url && response?.status === 404
      )
    );
  result.httpAttempts = httpAttempts;
  result.http = answered200[0] ?? httpAttempts.at(-1);

  const notObject = rfc8414
    .map((attempt) => ({
      attempt,
      what: describeNonObjectMetadataBody(attempt.response?.body),
    }))
    .find(({ what }) => what !== undefined);

  if (notObject) {
    result.status = "failed";
    delete result.skipReason;
    result.http = notObject.attempt;
    result.error = {
      message: `The authorization server answered ${notObject.attempt.request.url} with HTTP 200, but the body is ${notObject.what}, not a JSON object. Return the metadata as a JSON object.`,
    };
  } else if (rfc8414.length) {
    result.status = "passed";
    delete result.skipReason;
    result.http = rfc8414[0];
  } else if (answered200.length) {
    // Only OpenID Connect URLs (2025-11-25 and later) answered 200.
    result.error = { message: OIDC_ONLY };
  } else if (allMissing) {
    result.error = { message: NO_METADATA };
  } else {
    result.skipReason = "could-not-run";
    result.error = { message: COULD_NOT_RUN };
  }

  insert();
}
