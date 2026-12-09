/**
 * The addresses of a mock's sign-in and the two documents clients discover it
 * from: RFC 9728 protected resource metadata and RFC 8414 authorization server
 * metadata. Each well-known URL puts the well-known segment between the origin
 * and the path, as both RFCs require for an identifier with a path.
 */
import { trimTrailingSlashes } from "../../deployment/address.js";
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

/** RFC 9728 protected resource metadata. */
export function protectedResourceMetadata(
  settings: MockAuthSettings,
  urls: MockAuthUrls
): Record<string, unknown> {
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    scopes_supported: settings.scopes.map((scope) => scope.name),
    bearer_methods_supported: ["header"],
  };
}

/**
 * RFC 8414 authorization server metadata. Registration methods and refresh
 * are advertised only while they are on, and `revocation_endpoint` only when
 * the host serves the revoke route.
 */
export function authorizationServerMetadata(
  settings: MockAuthSettings,
  urls: MockAuthUrls,
  options: { revocation?: boolean } = {}
): Record<string, unknown> {
  const { registration, tokens } = settings;
  return {
    issuer: urls.issuer,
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
    code_challenge_methods_supported: ["S256"],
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
