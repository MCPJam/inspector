/**
 * `oauth_token_audience_rejected` against a real server: the lazy-auth
 * fixture issues JWT tokens and, with `audienceBoundTokens: "enforced"`, rejects a
 * token issued for another resource, or with `"unchecked"`, accepts it. With
 * no `audienceBoundTokens` its tokens are opaque and it refuses a refresh for
 * another resource.
 */

import { createHash, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FOREIGN_RESOURCE,
  TOKEN_AUDIENCE_403_WARNING,
  TOKEN_AUDIENCE_NOT_REQUIRED_2025_03_26,
  hasJsonRpcResult,
  readTokenAudience,
  runTokenAudienceCheck,
} from "../../src/oauth-conformance/checks/oauth-token-audience.js";
import { OAuthConformanceTest } from "../../src/oauth-conformance/runner.js";
import { toConformanceReport } from "../../src/conformance-reporting.js";
import { isAlwaysUnscoredOAuthStep } from "../../src/conformance-score.js";
import { normalizeOAuthConformanceConfig } from "../../src/oauth-conformance/validation.js";
import type { OAuthFlowState } from "../../src/oauth/state-machines/types.js";
import type { TrackedRequestFn } from "../../src/oauth-conformance/types.js";
import {
  startLazyAuthServer,
  type LazyAuthServer,
  type LazyAuthServerOptions,
} from "../mock-servers/lazy-auth-server.js";
import { mintTestCertificate, trustingFetch } from "../support/events-tls.js";

const started: LazyAuthServer[] = [];
afterEach(async () => {
  await Promise.all(started.splice(0).map((server) => server.close()));
});

async function start(
  options: Partial<LazyAuthServerOptions> = {}
): Promise<LazyAuthServer> {
  const server = await startLazyAuthServer({
    mode: "http401",
    autoApprove: true,
    ...options,
  });
  started.push(server);
  return server;
}

const REDIRECT_URI = "http://127.0.0.1:65531/callback";
const GRADED = ["2025-06-18", "2025-11-25", "2026-07-28"] as const;
type Version = "2025-03-26" | (typeof GRADED)[number];

/** A real public-client sign-in (DCR → authorize → code exchange). */
async function signIn(server: LazyAuthServer): Promise<OAuthFlowState> {
  const prm = await (await fetch(server.resourceMetadataUrl)).json();
  const asMetadata = await (
    await fetch(`${server.origin}/.well-known/oauth-authorization-server`)
  ).json();
  const registration = await (
    await fetch(asMetadata.registration_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
      }),
    })
  ).json();
  const verifier = randomBytes(32).toString("base64url");
  const authorizeUrl = new URL(asMetadata.authorization_endpoint);
  for (const [key, value] of Object.entries({
    response_type: "code",
    client_id: registration.client_id,
    redirect_uri: REDIRECT_URI,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "s",
    resource: prm.resource,
    scope: "orders:read",
  })) {
    authorizeUrl.searchParams.set(key, value);
  }
  const authorize = await fetch(authorizeUrl, { redirect: "manual" });
  const code = new URL(
    authorize.headers.get("location") ?? ""
  ).searchParams.get("code");
  const token = await (
    await fetch(asMetadata.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code ?? "",
        redirect_uri: REDIRECT_URI,
        client_id: registration.client_id,
        code_verifier: verifier,
        resource: prm.resource,
      }),
    })
  ).json();
  return {
    authorizationServerUrl: server.origin,
    authorizationServerMetadata: asMetadata,
    resourceMetadata: prm,
    clientId: registration.client_id,
    tokenEndpointAuthMethod: "none",
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
  } as OAuthFlowState;
}

function configFor(
  server: LazyAuthServer,
  protocolVersion: Version,
  overrides: {
    signal?: AbortSignal;
    customHeaders?: Record<string, string>;
  } = {}
) {
  return normalizeOAuthConformanceConfig({
    serverUrl: server.url,
    protocolVersion,
    registrationStrategy: "dcr",
    auth: { mode: "headless" },
    ...overrides,
  });
}

/** A request function like the runner's: real HTTP, JSON body parsed. */
const tracked: TrackedRequestFn = async (request) => {
  const json = request.headers?.["Content-Type"] === "application/json";
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: json
      ? JSON.stringify(request.body)
      : new URLSearchParams(request.body as Record<string, string>),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: keep the text.
  }
  return {
    status: response.status,
    statusText: response.statusText,
    headers: Object.fromEntries(response.headers),
    body,
    ok: response.ok,
  };
};

function answering(status: number, body: unknown): TrackedRequestFn {
  return async (request) =>
    request.url.endsWith("/token")
      ? tracked(request)
      : { status, statusText: "", headers: {}, body, ok: status < 300 };
}

const refreshes = (server: LazyAuthServer) =>
  server.requests.filter(
    (r) => r.path === "/token" && r.oauth?.grantType === "refresh_token"
  );
const mcpCalls = (server: LazyAuthServer) =>
  server.requests.filter((r) => r.path === "/mcp" && r.method === "POST");

/** The status of a `tools/list` sent to the server with `token`. */
async function listToolsStatus(
  server: LazyAuthServer,
  token: string | undefined,
  fetchFn: typeof fetch = fetch
): Promise<number> {
  const response = await fetchFn(server.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  await response.text();
  return response.status;
}

async function check(
  options: Partial<LazyAuthServerOptions>,
  version: Version,
  trackedRequest: TrackedRequestFn = tracked
) {
  const server = await start(options);
  const state = await signIn(server);
  const before = mcpCalls(server).length;
  const outcome = await runTokenAudienceCheck({
    config: configFor(server, version),
    state,
    trackedRequest,
  });
  return { server, state, outcome, mcp: mcpCalls(server).slice(before) };
}

describe("runTokenAudienceCheck", () => {
  it.each(GRADED)(
    "P1: passes when the server rejects a token for another server (%s)",
    async (version) => {
      const { server, outcome, mcp } = await check(
        { audienceBoundTokens: "enforced" },
        version
      );
      expect(outcome).toMatchObject({ status: "passed" });
      expect(outcome.error).toBeUndefined();
      // A refresh naming the other server, then one for this server so the
      // run keeps a working access token.
      const [refresh, restore] = refreshes(server);
      expect(refreshes(server)).toHaveLength(2);
      expect(refresh?.oauth?.resource).toBe(FOREIGN_RESOURCE);
      expect(restore?.oauth?.resource).toBe(server.url);
      expect(outcome.restoredTokens?.accessToken).toEqual(expect.any(String));
      expect(
        readTokenAudience(outcome.restoredTokens?.accessToken ?? "")
      ).toEqual([server.url]);
      // Then the made-up token, then the other server's token: both 401.
      expect(mcp.map((r) => r.status)).toEqual([401, 401]);
      expect(mcp.map((r) => r.rpcMethod)).toEqual(
        version === "2026-07-28"
          ? ["tools/list", "tools/list"]
          : ["initialize", "initialize"]
      );
      // The run keeps the rotated refresh token.
      expect(outcome.rotatedRefreshToken).toBeTruthy();
    }
  );

  it.each(GRADED)(
    "F1: fails when the server accepts a token for another server (%s)",
    async (version) => {
      const { outcome, mcp } = await check(
        { audienceBoundTokens: "unchecked" },
        version
      );
      expect(outcome.status).toBe("failed");
      expect(outcome.skipReason).toBeUndefined();
      expect(outcome.error?.message).toBe(
        "The server accepted a token issued for another server (https://other-server.invalid/mcp). It must reject tokens that were not issued for it."
      );
      expect(mcp.map((r) => r.status)).toEqual([401, 200]);
    }
  );

  it.each(GRADED)(
    "S1: not applicable when the authorization server refuses another resource (%s)",
    async (version) => {
      const { server, outcome, mcp } = await check({}, version);
      expect(outcome).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
        error: {
          message:
            "The authorization server would not issue a token for another server (HTTP 400, invalid_target).",
        },
      });
      expect(refreshes(server)).toHaveLength(1);
      expect(mcp).toHaveLength(0);
    }
  );

  it("S1: not applicable when the token is opaque", async () => {
    const { outcome, mcp } = await check(
      { audienceBoundTokens: "enforced" },
      "2025-11-25",
      async (request) => {
        const response = await tracked(request);
        if (!request.url.endsWith("/token")) return response;
        const body = response.body as Record<string, unknown>;
        return { ...response, body: { ...body, access_token: "opaque_abc" } };
      }
    );
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
      error: {
        message:
          "The access token is not a JWT with an audience, so MCPJam can't tell who it was issued for.",
      },
    });
    expect(mcp).toHaveLength(0);
  });

  it("S1: not applicable when the token is still for this server", async () => {
    const { server, outcome, mcp } = await check(
      { audienceBoundTokens: "enforced" },
      "2025-11-25",
      // An authorization server that drops `resource` from the refresh.
      async (request) => {
        if (!request.url.endsWith("/token")) return tracked(request);
        const { resource: _dropped, ...body } = request.body as Record<
          string,
          string
        >;
        return tracked({ ...request, body });
      }
    );
    expect(outcome.status).toBe("skipped");
    expect(outcome.skipReason).toBe("not-applicable");
    expect(outcome.error?.message).toBe(
      `The authorization server issued the token for ${server.url}, not only for another server.`
    );
    expect(mcp).toHaveLength(0);
  });

  it.each([
    { aud: [FOREIGN_RESOURCE, "https://another-resource.invalid/mcp"] },
    { aud: [] },
  ])(
    "not applicable without an exclusive foreign audience ($aud)",
    async (claims) => {
      const request = vi.fn<TrackedRequestFn>(async () => ({
        status: 200,
        statusText: "",
        headers: {},
        body: {
          access_token: `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.`,
        },
        ok: true,
      }));
      const { outcome } = await check({}, "2025-11-25", request);
      expect(outcome).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
      // The foreign refresh, then the refresh that restores this server's tokens.
      expect(request).toHaveBeenCalledTimes(2);
    }
  );

  describe("restoring this server's tokens", () => {
    const jwt = (claims: object) =>
      `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.`;
    const answer = (body: Record<string, unknown>, ok = true) => ({
      status: ok ? 200 : 400,
      statusText: "",
      headers: {},
      body,
      ok,
    });
    // The probe's refresh gets a token it won't send, so the next request
    // is the restoring refresh.
    const probeAnswer = answer({
      access_token: jwt({ aud: [] }),
      refresh_token: "probe-rotated",
    });

    it("keeps the probe's refresh token when the restore gets no answer", async () => {
      const request = vi
        .fn<TrackedRequestFn>()
        .mockResolvedValueOnce(probeAnswer)
        .mockRejectedValueOnce(new Error("timed out"));
      const { outcome } = await check({}, "2025-11-25", request);
      expect(outcome.rotatedRefreshToken).toBe("probe-rotated");
      expect(outcome.restoredTokens).toBeUndefined();
    });

    it("keeps a rotated refresh token when the restore has no access token", async () => {
      const request = vi
        .fn<TrackedRequestFn>()
        .mockResolvedValueOnce(probeAnswer)
        .mockResolvedValueOnce(answer({ refresh_token: "restore-rotated" }));
      const { outcome } = await check({}, "2025-11-25", request);
      expect(outcome.rotatedRefreshToken).toBe("restore-rotated");
      expect(outcome.restoredTokens).toBeUndefined();
    });

    it("keeps a restored token that names this server by an alias", async () => {
      const alias = jwt({ aud: "https://alias.example/mcp" });
      const request = vi
        .fn<TrackedRequestFn>()
        .mockResolvedValueOnce(probeAnswer)
        .mockResolvedValueOnce(answer({ access_token: alias }));
      const { outcome } = await check({}, "2025-11-25", request);
      expect(outcome.restoredTokens?.accessToken).toBe(alias);
    });

    it("never keeps a restored token issued for the other server", async () => {
      const request = vi
        .fn<TrackedRequestFn>()
        .mockResolvedValueOnce(probeAnswer)
        .mockResolvedValueOnce(
          answer({
            access_token: jwt({ aud: FOREIGN_RESOURCE }),
            refresh_token: "restore-rotated",
          })
        );
      const { outcome } = await check({}, "2025-11-25", request);
      expect(outcome.rotatedRefreshToken).toBe("restore-rotated");
      expect(outcome.restoredTokens).toBeUndefined();
    });
  });

  // An authorization server that keeps one live access token per grant
  // revokes the run's token on the check's first refresh.
  it.each(["enforced", "unchecked"] as const)(
    "restores a working access token when a refresh revokes the earlier one (%s)",
    async (audienceBoundTokens) => {
      const { server, state, outcome } = await check(
        { audienceBoundTokens, revokeAccessTokensOnRefresh: true },
        "2025-11-25"
      );
      expect(outcome.status).toBe(
        audienceBoundTokens === "enforced" ? "passed" : "failed"
      );
      // Sign-in's token is gone: a run that kept it would end signed out.
      expect(await listToolsStatus(server, state.accessToken)).toBe(401);
      expect(
        await listToolsStatus(server, outcome.restoredTokens?.accessToken)
      ).toBe(200);
    }
  );

  it("not applicable on 2025-03-26, which has no such rule", async () => {
    const { server, outcome, mcp } = await check(
      { audienceBoundTokens: "unchecked" },
      "2025-03-26"
    );
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
      error: { message: TOKEN_AUDIENCE_NOT_REQUIRED_2025_03_26 },
    });
    expect(refreshes(server)).toHaveLength(0);
    expect(mcp).toHaveLength(0);
  });

  it("not applicable when sign-in gave no refresh token", async () => {
    const { server, outcome } = await check(
      { audienceBoundTokens: "unchecked", issueRefreshTokens: false },
      "2025-11-25"
    );
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(refreshes(server)).toHaveLength(0);
  });

  it("could not run when the server answers a made-up token", async () => {
    const { outcome } = await check(
      { audienceBoundTokens: "unchecked" },
      "2025-11-25",
      answering(200, { jsonrpc: "2.0", id: 999, result: {} })
    );
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message:
          "The server answered a request with a made-up token (HTTP 200), so MCPJam can't tell if it checks who a token is for.",
      },
    });
  });

  // Near misses: neither a rejection nor an answer.
  it.each([
    [502, "<html>Bad gateway</html>"],
    [400, { error: "bad_request" }],
  ])(
    "could not run on HTTP %s for the other server's token",
    async (status, body) => {
      let calls = 0;
      const { outcome } = await check(
        { audienceBoundTokens: "enforced" },
        "2025-11-25",
        async (request) => {
          if (request.url.endsWith("/token")) return tracked(request);
          calls += 1;
          return calls === 1
            ? tracked(request)
            : { status, statusText: "", headers: {}, body, ok: false };
        }
      );
      expect(outcome).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        error: {
          message: `The server neither rejected nor answered the request with the other server's token (HTTP ${status}).`,
        },
      });
    }
  );

  it.each([
    [401, undefined],
    [403, [TOKEN_AUDIENCE_403_WARNING]],
  ] as const)(
    "passes a %i refusal, warning when it is not 401",
    async (status, warnings) => {
      let mcpRequests = 0;
      const { outcome } = await check(
        { audienceBoundTokens: "enforced" },
        "2025-11-25",
        async (request) => {
          if (request.url.endsWith("/token") || ++mcpRequests === 1) {
            return tracked(request);
          }
          return { status, statusText: "", headers: {}, body: {}, ok: false };
        }
      );
      expect(outcome.status).toBe("passed");
      expect(outcome.error).toBeUndefined();
      expect(outcome.warnings).toEqual(warnings);
    }
  );

  it.each([401, 403])(
    "could not run when the probe gets %i for insufficient scope",
    async (status) => {
      let mcpRequests = 0;
      const { outcome } = await check(
        { audienceBoundTokens: "enforced" },
        "2025-11-25",
        async (request) => {
          if (request.url.endsWith("/token") || ++mcpRequests === 1) {
            return tracked(request);
          }
          return {
            status,
            statusText: "",
            headers: {
              "WWW-Authenticate": 'Bearer error="insufficient_scope"',
            },
            body: {},
            ok: false,
          };
        }
      );
      expect(outcome).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
      expect(mcpRequests).toBe(2);
    }
  );

  it("could not run when the answer to the other server's token is a JSON-RPC error", async () => {
    let calls = 0;
    const { outcome } = await check(
      { audienceBoundTokens: "enforced" },
      "2025-11-25",
      async (request) => {
        if (request.url.endsWith("/token")) return tracked(request);
        calls += 1;
        return calls === 1
          ? tracked(request)
          : {
              status: 200,
              statusText: "OK",
              headers: {},
              body: {
                jsonrpc: "2.0",
                id: 999,
                error: { code: -32600, message: "x" },
              },
              ok: true,
            };
      }
    );
    expect(outcome.skipReason).toBe("could-not-run");
  });

  const rpcResult = JSON.stringify({ jsonrpc: "2.0", id: 999, result: {} });
  it.each([
    ["an unterminated SSE frame", `data: ${rpcResult}\n`],
    ["an SSE error event", `event: error\ndata: ${rpcResult}\n\n`],
    ["an unparseable body", "<html>Not an MCP response</html>"],
  ])("could not run on HTTP 200 with %s", async (_label, body) => {
    let calls = 0;
    const { outcome } = await check(
      { audienceBoundTokens: "enforced" },
      "2026-07-28",
      async (request) => {
        if (request.url.endsWith("/token") || ++calls === 1) {
          return tracked(request);
        }
        return { status: 200, statusText: "OK", headers: {}, body, ok: true };
      }
    );
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });

  it.each([
    [502, { error: "server_error" }],
    [400, { error: "invalid_client" }],
    [401, { error: "invalid_client" }],
    [401, { error: "unauthorized" }],
    [400, "<html>Bad Request</html>"],
    [200, "<html>Not a token response</html>"],
  ])(
    "W1: could not run when the token request gets HTTP %i with %j",
    async (status, body) => {
      const request = vi.fn<TrackedRequestFn>(async () => ({
        status,
        statusText: "",
        headers: {},
        body,
        ok: status === 200,
      }));
      const { outcome } = await check({}, "2025-11-25", request);
      expect(outcome).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        error: {
          message: `The authorization server did not return a usable token response (HTTP ${status}).`,
        },
      });
      expect(request).toHaveBeenCalledTimes(1);
    }
  );

  it("W1: could not run when the token request gets no answer", async () => {
    const { outcome } = await check(
      { audienceBoundTokens: "enforced" },
      "2025-11-25",
      async () => {
        throw new Error("Step timed out after 50ms");
      }
    );
    expect(outcome).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: {
        message:
          "The request for a token for another server got no answer: Step timed out after 50ms",
      },
    });
  });
});

describe("hasJsonRpcResult", () => {
  it("does not treat a property in a tools/list result as a JSON-RPC error", () => {
    const message = {
      jsonrpc: "2.0",
      id: 999,
      result: {
        tools: [
          {
            name: "report",
            inputSchema: {
              type: "object",
              properties: { error: { type: "string" } },
            },
          },
        ],
      },
    };
    expect(hasJsonRpcResult(`data: ${JSON.stringify(message)}\n\n`)).toBe(true);
  });

  it("does not recognize a top-level JSON-RPC error as a result", () => {
    const message = {
      jsonrpc: "2.0",
      id: 999,
      error: { code: -32600, message: "Invalid request" },
    };
    expect(hasJsonRpcResult(`data: ${JSON.stringify(message)}\n\n`)).toBe(
      false
    );
  });
});

describe("readTokenAudience", () => {
  const jwt = (claims: unknown) =>
    `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.`;
  it("reads a string or array aud", () => {
    expect(readTokenAudience(jwt({ aud: "a" }))).toEqual(["a"]);
    expect(readTokenAudience(jwt({ aud: ["a", "b"] }))).toEqual(["a", "b"]);
  });
  it("returns undefined for opaque or audience-less tokens", () => {
    expect(readTokenAudience("lat_abc")).toBeUndefined();
    expect(readTokenAudience(jwt({ sub: "x" }))).toBeUndefined();
    expect(readTokenAudience("a.!!!.c")).toBeUndefined();
  });
  it("returns undefined for a non-string audience entry", () => {
    expect(readTokenAudience(jwt({ aud: ["a", 1] }))).toBeUndefined();
  });
});

describe("OAuthConformanceTest with the token audience check", () => {
  async function run(
    server: LazyAuthServer,
    protocolVersion: Version,
    extra: {
      scopes?: string;
      fetchFn?: typeof fetch;
      stepTimeout?: number;
    } = {}
  ) {
    const result = await new OAuthConformanceTest({
      serverUrl: server.url,
      protocolVersion,
      registrationStrategy: "dcr",
      auth: { mode: "headless" },
      allowPrivateNetwork: true,
      oauthConformanceChecks: true,
      ...extra,
      __suppressTelemetry: true,
    }).run();
    return {
      result,
      step: result.steps.find(
        (s) => s.step === "oauth_token_audience_rejected"
      ),
    };
  }

  it("reports not-applicable after a full 2025-03-26 sign-in", async () => {
    const server = await start({ audienceBoundTokens: "unchecked" });
    const { step } = await run(server, "2025-03-26");
    expect(step).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  describe("over https", () => {
    async function startHttps(options: Partial<LazyAuthServerOptions> = {}) {
      const certificate = mintTestCertificate();
      const server = await start({ tls: certificate, ...options });
      return { server, fetchFn: trustingFetch(certificate) };
    }

    it.each(GRADED)("P1 in a full run (%s)", async (version) => {
      const { server, fetchFn } = await startHttps({
        audienceBoundTokens: "enforced",
      });
      const { result, step } = await run(server, version, { fetchFn });
      expect(step).toMatchObject({ status: "passed" });
      expect(step?.httpAttempts).toHaveLength(4);
      // The run ends with an access token issued for this server.
      expect(readTokenAudience(result.credentials?.accessToken ?? "")).toEqual([
        server.url,
      ]);
      // The run keeps a working refresh token, and never the foreign token.
      const kept = result.credentials?.refreshToken;
      const again = await fetchFn(`${server.origin}/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: kept as string,
          client_id: result.credentials?.clientId ?? "",
        }),
      });
      expect(again.status).toBe(200);
      expect(
        readTokenAudience(result.credentials?.accessToken ?? "")
      ).not.toContain(FOREIGN_RESOURCE);
    });

    it.each(GRADED)(
      "a full run ends with a working access token when a refresh revokes the earlier one (%s)",
      async (version) => {
        const { server, fetchFn } = await startHttps({
          audienceBoundTokens: "enforced",
          revokeAccessTokensOnRefresh: true,
        });
        const { result, step } = await run(server, version, { fetchFn });
        expect(step).toMatchObject({ status: "passed" });
        expect(
          await listToolsStatus(
            server,
            result.credentials?.accessToken,
            fetchFn
          )
        ).toBe(200);
        // The checks after this one ran with a live token, as they do against
        // a server that revokes nothing.
        const baseline = await startHttps({ audienceBoundTokens: "enforced" });
        const expected = await run(baseline.server, version, {
          fetchFn: baseline.fetchFn,
        });
        const statuses = (steps: typeof result.steps) =>
          steps.map(({ step, status, skipReason }) => ({
            step,
            status,
            skipReason,
          }));
        expect(statuses(result.steps)).toEqual(statuses(expected.result.steps));
        expect(result.outcome).toBe(expected.result.outcome);
      }
    );

    // Streamable HTTP lets a server answer over SSE and keep the stream open.
    it.each(GRADED)(
      "F1 when the answer is an SSE result on a stream that stays open (%s)",
      async (version) => {
        const { server, fetchFn } = await startHttps({
          audienceBoundTokens: "unchecked",
        });
        const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
        const openStream: typeof fetch = async (url, init) => {
          const token = new Headers(init?.headers)
            .get("authorization")
            ?.replace(/^Bearer /, "");
          const foreign =
            String(url) === server.url &&
            readTokenAudience(token ?? "")?.includes(FOREIGN_RESOURCE);
          if (!foreign) return fetchFn(url, init);
          const { id } = JSON.parse(String(init?.body));
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                streams.push(controller);
                controller.enqueue(
                  new TextEncoder().encode(
                    `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result: { tools: [] } })}\n\n`
                  )
                );
              },
            }),
            { status: 200, headers: { "Content-Type": "text/event-stream" } }
          );
        };
        try {
          const { step } = await run(server, version, {
            fetchFn: openStream,
            stepTimeout: 1_000,
          });
          expect(streams).toHaveLength(1);
          expect(step?.status).toBe("failed");
          expect(step?.error?.message).toContain(
            "The server accepted a token issued for another server"
          );
        } finally {
          for (const stream of streams) {
            try {
              stream.close();
            } catch {
              // Already cancelled by the reader.
            }
          }
        }
      }
    );

    it.each(GRADED)("F1 in a full run (%s)", async (version) => {
      const { server, fetchFn } = await startHttps({
        audienceBoundTokens: "unchecked",
      });
      const { result, step } = await run(server, version, { fetchFn });
      expect(step?.status).toBe("failed");
      // S572 is unscored: the row and its evidence stay, but a Fail neither
      // changes the run's verdict nor lowers the score. Compare with the same
      // run against a server that refuses the foreign token.
      expect(isAlwaysUnscoredOAuthStep("oauth_token_audience_rejected")).toBe(
        true
      );
      const enforced = await startHttps({ audienceBoundTokens: "enforced" });
      const baseline = await run(enforced.server, version, {
        fetchFn: enforced.fetchFn,
      });
      expect(baseline.step).toMatchObject({ status: "passed" });
      expect(result.outcome).toBe(baseline.result.outcome);
      expect(result.passed).toBe(baseline.result.passed);
      const report = toConformanceReport(result);
      const baselineReport = toConformanceReport(baseline.result);
      expect(report.score?.failed).toBe(baselineReport.score?.failed);
      expect(report.score?.passed).toBe(baselineReport.score?.passed);
      expect(report.score?.pending).toBe(baselineReport.score?.pending);
      expect(
        baselineReport.groups
          .flatMap((group) => group.cases)
          .find((entry) => entry.id === "oauth_token_audience_rejected")
      ).toMatchObject({ status: "passed", pending: true });
      expect(
        report.groups
          .flatMap((group) => group.cases)
          .find((entry) => entry.id === "oauth_token_audience_rejected")
      ).toMatchObject({ status: "failed", pending: true });
    });

    it.each(GRADED)(
      "W1: could not run when sign-in fails (%s)",
      async (version) => {
        const { server, fetchFn } = await startHttps({
          audienceBoundTokens: "enforced",
        });
        const { step } = await run(server, version, {
          fetchFn,
          scopes: "no_such_scope",
        });
        expect(step).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
          error: {
            message:
              "An earlier step failed, so this check did not run. Fix that step and run again.",
          },
        });
      }
    );
  });
});
