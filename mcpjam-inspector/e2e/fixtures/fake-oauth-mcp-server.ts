import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https, { type ServerOptions } from "node:https";
import { once } from "node:events";

export interface FakeMcpRequestRecord {
  method: string;
  path: string;
  /**
   * The full request URL including query string. `path` stays the bare pathname
   * that existing callers match on; wire-invariant assertions need the query
   * (`resource`, `code_challenge_method`, `state`, `redirect_uri`).
   */
  url: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  authorization?: string;
  body?: unknown;
}

export interface FakeMcpServer {
  origin: string;
  serverUrl: string;
  requests: FakeMcpRequestRecord[];
  close: () => Promise<void>;
}

export interface FakeOAuthMcpServerOptions {
  acceptAnyBearerToken?: boolean;
  protocolVersion?: string;
  tokenResponseHeaders?: Record<string, string>;
  omitAuthorizationServerMetadata?: boolean;
  /**
   * Make `/token` fail with an OAuth error response. `echoInErrorDescription`
   * is interpolated into `error_description` verbatim, which is how a real
   * authorization server leaks a credential back into a rendered trace.
   *
   * Omitted by default, so the fixture's wire behavior is byte-identical to
   * what the Playwright projects already depend on.
   */
  tokenFailure?: {
    status?: number;
    error?: string;
    echoInErrorDescription?: string;
  };
  /**
   * Shallow-merged into the authorization-server metadata document. A key set
   * to `null` is DELETED, which is how a server that advertises no
   * `code_challenge_methods_supported` at all is expressed.
   */
  authorizationServerMetadata?: Record<string, unknown>;
  /**
   * How the authorization-server metadata response is sent. `status` sets the
   * HTTP status of both well-known paths, and `oidcStatus` overrides it for
   * `/.well-known/openid-configuration`; a status of 300 or more sends an
   * error body instead of the document. `contentType` replaces the
   * `Content-Type` header while the body stays the same JSON. `rawBody` is sent
   * verbatim as the body instead of the JSON document (`"[]"`, or text that
   * is not JSON).
   *
   * Omitted by default: the document goes out as HTTP 200 `application/json`.
   */
  authorizationServerMetadataResponse?: {
    status?: number;
    oidcStatus?: number;
    contentType?: string;
    rawBody?: string;
  };
  /**
   * `"openid-only"` serves the authorization-server metadata only at
   * `/.well-known/openid-configuration` (OpenID Connect Discovery), and
   * answers 404 at `/.well-known/oauth-authorization-server` (RFC 8414).
   *
   * Omitted by default: both well-known paths serve the document.
   */
  authorizationServerMetadataPath?: "openid-only";
  /** Same merge semantics, for the protected-resource metadata document. */
  protectedResourceMetadata?: Record<string, unknown>;
  /**
   * Make authorization codes behave like a real server's: each `/authorize`
   * issues a fresh single-use code, and `/token` rejects one that is unknown,
   * spent or older than this with 400 `invalid_grant`. Keycloak's default
   * lifetime is 60 seconds.
   *
   * Omitted by default: the fixed `FAKE_OAUTH_AUTH_CODE` is then redeemable
   * any number of times, which tests that post the callback themselves rely on.
   */
  authorizationCodeLifetimeMs?: number;
  /**
   * Serve `/authorize` as a page with this `Cross-Origin-Opener-Policy` that
   * then redirects to the callback, the way Clerk's sign-in page does. Chrome
   * cuts the popup off from its opener (`window.opener` and `window.name`
   * both reset) for the rest of the popup's life.
   *
   * Omitted by default: `/authorize` answers with a plain 302.
   */
  authorizePageCrossOriginOpenerPolicy?: string;
  /**
   * Add RFC 9207 `iss` (this server's issuer) to the authorization response.
   * Omitted by default, matching servers that don't send it.
   */
  authorizationResponseIss?: boolean;
  /**
   * `"no-redirect"`: `/authorize` answers 200 with a sign-in page and never
   * redirects to the callback, so sign-in cannot finish.
   *
   * `"error-redirect"`: `/authorize` redirects to the callback with
   * `error=access_denied` and no code, as when the user says no. The
   * callback keeps the request's `state`, and `iss` when
   * `authorizationResponseIss` is on.
   *
   * Omitted by default: `/authorize` redirects to the callback with a code.
   */
  authorizeFailure?: "no-redirect" | "error-redirect";
  https?: Pick<ServerOptions, "cert" | "key">;
  /**
   * Name this scope in the `/mcp` 401 challenge (`Bearer scope="…"`).
   * Omitted by default: the challenge names only `resource_metadata`.
   */
  challengeScope?: string;
}

/** Shallow merge where an explicit `null` removes the key. */
function applyMetadataOverrides(
  base: Record<string, unknown>,
  overrides: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!overrides) return base;
  const merged = { ...base, ...overrides };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete merged[key];
  }
  return merged;
}

/**
 * Exported so a test can assert against the fixture's own values rather than
 * against whatever the code under test produced — the point of an oracle.
 */
export const FAKE_OAUTH_ACCESS_TOKEN = "e2e-access-token";
export const FAKE_OAUTH_REFRESH_TOKEN = "e2e-refresh-token";
export const FAKE_OAUTH_CLIENT_ID = "e2e-client-id";
export const FAKE_OAUTH_AUTH_CODE = "e2e-auth-code";

const ACCESS_TOKEN = FAKE_OAUTH_ACCESS_TOKEN;
const REFRESH_TOKEN = FAKE_OAUTH_REFRESH_TOKEN;
const CLIENT_ID = FAKE_OAUTH_CLIENT_ID;
const AUTH_CODE = FAKE_OAUTH_AUTH_CODE;

function createMcpResult(
  parsedBody: unknown,
  serverName: string,
  protocolVersion = "2025-11-25",
) {
  const request =
    typeof parsedBody === "object" && parsedBody
      ? (parsedBody as { id?: unknown; method?: unknown })
      : { id: 1 };
  return {
    jsonrpc: "2.0",
    id: request.id,
    result:
      protocolVersion === "2026-07-28" && request.method === "tools/list"
        ? { tools: [] }
        : {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: serverName, version: "0.0.0" },
          },
  };
}

async function readRequestBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function sendRedirect(response: ServerResponse, location: string) {
  response.writeHead(302, {
    Location: location,
    "Access-Control-Allow-Origin": "*",
  });
  response.end();
}

function sendRedirectPage(
  response: ServerResponse,
  location: string,
  crossOriginOpenerPolicy: string,
) {
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cross-Origin-Opener-Policy": crossOriginOpenerPolicy,
  });
  response.end(
    `<!doctype html><script>location.replace(${JSON.stringify(location)});</script>`,
  );
}

function parseBody(rawBody: string, contentType: string | undefined): unknown {
  if (!rawBody) return undefined;
  if (contentType?.includes("application/json")) {
    try {
      return JSON.parse(rawBody);
    } catch {
      return rawBody;
    }
  }
  if (contentType?.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(rawBody).entries());
  }
  return rawBody;
}

function normalizeHeaders(request: IncomingMessage): Record<string, string> {
  return Object.fromEntries(
    Object.entries(request.headers).flatMap(([key, value]) =>
      typeof value === "string" ? [[key.toLowerCase(), value] as const] : [],
    ),
  );
}

export async function startFakeOAuthMcpServer(
  options: FakeOAuthMcpServerOptions = {},
): Promise<FakeMcpServer> {
  const requests: FakeMcpServer["requests"] = [];
  const codeLifetimeMs = options.authorizationCodeLifetimeMs;
  // Issue time of every code not yet redeemed.
  const issuedCodes = new Map<string, number>();
  let codesIssued = 0;

  const scheme = options.https ? "https" : "http";
  const createServer = options.https
    ? https.createServer.bind(https, options.https)
    : http.createServer;
  const server = createServer(
    async (request: IncomingMessage, response: ServerResponse) => {
      const host = request.headers.host;
      const origin = `${scheme}://${host}`;
      const url = new URL(request.url ?? "/", origin);
      const rawBody = await readRequestBody(request);
      const parsedBody = parseBody(rawBody, request.headers["content-type"]);

      requests.push({
        method: request.method ?? "GET",
        path: url.pathname,
        url: url.toString(),
        query: Object.fromEntries(url.searchParams.entries()),
        headers: normalizeHeaders(request),
        authorization: request.headers.authorization,
        body: parsedBody,
      });

      if (request.method === "OPTIONS") {
        response.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
          "Access-Control-Allow-Headers": "Authorization,Content-Type,Accept",
        });
        response.end();
        return;
      }

      if (url.pathname === "/mcp") {
        const authorization = request.headers.authorization;
        if (
          authorization !== `Bearer ${ACCESS_TOKEN}` &&
          !(options.acceptAnyBearerToken && /^Bearer +\S+$/i.test(authorization ?? ""))
        ) {
          sendJson(
            response,
            401,
            {
              error: "missing_token",
            },
            {
              "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"${
                options.challengeScope
                  ? `, scope="${options.challengeScope}"`
                  : ""
              }`,
            }
          );
          return;
        }

        sendJson(
          response,
          200,
          createMcpResult(parsedBody, "fake-oauth-mcp", options.protocolVersion)
        );
        return;
      }

      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
        sendJson(
          response,
          200,
          applyMetadataOverrides(
            {
              resource: `${origin}/mcp`,
              authorization_servers: [origin],
              scopes_supported: ["openid", "profile", "email"],
            },
            options.protectedResourceMetadata
          )
        );
        return;
      }

      if (
        (url.pathname === "/.well-known/oauth-authorization-server" &&
          options.authorizationServerMetadataPath !== "openid-only") ||
        url.pathname === "/.well-known/openid-configuration"
      ) {
        if (options.omitAuthorizationServerMetadata) {
          sendJson(response, 404, { error: "not_found" });
          return;
        }
        const metadataResponse = options.authorizationServerMetadataResponse;
        const status =
          (url.pathname === "/.well-known/openid-configuration"
            ? metadataResponse?.oidcStatus
            : undefined) ?? metadataResponse?.status ?? 200;
        if (status >= 300) {
          sendJson(response, status, { error: "metadata_unavailable" });
          return;
        }
        const contentType = metadataResponse?.contentType;
        if (metadataResponse?.rawBody !== undefined) {
          response.writeHead(status, {
            "Content-Type": contentType ?? "application/json",
            "Access-Control-Allow-Origin": "*",
          });
          response.end(metadataResponse.rawBody);
          return;
        }
        sendJson(
          response,
          status,
          applyMetadataOverrides(
            {
              issuer: origin,
              authorization_endpoint: `${origin}/authorize`,
              token_endpoint: `${origin}/token`,
              registration_endpoint: `${origin}/register`,
              response_types_supported: ["code"],
              grant_types_supported: ["authorization_code", "refresh_token"],
              token_endpoint_auth_methods_supported: ["none"],
              code_challenge_methods_supported: ["S256"],
              scopes_supported: ["openid", "profile", "email"],
            },
            options.authorizationServerMetadata
          ),
          contentType ? { "Content-Type": contentType } : {}
        );
        return;
      }

      if (url.pathname === "/register") {
        const body =
          typeof parsedBody === "object" && parsedBody
            ? (parsedBody as Record<string, unknown>)
            : {};
        sendJson(response, 201, {
          client_id: CLIENT_ID,
          token_endpoint_auth_method: "none",
          redirect_uris: body.redirect_uris ?? [],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          client_name: body.client_name ?? "MCPJam OAuth Debugger E2E",
        });
        return;
      }

      if (url.pathname === "/authorize") {
        const redirectUri = url.searchParams.get("redirect_uri");
        const state = url.searchParams.get("state");
        if (!redirectUri) {
          sendJson(response, 400, { error: "missing_redirect_uri" });
          return;
        }

        if (options.authorizeFailure === "no-redirect") {
          response.writeHead(200, { "Content-Type": "text/html" });
          response.end("<html>Sign in</html>");
          return;
        }

        const callbackUrl = new URL(redirectUri);
        if (options.authorizeFailure === "error-redirect") {
          callbackUrl.searchParams.set("error", "access_denied");
        } else {
          let code = AUTH_CODE;
          if (codeLifetimeMs !== undefined) {
            codesIssued += 1;
            code = `${AUTH_CODE}-${codesIssued}`;
            issuedCodes.set(code, Date.now());
          }
          callbackUrl.searchParams.set("code", code);
        }
        if (state) {
          callbackUrl.searchParams.set("state", state);
        }
        if (options.authorizationResponseIss) {
          callbackUrl.searchParams.set("iss", origin);
        }
        if (options.authorizePageCrossOriginOpenerPolicy) {
          sendRedirectPage(
            response,
            callbackUrl.toString(),
            options.authorizePageCrossOriginOpenerPolicy,
          );
          return;
        }
        sendRedirect(response, callbackUrl.toString());
        return;
      }

      if (url.pathname === "/token") {
        const failure = options.tokenFailure;
        if (failure) {
          sendJson(response, failure.status ?? 400, {
            error: failure.error ?? "invalid_grant",
            ...(failure.echoInErrorDescription
              ? {
                  error_description: `rejected: ${failure.echoInErrorDescription}`,
                }
              : {}),
          });
          return;
        }

        const tokenBody = parsedBody as Record<string, string> | undefined;
        if (codeLifetimeMs !== undefined) {
          if (tokenBody?.grant_type === "authorization_code") {
            const issuedAt = issuedCodes.get(tokenBody.code);
            issuedCodes.delete(tokenBody.code);
            if (
              issuedAt === undefined ||
              Date.now() - issuedAt > codeLifetimeMs
            ) {
              sendJson(response, 400, {
                error: "invalid_grant",
                error_description: "Authorization code not found or expired",
              });
              return;
            }
          } else if (tokenBody?.grant_type !== "refresh_token") {
            sendJson(response, 400, { error: "unsupported_grant_type" });
            return;
          }
        }

        sendJson(
          response,
          200,
          {
            access_token: ACCESS_TOKEN,
            refresh_token: REFRESH_TOKEN,
            token_type: "Bearer",
            expires_in: 3600,
          },
          options.tokenResponseHeaders,
        );
        return;
      }

      sendJson(response, 404, { error: "not_found" });
    }
  );

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Fake OAuth MCP server did not receive a TCP address");
  }

  const origin = `${scheme}://127.0.0.1:${address.port}`;
  return {
    origin,
    serverUrl: `${origin}/mcp`,
    requests,
    close: async () => {
      server.close();
      await once(server, "close");
    },
  };
}

export async function startFakePlainMcpServer(
  protocolVersion?: string,
): Promise<FakeMcpServer> {
  const requests: FakeMcpServer["requests"] = [];

  const server = http.createServer(
    async (request: IncomingMessage, response: ServerResponse) => {
      const host = request.headers.host;
      const origin = `http://${host}`;
      const url = new URL(request.url ?? "/", origin);
      const rawBody = await readRequestBody(request);
      const parsedBody = parseBody(rawBody, request.headers["content-type"]);

      requests.push({
        method: request.method ?? "GET",
        path: url.pathname,
        url: url.toString(),
        query: Object.fromEntries(url.searchParams.entries()),
        headers: normalizeHeaders(request),
        authorization: request.headers.authorization,
        body: parsedBody,
      });

      if (request.method === "OPTIONS") {
        response.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
          "Access-Control-Allow-Headers": "Authorization,Content-Type,Accept",
        });
        response.end();
        return;
      }

      if (url.pathname === "/mcp") {
        sendJson(
          response,
          200,
          createMcpResult(parsedBody, "fake-plain-mcp", protocolVersion)
        );
        return;
      }

      sendJson(response, 404, { error: "not_found" });
    }
  );

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Fake plain MCP server did not receive a TCP address");
  }

  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    serverUrl: `${origin}/mcp`,
    requests,
    close: async () => {
      server.close();
      await once(server, "close");
    },
  };
}
