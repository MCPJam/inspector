import type { OAuthCheckFeatureMap } from "./types.js";

/**
 * OAuth suite check → core authorization and transport feature ids. Checks of
 * plain OAuth 2.0 endpoint behavior, and MCPJam's own profile heuristics,
 * have no MCP feature row and are excluded.
 */
export const OAUTH_CHECK_FEATURES = {
  // Profile checks grade MCPJam heuristics about a profile endpoint, not an
  // MCP authorization requirement.
  verify_profile_shape: "excluded",
  verify_profile_stable: "excluded",
  verify_profile_id_opaque: "excluded",
  verify_profile_identity_stable_across_flows: "excluded",
  verify_profile_stable_after_refresh: "excluded",
  // A pass needs a working registration endpoint that enforces the redirect
  // URI rules the 2026-07-28 revision ties to application_type.
  oauth_dcr_http_redirect_uri: ["auth.dcr", "auth.dcr-application-type"],
  // Token endpoint client authentication is OAuth 2.0 itself (RFC 6749).
  oauth_invalid_client: "excluded",
  // Open redirect protection at the authorization endpoint is OAuth 2.0
  // security guidance with no catalog row of its own.
  oauth_invalid_authorize_redirect: "excluded",
  // A made-up token does not exercise audience validation.
  oauth_invalid_token: "excluded",
  oauth_token_validated_before_processing: "excluded",
  // Redirect URI matching at the token endpoint is OAuth 2.0 itself.
  oauth_invalid_redirect: "excluded",
  // Token response fields are OAuth 2.0 itself.
  oauth_token_format: "excluded",
  oauth_token_response_no_store: "excluded",
  oauth_authorization_response_single_code: "excluded",
  oauth_authorization_response_single_state: "excluded",
  // A 401 with a Bearer challenge shows the server protects requests; the
  // resource_metadata parameter is graded by the next check.
  oauth_unauthenticated_challenge: ["auth.oauth"],
  oauth_resource_metadata_challenge: ["auth.resource-metadata-challenge"],
  oauth_as_metadata_status: ["auth.as-metadata"],
  oauth_as_endpoints_https: "excluded",
  // Transport security of the URLs, not a feature the server offers.
  oauth_resource_urls_https: "excluded",
  // The shape of the metadata body is RFC 8414 itself; whether the metadata
  // exists at all is not what this grades.
  oauth_as_metadata_json_object: "excluded",
  // The media type of the metadata response is RFC 8414 itself; whether the
  // metadata exists at all is not what this grades.
  oauth_as_metadata_content_type: "excluded",
  // The issuer match is RFC 8414 itself; whether the metadata exists at all
  // is not what this grades.
  oauth_as_metadata_issuer_match: "excluded",
  // The iss metadata field is an authorization server rule with no feature
  // row of its own.
  oauth_iss_advertised_when_sent: "excluded",
  oauth_stale_session_rejection: ["transport-behavior.session-expiry"],
  // Grades the status code alone. `auth.step-up` also needs the
  // `insufficient_scope` challenge and its scopes, which this never reads.
  oauth_insufficient_scope_403: "excluded",
  // Refresh token rotation is an authorization server rule with no feature
  // row of its own.
  oauth_refresh_token_rotation: "excluded",
  // Intended to have no effect while S572 is unscored: the canvas builds its
  // evidence from the backend's check digest, which drops pending rows, so a
  // Fail here does not reach "Token audience validation" until the row is
  // promoted to scored.
  oauth_token_audience_rejected: ["auth.token-validation"],
} as const satisfies OAuthCheckFeatureMap;
