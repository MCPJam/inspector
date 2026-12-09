// RFC 8414 §3.2: "A successful response MUST use the 200 OK HTTP
// status code and return a JSON object using the "application/json"
// content type that contains a set of claims as its members that are a
// subset of the metadata values defined in Section 2."
// OIDC Discovery §4.2 also requires HTTP 200 and is a permitted discovery
// mechanism from MCP 2025-11-25 onward.

import {
  authorizationServerMetadataUrls,
  mcpAuthorizationServerMetadataForms,
} from "../../oauth/metadata-candidates.js";
import { classifyAuthorizationServerMetadataResponse } from "../../oauth/state-machines/shared/authorization-server-discovery.js";
import type { OAuthProtocolVersion } from "../../oauth/state-machines/types.js";
import { CONFORMANCE_CHECK_METADATA, type StepResult } from "../types.js";

const ID = "oauth_as_metadata_status";

export function gradeAuthorizationServerMetadataStatus(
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
  const discovery = steps[discoveryIndex];
  const result: StepResult = {
    step: ID,
    ...CONFORMANCE_CHECK_METADATA[ID],
    status: "skipped",
    skipReason: "not-applicable",
    durationMs: 0,
    logs: [],
    httpAttempts: [],
  };

  if (version === "2025-03-26" || authNotRequired) {
    steps.push(result);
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
  const candidateUrls = new Set(candidates.map(({ url }) => url));
  const document = httpAttempts.find(
    ({ request, response }) =>
      candidateUrls.has(request.url) &&
      response &&
      classifyAuthorizationServerMetadataResponse(request.url, response)
        .kind === "document"
  );
  const status = document?.response?.status;
  const allMissing =
    candidates.length > 0 &&
    candidates.every(({ url }) =>
      httpAttempts.some(
        ({ request, response }) =>
          request.url === url && response?.status === 404
      )
    );
  result.httpAttempts = httpAttempts;
  result.http = httpAttempts.at(-1);

  if (status === 200) {
    result.status = "passed";
    delete result.skipReason;
  } else if (status !== undefined || allMissing) {
    result.status = "failed";
    delete result.skipReason;
    result.error = {
      message: allMissing
        ? "All authorization server metadata URLs returned HTTP 404. Serve metadata with HTTP 200 at a supported discovery URL."
        : `The authorization server returned its metadata with HTTP ${status}. Return HTTP 200 instead.`,
    };
  } else {
    result.skipReason = "could-not-run";
    result.error = {
      message:
        "Could not verify the authorization server metadata status. Check the discovery responses and try again.",
    };
  }

  // All 404s already stopped discovery. Replace its failure instead of
  // charging twice for the same missing metadata.
  if (allMissing && discovery?.status === "failed") {
    steps[discoveryIndex] = {
      ...result,
      durationMs: discovery.durationMs,
      logs: discovery.logs,
    };
  } else {
    steps.splice(discovery ? discoveryIndex + 1 : steps.length, 0, result);
  }
}
