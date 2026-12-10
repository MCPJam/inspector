// RFC 8414 §3.3: "The "issuer" value returned MUST be identical to the
// authorization server's issuer identifier value into which the well-known
// URI string was inserted to create the URL used to retrieve the metadata.
// If these values are not identical, the data contained in the response
// MUST NOT be used."
// OpenID Connect Discovery §4.3 states the same rule for documents at
// /.well-known/openid-configuration.
// MCP binds authorization servers to RFC 8414 from 2025-06-18
// (basic/authorization: "Authorization servers MUST provide OAuth 2.0
// Authorization Server Metadata"). From 2025-11-25 OpenID Connect Discovery
// is an alternative, so a document found there is graded under its §4.3.
// 2026-07-28 restates the rule for clients and names both sections
// (authorization-server-discovery: "the `issuer` value in the document MUST
// be identical to the issuer identifier used to construct the well-known
// URL"), and its state machine already refuses such metadata, so discovery
// fails there too.
//
// Grades the document discovery already used, on the responses it recorded:
// no extra request. "The issuer used for discovery" is the authorization
// server URL the protected-resource metadata named, the string the
// well-known URL was built from. The two are compared as exact strings, with
// no trailing-slash or case normalization, and the Fail message quotes both
// so such a difference is visible.
//
// The "Path-scoped authorization server" opt-in (an origin-root issuer for a
// path-scoped server) is a per-server connect allowance, not a reading of the
// rule. The conformance runner never turns it on, and this grade ignores it:
// an issuer that is not identical fails.
//
// A missing document (every metadata URL 404) is the metadata status check's
// finding. A gateway answer, a timeout or a body that is not a document
// leaves nothing to compare, so it could not run.

import {
  authorizationServerMetadataUrls,
  mcpAuthorizationServerMetadataForms,
} from "../../oauth/metadata-candidates.js";
import { classifyAuthorizationServerMetadataResponse } from "../../oauth/state-machines/shared/authorization-server-discovery.js";
import type { OAuthProtocolVersion } from "../../oauth/state-machines/types.js";
import {
  CONFORMANCE_CHECK_METADATA,
  OAUTH_AS_METADATA_ISSUER_MATCH_CHECK_ID as ID,
  type StepResult,
} from "../types.js";

const NOT_REQUIRED_2025_03_26 =
  "MCP 2025-03-26 does not require authorization server metadata.";
const AUTH_NOT_REQUIRED =
  "The server does not require authorization, so there is no authorization server metadata to check.";
const NO_METADATA =
  "Every authorization server metadata URL returned HTTP 404, so there is no metadata response to check.";
const COULD_NOT_RUN =
  "Could not read an authorization server metadata document to compare its issuer. Check the discovery responses and try again.";

/**
 * Why `issuer` does not match `expected`; undefined when it is identical.
 * `rule` is the section the document answers to: RFC 8414 §3.3, or OpenID
 * Connect Discovery §4.3 for a document at /.well-known/openid-configuration.
 */
export function describeIssuerMismatch(
  url: string,
  issuer: unknown,
  expected: string,
  rule: string
): string | undefined {
  if (issuer === expected) return undefined;
  const want = JSON.stringify(expected);
  if (typeof issuer !== "string") {
    return `The authorization server metadata at ${url} has no "issuer" string, so it cannot match the issuer ${want} that discovery built that URL from. ${rule} requires them to be identical. Set "issuer" to ${want}.`;
  }
  const slashOnly =
    issuer.replace(/\/$/, "") === expected.replace(/\/$/, "")
      ? " The only difference is a trailing slash."
      : "";
  return `The authorization server metadata at ${url} has "issuer": ${JSON.stringify(issuer)}, but discovery built that URL from the issuer ${want}. ${rule} requires them to be identical, compared as exact strings, so clients must not use this metadata.${slashOnly} Set "issuer" to ${want}.`;
}

export function gradeAuthorizationServerMetadataIssuerMatch(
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
  // Discovery stops at the first document, so this is the one it used.
  let documentIssuer: unknown;
  const document = httpAttempts.find(({ request, response }) => {
    if (!kindByUrl.has(request.url) || !response) return false;
    const outcome = classifyAuthorizationServerMetadataResponse(
      request.url,
      response
    );
    if (outcome.kind !== "document") return false;
    documentIssuer = outcome.document.issuer;
    return true;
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

  if (document && issuer) {
    const mismatch = describeIssuerMismatch(
      document.request.url,
      documentIssuer,
      issuer,
      kindByUrl.get(document.request.url) === "oidc"
        ? "OpenID Connect Discovery §4.3"
        : "RFC 8414 §3.3"
    );
    delete result.skipReason;
    if (mismatch) {
      // 2026-07-28's state machine refuses metadata whose issuer differs, so
      // its discovery step failed on this same finding.
      const discoveryStopped =
        version === "2026-07-28" &&
        typeof documentIssuer === "string" &&
        steps[discoveryIndex]?.status === "failed";
      result.status = "failed";
      result.error = {
        message: discoveryStopped
          ? `${mismatch} Discovery stopped here for the same reason: MCP 2026-07-28 clients must reject metadata whose issuer differs.`
          : mismatch,
      };
    } else {
      result.status = "passed";
    }
  } else if (allMissing) {
    result.error = { message: NO_METADATA };
  } else {
    result.skipReason = "could-not-run";
    result.error = { message: COULD_NOT_RUN };
  }

  insert();
}
