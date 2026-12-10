/**
 * The addresses of a mock's sign-in and the two documents clients discover it
 * from: RFC 9728 protected resource metadata and RFC 8414 authorization server
 * metadata. Each well-known URL puts the well-known segment between the origin
 * and the path, as both RFCs require for an identifier with a path.
 */
import { trimTrailingSlashes } from "../../deployment/address.js";
import { mockAuthFaultOn } from "./fault-effects.js";
import type { MockAuthFaultId } from "./faults.js";
import type { MockAuthSettings } from "./read-auth.js";

export interface MockAuthUrls {
  /** The mock's MCP address: the token audience and the `resource` parameter. */
  resource: string;
  issuer: string;
  resourceMetadata: string;
  authorizationServerMetadata: string;
  register: string;
  authorize: string;
  token: string;
  revoke: string;
}

/** Every sign-in address of a mock hosted at `origin`, such as `https://app.mcpjam.com`. */
export function mockAuthUrls(origin: string, mockId: string): MockAuthUrls {
  const base = trimTrailingSlashes(origin);
  const resourcePath = `/api/web/mock-mcp/${encodeURIComponent(mockId)}`;
  const issuerPath = `/api/web/mock-auth/${encodeURIComponent(mockId)}`;
  const issuer = `${base}${issuerPath}`;
  return {
    resource: `${base}${resourcePath}`,
    issuer,
    resourceMetadata: `${base}/.well-known/oauth-protected-resource${resourcePath}`,
    authorizationServerMetadata: `${base}/.well-known/oauth-authorization-server${issuerPath}`,
    register: `${issuer}/register`,
    authorize: `${issuer}/authorize`,
    token: `${issuer}/token`,
    revoke: `${issuer}/revoke`,
  };
}

/**
 * The addresses the mock advertises now. While `authorization-server-moved`
 * is on, the issuer is `<issuer>/moved`, with its metadata at the matching
 * well-known URL; the endpoints stay where they are.
 */
export function activeMockAuthUrls(
  settings: MockAuthSettings,
  urls: MockAuthUrls
): MockAuthUrls {
  if (!mockAuthFaultOn(settings.faults, "authorization-server-moved"))
    return urls;
  return {
    ...urls,
    issuer: `${urls.issuer}/moved`,
    authorizationServerMetadata: `${urls.authorizationServerMetadata}/moved`,
  };
}

/** Marks the resource metadata URL only challenges name, while `metadata-only-in-header` is on. */
const VIA_CHALLENGE = "via=challenge";

/** The resource metadata URL challenges name: the well-known URL, or under `metadata-only-in-header` that URL with `?via=challenge`. */
export function mockChallengeMetadataUrl(
  settings: MockAuthSettings,
  resourceMetadata: string
): string {
  return mockAuthFaultOn(settings.faults, "metadata-only-in-header")
    ? `${resourceMetadata}?${VIA_CHALLENGE}`
    : resourceMetadata;
}

/**
 * The resource metadata to serve for a request to the well-known URL, or
 * undefined for a 404. `no-resource-metadata` serves none; under
 * `metadata-only-in-header` only the URL challenges name serves it.
 */
export function mockResourceMetadataAt(
  settings: MockAuthSettings,
  urls: MockAuthUrls,
  requestUrl: string
): Record<string, unknown> | undefined {
  const on = (id: MockAuthFaultId) => mockAuthFaultOn(settings.faults, id);
  if (on("no-resource-metadata")) return undefined;
  const viaChallenge = new URL(requestUrl).search === `?${VIA_CHALLENGE}`;
  if (viaChallenge !== on("metadata-only-in-header")) return undefined;
  return protectedResourceMetadata(settings, urls);
}

/**
 * RFC 9728 protected resource metadata. Under `wrong-resource-in-metadata` its
 * `resource` names a sibling of the mock's URL, never a prefix of it, so a
 * client that checks it must refuse it.
 */
export function protectedResourceMetadata(
  settings: MockAuthSettings,
  urls: MockAuthUrls
): Record<string, unknown> {
  const wrong = mockAuthFaultOn(settings.faults, "wrong-resource-in-metadata");
  return {
    resource: wrong ? `${urls.resource}-elsewhere` : urls.resource,
    authorization_servers: [activeMockAuthUrls(settings, urls).issuer],
    scopes_supported: settings.scopes.map((scope) => scope.name),
    bearer_methods_supported: ["header"],
  };
}

/**
 * RFC 8414 authorization server metadata, served at
 * `activeMockAuthUrls(...).authorizationServerMetadata`. Registration methods
 * and refresh are advertised only while they are on, and `revocation_endpoint`
 * only when the host serves the revoke route. `wrong-issuer-in-metadata` names
 * a sibling issuer, and `no-pkce-in-metadata` leaves out PKCE, which the token
 * endpoint still enforces.
 */
export function authorizationServerMetadata(
  settings: MockAuthSettings,
  urls: MockAuthUrls,
  options: { revocation?: boolean } = {}
): Record<string, unknown> {
  const { registration, tokens, faults } = settings;
  const { issuer } = activeMockAuthUrls(settings, urls);
  return {
    issuer: mockAuthFaultOn(faults, "wrong-issuer-in-metadata")
      ? `${issuer}-elsewhere`
      : issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    ...(registration.dynamic && { registration_endpoint: urls.register }),
    ...(options.revocation && { revocation_endpoint: urls.revoke }),
    scopes_supported: settings.scopes.map((scope) => scope.name),
    response_types_supported: ["code"],
    grant_types_supported: [
      "authorization_code",
      ...(tokens.refreshTokens ? ["refresh_token"] : []),
    ],
    ...(!mockAuthFaultOn(faults, "no-pkce-in-metadata") && {
      code_challenge_methods_supported: ["S256"],
    }),
    token_endpoint_auth_methods_supported: [
      "none",
      "client_secret_basic",
      "client_secret_post",
    ],
    ...(registration.clientIdMetadataDocuments && {
      client_id_metadata_document_supported: true,
    }),
    authorization_response_iss_parameter_supported: true,
  };
}
